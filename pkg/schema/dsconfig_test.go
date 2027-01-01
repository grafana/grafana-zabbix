package schema_test

import (
	_ "embed"
	"testing"

	"github.com/grafana/dsconfig/schema"
	"github.com/grafana/grafana-plugin-sdk-go/experimental/pluginschema"
	"k8s.io/kube-openapi/pkg/spec3"
)

//go:embed dsconfig.json
var configSchemaJSON []byte

// zabbixSeverityOverride mirrors the frontend SeverityOverride config entry for schema conformance.
type zabbixSeverityOverride struct {
	Priority int    `json:"priority"`
	Name     string `json:"name,omitempty"`
	Color    string `json:"color,omitempty"`
}

// zabbixJSONDataConformance mirrors settings.ZabbixDatasourceSettingsDTO (using
// concrete integer types for timeout and queryTimeout, which the runtime DTO
// accepts as interface{} for legacy string compatibility) together with the
// remaining jsonData fields consumed by HTTP client options, Zabbix client
// authentication, Direct DB Connection, severity overrides, problem annotations, and PDC.
type zabbixJSONDataConformance struct {
	AuthType                    string                   `json:"authType,omitempty"`
	Username                    string                   `json:"username,omitempty"`
	Trends                      bool                     `json:"trends,omitempty"`
	TrendsFrom                  string                   `json:"trendsFrom,omitempty"`
	TrendsRange                 string                   `json:"trendsRange,omitempty"`
	CacheTTL                    string                   `json:"cacheTTL,omitempty"`
	Timeout                     int64                    `json:"timeout,omitempty"`
	QueryTimeout                int64                    `json:"queryTimeout,omitempty"`
	DisableDataAlignment        bool                     `json:"disableDataAlignment,omitempty"`
	DisableReadOnlyUsersAck     bool                     `json:"disableReadOnlyUsersAck,omitempty"`
	ScriptExecutionMinRole      string                   `json:"scriptExecutionMinRole,omitempty"`
	PerUserAuth                 bool                     `json:"perUserAuth,omitempty"`
	PerUserAuthField            string                   `json:"perUserAuthField,omitempty"`
	PerUserAuthExcludeUsers     []string                 `json:"perUserAuthExcludeUsers,omitempty"`
	DBConnectionEnable          bool                     `json:"dbConnectionEnable,omitempty"`
	DBConnectionDatasourceUID   string                   `json:"dbConnectionDatasourceUID,omitempty"`
	DBConnectionDatasourceName  string                   `json:"dbConnectionDatasourceName,omitempty"`
	DBConnectionRetentionPolicy string                   `json:"dbConnectionRetentionPolicy,omitempty"`
	SeverityOverrides           []zabbixSeverityOverride `json:"severityOverrides,omitempty"`
	ProblemAnnotationsByDefault bool                     `json:"problemAnnotationsByDefault,omitempty"`
	EnableSecureSocksProxy      bool                     `json:"enableSecureSocksProxy,omitempty"`

	// Standard plugin SDK HTTP client jsonData fields.
	KeepCookies       []string `json:"keepCookies,omitempty"`
	TLSAuthWithCACert bool     `json:"tlsAuthWithCACert,omitempty"`
	TLSAuth           bool     `json:"tlsAuth,omitempty"`
	ServerName        string   `json:"serverName,omitempty"`
	TLSSkipVerify     bool     `json:"tlsSkipVerify,omitempty"`
	OAuthPassThru     bool     `json:"oauthPassThru,omitempty"`
}

//go:generate go test -run TestPlugin -args -generateArtifacts
func TestPlugin(t *testing.T) {
	schema.RunPluginTests(t, schema.PluginUnderTest{
		ID:                "alexanderzobnin-zabbix-datasource",
		ConfigSchemaJSON:  configSchemaJSON,
		SettingsJSONModel: zabbixJSONDataConformance{},
		SecureKeys: []string{
			"apiToken",
			"basicAuthPassword",
			"password",
			"tlsCACert",
			"tlsClientCert",
			"tlsClientKey",
		},
		SettingsExamples: &pluginschema.SettingsExamples{
			Examples: map[string]*spec3.Example{
				"user-login": {
					ExampleProps: spec3.ExampleProps{
						Summary:     "Zabbix with username and password authentication",
						Description: "Connects to a Zabbix JSON-RPC API endpoint using Zabbix user credentials with trends enabled.",
						Value: map[string]any{
							"apiVersion": "datasource.grafana.app/v0alpha1",
							"kind":       "DataSource",
							"metadata": map[string]any{
								"name": "zabbix-prod",
							},
							"spec": map[string]any{
								"url": "https://zabbix.example.com/api_jsonrpc.php",
								"jsonData": map[string]any{
									"authType":    "userLogin",
									"username":    "grafana-reader",
									"trends":      true,
									"trendsFrom":  "7d",
									"trendsRange": "4d",
									"cacheTTL":    "1h",
									"timeout":     30,
								},
							},
							"secure": map[string]any{
								"password": map[string]any{
									"create": "your-zabbix-password",
								},
							},
						},
					},
				},
				"api-token-direct-db": {
					ExampleProps: spec3.ExampleProps{
						Summary:     "Zabbix with API token and Direct DB Connection",
						Description: "Authenticates with a Zabbix 5.4+ API token and queries history/trends directly from an existing PostgreSQL data source.",
						Value: map[string]any{
							"apiVersion": "datasource.grafana.app/v0alpha1",
							"kind":       "DataSource",
							"metadata": map[string]any{
								"name": "zabbix-direct-db",
							},
							"spec": map[string]any{
								"url": "https://zabbix.example.com/api_jsonrpc.php",
								"jsonData": map[string]any{
									"authType":                  "token",
									"trends":                    true,
									"dbConnectionEnable":        true,
									"dbConnectionDatasourceUID": "zabbix-postgres-uid",
									"queryTimeout":              60,
									"severityOverrides": []map[string]any{
										{
											"priority": 4,
											"name":     "Critical",
											"color":    "rgb(220, 40, 40)",
										},
									},
								},
							},
							"secure": map[string]any{
								"apiToken": map[string]any{
									"create": "your-zabbix-api-token",
								},
							},
						},
					},
				},
				"per-user-auth": {
					ExampleProps: spec3.ExampleProps{
						Summary:     "Zabbix with per-user authentication",
						Description: "Maps each signed-in Grafana user to a Zabbix user by username while excluding admin.",
						Value: map[string]any{
							"apiVersion": "datasource.grafana.app/v0alpha1",
							"kind":       "DataSource",
							"metadata": map[string]any{
								"name": "zabbix-rbac",
							},
							"spec": map[string]any{
								"url": "https://zabbix.example.com/api_jsonrpc.php",
								"jsonData": map[string]any{
									"authType":                "token",
									"perUserAuth":             true,
									"perUserAuthField":        "username",
									"perUserAuthExcludeUsers": []string{"admin"},
								},
							},
							"secure": map[string]any{
								"apiToken": map[string]any{
									"create": "your-zabbix-admin-api-token",
								},
							},
						},
					},
				},
			},
		},
	})
}
