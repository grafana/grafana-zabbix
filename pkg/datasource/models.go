package datasource

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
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

	Group   QueryFilter `json:"group"`
	Host    QueryFilter `json:"host"`
	ItemTag QueryFilter `json:"itemTag"`
	Item    QueryFilter `json:"item"`

	// Item ID mode
	ItemIDs string `json:"itemids,omitempty"`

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

	migrateApplicationFilter(query.JSON, &model)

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

var regexFilterPattern = regexp.MustCompile(`^/(.*)/([a-z]*)$`)

// templateVariablePattern matches Grafana template variables: $name, ${name...} and [[name]].
var templateVariablePattern = regexp.MustCompile(`\$\w+|\$\{\w+|\[\[.+?\]\]`)

// matchAllPatterns are regex bodies that match every application name, once any ^ and $
// anchors are removed.
var matchAllPatterns = map[string]bool{"": true, ".*": true, ".+": true}

// applicationFilterToItemTagFilter converts an application filter to the equivalent item
// tag filter. Zabbix turns each application into an "Application: <name>" item tag when
// upgrading to 5.4. A regex filter becomes a regex over the whole tag string; a leading
// "^" keeps anchoring the application name. Mirrors the frontend query migration.
//
// It returns an empty string, meaning no filter, when carrying the filter over would hide
// items that are returned today: a match-all regex such as /.*/ would keep only items that
// still carry an Application tag, and a filter with a template variable would depend on a
// variable that can no longer be populated with application names.
func applicationFilterToItemTagFilter(appFilter string) string {
	if templateVariablePattern.MatchString(appFilter) {
		return ""
	}
	matches := regexFilterPattern.FindStringSubmatch(appFilter)
	if matches == nil {
		return "Application: " + appFilter
	}
	pattern, flags := matches[1], matches[2]
	if matchAllPatterns[strings.TrimSuffix(strings.TrimPrefix(pattern, "^"), "$")] {
		return ""
	}
	name := ".*(?:" + pattern + ")"
	if strings.HasPrefix(pattern, "^") {
		name = "(?:" + pattern[1:] + ")"
	}
	return "/^Application: " + name + "/" + flags
}

// migrateApplicationFilter carries a saved application filter over to the item tag filter
// when the query has none. Queries evaluated without going through the query editor (alert
// rules, for example) still hold the application filter they were saved with.
func migrateApplicationFilter(queryJSON []byte, model *QueryModel) {
	if model.ItemTag.Filter != "" {
		return
	}
	var legacy struct {
		Application QueryFilter `json:"application"`
	}
	if err := json.Unmarshal(queryJSON, &legacy); err != nil || legacy.Application.Filter == "" {
		return
	}
	model.ItemTag.Filter = applicationFilterToItemTagFilter(legacy.Application.Filter)
}
