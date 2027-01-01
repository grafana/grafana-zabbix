package datasource

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Regression tests for VUL-2026-0236: whenever a call would run with the shared
// stored credentials (perUserAuth off, or the caller is excluded from it), the
// resource handler must not forward mutating Zabbix methods for a caller whose
// Grafana role is too low.

type authzTestConfig struct {
	role               string
	login              string
	disableReadOnlyAck bool
	scriptMinRole      string
	perUserAuth        bool
	perUserExclude     []string
}

func newAuthzTestRequest(t *testing.T, serverURL string, cfg authzTestConfig, body string) *http.Request {
	t.Helper()
	jsonMap := map[string]any{
		"username":                "stored-admin",
		"disableReadOnlyUsersAck": cfg.disableReadOnlyAck,
	}
	if cfg.scriptMinRole != "" {
		jsonMap["scriptExecutionMinRole"] = cfg.scriptMinRole
	}
	if cfg.perUserAuth {
		jsonMap["perUserAuth"] = true
		jsonMap["perUserAuthField"] = "username"
		exclude := cfg.perUserExclude
		if exclude == nil {
			exclude = []string{}
		}
		jsonMap["perUserAuthExcludeUsers"] = exclude
	}
	jsonData, err := json.Marshal(jsonMap)
	require.NoError(t, err)

	dsSettings := backend.DataSourceInstanceSettings{
		ID:                      1,
		UID:                     "authz-uid",
		URL:                     serverURL,
		Name:                    "AuthzTestDatasource",
		JSONData:                jsonData,
		DecryptedSecureJSONData: map[string]string{"password": "stored-pass"},
	}
	pluginCtx := backend.PluginContext{Namespace: "default", DataSourceInstanceSettings: &dsSettings}

	login := cfg.login
	if login == "" {
		login = "caller"
	}
	ctx := backend.WithPluginContext(context.Background(), pluginCtx)
	ctx = backend.WithUser(ctx, &backend.User{Login: login, Role: cfg.role})

	return httptest.NewRequest(http.MethodPost, "/zabbix-api", strings.NewReader(body)).WithContext(ctx)
}

func TestZabbixAPIHandler_RoleGate(t *testing.T) {
	const (
		scriptExecute = `{"method":"script.execute","params":{"scriptid":"1","hostid":"10084"}}`
		eventAck      = `{"method":"event.acknowledge","params":{"eventids":["1"],"action":4,"message":"hi"}}`
		userGet       = `{"method":"user.get","params":{"output":["userid","username"]}}`
	)
	tests := []struct {
		name          string
		cfg           authzTestConfig
		body          string
		method        string
		wantForbidden bool
	}{
		{name: "viewer script.execute", cfg: authzTestConfig{role: "Viewer"}, body: scriptExecute, method: "script.execute", wantForbidden: true},
		{name: "editor script.execute", cfg: authzTestConfig{role: "Editor"}, body: scriptExecute, method: "script.execute", wantForbidden: true},
		{name: "no role script.execute", cfg: authzTestConfig{role: ""}, body: scriptExecute, method: "script.execute", wantForbidden: true},
		{name: "admin script.execute", cfg: authzTestConfig{role: "Admin"}, body: scriptExecute, method: "script.execute"},
		{name: "viewer event.acknowledge, setting off", cfg: authzTestConfig{role: "Viewer"}, body: eventAck, method: "event.acknowledge"},
		{name: "viewer event.acknowledge, setting on", cfg: authzTestConfig{role: "Viewer", disableReadOnlyAck: true}, body: eventAck, method: "event.acknowledge", wantForbidden: true},
		{name: "editor event.acknowledge, setting on", cfg: authzTestConfig{role: "Editor", disableReadOnlyAck: true}, body: eventAck, method: "event.acknowledge"},
		{name: "viewer user.get", cfg: authzTestConfig{role: "Viewer", disableReadOnlyAck: true}, body: userGet, method: "user.get"},
		// scriptExecutionMinRole
		{name: "editor script.execute, min role Editor", cfg: authzTestConfig{role: "Editor", scriptMinRole: "Editor"}, body: scriptExecute, method: "script.execute"},
		{name: "viewer script.execute, min role Editor", cfg: authzTestConfig{role: "Viewer", scriptMinRole: "Editor"}, body: scriptExecute, method: "script.execute", wantForbidden: true},
		{name: "viewer script.execute, min role Viewer", cfg: authzTestConfig{role: "Viewer", scriptMinRole: "Viewer"}, body: scriptExecute, method: "script.execute"},
		{name: "no role script.execute, min role Viewer", cfg: authzTestConfig{role: "None", scriptMinRole: "Viewer"}, body: scriptExecute, method: "script.execute", wantForbidden: true},
		{name: "editor script.execute, unknown min role falls back to Admin", cfg: authzTestConfig{role: "Editor", scriptMinRole: "Operator"}, body: scriptExecute, method: "script.execute", wantForbidden: true},
		// Per-user auth: an excluded user runs with the stored credentials, so the Grafana gate applies.
		{name: "excluded viewer script.execute, per-user auth", cfg: authzTestConfig{role: "Viewer", perUserAuth: true, perUserExclude: []string{"caller"}}, body: scriptExecute, method: "script.execute", wantForbidden: true},
		{name: "excluded viewer script.execute, per-user auth, min role Viewer", cfg: authzTestConfig{role: "Viewer", perUserAuth: true, perUserExclude: []string{"caller"}, scriptMinRole: "Viewer"}, body: scriptExecute, method: "script.execute"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			mock := &zabbixServerMock{
				authByMethod:  map[string]string{},
				callCount:     map[string]int{},
				userGetResult: `[]`,
			}
			server := httptest.NewServer(mock.handler())
			defer server.Close()

			ds := NewZabbixDatasource()
			defer ds.Close()

			rw := httptest.NewRecorder()
			ds.ZabbixAPIHandler(rw, newAuthzTestRequest(t, server.URL, tt.cfg, tt.body))

			if tt.wantForbidden {
				assert.Equal(t, http.StatusForbidden, rw.Code, "body: %s", rw.Body.String())
				assert.Contains(t, rw.Body.String(), ErrInsufficientRole.Error())
				assert.Equal(t, 0, mock.calls(tt.method), "%s must never reach Zabbix", tt.method)
				assert.Equal(t, 0, mock.calls("user.login"), "stored credentials must not be used")
				return
			}
			require.Equal(t, http.StatusOK, rw.Code, "body: %s", rw.Body.String())
			assert.Equal(t, 1, mock.calls(tt.method), "%s should reach Zabbix", tt.method)
			assert.Equal(t, "Bearer stored-session", mock.auth(tt.method))
		})
	}
}

// With per-user auth, a user who is not excluded runs script.execute with their
// own Zabbix token. Zabbix enforces the user's role and the script's
// permissions, so Grafana must not block the call, whatever the Grafana role
// and scriptExecutionMinRole, and it must never fall back to the stored session.
func TestZabbixAPIHandler_ScriptExecutePerUserAuth(t *testing.T) {
	const scriptExecute = `{"method":"script.execute","params":{"scriptid":"1","hostid":"10084"}}`
	for _, role := range []string{"Viewer", "Editor", "None"} {
		t.Run(role, func(t *testing.T) {
			mock := &zabbixServerMock{
				authByMethod:  map[string]string{},
				callCount:     map[string]int{},
				userGetResult: `[{"userid":"42","username":"noc-operator"}]`,
			}
			server := httptest.NewServer(mock.handler())
			defer server.Close()

			ds := NewZabbixDatasource()
			defer ds.Close()

			cfg := authzTestConfig{role: role, login: "noc-operator", perUserAuth: true, scriptMinRole: "Admin"}
			rw := httptest.NewRecorder()
			ds.ZabbixAPIHandler(rw, newAuthzTestRequest(t, server.URL, cfg, scriptExecute))

			require.Equal(t, http.StatusOK, rw.Code, "body: %s", rw.Body.String())
			assert.Equal(t, 1, mock.calls("script.execute"))
			assert.Equal(t, "Bearer user-token-abc", mock.auth("script.execute"),
				"script.execute must run with the per-user token, never the stored session")
		})
	}
}
