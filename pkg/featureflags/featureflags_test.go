package featureflags

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
	dto "github.com/prometheus/client_model/go"
	"github.com/stretchr/testify/require"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/metrics"
)

const testFlag = "alexanderzobnin-zabbix-datasource.test-flag"

// ofrepServer serves single-flag OFREP evaluations with the status and body
// last given to respond, counting requests and keeping the last request body.
type ofrepServer struct {
	*httptest.Server
	requests atomic.Int64
	lastPath atomic.Value
	lastBody atomic.Value
	response atomic.Pointer[ofrepResponse]
	held     atomic.Pointer[chan struct{}]
}

type ofrepResponse struct {
	status int
	body   map[string]any
}

func newOFREPServer(t *testing.T, status int, body map[string]any) *ofrepServer {
	t.Helper()
	s := &ofrepServer{}
	s.respond(status, body)
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.requests.Add(1)
		if ch := s.held.Load(); ch != nil {
			<-*ch
		}
		s.lastPath.Store(r.URL.Path)
		var req map[string]any
		if err := json.NewDecoder(r.Body).Decode(&req); err == nil {
			s.lastBody.Store(req)
		}
		resp := s.response.Load()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.status)
		_ = json.NewEncoder(w).Encode(resp.body)
	}))
	t.Cleanup(s.Close)
	return s
}

func (s *ofrepServer) respond(status int, body map[string]any) {
	s.response.Store(&ofrepResponse{status: status, body: body})
}

// hold makes the server wait to answer until release is called.
func (s *ofrepServer) hold(t *testing.T) (release func()) {
	t.Helper()
	ch := make(chan struct{})
	s.held.Store(&ch)
	release = sync.OnceFunc(func() { close(ch) })
	t.Cleanup(release)
	return release
}

func flagValue(flag string, value bool) map[string]any {
	return map[string]any{"key": flag, "value": value, "reason": "STATIC", "variant": "default"}
}

func flagNotFound(flag string) map[string]any {
	return map[string]any{"key": flag, "errorCode": "FLAG_NOT_FOUND", "errorDetails": "flag not found"}
}

// requestContext returns a request context whose Grafana configuration
// advertises an OpenFeature endpoint of the given type, as a host would.
func requestContext(endpoint, providerType, namespace string, extra map[string]string) context.Context {
	cfg := map[string]string{}
	if endpoint != "" {
		cfg[config.OpenFeatureProviderURL] = endpoint
	}
	if providerType != "" {
		cfg[config.OpenFeatureProviderType] = providerType
	}
	for k, v := range extra {
		cfg[k] = v
	}
	ctx := config.WithGrafanaConfig(context.Background(), config.NewGrafanaCfg(cfg))
	return backend.WithPluginContext(ctx, backend.PluginContext{Namespace: namespace})
}

// isEnabledAfterRefresh queries once to start a refresh, waits for it, and returns the refreshed answer.
func isEnabledAfterRefresh(ctx context.Context, c *client, flag string, defaultValue bool) bool {
	c.isEnabled(ctx, flag, defaultValue)
	c.refreshes.Wait()
	return c.isEnabled(ctx, flag, defaultValue)
}

func expireEntries(c *client) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, e := range c.cache {
		e.expires = time.Time{}
		c.cache[k] = e
	}
}

// ageEntries moves every entry's expiry and stale limit d into the past.
func ageEntries(c *client, d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, e := range c.cache {
		e.expires = e.expires.Add(-d)
		if !e.staleUntil.IsZero() {
			e.staleUntil = e.staleUntil.Add(-d)
		}
		c.cache[k] = e
	}
}

func refreshInFlight(c *client, key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, ok := c.refreshing[key]
	return ok
}

func cachedEntry(c *client, key string) cacheEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.cache[key]
}

func TestIsEnabled(t *testing.T) {
	tests := []struct {
		name         string
		status       int
		body         map[string]any
		defaultValue bool
		want         bool
	}{
		{name: "enabled flag", status: http.StatusOK, body: flagValue(testFlag, true), defaultValue: false, want: true},
		{name: "disabled flag", status: http.StatusOK, body: flagValue(testFlag, false), defaultValue: true, want: false},
		{name: "undefined flag returns a false default", status: http.StatusNotFound, body: flagNotFound(testFlag), defaultValue: false, want: false},
		{name: "undefined flag returns a true default", status: http.StatusNotFound, body: flagNotFound(testFlag), defaultValue: true, want: true},
		{name: "server error returns the default", status: http.StatusInternalServerError, body: map[string]any{"errorDetails": "boom"}, defaultValue: true, want: true},
		{name: "disabled flag in the provider returns the default", status: http.StatusOK, body: map[string]any{"key": testFlag, "value": false, "reason": "DISABLED"}, defaultValue: true, want: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, tt.status, tt.body)
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
			c := newClient()

			require.Equal(t, tt.want, c.isEnabled(ctx, testFlag, tt.defaultValue), "the first query waits for the answer")
			require.Equal(t, tt.want, c.isEnabled(ctx, testFlag, tt.defaultValue))
			require.Equal(t, int64(1), srv.requests.Load())
		})
	}
}

func TestIsEnabledUnreachableEndpointReturnsDefault(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()

	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	require.True(t, isEnabledAfterRefresh(ctx, newClient(), testFlag, true))
	require.False(t, isEnabledAfterRefresh(ctx, newClient(), testFlag, false))
}

func TestIsEnabledWithoutUsableEndpointReturnsDefault(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))

	tests := []struct {
		name string
		ctx  context.Context
	}{
		{name: "no Grafana configuration", ctx: context.Background()},
		{name: "host advertises nothing", ctx: requestContext("", "", "stacks-1", nil)},
		{name: "URL without a provider type", ctx: requestContext(srv.URL, "", "stacks-1", nil)},
		{name: "malformed cache TTL", ctx: requestContext(srv.URL, "ofrep", "stacks-1", map[string]string{config.OpenFeatureCacheTTL: "soon"})},
		{name: "static provider", ctx: requestContext(srv.URL, "static", "stacks-1", nil)},
		{name: "features-service endpoint", ctx: requestContext(srv.URL, "features-service", "stacks-1", nil)},
		{name: "provider type unknown to the plugin", ctx: requestContext(srv.URL, "a-newer-type", "stacks-1", nil)},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, defaultValue := range []bool{false, true} {
				require.Equal(t, defaultValue, isEnabledAfterRefresh(tt.ctx, newClient(), testFlag, defaultValue))
			}
		})
	}
	require.Equal(t, int64(0), srv.requests.Load(), "no evaluation may reach an endpoint the host did not advertise as usable")
}

func featureToggles(names string) map[string]string {
	return map[string]string{"GF_INSTANCE_FEATURE_TOGGLES_ENABLE": names}
}

func TestIsEnabledWithoutUsableEndpointReadsFeatureToggles(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, false))
	toggleOn := featureToggles("someCoreToggle," + testFlag)

	tests := []struct {
		name string
		ctx  context.Context
		want func(defaultValue bool) bool
	}{
		{name: "toggle on and no OpenFeature configuration", ctx: requestContext("", "", "stacks-1", toggleOn), want: func(bool) bool { return true }},
		{name: "toggle on and static provider", ctx: requestContext(srv.URL, "static", "stacks-1", toggleOn), want: func(bool) bool { return true }},
		{name: "toggle on and features-service endpoint", ctx: requestContext(srv.URL, "features-service", "stacks-1", toggleOn), want: func(bool) bool { return true }},
		{name: "toggle on and invalid OpenFeature configuration", ctx: requestContext(srv.URL, "ofrep", "stacks-1", map[string]string{
			config.OpenFeatureCacheTTL:           "soon",
			"GF_INSTANCE_FEATURE_TOGGLES_ENABLE": testFlag,
		}), want: func(bool) bool { return true }},
		{name: "only other toggles on", ctx: requestContext("", "", "stacks-1", featureToggles("someCoreToggle")), want: func(d bool) bool { return d }},
		{name: "empty toggle list", ctx: requestContext("", "", "stacks-1", featureToggles("")), want: func(d bool) bool { return d }},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, defaultValue := range []bool{false, true} {
				require.Equal(t, tt.want(defaultValue), isEnabledAfterRefresh(tt.ctx, newClient(), testFlag, defaultValue))
			}
		})
	}
	require.Equal(t, int64(0), srv.requests.Load(), "the feature toggles answer without a network call")
}

func TestIsEnabledAdvertisedOFREPWinsOverFeatureToggles(t *testing.T) {
	tests := []struct {
		name         string
		status       int
		body         map[string]any
		defaultValue bool
		want         bool
	}{
		{name: "disabled flag", status: http.StatusOK, body: flagValue(testFlag, false), defaultValue: false, want: false},
		{name: "undefined flag", status: http.StatusNotFound, body: flagNotFound(testFlag), defaultValue: false, want: false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, tt.status, tt.body)
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", featureToggles(testFlag))

			require.Equal(t, tt.want, isEnabledAfterRefresh(ctx, newClient(), testFlag, tt.defaultValue))
			require.Equal(t, int64(1), srv.requests.Load())
		})
	}
}

func TestIsEnabledKeepsEndpointSubPath(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))

	ctx := requestContext(srv.URL+"/grafana/", "ofrep", "default", nil)
	require.True(t, isEnabledAfterRefresh(ctx, newClient(), testFlag, false))
	require.Equal(t, "/grafana/ofrep/v1/evaluate/flags/"+testFlag, srv.lastPath.Load())
}

func TestIsEnabledCachesResults(t *testing.T) {
	tests := []struct {
		name   string
		status int
		body   map[string]any
	}{
		{name: "successful evaluations", status: http.StatusOK, body: flagValue(testFlag, true)},
		{name: "failed evaluations", status: http.StatusNotFound, body: flagNotFound(testFlag)},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, tt.status, tt.body)
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
			c := newClient()

			first := isEnabledAfterRefresh(ctx, c, testFlag, true)
			second := isEnabledAfterRefresh(ctx, c, testFlag, true)
			require.Equal(t, first, second)
			require.Equal(t, int64(1), srv.requests.Load())
		})
	}
}

func TestIsEnabledCachedFailureReturnsEachCallersDefault(t *testing.T) {
	tests := []struct {
		name   string
		status int
		body   map[string]any
	}{
		{name: "a deleted flag", status: http.StatusNotFound, body: flagNotFound(testFlag)},
		{name: "a general error with no earlier answer", status: http.StatusInternalServerError, body: map[string]any{"errorDetails": "boom"}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, tt.status, tt.body)
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
			c := newClient()

			require.False(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
			require.True(t, c.isEnabled(ctx, testFlag, true))
			require.Equal(t, int64(1), srv.requests.Load())
		})
	}
}

func TestIsEnabledCachesPerTenantAndEndpoint(t *testing.T) {
	first := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
	second := newOFREPServer(t, http.StatusOK, flagValue(testFlag, false))
	c := newClient()

	require.True(t, isEnabledAfterRefresh(requestContext(first.URL, "ofrep", "stacks-1", nil), c, testFlag, false))
	require.True(t, isEnabledAfterRefresh(requestContext(first.URL, "ofrep", "stacks-2", nil), c, testFlag, false))
	require.False(t, isEnabledAfterRefresh(requestContext(second.URL, "ofrep", "stacks-1", nil), c, testFlag, true))
	require.True(t, isEnabledAfterRefresh(requestContext(first.URL, "ofrep", "stacks-1", nil), c, testFlag, false))

	require.Equal(t, int64(2), first.requests.Load())
	require.Equal(t, int64(1), second.requests.Load())
}

func TestIsEnabledCacheExpiry(t *testing.T) {
	tests := []struct {
		name   string
		status int
		body   map[string]any
		want   time.Duration
	}{
		{name: "an answer is cached for the host TTL", status: http.StatusOK, body: flagValue(testFlag, true), want: time.Hour},
		{name: "a failure is cached for at most the default TTL", status: http.StatusInternalServerError, body: map[string]any{"errorDetails": "boom"}, want: defaultCacheTTL},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, tt.status, tt.body)
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", map[string]string{config.OpenFeatureCacheTTL: "3600"})
			c := newClient()

			start := time.Now()
			c.isEnabled(ctx, testFlag, false)
			c.refreshes.Wait()
			entry := cachedEntry(c, testFlag+"|"+srv.URL+"|stacks-1")
			require.WithinDuration(t, start.Add(tt.want), entry.expires, time.Second)
		})
	}
}

func TestIsEnabledFirstQueryWaitsForAnswer(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
	release := srv.hold(t)
	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	c := newClient()

	got := make(chan bool, 1)
	go func() { got <- c.isEnabled(ctx, testFlag, false) }()
	require.Eventually(t, func() bool { return srv.requests.Load() == 1 }, time.Second, time.Millisecond)
	select {
	case v := <-got:
		t.Fatalf("the query returned %v before the first answer", v)
	default:
	}

	release()
	require.True(t, <-got)
	require.Equal(t, int64(1), srv.requests.Load())
}

func TestIsEnabledConcurrentFirstQueriesShareOneRequest(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, false))
	release := srv.hold(t)
	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	c := newClient()

	var queries sync.WaitGroup
	results := make([]bool, 8)
	for i := range results {
		queries.Go(func() { results[i] = c.isEnabled(ctx, testFlag, true) })
	}
	require.Eventually(t, func() bool { return srv.requests.Load() == 1 }, time.Second, time.Millisecond)
	release()
	queries.Wait()

	for _, got := range results {
		require.False(t, got, "every query gets the first answer")
	}
	require.Equal(t, int64(1), srv.requests.Load())
}

func TestIsEnabledExpiredDefaultDoesNotWait(t *testing.T) {
	srv := newOFREPServer(t, http.StatusNotFound, flagNotFound(testFlag))
	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	key := testFlag + "|" + srv.URL + "|stacks-1"
	c := newClient()
	require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, true))

	srv.respond(http.StatusOK, flagValue(testFlag, false))
	release := srv.hold(t)
	expireEntries(c)
	require.True(t, c.isEnabled(ctx, testFlag, true))
	require.True(t, refreshInFlight(c, key), "the query returned before the refresh finished")

	release()
	c.refreshes.Wait()
	require.False(t, c.isEnabled(ctx, testFlag, true))
}

func TestIsEnabledServesExpiredAnswerDuringOneRefresh(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	c := newClient()
	require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false))

	release := srv.hold(t)
	expireEntries(c)
	for range 8 {
		require.True(t, c.isEnabled(ctx, testFlag, false))
	}
	require.True(t, refreshInFlight(c, testFlag+"|"+srv.URL+"|stacks-1"), "the queries returned before the refresh finished")
	release()
	c.refreshes.Wait()
	require.Equal(t, int64(2), srv.requests.Load())
}

func TestIsEnabledPastStaleLimitWaitsForRefresh(t *testing.T) {
	tests := []struct {
		name         string
		status       int
		body         map[string]any
		defaultValue bool
	}{
		{name: "a new answer", status: http.StatusOK, body: flagValue(testFlag, true), defaultValue: false},
		{name: "a server error", status: http.StatusInternalServerError, body: map[string]any{"errorDetails": "boom"}, defaultValue: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, false))
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
			c := newClient()
			require.False(t, isEnabledAfterRefresh(ctx, c, testFlag, true))

			srv.respond(tt.status, tt.body)
			release := srv.hold(t)
			ageEntries(c, time.Hour)

			var queries sync.WaitGroup
			results := make([]bool, 8)
			for i := range results {
				queries.Go(func() { results[i] = c.isEnabled(ctx, testFlag, tt.defaultValue) })
			}
			require.Eventually(t, func() bool { return srv.requests.Load() == 2 }, time.Second, time.Millisecond)
			release()
			queries.Wait()

			require.Equal(t, slices.Repeat([]bool{true}, 8), results)
			require.Equal(t, int64(2), srv.requests.Load())
		})
	}
}

func TestIsEnabledFailedRefreshReturnsDefault(t *testing.T) {
	tests := []struct {
		name   string
		status int
		body   map[string]any
	}{
		{name: "a deleted flag", status: http.StatusNotFound, body: flagNotFound(testFlag)},
		{name: "a type mismatch", status: http.StatusOK, body: map[string]any{"key": testFlag, "value": "on", "reason": "STATIC"}},
		{name: "an invalid context", status: http.StatusBadRequest, body: map[string]any{"key": testFlag, "errorCode": "INVALID_CONTEXT", "errorDetails": "bad"}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
			c := newClient()

			require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
			srv.respond(tt.status, tt.body)
			expireEntries(c)
			require.False(t, isEnabledAfterRefresh(ctx, c, testFlag, false), "only a general error keeps the last answer")
			require.True(t, c.isEnabled(ctx, testFlag, true))
		})
	}
}

func TestIsEnabledGeneralFailureKeepsAnswer(t *testing.T) {
	tests := []struct {
		name   string
		status int
		body   map[string]any
	}{
		{name: "a server error", status: http.StatusInternalServerError, body: map[string]any{"errorDetails": "boom"}},
		{name: "a rate limit", status: http.StatusTooManyRequests},
		{name: "an authorization error", status: http.StatusForbidden},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", map[string]string{config.OpenFeatureCacheTTL: "3600"})
			key := testFlag + "|" + srv.URL + "|stacks-1"
			c := newClient()

			require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
			answered := cachedEntry(c, key)
			srv.respond(tt.status, tt.body)
			expireEntries(c)

			start := time.Now()
			require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
			kept := cachedEntry(c, key)
			require.WithinDuration(t, start.Add(defaultCacheTTL), kept.expires, time.Second)
			require.Equal(t, answered.staleUntil, kept.staleUntil)
		})
	}
}

func TestIsEnabledGeneralFailureKeepsAnswerUntilStaleLimit(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	key := testFlag + "|" + srv.URL + "|stacks-1"
	c := newClient()

	require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
	srv.respond(http.StatusInternalServerError, map[string]any{"errorDetails": "boom"})

	ageEntries(c, maxStale)
	require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false), "inside the stale limit")

	ageEntries(c, defaultCacheTTL)
	require.False(t, isEnabledAfterRefresh(ctx, c, testFlag, false), "past the stale limit")
	require.True(t, c.isEnabled(ctx, testFlag, true))

	expireEntries(c)
	require.False(t, isEnabledAfterRefresh(ctx, c, testFlag, false), "a general error keeps no answer once the default applies")

	srv.respond(http.StatusOK, flagValue(testFlag, true))
	expireEntries(c)
	start := time.Now()
	require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
	require.WithinDuration(t, start.Add(defaultCacheTTL+maxStale), cachedEntry(c, key).staleUntil, time.Second)

	srv.respond(http.StatusInternalServerError, map[string]any{"errorDetails": "boom"})
	ageEntries(c, maxStale)
	require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false), "a new answer starts a new stale limit")
}

func TestIsEnabledKeptAnswerExpiresAtStaleLimit(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	key := testFlag + "|" + srv.URL + "|stacks-1"
	c := newClient()

	require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
	srv.respond(http.StatusInternalServerError, map[string]any{"errorDetails": "boom"})
	ageEntries(c, maxStale+defaultCacheTTL/2)
	require.True(t, isEnabledAfterRefresh(ctx, c, testFlag, false))

	kept := cachedEntry(c, key)
	require.Equal(t, kept.staleUntil, kept.expires)
}

func TestIsEnabledDisabledAnswerSurvivesGeneralFailure(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, map[string]any{"key": testFlag, "value": true, "reason": "DISABLED"})
	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	c := newClient()

	require.False(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
	srv.respond(http.StatusInternalServerError, map[string]any{"errorDetails": "boom"})
	expireEntries(c)
	require.False(t, isEnabledAfterRefresh(ctx, c, testFlag, false))
	require.True(t, c.isEnabled(ctx, testFlag, true))
	require.False(t, cachedEntry(c, testFlag+"|"+srv.URL+"|stacks-1").staleUntil.IsZero())
}

func TestCacheTTL(t *testing.T) {
	require.Equal(t, defaultCacheTTL, cacheTTL(config.OpenFeatureConfig{}))
	require.Equal(t, 30*time.Second, cacheTTL(config.OpenFeatureConfig{CacheTTL: 30 * time.Second}))
}

func TestIsEnabledCanceledQueryDoesNotCancelRefresh(t *testing.T) {
	srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
	release := srv.hold(t)
	ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
	canceled, cancel := context.WithCancelCause(ctx)
	cancel(errors.New("caller abandoned the query"))
	c := newClient()

	require.False(t, c.isEnabled(canceled, testFlag, false), "a query that ends before the first answer returns the default")

	release()
	c.refreshes.Wait()
	require.True(t, c.isEnabled(ctx, testFlag, false))
	require.Equal(t, int64(1), srv.requests.Load())
}

func TestEvaluationRequestCarriesContext(t *testing.T) {
	tests := []struct {
		name      string
		namespace string
		attrs     string
		want      map[string]any
	}{
		{
			name:      "request namespace is the targeting key and host attributes are merged",
			namespace: "stacks-42",
			attrs:     `{"stackId":"42","slug":"mystack","env":"test"}`,
			want: map[string]any{
				"targetingKey": "stacks-42",
				"namespace":    "stacks-42",
				"stackId":      "42",
				"slug":         "mystack",
				"env":          "test",
			},
		},
		{
			name:      "host namespace is the fallback targeting key",
			namespace: "",
			attrs:     `{"namespace":"stacks-7"}`,
			want: map[string]any{
				"targetingKey": "stacks-7",
				"namespace":    "stacks-7",
			},
		},
		{
			name:      "host attributes win over plugin attributes",
			namespace: "stacks-1",
			attrs:     `{"namespace":"stacks-9"}`,
			want: map[string]any{
				"targetingKey": "stacks-1",
				"namespace":    "stacks-9",
			},
		},
		{
			name:      "no namespace sends no targeting key",
			namespace: "",
			attrs:     "",
			want:      map[string]any{},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newOFREPServer(t, http.StatusOK, flagValue(testFlag, true))
			extra := map[string]string{}
			if tt.attrs != "" {
				extra[config.OpenFeatureContext] = tt.attrs
			}
			isEnabledAfterRefresh(requestContext(srv.URL, "ofrep", tt.namespace, extra), newClient(), testFlag, false)

			body, ok := srv.lastBody.Load().(map[string]any)
			require.True(t, ok, "the server must receive an OFREP request body")
			got, _ := body["context"].(map[string]any)
			if got == nil {
				got = map[string]any{}
			}
			require.Equal(t, tt.want, got)
		})
	}
}

func TestEvaluationMetrics(t *testing.T) {
	tests := []struct {
		name        string
		flag        string
		status      int
		body        func(flag string) map[string]any
		wantOutcome string
	}{
		{name: "miss then hit", flag: "test.metrics-miss", status: http.StatusOK, body: func(f string) map[string]any { return flagValue(f, true) }, wantOutcome: outcomeMiss},
		{name: "error then hit", flag: "test.metrics-error", status: http.StatusNotFound, body: flagNotFound, wantOutcome: outcomeError},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// The metrics are globals on the default registry, so each case
			// uses its own flag and asserts deltas, which keeps -count=N green.
			srv := newOFREPServer(t, tt.status, tt.body(tt.flag))
			ctx := requestContext(srv.URL, "ofrep", "stacks-1", nil)
			outcomeBefore := testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(tt.flag, tt.wantOutcome))
			hitBefore := testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(tt.flag, outcomeHit))
			samplesBefore := histogramSampleCount(t, tt.flag)
			c := newClient()

			isEnabledAfterRefresh(ctx, c, tt.flag, false)

			require.Equal(t, float64(1), testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(tt.flag, tt.wantOutcome))-outcomeBefore)
			require.Equal(t, float64(1), testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(tt.flag, outcomeHit))-hitBefore)
			require.Equal(t, uint64(1), histogramSampleCount(t, tt.flag)-samplesBefore)
		})
	}

	t.Run("no usable endpoint", func(t *testing.T) {
		const flag = "test.metrics-unconfigured"
		before := testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeUnconfigured))
		samplesBefore := histogramSampleCount(t, flag)

		newClient().isEnabled(context.Background(), flag, false)

		require.Equal(t, float64(1), testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeUnconfigured))-before)
		require.Equal(t, uint64(0), histogramSampleCount(t, flag)-samplesBefore)
	})

	t.Run("feature toggle on", func(t *testing.T) {
		const flag = "test.metrics-toggle"
		toggleBefore := testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeToggle))
		unconfiguredBefore := testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeUnconfigured))
		samplesBefore := histogramSampleCount(t, flag)

		newClient().isEnabled(requestContext("", "", "stacks-1", featureToggles(flag)), flag, false)

		require.Equal(t, float64(1), testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeToggle))-toggleBefore)
		require.Equal(t, float64(0), testutil.ToFloat64(metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeUnconfigured))-unconfiguredBefore)
		require.Equal(t, uint64(0), histogramSampleCount(t, flag)-samplesBefore)
	})
}

func histogramSampleCount(t *testing.T, flag string) uint64 {
	t.Helper()
	hist, err := metrics.FeatureFlagRequestDurationSeconds.GetMetricWithLabelValues(flag)
	require.NoError(t, err)
	var m dto.Metric
	require.NoError(t, hist.(prometheus.Metric).Write(&m))
	return m.GetHistogram().GetSampleCount()
}
