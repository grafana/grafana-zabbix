package zabbix

import (
	"context"
	"errors"
	"math/rand/v2"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/cache"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/metrics"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/settings"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbixapi"
	"github.com/bitly/go-simplejson"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"golang.org/x/sync/singleflight"
)

const (
	defaultMaxConcurrentRequests = 20
	defaultRetryBaseDelay        = 250 * time.Millisecond
	maxTransientHTTPRetries      = 2
)

// Zabbix is a wrapper for Zabbix API. It wraps Zabbix API queries and performs authentication, adds caching,
// deduplication and other performance optimizations.
type Zabbix struct {
	api          *zabbixapi.ZabbixAPI
	dsInfo       *backend.DataSourceInstanceSettings
	settings     *settings.ZabbixDatasourceSettings
	cache        *ZabbixCache
	versionCache *cache.Cache
	version      atomic.Int64
	logger       log.Logger
	// sem bounds concurrent HTTP calls to this Zabbix datasource instance across
	// both QueryData and CallResource (ZabbixAPIHandler), which share this client.
	sem          chan struct{}
	requestGroup singleflight.Group
	versionGroup singleflight.Group
	// retryBaseDelay is immutable after New; stored per instance for test isolation.
	retryBaseDelay time.Duration
}

// New returns new instance of Zabbix client.
func New(dsInfo *backend.DataSourceInstanceSettings, zabbixSettings *settings.ZabbixDatasourceSettings, zabbixAPI *zabbixapi.ZabbixAPI) (*Zabbix, error) {
	logger := log.New()
	zabbixCache := NewZabbixCache(zabbixSettings.CacheTTL, 10*time.Minute)
	// Deliberately a separate cache instance from zabbixCache: that one is
	// keyed by ZabbixAPIRequest and stores *simplejson.Json API responses.
	// The cached version is a plain string - sharing the same keyspace would
	// mean a legitimate apiinfo.version call routed through Request() (it's
	// an allowed resource-endpoint method) could read this cache entry back
	// and fail its own type assertion, silently returning an empty result.
	versionCache := cache.NewCache(zabbixSettings.CacheTTL, 10*time.Minute)

	maxConcurrent := zabbixSettings.MaxConcurrentRequests
	if maxConcurrent <= 0 {
		maxConcurrent = defaultMaxConcurrentRequests
	}

	return &Zabbix{
		api:            zabbixAPI,
		dsInfo:         dsInfo,
		settings:       zabbixSettings,
		cache:          zabbixCache,
		versionCache:   versionCache,
		logger:         logger,
		sem:            make(chan struct{}, maxConcurrent),
		retryBaseDelay: defaultRetryBaseDelay,
	}, nil
}

func (zabbix *Zabbix) GetAPI() *zabbixapi.ZabbixAPI {
	return zabbix.api
}

// Request wraps request with cache and coalesces overlapping identical read requests.
func (ds *Zabbix) Request(ctx context.Context, apiReq *ZabbixAPIRequest) (*simplejson.Json, error) {
	version, err := ds.GetVersion(ctx)
	if err != nil {
		ds.logger.Error("Error querying Zabbix version", "error", err)
		ds.version.Store(-1)
	} else {
		ds.version.Store(int64(version))
	}

	// Partition the response cache by the per-user token so responses fetched
	// under one user's Zabbix permissions are never served to another user.
	// Shared-credential requests use an empty scope (single shared partition).
	cacheScope := zabbixapi.PerUserTokenFromContext(ctx)

	cachedResult, queryExistInCache := ds.cache.GetAPIRequest(cacheScope, apiReq)
	if queryExistInCache {
		metrics.CacheHitTotal.WithLabelValues(apiReq.Method).Inc()
		resultJson, ok := cachedResult.(*simplejson.Json)
		if !ok {
			resultJson = simplejson.New()
		}
		return resultJson, nil
	}

	if !isReadMethod(apiReq.Method) {
		return ds.request(ctx, apiReq.Method, apiReq.Params)
	}

	// Key by the same scope+request hash as the response cache so singleflight
	// never shares responses across different per-user Zabbix tokens.
	sfKey := HashString(cacheScope + ":" + apiReq.String())
	ch := ds.requestGroup.DoChan(sfKey, func() (interface{}, error) {
		// Re-check cache inside singleflight in case another group just filled it.
		if IsCachedRequest(apiReq.Method) {
			if cached, ok := ds.cache.GetAPIRequest(cacheScope, apiReq); ok {
				return cached, nil
			}
		}

		// Detach from the initiating caller's cancellation so one user pressing F5
		// doesn't abort the shared fetch for everyone else waiting on it. Keep ctx
		// values (per-user token, refresher) and bound the fetch by a timeout.
		fetchCtx, cancel := ds.sharedFetchContext(ctx)
		defer cancel()

		resultJson, err := ds.request(fetchCtx, apiReq.Method, apiReq.Params)
		if err != nil {
			return nil, err
		}

		if IsCachedRequest(apiReq.Method) {
			ds.logger.Debug("Writing result to cache", "method", apiReq.Method, "version", ds.version.Load())
			ds.cache.SetAPIRequest(cacheScope, apiReq, resultJson)
		}
		return resultJson, nil
	})

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case res := <-ch:
		if res.Err != nil {
			return nil, res.Err
		}
		resultJson, ok := res.Val.(*simplejson.Json)
		if !ok {
			resultJson = simplejson.New()
		}
		return resultJson, nil
	}
}

// sharedFetchContext keeps context values (auth token, refresher) from ctx while
// ignoring caller cancellation and enforcing a bounded overall fetch deadline.
func (zabbix *Zabbix) sharedFetchContext(ctx context.Context) (context.Context, context.CancelFunc) {
	// Overall budget must match the caller's query budget (QueryTimeout, e.g. 60s),
	// not settings.Timeout (per-attempt HTTP timeout, default 30s): time spent
	// queued on the semaphore must not be stolen from the HTTP round trip.
	// Individual HTTP attempts remain bounded by http.Client.Timeout.
	detached := context.WithoutCancel(ctx)
	if deadline, ok := ctx.Deadline(); ok {
		return context.WithDeadline(detached, deadline)
	}
	timeout := zabbix.settings.QueryTimeout
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	return context.WithTimeout(detached, timeout)
}

func isReadMethod(method string) bool {
	// Zabbix JSON-RPC naming convention: *.get methods (and apiinfo.version) are read-only.
	return method == "apiinfo.version" || strings.HasSuffix(method, ".get")
}

func isRetryableStatusError(err error) bool {
	var statusErr *zabbixapi.StatusError
	if !errors.As(err, &statusErr) {
		return false
	}
	switch statusErr.StatusCode {
	case http.StatusBadGateway, http.StatusGatewayTimeout:
		return true
	default:
		return false
	}
}

func (zabbix *Zabbix) retryBackoff(attempt int) time.Duration {
	capDelay := zabbix.retryBaseDelay
	for i := 0; i < attempt; i++ {
		capDelay *= 3
	}
	// Full jitter avoids synchronizing retries of many panels after a shared 502/504.
	return time.Duration(rand.Float64() * float64(capDelay))
}

// executeRequest runs an API call bounded by the shared semaphore, retrying
// transient upstream 502/504 responses only for read-only methods. 503 is not
// retried here because nginx limit_req returns 503 by default, and retrying
// against a rate limiter amplifies rejected traffic without raising throughput.
func (zabbix *Zabbix) executeRequest(ctx context.Context, method string, params ZabbixAPIParams) (*simplejson.Json, error) {
	for attempt := 0; ; attempt++ {
		result, err := zabbix.executeOnce(ctx, method, params)
		if err == nil ||
			ctx.Err() != nil ||
			attempt >= maxTransientHTTPRetries ||
			!isReadMethod(method) ||
			!isRetryableStatusError(err) {
			return result, err
		}

		timer := time.NewTimer(zabbix.retryBackoff(attempt))
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
}

// executeOnce acquires a semaphore slot for the duration of a single HTTP round
// trip (including reading the response body inside api.Request). Slots are NOT
// held during backoff sleeps between retries.
func (zabbix *Zabbix) executeOnce(ctx context.Context, method string, params ZabbixAPIParams) (*simplejson.Json, error) {
	select {
	case zabbix.sem <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-zabbix.sem }()

	version := int(zabbix.version.Load())
	if method == "apiinfo.version" {
		return zabbix.api.RequestUnauthenticated(ctx, method, params, version)
	}
	return zabbix.api.Request(ctx, method, params, version)
}

// request checks authentication and makes a request to the Zabbix API.
func (zabbix *Zabbix) request(ctx context.Context, method string, params ZabbixAPIParams) (*simplejson.Json, error) {
	version := int(zabbix.version.Load())
	zabbix.logger.Debug("Zabbix request", "method", method, "version", version)

	// Skip auth for methods that are not required it
	if method == "apiinfo.version" {
		return zabbix.executeRequest(ctx, method, params)
	}

	result, err := zabbix.executeRequest(ctx, method, params)
	notAuthorized := isNotAuthorized(err)
	isTokenAuth := zabbix.settings.AuthType == settings.AuthTypeToken
	// When the request carries a per-user token, never silently re-login with the
	// shared/stored credentials: doing so would run the query as the stored user
	// (a privilege escalation). Instead, if the auth layer provided a refresher,
	// evict/regenerate the token through it and retry once; otherwise fail.
	perUserToken := zabbixapi.PerUserTokenFromContext(ctx)
	if perUserToken != "" && notAuthorized {
		refresher := zabbixapi.TokenRefresherFromContext(ctx)
		if refresher == nil {
			zabbix.logger.Debug("Per-user token rejected by Zabbix, not falling back to stored credentials")
			return nil, err
		}

		zabbix.logger.Info("Per-user token rejected by Zabbix, regenerating and retrying once")
		newToken, refreshErr := refresher(ctx, perUserToken)
		if refreshErr != nil {
			zabbix.logger.Error("Failed to regenerate per-user token", "error", refreshErr)
			return nil, err
		}

		// Retry with the fresh token. The refresher is cleared so a second
		// rejection fails instead of looping.
		retryCtx := zabbixapi.WithTokenRefresher(zabbixapi.WithPerUserToken(ctx, newToken), nil)
		return zabbix.executeRequest(retryCtx, method, params)
	}
	if err == backend.DownstreamError(zabbixapi.ErrNotAuthenticated) || (notAuthorized && !isTokenAuth) {
		if notAuthorized {
			zabbix.logger.Debug("Authentication token expired, performing re-login")
		}
		err = zabbix.Authenticate(ctx)
		if err != nil {
			return nil, err
		}
		return zabbix.request(ctx, method, params)
	} else if err != nil {
		return nil, err
	}

	return result, err
}

func (zabbix *Zabbix) Authenticate(ctx context.Context) error {
	jsonData, err := simplejson.NewJson(zabbix.dsInfo.JSONData)
	if err != nil {
		return err
	}

	authType := zabbix.settings.AuthType
	if authType == settings.AuthTypeToken {
		token, exists := zabbix.dsInfo.DecryptedSecureJSONData["apiToken"]
		if !exists {
			return backend.DownstreamError(errors.New("cannot find Zabbix API token"))
		}
		err = zabbix.api.AuthenticateWithToken(ctx, token)
		if err != nil {
			zabbix.logger.Error("Zabbix authentication token error", "error", err)
			return err
		}
		zabbix.logger.Debug("Using API token for authentication")
		return nil
	}

	zabbixLogin := jsonData.Get("username").MustString()
	var zabbixPassword string
	if securePassword, exists := zabbix.dsInfo.DecryptedSecureJSONData["password"]; exists {
		zabbixPassword = securePassword
	} else {
		// Fallback
		zabbixPassword = jsonData.Get("password").MustString()
	}

	err = zabbix.api.Authenticate(ctx, zabbixLogin, zabbixPassword, int(zabbix.version.Load()))
	if err != nil {
		zabbix.logger.Error("Zabbix authentication error", "error", err)
		return err
	}
	zabbix.logger.Debug("Successfully authenticated", "url", zabbix.api.GetUrl().String(), "user", zabbixLogin)

	return nil
}

func isNotAuthorized(err error) bool {
	if err == nil {
		return false
	}

	message := err.Error()
	return strings.Contains(message, "Session terminated, re-login, please.") ||
		strings.Contains(message, "Not authorised.") ||
		strings.Contains(message, "Not authorized.")
}

// requestUncached performs an API request without reading from or writing to the response cache.
//
// Requests whose response carries live metric values must use it: item.get is cached for the data
// source cache TTL (1h by default) because it normally returns item metadata only, so an item.get
// asking for lastvalue/lastclock would otherwise keep serving the same values for that long.
func (ds *Zabbix) requestUncached(ctx context.Context, apiReq *ZabbixAPIRequest) (*simplejson.Json, error) {
	version, err := ds.GetVersion(ctx)
	if err != nil {
		ds.logger.Error("Error querying Zabbix version", "error", err)
		ds.version.Store(-1)
	} else {
		ds.version.Store(int64(version))
	}

	return ds.request(ctx, apiReq.Method, apiReq.Params)
}

// GetItemsWithLastValue fetches items of the given type ("num" or "text") with their lastvalue populated,
// on the hosts matching the group/host filters and the optional host tag filters.
func (z *Zabbix) GetItemsWithLastValue(ctx context.Context, groupFilter, hostFilter, appFilter, itemTagFilter, itemFilter, itemType string, hostTagFilters []HostTagFilter, evalType string) ([]*Item, error) {
	var allItems []*Item
	hosts, err := z.GetHosts(ctx, groupFilter, hostFilter, hostTagFilters, evalType)
	if err != nil {
		return nil, err
	}
	if len(hosts) == 0 {
		return allItems, nil
	}

	hostids := make([]string, 0)
	for _, host := range hosts {
		hostids = append(hostids, host.ID)
	}

	if isRegex(itemTagFilter) {
		tags, err := z.GetItemTags(ctx, groupFilter, hostFilter, itemTagFilter, hostTagFilters, evalType)
		if err != nil {
			return nil, err
		}
		var tagStrs []string
		for _, t := range tags {
			tagStrs = append(tagStrs, itemTagToString(t))
		}
		itemTagFilter = strings.Join(tagStrs, ",")
	}

	// Request with lastvalue
	allItems, err = z.GetAllItems(ctx, hostids, nil, itemType, false, itemTagFilter, true)
	if err != nil {
		return nil, err
	}

	return filterItemsByQuery(ctx, allItems, itemFilter)
}
