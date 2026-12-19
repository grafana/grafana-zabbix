// Package featureflags evaluates boolean feature flags over OFREP against the endpoint that the plugin's host
// advertises in each request's Grafana configuration, and returns the caller's default when no answer is cached.
// Without a usable endpoint, a flag is on when Grafana's [feature_toggles] enables a toggle of the same name.
package featureflags

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/metrics"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/open-feature/go-sdk-contrib/providers/ofrep"
	"github.com/open-feature/go-sdk/openfeature"
)

const (
	requestTimeout  = 5 * time.Second
	defaultCacheTTL = time.Minute
	maxStale        = 10 * time.Minute
)

// A query counts hit when it finds an entry. With no usable endpoint, it counts toggle when a feature toggle turns
// the flag on, or unconfigured. Each refresh counts miss or error.
const (
	outcomeHit          = "hit"
	outcomeMiss         = "miss"
	outcomeError        = "error"
	outcomeToggle       = "toggle"
	outcomeUnconfigured = "unconfigured"
)

type client struct {
	mu         sync.Mutex
	providers  map[string]openfeature.FeatureProvider
	cache      map[string]cacheEntry
	refreshing map[string]chan struct{}
	refreshes  sync.WaitGroup
}

type cacheEntry struct {
	value      bool
	useDefault bool
	expires    time.Time
	// staleUntil is zero for an entry that holds no answer.
	staleUntil time.Time
}

func newClient() *client {
	return &client{
		providers:  map[string]openfeature.FeatureProvider{},
		cache:      map[string]cacheEntry{},
		refreshing: map[string]chan struct{}{},
	}
}

var defaultClient = newClient()

// IsEnabled returns the cached answer for flag and the tenant of ctx, or defaultValue for a disabled flag or when
// there is no answer. A query waits only when nothing is cached for the key or the cached answer is past its stale
// limit, and only until ctx ends.
func IsEnabled(ctx context.Context, flag string, defaultValue bool) bool {
	return defaultClient.isEnabled(ctx, flag, defaultValue)
}

func (c *client) isEnabled(ctx context.Context, flag string, defaultValue bool) bool {
	logger := log.DefaultLogger.FromContext(ctx)

	cfg := config.GrafanaConfigFromContext(ctx)
	of, err := cfg.OpenFeature()
	if err != nil && !errors.Is(err, config.ErrOpenFeatureNotConfigured) {
		logger.Debug("Invalid OpenFeature configuration from the host", "error", err)
	}
	// Grafana answers 500 and logs an error for each static flag that [feature_toggles] does not set, and plugins have
	// no credentials for features-service.
	if err != nil || of.ProviderType != "ofrep" {
		return fromFeatureToggles(cfg, flag, defaultValue)
	}

	evalCtx := evaluationContext(ctx, of.ContextAttrs)
	targetingKey, _ := evalCtx[openfeature.TargetingKey].(string)
	key := flag + "|" + of.URL + "|" + targetingKey

	entry, hit := c.cached(ctx, logger, key, flag, of, evalCtx)
	if hit {
		metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeHit).Inc()
	}
	if entry.useDefault {
		return defaultValue
	}
	return entry.value
}

// fromFeatureToggles reads the toggles that Grafana enables for the request. The list holds only enabled names, so a
// toggle can turn a flag on but not off.
func fromFeatureToggles(cfg *config.GrafanaCfg, flag string, defaultValue bool) bool {
	if cfg.FeatureToggles().IsEnabled(flag) {
		metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeToggle).Inc()
		return true
	}
	metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcomeUnconfigured).Inc()
	return defaultValue
}

// cached returns the entry for key and whether it was already cached, starting one refresh when the entry is missing
// or expired. With no entry, or an answer past its stale limit, it waits for that refresh until ctx is done.
func (c *client) cached(ctx context.Context, logger log.Logger, key, flag string, of config.OpenFeatureConfig, evalCtx openfeature.FlattenedContext) (cacheEntry, bool) {
	c.mu.Lock()
	now := time.Now()
	entry, ok := c.cache[key]
	done, refreshing := c.refreshing[key]
	if (!ok || !now.Before(entry.expires)) && !refreshing {
		done = make(chan struct{})
		c.refreshing[key] = done
		// The refresh outlives the query that starts it, and its answer serves every query in the TTL window.
		refreshCtx := context.WithoutCancel(ctx)
		c.refreshes.Go(func() { c.refresh(refreshCtx, logger, key, flag, of, evalCtx) })
	}
	c.mu.Unlock()
	if ok && (entry.staleUntil.IsZero() || now.Before(entry.staleUntil)) {
		return entry, true
	}

	select {
	case <-done:
	case <-ctx.Done():
		return cacheEntry{useDefault: true}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.cache[key], false
}

// refresh caches the OFREP answer for key for the TTL. A general error keeps the previous answer until maxStale after
// it expired, other errors cache the caller's default, and both retry after at most defaultCacheTTL.
func (c *client) refresh(ctx context.Context, logger log.Logger, key, flag string, of config.OpenFeatureConfig, evalCtx openfeature.FlattenedContext) {
	start := time.Now()
	detail := c.provider(of.URL).BooleanEvaluation(ctx, flag, false, evalCtx)
	metrics.FeatureFlagRequestDurationSeconds.WithLabelValues(flag).Observe(time.Since(start).Seconds())

	failed := detail.Reason == openfeature.ErrorReason
	outcome := outcomeMiss
	if failed {
		outcome = outcomeError
		logger.Warn("Feature flag evaluation failed", "flag", flag, "error", detail.ResolutionError.Error())
	}
	metrics.FeatureFlagEvaluationsTotal.WithLabelValues(flag, outcome).Inc()

	ttl := cacheTTL(of)
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	previous := c.cache[key]
	var entry cacheEntry
	switch {
	case !failed:
		entry = cacheEntry{value: detail.Value, useDefault: detail.Reason == openfeature.DisabledReason, expires: now.Add(ttl)}
		entry.staleUntil = entry.expires.Add(maxStale)
	case detail.ResolutionDetail().ErrorCode == openfeature.GeneralCode && now.Before(previous.staleUntil):
		entry = previous
		entry.expires = now.Add(min(ttl, defaultCacheTTL))
		if previous.staleUntil.Before(entry.expires) {
			entry.expires = previous.staleUntil
		}
	default:
		entry = cacheEntry{useDefault: true, expires: now.Add(min(ttl, defaultCacheTTL))}
	}
	c.cache[key] = entry
	close(c.refreshing[key])
	delete(c.refreshing, key)
}

func (c *client) provider(endpoint string) openfeature.FeatureProvider {
	c.mu.Lock()
	defer c.mu.Unlock()
	p, ok := c.providers[endpoint]
	if !ok {
		p = ofrep.NewProvider(endpoint, ofrep.WithTimeout(requestTimeout))
		c.providers[endpoint] = p
	}
	return p
}

// evaluationContext targets the request's namespace and adds the host's attributes, which win on a name clash.
func evaluationContext(ctx context.Context, hostAttrs map[string]string) openfeature.FlattenedContext {
	namespace := backend.PluginConfigFromContext(ctx).Namespace
	if namespace == "" {
		namespace = hostAttrs["namespace"]
	}

	evalCtx := make(openfeature.FlattenedContext, len(hostAttrs)+2)
	if namespace != "" {
		evalCtx[openfeature.TargetingKey] = namespace
		evalCtx["namespace"] = namespace
	}
	for k, v := range hostAttrs {
		evalCtx[k] = v
	}
	return evalCtx
}

func cacheTTL(of config.OpenFeatureConfig) time.Duration {
	if of.CacheTTL > 0 {
		return of.CacheTTL
	}
	return defaultCacheTTL
}
