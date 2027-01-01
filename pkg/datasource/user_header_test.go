package datasource

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/stretchr/testify/require"
)

func TestUserHeaderForwarding(t *testing.T) {
	alice := &backend.User{Login: "alice", Role: "Viewer"}
	tests := []struct {
		name     string
		incoming string
		user     *backend.User
		want     string
	}{
		{name: "send_user_header enabled", incoming: "alice", user: alice, want: "alice"},
		{name: "send_user_header disabled", user: alice},
		{name: "spoofed header", incoming: "admin", user: alice, want: "alice"},
		{name: "no user", incoming: "admin"},
	}

	// Each entry point runs with its own data source instance, so nothing is cached.
	entryPoints := map[string]func(ds *ZabbixDatasource, ctx context.Context, pluginCtx backend.PluginContext, incoming string) error{
		"resource": func(ds *ZabbixDatasource, ctx context.Context, _ backend.PluginContext, incoming string) error {
			body := strings.NewReader(`{"method":"hostgroup.get","params":{"output":"extend"}}`)
			req := httptest.NewRequest(http.MethodPost, "/zabbix-api", body).WithContext(ctx)
			req.Header.Set(userHeaderName, incoming)
			ds.ZabbixAPIHandler(httptest.NewRecorder(), req)
			return nil
		},
		"query": func(ds *ZabbixDatasource, ctx context.Context, pluginCtx backend.PluginContext, incoming string) error {
			req := &backend.QueryDataRequest{
				PluginContext: pluginCtx,
				Headers:       map[string]string{},
				Queries: []backend.DataQuery{{
					RefID:     "A",
					JSON:      []byte(`{"queryType":"3","itemids":"1"}`),
					TimeRange: backend.TimeRange{From: time.Now().Add(-time.Hour), To: time.Now()},
				}},
			}
			req.SetHTTPHeader(userHeaderName, incoming)
			_, err := ds.QueryData(ctx, req)
			return err
		},
		"health check": func(ds *ZabbixDatasource, ctx context.Context, pluginCtx backend.PluginContext, incoming string) error {
			req := &backend.CheckHealthRequest{PluginContext: pluginCtx, Headers: map[string]string{}}
			req.SetHTTPHeader(userHeaderName, incoming)
			_, err := ds.CheckHealth(ctx, req)
			return err
		},
	}

	for entryPoint, call := range entryPoints {
		for _, tt := range tests {
			t.Run(entryPoint+"/"+tt.name, func(t *testing.T) {
				var mu sync.Mutex
				seen := map[string]string{}
				mock := &zabbixServerMock{authByMethod: map[string]string{}, callCount: map[string]int{}}
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					body, _ := io.ReadAll(r.Body)
					var payload struct{ Method string }
					_ = json.Unmarshal(body, &payload)
					mu.Lock()
					seen[payload.Method] = r.Header.Get(userHeaderName)
					mu.Unlock()
					r.Body = io.NopCloser(strings.NewReader(string(body)))
					mock.handler()(w, r)
				}))
				defer server.Close()

				pluginCtx := backend.PluginContext{
					User: tt.user,
					DataSourceInstanceSettings: &backend.DataSourceInstanceSettings{
						ID: 1, UID: "user-header", URL: server.URL,
						JSONData:                []byte(`{"username":"stored-admin"}`),
						DecryptedSecureJSONData: map[string]string{"password": "stored-pass"},
					},
				}
				ctx := backend.WithUser(backend.WithPluginContext(context.Background(), pluginCtx), tt.user)

				ds := NewZabbixDatasource()
				defer ds.Close()
				require.NoError(t, call(ds, ctx, pluginCtx, tt.incoming))

				mu.Lock()
				defer mu.Unlock()
				require.Contains(t, seen, "user.login", "the request must get past the version check")
				for method, got := range seen {
					require.Equal(t, tt.want, got, method)
				}
			})
		}
	}
}
