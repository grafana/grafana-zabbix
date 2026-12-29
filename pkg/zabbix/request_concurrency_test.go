package zabbix

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/settings"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbixapi"
	"github.com/bitly/go-simplejson"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type roundTripperFunc func(*http.Request) (*http.Response, error)

func (f roundTripperFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func jsonHTTPResponse(status int, body string) *http.Response {
	return &http.Response{
		StatusCode: status,
		Body:       io.NopCloser(strings.NewReader(body)),
		Header:     make(http.Header),
	}
}

func newConcurrencyTestClient(t *testing.T, maxConcurrent int, handler func(*http.Request, ApiRequestPayload) (*http.Response, error)) *Zabbix {
	t.Helper()

	httpClient := &http.Client{
		Timeout: 5 * time.Second,
		Transport: roundTripperFunc(func(req *http.Request) (*http.Response, error) {
			raw, err := io.ReadAll(req.Body)
			require.NoError(t, err)
			var payload ApiRequestPayload
			require.NoError(t, json.Unmarshal(raw, &payload))
			return handler(req, payload)
		}),
	}

	dsSettings := *BasicDatasourceInfo
	api, err := zabbixapi.New(dsSettings, httpClient)
	require.NoError(t, err)

	client, err := New(&dsSettings, &settings.ZabbixDatasourceSettings{
		AuthType:              settings.AuthTypeToken,
		Timeout:               5 * time.Second,
		QueryTimeout:          10 * time.Second,
		CacheTTL:              time.Minute,
		MaxConcurrentRequests: maxConcurrent,
	}, api)
	require.NoError(t, err)
	client.retryBaseDelay = time.Millisecond
	client.api.SetAuth("shared-token")

	return client
}

func sleepOrCancel(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func TestMaxConcurrentRequestsBoundsInflightAcrossPaths(t *testing.T) {
	var inflight, maxInflight, calls atomic.Int32
	client := newConcurrencyTestClient(t, 4, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
		if payload.Method == "apiinfo.version" {
			return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
		}
		cur := inflight.Add(1)
		for {
			prev := maxInflight.Load()
			if cur <= prev || maxInflight.CompareAndSwap(prev, cur) {
				break
			}
		}
		calls.Add(1)
		_ = sleepOrCancel(context.Background(), 25*time.Millisecond)
		inflight.Add(-1)
		return jsonHTTPResponse(200, `{"result":[{"itemid":"1"}]}`), nil
	})

	start := make(chan struct{})
	errs := make(chan error, 40)
	var wg sync.WaitGroup

	for i := 0; i < 30; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			_, err := client.Request(context.Background(), &ZabbixAPIRequest{
				Method: "problem.get",
				Params: ZabbixAPIParams{"limit": i},
			})
			errs <- err
		}(i)
	}

	// requestUncached (used for live lastvalue lookups) must obey the same semaphore.
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			_, err := client.requestUncached(context.Background(), &ZabbixAPIRequest{
				Method: "item.get",
				Params: ZabbixAPIParams{"itemids": []string{strconv.Itoa(i)}},
			})
			errs <- err
		}(i)
	}

	close(start)
	wg.Wait()
	close(errs)
	for err := range errs {
		require.NoError(t, err)
	}

	assert.EqualValues(t, 40, calls.Load(), "distinct params must not be coalesced")
	assert.LessOrEqual(t, maxInflight.Load(), int32(4), "in-flight API calls exceeded maxConcurrentRequests")
	assert.Greater(t, maxInflight.Load(), int32(1), "requests did not actually run concurrently")
}

func TestSingleflightCoalescesConcurrentUncachedReads(t *testing.T) {
	var problemCalls atomic.Int32
	client := newConcurrencyTestClient(t, 20, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
		if payload.Method == "apiinfo.version" {
			return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
		}
		problemCalls.Add(1)
		time.Sleep(80 * time.Millisecond)
		return jsonHTTPResponse(200, `{"result":[{"eventid":"42"}]}`), nil
	})

	start := make(chan struct{})
	results := make(chan string, 20)
	errs := make(chan error, 20)
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			res, err := client.Request(context.Background(), &ZabbixAPIRequest{
				Method: "problem.get",
				Params: ZabbixAPIParams{"output": "extend"},
			})
			if err != nil {
				errs <- err
				return
			}
			results <- res.GetIndex(0).Get("eventid").MustString()
		}()
	}
	close(start)
	wg.Wait()
	close(results)
	close(errs)

	for err := range errs {
		require.NoError(t, err)
	}
	count := 0
	for id := range results {
		assert.Equal(t, "42", id)
		count++
	}
	assert.Equal(t, 20, count)
	assert.EqualValues(t, 1, problemCalls.Load(), "identical overlapping problem.get calls should share one API request")

	// Once the overlapping burst is done, the next call must fetch fresh data (no TTL staleness).
	_, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{"output": "extend"}})
	require.NoError(t, err)
	assert.EqualValues(t, 2, problemCalls.Load(), "sequential uncached request must not reuse stale data")
}

func TestSingleflightMetadataPopulatesCacheOnce(t *testing.T) {
	var hostCalls atomic.Int32
	client := newConcurrencyTestClient(t, 20, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
		if payload.Method == "apiinfo.version" {
			return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
		}
		hostCalls.Add(1)
		time.Sleep(60 * time.Millisecond)
		return jsonHTTPResponse(200, `{"result":[{"hostid":"1","name":"web-1"}]}`), nil
	})

	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			res, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "host.get", Params: ZabbixAPIParams{"output": "extend"}})
			assert.NoError(t, err)
			assert.NotNil(t, res)
		}()
	}
	close(start)
	wg.Wait()

	_, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "host.get", Params: ZabbixAPIParams{"output": "extend"}})
	require.NoError(t, err)
	assert.EqualValues(t, 1, hostCalls.Load(), "cached host.get burst plus cache hit should make exactly one API call")
}

func TestSingleflightAndCachePartitionedByPerUserToken(t *testing.T) {
	var hostCalls atomic.Int32
	client := newConcurrencyTestClient(t, 20, func(req *http.Request, payload ApiRequestPayload) (*http.Response, error) {
		if payload.Method == "apiinfo.version" {
			return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
		}
		hostCalls.Add(1)
		time.Sleep(50 * time.Millisecond)
		token := strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
		return jsonHTTPResponse(200, fmt.Sprintf(`{"result":[{"name":%q}]}`, token)), nil
	})

	for _, token := range []string{"token-A", "token-B"} {
		start := make(chan struct{})
		var wg sync.WaitGroup
		results := make(chan string, 5)
		for i := 0; i < 5; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				ctx := zabbixapi.WithPerUserToken(context.Background(), token)
				res, err := client.Request(ctx, &ZabbixAPIRequest{Method: "host.get", Params: ZabbixAPIParams{"output": "extend"}})
				if err == nil && res != nil {
					results <- res.GetIndex(0).Get("name").MustString()
				} else {
					results <- ""
				}
			}()
		}
		close(start)
		wg.Wait()
		close(results)
		for got := range results {
			assert.Equal(t, token, got, "response leaked across per-user tokens")
		}
	}

	// Both users are now cached in their own partitions; repeat sequentially.
	for _, token := range []string{"token-A", "token-B"} {
		ctx := zabbixapi.WithPerUserToken(context.Background(), token)
		res, err := client.Request(ctx, &ZabbixAPIRequest{Method: "host.get", Params: ZabbixAPIParams{"output": "extend"}})
		require.NoError(t, err)
		assert.Equal(t, token, res.GetIndex(0).Get("name").MustString())
	}
	assert.EqualValues(t, 2, hostCalls.Load(), "expected one upstream request per distinct per-user token")
}

func TestSingleflightSurvivesLeaderCancellation(t *testing.T) {
	var problemCalls atomic.Int32
	started := make(chan struct{})
	var once sync.Once

	client := newConcurrencyTestClient(t, 20, func(req *http.Request, payload ApiRequestPayload) (*http.Response, error) {
		if payload.Method == "apiinfo.version" {
			return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
		}
		problemCalls.Add(1)
		once.Do(func() { close(started) })
		// Simulate PHP-FPM work; abort immediately if our outbound request ctx is canceled.
		if err := sleepOrCancel(req.Context(), 120*time.Millisecond); err != nil {
			return nil, err
		}
		return jsonHTTPResponse(200, `{"result":[{"eventid":"99"}]}`), nil
	})

	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()
	leaderErr := make(chan error, 1)
	go func() {
		_, err := client.Request(ctx1, &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{"output": "extend"}})
		leaderErr <- err
	}()

	<-started
	followerRes := make(chan *simplejson.Json, 8)
	followerErr := make(chan error, 8)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{"output": "extend"}})
			followerRes <- res
			followerErr <- err
		}()
	}
	time.Sleep(20 * time.Millisecond) // let followers attach to the in-flight singleflight
	cancel1()

	assert.ErrorIs(t, <-leaderErr, context.Canceled)
	wg.Wait()
	close(followerRes)
	close(followerErr)
	for err := range followerErr {
		require.NoError(t, err, "follower failed when leader canceled its context")
	}
	count := 0
	for res := range followerRes {
		require.NotNil(t, res)
		count++
	}
	assert.Equal(t, 8, count)
	assert.EqualValues(t, 1, problemCalls.Load(), "followers should share the leader's detached fetch")
}

func TestColdStartVersionFetchCoalesced(t *testing.T) {
	var versionCalls atomic.Int32
	client := newConcurrencyTestClient(t, 30, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
		if payload.Method == "apiinfo.version" {
			versionCalls.Add(1)
			time.Sleep(40 * time.Millisecond)
			return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
		}
		return jsonHTTPResponse(200, `{"result":[]}`), nil
	})

	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < 30; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			_, err := client.Request(context.Background(), &ZabbixAPIRequest{
				Method: "history.get",
				Params: ZabbixAPIParams{"itemids": []string{strconv.Itoa(i)}},
			})
			assert.NoError(t, err)
		}(i)
	}
	close(start)
	wg.Wait()
	assert.EqualValues(t, 1, versionCalls.Load(), "cold-start concurrent apiinfo.version calls must coalesce into one")
}

func TestTransientHTTPStatusRetry(t *testing.T) {

	for _, code := range []int{502, 504} {
		t.Run(fmt.Sprintf("retries %d for read methods", code), func(t *testing.T) {
			var attempts atomic.Int32
			client := newConcurrencyTestClient(t, 5, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
				if payload.Method == "apiinfo.version" {
					return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
				}
				if attempts.Add(1) <= 2 {
					return jsonHTTPResponse(code, `{"error":"upstream"}`), nil
				}
				return jsonHTTPResponse(200, `{"result":[{"eventid":"7"}]}`), nil
			})

			res, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{}})
			require.NoError(t, err)
			assert.Equal(t, "7", res.GetIndex(0).Get("eventid").MustString())
			assert.EqualValues(t, 3, attempts.Load())
		})
	}

	t.Run("gives up after max retries on persistent 504", func(t *testing.T) {
		var attempts atomic.Int32
		client := newConcurrencyTestClient(t, 5, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
			if payload.Method == "apiinfo.version" {
				return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
			}
			attempts.Add(1)
			return jsonHTTPResponse(504, `{"error":"upstream"}`), nil
		})

		_, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{}})
		require.Error(t, err)
		var statusErr *zabbixapi.StatusError
		require.True(t, errors.As(err, &statusErr))
		assert.Equal(t, 504, statusErr.StatusCode)
		assert.EqualValues(t, 3, attempts.Load(), "initial attempt plus 2 retries")
	})

	t.Run("does not retry 503 rate-limit responses", func(t *testing.T) {
		var attempts atomic.Int32
		client := newConcurrencyTestClient(t, 5, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
			if payload.Method == "apiinfo.version" {
				return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
			}
			if attempts.Add(1) == 1 {
				return jsonHTTPResponse(503, `{"error":"rate limited"}`), nil
			}
			return jsonHTTPResponse(200, `{"result":[{"eventid":"7"}]}`), nil
		})

		_, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{}})
		require.Error(t, err)
		var statusErr *zabbixapi.StatusError
		require.True(t, errors.As(err, &statusErr))
		assert.Equal(t, 503, statusErr.StatusCode)
		assert.EqualValues(t, 1, attempts.Load(), "503 (nginx limit_req default) must not be retried on the backend")
	})

	t.Run("does not retry mutating methods", func(t *testing.T) {
		var attempts atomic.Int32
		client := newConcurrencyTestClient(t, 5, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
			if payload.Method == "apiinfo.version" {
				return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
			}
			attempts.Add(1)
			return jsonHTTPResponse(502, `{"error":"bad gateway"}`), nil
		})

		_, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "event.acknowledge", Params: ZabbixAPIParams{}})
		require.Error(t, err)
		assert.EqualValues(t, 1, attempts.Load(), "event.acknowledge must never be retried on HTTP status")
	})

	t.Run("does not retry non-transient 400", func(t *testing.T) {
		var attempts atomic.Int32
		client := newConcurrencyTestClient(t, 5, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
			if payload.Method == "apiinfo.version" {
				return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
			}
			attempts.Add(1)
			return jsonHTTPResponse(400, `{"error":"bad request"}`), nil
		})

		_, err := client.Request(context.Background(), &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{}})
		require.Error(t, err)
		assert.EqualValues(t, 1, attempts.Load())
	})
}

func TestRetrySleepAndSemaphoreQueueRespectContextCancellation(t *testing.T) {
	t.Run("cancels backoff sleep", func(t *testing.T) {
		var calls atomic.Int32
		client := newConcurrencyTestClient(t, 5, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
			if payload.Method == "apiinfo.version" {
				return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
			}
			calls.Add(1)
			return jsonHTTPResponse(502, `{"error":"bad gateway"}`), nil
		})

		client.retryBaseDelay = 30 * time.Second
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		done := make(chan error, 1)
		go func() {
			_, err := client.Request(ctx, &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{}})
			done <- err
		}()
		time.Sleep(20 * time.Millisecond) // ensure first attempt failed and entered backoff
		assert.EqualValues(t, 1, calls.Load())
		cancel()
		select {
		case err := <-done:
			assert.ErrorIs(t, err, context.Canceled)
		case <-time.After(2 * time.Second):
			t.Fatal("retry sleep did not stop on context cancellation")
		}
	})

	t.Run("cancels while waiting for semaphore slot", func(t *testing.T) {
		firstStarted := make(chan struct{})
		releaseFirst := make(chan struct{})
		var itemCalls atomic.Int32

		client := newConcurrencyTestClient(t, 1, func(req *http.Request, payload ApiRequestPayload) (*http.Response, error) {
			if payload.Method == "apiinfo.version" {
				return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
			}
			if itemCalls.Add(1) == 1 {
				close(firstStarted)
			}
			select {
			case <-releaseFirst:
				return jsonHTTPResponse(200, `{"result":[]}`), nil
			case <-req.Context().Done():
				return nil, req.Context().Err()
			}
		})

		firstDone := make(chan error, 1)
		go func() {
			_, err := client.requestUncached(context.Background(), &ZabbixAPIRequest{Method: "item.get", Params: ZabbixAPIParams{"limit": 1}})
			firstDone <- err
		}()
		<-firstStarted

		ctx2, cancel2 := context.WithCancel(context.Background())
		secondDone := make(chan error, 1)
		go func() {
			_, err := client.requestUncached(ctx2, &ZabbixAPIRequest{Method: "item.get", Params: ZabbixAPIParams{"limit": 2}})
			secondDone <- err
		}()

		time.Sleep(30 * time.Millisecond) // allow second goroutine to block on semaphore
		cancel2()
		select {
		case err := <-secondDone:
			assert.ErrorIs(t, err, context.Canceled)
		case <-time.After(2 * time.Second):
			t.Fatal("semaphore wait did not abort on context cancellation")
		}

		close(releaseFirst)
		require.NoError(t, <-firstDone)
		assert.EqualValues(t, 1, itemCalls.Load(), "canceled queued request must never reach Zabbix API")
	})
}

func TestSharedFetchContextUsesQueryBudgetNotHTTPTimeout(t *testing.T) {
	client, err := New(BasicDatasourceInfo, &settings.ZabbixDatasourceSettings{
		Timeout:      50 * time.Millisecond,
		QueryTimeout: 3 * time.Second,
	}, nil)
	require.NoError(t, err)

	t.Run("uses caller deadline when present", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		wantDeadline := time.Now().Add(5 * time.Second)

		fetchCtx, fetchCancel := client.sharedFetchContext(ctx)
		defer fetchCancel()
		gotDeadline, ok := fetchCtx.Deadline()
		require.True(t, ok)
		assert.WithinDuration(t, wantDeadline, gotDeadline, 50*time.Millisecond)
	})

	t.Run("falls back to QueryTimeout without caller deadline", func(t *testing.T) {
		fetchCtx, fetchCancel := client.sharedFetchContext(context.Background())
		defer fetchCancel()
		deadline, ok := fetchCtx.Deadline()
		require.True(t, ok)
		assert.WithinDuration(t, time.Now().Add(3*time.Second), deadline, 100*time.Millisecond)
	})

	t.Run("still detaches caller cancellation", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		fetchCtx, fetchCancel := client.sharedFetchContext(ctx)
		defer fetchCancel()
		cancel()
		assert.NoError(t, fetchCtx.Err(), "shared fetch must survive initiating caller cancellation")
	})
}

func TestSemaphoreQueueWaitDoesNotStealHTTPBudget(t *testing.T) {
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	var problemCalls atomic.Int32

	client := newConcurrencyTestClient(t, 1, func(_ *http.Request, payload ApiRequestPayload) (*http.Response, error) {
		if payload.Method == "apiinfo.version" {
			return jsonHTTPResponse(200, `{"result":"7.0.0"}`), nil
		}
		problemCalls.Add(1)
		if payload.Params["limit"] == float64(1) {
			close(firstStarted)
			<-releaseFirst
		}
		return jsonHTTPResponse(200, `{"result":[{"eventid":"1"}]}`), nil
	})
	// Simulate a short per-attempt HTTP timeout (e.g. 30s in prod): the OLD code used this
	// value as the total budget including semaphore queue wait.
	client.settings.Timeout = 100 * time.Millisecond
	client.settings.QueryTimeout = 2 * time.Second

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	firstDone := make(chan error, 1)
	go func() {
		_, err := client.Request(ctx, &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{"limit": 1}})
		firstDone <- err
	}()

	<-firstStarted
	secondDone := make(chan error, 1)
	go func() {
		_, err := client.Request(ctx, &ZabbixAPIRequest{Method: "problem.get", Params: ZabbixAPIParams{"limit": 2}})
		secondDone <- err
	}()

	// Keep the semaphore slot busy well beyond the 100ms settings.Timeout budget.
	time.Sleep(250 * time.Millisecond)
	close(releaseFirst)

	require.NoError(t, <-firstDone)
	select {
	case err := <-secondDone:
		require.NoError(t, err, "queued read must survive queue wait longer than settings.Timeout")
	case <-time.After(2 * time.Second):
		t.Fatal("queued read timed out instead of completing after semaphore release")
	}
	assert.EqualValues(t, 2, problemCalls.Load())
}
