package datasource

import (
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/timeseries"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"

	"github.com/bitly/go-simplejson"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

const (
	MODE_METRICS           = "0"
	MODE_ITSERVICE         = "1"
	MODE_TEXT              = "2"
	MODE_ITEMID            = "3"
	MODE_TRIGGERS          = "4"
	MODE_PROBLEMS          = "5"
	MODE_MULTIMETRIC_TABLE = "7"
)

type DBConnectionPostProcessingRequest struct {
	Query     QueryModel                     `json:"query"`
	TimeRange TimeRangePostProcessingRequest `json:"timeRange"`
	Series    []*timeseries.TimeSeriesData   `json:"series"`

	// APM metrics read from the telemetry database (Metrics query with metricsSource "apm")
	APMPoints []zabbix.APMMetricPoint `json:"apmPoints,omitempty"`
	// True when the database held more points than the query's point limit
	APMTruncated bool `json:"apmTruncated,omitempty"`
	// Query interval and max data points: the query model does not carry them
	IntervalMs    int64 `json:"intervalMs,omitempty"`
	MaxDataPoints int64 `json:"maxDataPoints,omitempty"`
}

type TimeRangePostProcessingRequest struct {
	From int64
	To   int64
}

type ZabbixAPIResourceRequest struct {
	Method string                 `json:"method"`
	Params map[string]interface{} `json:"params,omitempty"`
}

type ZabbixAPIResourceResponse struct {
	Result interface{} `json:"result,omitempty"`
}

// QueryModel model
type QueryModel struct {
	// Deprecated `mode` field, use QueryType instead
	Mode      int64  `json:"mode"`
	QueryType string `json:"-"`

	Group       QueryFilter `json:"group"`
	Host        QueryFilter `json:"host"`
	Application QueryFilter `json:"application"`
	ItemTag     QueryFilter `json:"itemTag"`
	Item        QueryFilter `json:"item"`

	// Item ID mode
	ItemIDs string `json:"itemids,omitempty"`

	// Metrics mode data source: "item" (default) or "apm" (OpenTelemetry metrics, Zabbix 8.0+)
	MetricsSource string              `json:"metricsSource,omitempty"`
	APMMetric     APMMetricQueryModel `json:"apmMetric"`

	Functions []QueryFunction        `json:"functions,omitempty"`
	Options   QueryOptions           `json:"options"`
	HostTags  []zabbix.HostTagFilter `json:"hostTags,omitempty"`
	EvalType  zabbix.StringInt       `json:"evaltype,omitempty"`

	// Direct from the gRPC interfaces
	RefID         string            `json:"-"`
	TimeRange     backend.TimeRange `json:"-"`
	MaxDataPoints int64             `json:"-"`
	Interval      time.Duration     `json:"-"`

	// Multi-metric table mode
	TableConfig *MultiMetricTableConfig `json:"tableConfig,omitempty"`
}

// QueryOptions model
type QueryFilter struct {
	Filter string `json:"filter"`
}

// QueryOptions model
type QueryOptions struct {
	ShowDisabledItems     bool   `json:"showDisabledItems"`
	DisableDataAlignment  bool   `json:"disableDataAlignment"`
	UseZabbixValueMapping bool   `json:"useZabbixValueMapping"`
	UseTrends             string `json:"useTrends"`
}

// QueryOptions model
type QueryFunction struct {
	Def    QueryFunctionDef     `json:"def"`
	Params []QueryFunctionParam `json:"params"`
	Text   string               `json:"text"`
}

// QueryOptions model
type QueryFunctionDef struct {
	Name          string                  `json:"name"`
	Category      string                  `json:"category"`
	Params        []QueryFunctionParamDef `json:"params"`
	DefaultParams []QueryFunctionParam    `json:"defaultParams"`
}

type QueryFunctionParamDef struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type QueryFunctionParam = interface{}

type ScopedVar struct {
	Text  string `json:"text"`
	Value string `json:"value"`
}

type MultiMetricTableConfig struct {
	EntityPattern EntityPatternConfig  `json:"entityPattern"`
	Metrics       []MetricColumnConfig `json:"metrics"`
	// RowSource selects what a table row represents: "entityPattern" (default when empty) discovers
	// rows from items matching the entity pattern (LLD-style entities), while "host" produces one row
	// per host, for non-LLD, host-level items (e.g. CPU/Memory utilization per VM) where the host is
	// the only identifier shared between the metric columns.
	RowSource       string `json:"rowSource"`
	ShowGroupColumn bool   `json:"showGroupColumn"`
	ShowHostColumn  bool   `json:"showHostColumn"`
}

// RowsFromHost returns true when table rows represent hosts rather than pattern-discovered entities.
func (c MultiMetricTableConfig) RowsFromHost() bool {
	return c.RowSource == "host"
}

type EntityPatternConfig struct {
	SearchType       string                  `json:"searchType"`
	Pattern          string                  `json:"pattern"`
	ExtractPattern   string                  `json:"extractPattern"`
	ExtractedColumns []ExtractedColumnConfig `json:"extractedColumns"`
	// TagColumns build metadata columns from item tags. Like extracted columns they identify the
	// row: items are grouped by host plus every metadata value, so the tag should exist on all
	// items matched by the entity pattern.
	TagColumns []TagColumnConfig `json:"tagColumns"`
}

type TagColumnConfig struct {
	Name string `json:"name"`
	Tag  string `json:"tag"`
}

// ColumnName is the column header, falling back to the tag name when no name is set.
func (c TagColumnConfig) ColumnName() string {
	if c.Name == "" {
		return c.Tag
	}
	return c.Name
}

type ExtractedColumnConfig struct {
	Name       string `json:"name"`
	GroupIndex int    `json:"groupIndex"`
}

type MetricColumnConfig struct {
	ColumnName string `json:"columnName"`
	SearchType string `json:"searchType"`
	Pattern    string `json:"pattern"`
	// ValueType is the item value type this column matches: "num" (unsigned/float, default when
	// empty) or "text" (character/log/text). Text columns always use the "last" aggregation and
	// never emit sparkline frames.
	ValueType   string `json:"valueType"`
	Aggregation string `json:"aggregation"` // "last", "avg", "min", "max", "sum", "median" or "p95"
	// ShowSparkline, when true, makes the backend fetch full history for this column's
	// items over the query time range and return it as an additional time-series frame.
	ShowSparkline bool `json:"showSparkline"`
}

// IsText returns true when the column matches text/character/log items.
func (m MetricColumnConfig) IsText() bool {
	return m.ValueType == "text"
}

// ReadQuery will read and validate Settings from the DataSourceConfg
func ReadQuery(query backend.DataQuery) (QueryModel, error) {
	model := QueryModel{
		RefID:         query.RefID,
		QueryType:     query.QueryType,
		TimeRange:     query.TimeRange,
		MaxDataPoints: query.MaxDataPoints,
		Interval:      query.Interval,
	}
	if err := json.Unmarshal(query.JSON, &model); err != nil {
		return model, backend.DownstreamError(fmt.Errorf("could not read query: %w", err))
	}

	if model.QueryType == "" {
		queryJSON, err := simplejson.NewJson(query.JSON)
		if err != nil {
			return model, backend.DownstreamError(fmt.Errorf("could not read query JSON: %w", err))
		}

		queryType, err := queryJSON.Get("queryType").Int64()
		if err != nil {
			log.DefaultLogger.Warn("could not read query type", "error", err)
			log.DefaultLogger.Debug("setting query type to default value")
			model.QueryType = "0"
		} else {
			model.QueryType = strconv.FormatInt(queryType, 10)
		}
	}

	return model, nil
}
