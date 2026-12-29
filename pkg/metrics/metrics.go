// This package contains internal plugin metrics exposed
// by Grafana at /api/plugins/alexanderzobnin-zabbix-datasource/metrics
// in Prometheus format

package metrics

import "github.com/prometheus/client_golang/prometheus"

var (
	// DataSourceQueryTotal is metric counter for getting total number of data source queries
	DataSourceQueryTotal *prometheus.CounterVec

	// ZabbixAPIQueryTotal is metric counter for getting total number of zabbix API queries
	ZabbixAPIQueryTotal *prometheus.CounterVec

	// CacheHitTotal is metric counter for getting total number of cache hits for requests
	CacheHitTotal *prometheus.CounterVec

	// FeatureFlagEvaluationsTotal counts feature flag evaluations by flag and outcome.
	FeatureFlagEvaluationsTotal *prometheus.CounterVec

	// FeatureFlagRequestDurationSeconds observes the duration of OFREP feature flag requests by flag.
	FeatureFlagRequestDurationSeconds *prometheus.HistogramVec
)

func init() {
	DataSourceQueryTotal = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name:      "datasource_query_total",
			Help:      "Total number of data source queries.",
			Namespace: "zabbix_datasource",
		},
		[]string{"query_type"},
	)

	ZabbixAPIQueryTotal = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name:      "zabbix_api_query_total",
			Help:      "Total number of Zabbix API queries.",
			Namespace: "zabbix_datasource",
		},
		[]string{"method"},
	)

	CacheHitTotal = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name:      "cache_hit_total",
			Help:      "Total number of cache hits.",
			Namespace: "zabbix_datasource",
		},
		[]string{"method"},
	)

	FeatureFlagEvaluationsTotal = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name:      "feature_flag_evaluations_total",
			Help:      "Total number of feature flag evaluations by flag and outcome (hit, miss, error, toggle, unconfigured).",
			Namespace: "zabbix_datasource",
		},
		[]string{"flag", "outcome"},
	)

	FeatureFlagRequestDurationSeconds = prometheus.NewHistogramVec(
		prometheus.HistogramOpts{
			Name:      "feature_flag_request_duration_seconds",
			Help:      "Duration of OFREP feature flag requests in seconds.",
			Namespace: "zabbix_datasource",
			Buckets:   []float64{.0005, .001, .0025, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5},
		},
		[]string{"flag"},
	)

	prometheus.MustRegister(
		DataSourceQueryTotal,
		ZabbixAPIQueryTotal,
		CacheHitTotal,
		FeatureFlagEvaluationsTotal,
		FeatureFlagRequestDurationSeconds,
	)
}
