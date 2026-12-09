package datasource

import (
	"context"
	"encoding/json"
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

type triggersParityCase struct {
	Name      string `json:"name"`
	QueryType string `json:"queryType"`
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
	ExpectedFrames   []any                      `json:"expectedFrames"`
}

// TestQueryTriggersParity runs the fixture that the frontend copy of the triggers query
// runs in src/datasource/specs/triggersParity.test.ts.
func TestQueryTriggersParity(t *testing.T) {
	content, err := os.ReadFile("testdata/triggers.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []triggersParityCase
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
				Settings: &settings.ZabbixDatasourceSettings{},
				logger:   log.New(),
			}
			query := backend.DataQuery{
				RefID:     refID(t, tc.Query),
				QueryType: tc.QueryType,
				JSON:      tc.Query,
				TimeRange: backend.TimeRange{From: time.Unix(tc.TimeRange.From, 0), To: time.Unix(tc.TimeRange.To, 0)},
			}

			frames, err := ds.queryTriggers(context.Background(), query)
			if err != nil {
				t.Fatalf("queryTriggers() error: %v", err)
			}
			got := make([]any, 0, len(frames))
			for _, frame := range frames {
				got = append(got, comparableFrame(t, frame))
			}
			if want := normalizeJSON(t, tc.ExpectedFrames); !reflect.DeepEqual(normalizeJSON(t, got), want) {
				t.Errorf("frames mismatch\ngot:  %s\nwant: %s", mustJSON(t, got), mustJSON(t, want))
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
