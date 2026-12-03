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

type itServicesParityCase struct {
	Name       string `json:"name"`
	Now        int64  `json:"now"`
	IntervalMs int64  `json:"intervalMs"`
	TimeRange  struct {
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

// TestQueryITServicesParity runs the fixture that the frontend copy of the IT services query
// runs in src/datasource/specs/itServicesParity.test.ts.
func TestQueryITServicesParity(t *testing.T) {
	content, err := os.ReadFile("testdata/itservices.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []itServicesParityCase
	if err := json.Unmarshal(content, &cases); err != nil {
		t.Fatal(err)
	}

	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			now := timeNow
			timeNow = func() time.Time { return time.UnixMilli(tc.Now) }
			t.Cleanup(func() { timeNow = now })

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
			ds := &ZabbixDatasourceInstance{zabbix: client, Settings: &settings.ZabbixDatasourceSettings{}, logger: log.New()}
			query := backend.DataQuery{
				RefID:     refID(t, tc.Query),
				QueryType: MODE_ITSERVICE,
				JSON:      tc.Query,
				Interval:  time.Duration(tc.IntervalMs) * time.Millisecond,
				TimeRange: backend.TimeRange{From: time.Unix(tc.TimeRange.From, 0), To: time.Unix(tc.TimeRange.To, 0)},
			}

			frames, err := ds.queryITServices(context.Background(), query)
			if err != nil {
				t.Fatalf("queryITServices() error: %v", err)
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

func TestQueryITServicesWithoutSLAFilter(t *testing.T) {
	ds := &ZabbixDatasourceInstance{}
	query := backend.DataQuery{JSON: json.RawMessage(`{"itServiceFilter":"/.*/","slaProperty":"sli"}`)}

	_, err := ds.queryITServices(context.Background(), query)
	if !errors.Is(err, ErrITServiceQueryWithoutSLAFilter) {
		t.Errorf("queryITServices(no slaFilter) error = %v, want %v", err, ErrITServiceQueryWithoutSLAFilter)
	}
}

func TestSLIPeriods(t *testing.T) {
	tests := []struct {
		name          string
		from, to      int64
		slaInterval   string
		queryInterval time.Duration
		want          int
	}{
		{name: "no interval", from: 0, to: 86400, slaInterval: "none", want: 1},
		{name: "one hour", from: 1800, to: 7200, slaInterval: "1h", want: 2},
		{name: "one month", from: 0, to: 90 * 86400, slaInterval: "1M", want: 3},
		{name: "capped", from: 0, to: 365 * 86400, slaInterval: "1h", want: 100},
		{name: "auto below the minimum", from: 0, to: 86400, slaInterval: "auto", queryInterval: time.Second, want: 24},
		{name: "auto at a rounding boundary", from: 0, to: 86400, slaInterval: "auto", queryInterval: 54 * time.Second, want: 12},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := sliPeriods(tc.from, tc.to, tc.slaInterval, tc.queryInterval)
			if err != nil || got != tc.want {
				t.Errorf("sliPeriods(%d, %d, %q, %v) = %d, %v, want %d", tc.from, tc.to, tc.slaInterval, tc.queryInterval, got, err, tc.want)
			}
		})
	}
}

func TestMomentSeconds(t *testing.T) {
	tests := map[string]int64{"1M": 2592000, "13M": 34214400, "1y": 31536000, "2w": 1209600, "1d": 86400, "12h": 43200, "30m": 1800, "10s": 10}
	for interval, want := range tests {
		if got, err := momentSeconds(interval); err != nil || got != want {
			t.Errorf("momentSeconds(%q) = %d, %v, want %d", interval, got, err, want)
		}
	}
}
