package datasource

import (
	"context"
	"testing"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/settings"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/timeseries"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/stretchr/testify/require"
)

var basicDatasourceInfo = &backend.DataSourceInstanceSettings{
	ID:       1,
	Name:     "TestDatasource",
	URL:      "http://zabbix.org/zabbix",
	JSONData: []byte(`{"username":"username", "password":"password", "cacheTTL":"10m", "authType":"token"}`),
}

func MockZabbixDataSource(body string, statusCode int) *ZabbixDatasourceInstance {
	zabbixSettings, _ := settings.ReadZabbixSettings(basicDatasourceInfo)
	zabbixClient, _ := zabbix.MockZabbixClient(basicDatasourceInfo, body, statusCode)

	return &ZabbixDatasourceInstance{
		dsInfo:   basicDatasourceInfo,
		zabbix:   zabbixClient,
		Settings: zabbixSettings,
		logger:   log.New(),
	}
}

func MockZabbixDataSourceResponse(dsInstance *ZabbixDatasourceInstance, body string, statusCode int) *ZabbixDatasourceInstance {
	zabbixClient, _ := zabbix.MockZabbixClientResponse(dsInstance.zabbix, body, statusCode)
	dsInstance.zabbix = zabbixClient

	return dsInstance
}

func TestQueryNumericDataForItems_DownsamplingFunction(t *testing.T) {
	const trends = `{"result":[
		{"itemid":"1","clock":"1699999200","num":"60","value_min":"1","value_avg":"5","value_max":"10"},
		{"itemid":"1","clock":"1700002800","num":"60","value_min":"3","value_avg":"7","value_max":"100"},
		{"itemid":"1","clock":"1700006400","num":"30","value_min":"5","value_avg":"9","value_max":"20"},
		{"itemid":"1","clock":"1700010000","num":"60","value_min":"2","value_avg":"11","value_max":"30"}
	]}`
	const history = `{"result":[
		{"itemid":"1","clock":"1699999200","value":"10"},
		{"itemid":"1","clock":"1700002800","value":"100"},
		{"itemid":"1","clock":"1700006400","value":"20"},
		{"itemid":"1","clock":"1700010000","value":"30"}
	]}`
	fn := func(name, param string) QueryFunction {
		return QueryFunction{Def: QueryFunctionDef{Name: name}, Params: []interface{}{param}}
	}

	tests := []struct {
		name      string
		useTrends string
		functions []QueryFunction
		expected  []float64
	}{
		{"trends default to avg", "true", nil, []float64{6, 10}},
		{"trendValue(avg)", "true", []QueryFunction{fn("trendValue", "avg")}, []float64{6, 10}},
		{"trendValue(min)", "true", []QueryFunction{fn("trendValue", "min")}, []float64{1, 2}},
		{"trendValue(max)", "true", []QueryFunction{fn("trendValue", "max")}, []float64{100, 30}},
		{"trendValue(sum)", "true", []QueryFunction{fn("trendValue", "sum")}, []float64{720, 930}},
		{"trendValue(count) adds up the hourly counts", "true", []QueryFunction{fn("trendValue", "count")}, []float64{120, 90}},
		{"consolidateBy wins over trendValue", "true", []QueryFunction{fn("trendValue", "max"), fn("consolidateBy", "min")}, []float64{1, 2}},
		{"consolidateBy(count) adds up the hourly counts", "true", []QueryFunction{fn("consolidateBy", "count")}, []float64{120, 90}},
		{"consolidateBy(count) counts history values", "false", []QueryFunction{fn("consolidateBy", "count")}, []float64{2, 2}},
		{"trendValue doesn't affect history", "false", []QueryFunction{fn("trendValue", "max")}, []float64{55, 25}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ds := MockZabbixDataSource("", 200)
			ds.zabbix = zabbix.NewZabbixClientWithResponses(t, map[string]string{
				"apiinfo.version": `{"result":"7.0.0"}`,
				"trend.get":       trends,
				"history.get":     history,
			})
			query := &QueryModel{
				Functions:     tt.functions,
				Options:       QueryOptions{UseTrends: tt.useTrends},
				MaxDataPoints: 2,
				Interval:      2 * time.Hour,
				TimeRange:     backend.TimeRange{From: time.Unix(1699999200, 0), To: time.Unix(1700013600, 0)},
			}

			frames, err := ds.queryNumericDataForItems(context.Background(), query, []*zabbix.Item{{ID: "1", Name: "item"}})
			require.NoError(t, err)
			require.Len(t, frames, 1)

			values := []float64{}
			for i := 0; i < frames[0].Fields[1].Len(); i++ {
				value, ok := frames[0].Fields[1].ConcreteAt(i)
				require.True(t, ok)
				values = append(values, value.(float64))
			}
			require.Equal(t, tt.expected, values)
		})
	}
}

// The database already counted the values of each point, in trends and in history.
func TestApplyDataProcessing_DirectDBCountIsAddedUp(t *testing.T) {
	for _, useTrends := range []string{"true", "false"} {
		t.Run("trends "+useTrends, func(t *testing.T) {
			ds := MockZabbixDataSource("", 200)
			query := &QueryModel{
				Functions:     []QueryFunction{{Def: QueryFunctionDef{Name: "consolidateBy"}, Params: []interface{}{"count"}}},
				Options:       QueryOptions{UseTrends: useTrends},
				MaxDataPoints: 2,
				Interval:      2 * time.Hour,
				TimeRange:     backend.TimeRange{From: time.Unix(1699999200, 0), To: time.Unix(1700013600, 0)},
			}
			series := timeseries.NewTimeSeriesData()
			series.Meta.Item = &zabbix.Item{ID: "1", Name: "item"}
			for i, count := range []float64{60, 60, 30, 60} {
				series.Add(timeseries.TimePoint{Time: time.Unix(1699999200+int64(i)*3600, 0), Value: &count})
			}

			frames, err := ds.applyDataProcessing(context.Background(), query, []*timeseries.TimeSeriesData{series}, true)
			require.NoError(t, err)
			require.Equal(t, 2, frames[0].Fields[1].Len())
			for i, expected := range []float64{120, 90} {
				value, _ := frames[0].Fields[1].ConcreteAt(i)
				require.Equal(t, expected, value)
			}
		})
	}
}
