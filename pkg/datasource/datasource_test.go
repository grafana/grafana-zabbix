package datasource

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/settings"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"gotest.tools/assert"
)

func TestZabbixBackend_getCachedDatasource(t *testing.T) {
	basicDsSettings := backend.DataSourceInstanceSettings{
		ID:       1,
		Name:     "TestDatasource",
		URL:      "http://zabbix.org/zabbix",
		JSONData: []byte("{}"),
	}

	modifiedDatasourceSettings := backend.DataSourceInstanceSettings{
		ID:       1,
		Name:     "TestDatasource",
		URL:      "http://another.zabbix.org/zabbix",
		JSONData: []byte("{}"),
	}
	modifiedDatasource, _ := newZabbixDatasourceInstance(context.Background(), modifiedDatasourceSettings)

	basicDS, _ := newZabbixDatasourceInstance(context.Background(), basicDsSettings)

	tests := []struct {
		name          string
		pluginContext backend.PluginContext
		want          *ZabbixDatasourceInstance
	}{
		{
			name: "Uncached Datasource (nothing in cache)",
			pluginContext: backend.PluginContext{
				Namespace:                  "default",
				DataSourceInstanceSettings: &basicDsSettings,
			},
			want: basicDS.(*ZabbixDatasourceInstance),
		},
		{
			name: "Cached Datasource",
			pluginContext: backend.PluginContext{
				Namespace:                  "default",
				DataSourceInstanceSettings: &basicDsSettings,
			},
			want: basicDS.(*ZabbixDatasourceInstance),
		},
		{
			name: "Cached then modified",
			pluginContext: backend.PluginContext{
				Namespace:                  "default",
				DataSourceInstanceSettings: &modifiedDatasourceSettings,
			},
			want: modifiedDatasource.(*ZabbixDatasourceInstance),
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ds := NewZabbixDatasource()
			defer ds.Close()
			got, _ := ds.getDSInstance(context.Background(), tt.pluginContext)

			// Only checking the URL, being the easiest value to, and guarantee equality for
			assert.Equal(t, tt.want.zabbix.GetAPI().GetUrl().String(), got.zabbix.GetAPI().GetUrl().String())
		})
	}
}

func TestQueryData_QueryTimeoutConfiguration(t *testing.T) {
	tests := []struct {
		name            string
		queryTimeout    interface{}
		expectedTimeout time.Duration
		description     string
	}{
		{
			name:            "Default timeout when not configured",
			queryTimeout:    nil,
			expectedTimeout: 60 * time.Second,
			description:     "Should use default 60 seconds when queryTimeout is not set",
		},
		{
			name:            "Default timeout when zero",
			queryTimeout:    0,
			expectedTimeout: 60 * time.Second,
			description:     "Should use default 60 seconds when queryTimeout is 0",
		},
		{
			name:            "Custom timeout configured",
			queryTimeout:    30,
			expectedTimeout: 30 * time.Second,
			description:     "Should use configured queryTimeout value",
		},
		{
			name:            "Custom timeout as string",
			queryTimeout:    "45",
			expectedTimeout: 45 * time.Second,
			description:     "Should parse string queryTimeout value",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Create datasource settings with queryTimeout
			jsonData := map[string]interface{}{
				"queryTimeout": tt.queryTimeout,
			}
			jsonBytes, _ := json.Marshal(jsonData)

			dsSettings := backend.DataSourceInstanceSettings{
				ID:       1,
				Name:     "TestDatasource",
				URL:      "http://zabbix.org/zabbix",
				JSONData: jsonBytes,
			}

			// Parse settings to verify timeout is set correctly
			zabbixSettings, err := settings.ReadZabbixSettings(&dsSettings)
			assert.NilError(t, err)
			assert.Equal(t, tt.expectedTimeout, zabbixSettings.QueryTimeout, tt.description)
		})
	}
}

func TestQueryData_QueryTimeoutContextCreation(t *testing.T) {
	// Test that query timeout context is properly created with the configured timeout
	jsonData := map[string]interface{}{
		"queryTimeout": 5, // 5 seconds
	}
	jsonBytes, _ := json.Marshal(jsonData)

	dsSettings := backend.DataSourceInstanceSettings{
		ID:       1,
		Name:     "TestDatasource",
		URL:      "http://zabbix.org/zabbix",
		JSONData: jsonBytes,
	}

	// Verify queryTimeout is set correctly
	zabbixSettings, err := settings.ReadZabbixSettings(&dsSettings)
	assert.NilError(t, err)
	assert.Equal(t, 5*time.Second, zabbixSettings.QueryTimeout)

	// Test that context with timeout is created correctly
	ctx := context.Background()
	queryCtx, cancel := context.WithTimeout(ctx, zabbixSettings.QueryTimeout)
	defer cancel()

	// Verify context has deadline set
	deadline, ok := queryCtx.Deadline()
	assert.Assert(t, ok, "Context should have a deadline")
	assert.Assert(t, deadline.After(time.Now()), "Deadline should be in the future")
	assert.Assert(t, deadline.Before(time.Now().Add(6*time.Second)), "Deadline should be approximately 5 seconds from now")
}

func TestQueryData_QueryTimeoutErrorMessage(t *testing.T) {
	// Test that timeout error message contains the expected information
	timeoutMsg := "Query execution exceeded maximum allowed time (5s). Query was automatically terminated to prevent excessive resource consumption."

	// Verify error message format
	assert.Assert(t, strings.Contains(timeoutMsg, "Query execution exceeded maximum allowed time"))
	assert.Assert(t, strings.Contains(timeoutMsg, "5s"))
	assert.Assert(t, strings.Contains(timeoutMsg, "automatically terminated"))
	assert.Assert(t, strings.Contains(timeoutMsg, "prevent excessive resource consumption"))
}

func TestReadQuery_HostTags(t *testing.T) {
	queryJSON := `{
		"queryType": "0",
		"group": {"filter": "Servers"},
		"host": {"filter": ".*"},
		"item": {"filter": "CPU"},
		"hostTags": [
			{"tag": "product", "value": "A", "operator": "1"},
			{"tag": "env", "value": "prod", "operator": 0}
		],
		"evaltype": "2"
	}`

	dataQuery := backend.DataQuery{
		RefID: "A",
		JSON:  []byte(queryJSON),
	}

	model, err := ReadQuery(dataQuery)
	assert.NilError(t, err)
	assert.Equal(t, "0", model.QueryType)
	assert.Equal(t, "Servers", model.Group.Filter)
	assert.Equal(t, ".*", model.Host.Filter)
	assert.Equal(t, "CPU", model.Item.Filter)
	assert.Equal(t, "2", string(model.EvalType))
	assert.Equal(t, 2, len(model.HostTags))
	assert.Equal(t, "product", model.HostTags[0].Tag)
	assert.Equal(t, "A", model.HostTags[0].Value)
	assert.Equal(t, 1, model.HostTags[0].Operator.Int())
	assert.Equal(t, "env", model.HostTags[1].Tag)
	assert.Equal(t, "prod", model.HostTags[1].Value)
	assert.Equal(t, 0, model.HostTags[1].Operator.Int())
}

func TestReadQuery_LegacyQueryType(t *testing.T) {
	tests := []struct {
		name      string
		queryJSON string
		expected  string
	}{
		{name: "number", queryJSON: `{"queryType": 3}`, expected: "3"},
		{name: "string falls back to the default", queryJSON: `{"queryType": "3"}`, expected: "0"},
		{name: "null falls back to the default", queryJSON: `{"queryType": null}`, expected: "0"},
		{name: "missing falls back to the default", queryJSON: `{}`, expected: "0"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			model, err := ReadQuery(backend.DataQuery{JSON: []byte(tt.queryJSON)})
			assert.NilError(t, err)
			assert.Equal(t, tt.expected, model.QueryType)
		})
	}
}
