package datasource

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/settings"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

type problemsParityCase struct {
	Name string `json:"name"`
	User struct {
		Role string `json:"role"`
	} `json:"user"`
	JSONData struct {
		DisableReadOnlyUsersAck bool `json:"disableReadOnlyUsersAck"`
	} `json:"jsonData"`
	TimeRange struct {
		From int64 `json:"from"`
		To   int64 `json:"to"`
	} `json:"timeRange"`
	Query     json.RawMessage `json:"query"`
	Responses []struct {
		Method string          `json:"method"`
		Params map[string]any  `json:"params"`
		Result json.RawMessage `json:"result"`
	} `json:"responses"`
	ExpectedRequests []zabbix.ApiRequestPayload `json:"expectedRequests"`
	ExpectedFrame    any                        `json:"expectedFrame"`
}

// TestQueryProblemsParity runs the fixture that the frontend copy of the problems query
// runs in src/datasource/specs/problemsParity.test.ts.
func TestQueryProblemsParity(t *testing.T) {
	content, err := os.ReadFile("testdata/problems.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []problemsParityCase
	if err := json.Unmarshal(content, &cases); err != nil {
		t.Fatal(err)
	}

	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			var requests []zabbix.ApiRequestPayload
			client := zabbix.NewZabbixClientWithHandler(t, func(req zabbix.ApiRequestPayload) string {
				requests = append(requests, req)
				for _, r := range tc.Responses {
					if r.Method == req.Method && isSubset(r.Params, req.Params) {
						return `{"result":` + string(r.Result) + `}`
					}
				}
				t.Errorf("unexpected %s request with params %v", req.Method, req.Params)
				return `{"result":[]}`
			})
			ds := &ZabbixDatasourceInstance{
				zabbix:   client,
				Settings: &settings.ZabbixDatasourceSettings{DisableReadOnlyUsersAck: tc.JSONData.DisableReadOnlyUsersAck},
				logger:   log.New(),
			}
			query := backend.DataQuery{
				RefID:     refID(t, tc.Query),
				QueryType: MODE_PROBLEMS,
				JSON:      tc.Query,
				TimeRange: backend.TimeRange{From: time.Unix(tc.TimeRange.From, 0), To: time.Unix(tc.TimeRange.To, 0)},
			}
			pluginCtx := backend.PluginContext{
				User: &backend.User{Role: tc.User.Role},
				DataSourceInstanceSettings: &backend.DataSourceInstanceSettings{
					UID:  "zabbix-ds",
					Type: "alexanderzobnin-zabbix-datasource",
				},
			}

			frames, err := ds.queryProblems(context.Background(), query, pluginCtx)
			if err != nil {
				t.Fatalf("queryProblems() error: %v", err)
			}
			if len(frames) != 1 {
				t.Fatalf("queryProblems() returned %d frames, want 1", len(frames))
			}
			got := comparableFrame(t, frames[0])
			if want := normalizeJSON(t, tc.ExpectedFrame); !reflect.DeepEqual(got, want) {
				t.Errorf("frame mismatch\ngot:  %s\nwant: %s", mustJSON(t, got), mustJSON(t, want))
			}

			for _, want := range tc.ExpectedRequests {
				if !slices.ContainsFunc(requests, func(r zabbix.ApiRequestPayload) bool {
					return r.Method == want.Method && reflect.DeepEqual(r.Params, want.Params)
				}) {
					t.Errorf("no %s request with params %s", want.Method, mustJSON(t, want.Params))
				}
			}
		})
	}
}

func TestAddItemValuesAtProblemStartWithoutProblems(t *testing.T) {
	ds := &ZabbixDatasourceInstance{}
	problems, err := ds.addItemValuesAtProblemStart(context.Background(), []problemDTO{})
	if err != nil || len(problems) != 0 {
		t.Errorf("addItemValuesAtProblemStart(no problems) = %v, %v, want no problems and no error", problems, err)
	}
}

func TestFilterProblemsStopsAtDeadline(t *testing.T) {
	ctx, cancel := context.WithCancelCause(context.Background())
	cancel(errors.New("test: query deadline passed"))
	query := problemsQuery{Trigger: QueryFilter{Filter: "/cpu/i"}}

	_, err := filterProblems(ctx, []problemDTO{{Name: "High CPU load"}}, query)
	if !errors.Is(err, context.Canceled) {
		t.Errorf("filterProblems(cancelled ctx) error = %v, want %v", err, context.Canceled)
	}
}

// comparableFrame returns the frame in the shape of the frontend data frame that the fixture stores.
func comparableFrame(t *testing.T, frame interface{ MarshalJSON() ([]byte, error) }) any {
	t.Helper()
	content, err := frame.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	var wire struct {
		Schema struct {
			Name   string `json:"name"`
			RefID  string `json:"refId"`
			Fields []struct {
				Name   string         `json:"name"`
				Type   string         `json:"type"`
				Config map[string]any `json:"config"`
			} `json:"fields"`
		} `json:"schema"`
		Data struct {
			Values [][]any `json:"values"`
		} `json:"data"`
	}
	if err := json.Unmarshal(content, &wire); err != nil {
		t.Fatal(err)
	}
	fields := make([]map[string]any, 0, len(wire.Schema.Fields))
	for i, f := range wire.Schema.Fields {
		values := []any{}
		if i < len(wire.Data.Values) && wire.Data.Values[i] != nil {
			values = wire.Data.Values[i]
		}
		// An empty config entry means the same as a missing one, and the frontend keeps empty custom configs.
		config := map[string]any{}
		for key, value := range f.Config {
			if entry, ok := value.(map[string]any); !ok || len(entry) > 0 {
				config[key] = value
			}
		}
		fields = append(fields, map[string]any{"name": f.Name, "type": f.Type, "config": config, "values": values})
	}
	return normalizeJSON(t, map[string]any{"name": wire.Schema.Name, "refId": wire.Schema.RefID, "fields": fields})
}

func isSubset(subset, params map[string]any) bool {
	for key, value := range subset {
		if !reflect.DeepEqual(params[key], value) {
			return false
		}
	}
	return true
}

func refID(t *testing.T, query json.RawMessage) string {
	t.Helper()
	var q struct {
		RefID string `json:"refId"`
	}
	if err := json.Unmarshal(query, &q); err != nil {
		t.Fatal(err)
	}
	return q.RefID
}

func normalizeJSON(t *testing.T, v any) any {
	t.Helper()
	var out any
	if err := json.Unmarshal(mustJSON(t, v), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	content, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return content
}
