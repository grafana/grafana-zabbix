package datasource

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func TestQueryDataBackendQueryFlags(t *testing.T) {
	const hostQuery = `{"group":{"filter":"/.*/"},"host":{"filter":"/.*/"},"options":{}}`
	const serviceQuery = `{"itServiceFilter":"/.*/","slaFilter":"gold","slaProperty":"sla","slaInterval":"none","options":{}}`
	tests := []struct {
		name      string
		queryType string
		query     string
		flag      string
		enabled   bool
	}{
		{name: "problems, flag off", queryType: MODE_PROBLEMS, query: hostQuery, flag: flagBackendProblems, enabled: false},
		{name: "problems, flag on", queryType: MODE_PROBLEMS, query: hostQuery, flag: flagBackendProblems, enabled: true},
		{name: "triggers, flag off", queryType: MODE_TRIGGERS, query: hostQuery, flag: flagBackendTriggers, enabled: false},
		{name: "triggers, flag on", queryType: MODE_TRIGGERS, query: hostQuery, flag: flagBackendTriggers, enabled: true},
		{name: "services, flag off", queryType: MODE_ITSERVICE, query: serviceQuery, flag: flagBackendServices, enabled: false},
		{name: "services, flag on", queryType: MODE_ITSERVICE, query: serviceQuery, flag: flagBackendServices, enabled: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var mu sync.Mutex
			var methods []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Method string `json:"method"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Errorf("decode Zabbix request: %v", err)
				}
				mu.Lock()
				methods = append(methods, req.Method)
				mu.Unlock()
				result := `[]`
				if req.Method == "apiinfo.version" {
					result = `"7.0.0"`
				}
				if _, err := fmt.Fprintf(w, `{"jsonrpc":"2.0","result":%s,"id":1}`, result); err != nil {
					t.Errorf("write Zabbix response: %v", err)
				}
			}))
			t.Cleanup(server.Close)

			ds := NewZabbixDatasource()
			t.Cleanup(ds.Close)
			var asked []string
			ds.flagEnabled = func(_ context.Context, flag string, defaultValue bool) bool {
				asked = append(asked, flag)
				if defaultValue {
					t.Errorf("flag %s evaluated with default true, want false", flag)
				}
				return tc.enabled
			}

			req := &backend.QueryDataRequest{
				PluginContext: backend.PluginContext{
					DataSourceInstanceSettings: &backend.DataSourceInstanceSettings{
						ID:                      1,
						UID:                     "flags-uid",
						Type:                    "alexanderzobnin-zabbix-datasource",
						URL:                     server.URL,
						JSONData:                []byte(`{"authType":"token"}`),
						DecryptedSecureJSONData: map[string]string{"apiToken": "test-token"},
					},
				},
				Queries: []backend.DataQuery{{
					RefID:     "A",
					QueryType: tc.queryType,
					JSON:      []byte(tc.query),
					TimeRange: backend.TimeRange{From: time.Now().Add(-time.Hour), To: time.Now()},
				}},
			}
			resp, err := ds.QueryData(context.Background(), req)
			if err != nil {
				t.Fatalf("QueryData() error: %v", err)
			}

			if !slices.Equal(asked, []string{tc.flag}) {
				t.Errorf("evaluated flags %v, want [%s]", asked, tc.flag)
			}
			gotErr := resp.Responses["A"].Error
			mu.Lock()
			defer mu.Unlock()
			if tc.enabled {
				if gotErr != nil {
					t.Errorf("response error %v, want none", gotErr)
				}
				if len(methods) == 0 {
					t.Error("no Zabbix API request, want the backend query to run")
				}
				return
			}
			if !errors.Is(gotErr, ErrNonMetricQueryNotSupported) {
				t.Errorf("response error %v, want %v", gotErr, ErrNonMetricQueryNotSupported)
			}
			if len(methods) != 0 {
				t.Errorf("Zabbix API requests %v, want none", methods)
			}
		})
	}
}
