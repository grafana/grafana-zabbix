package datasource

import (
	"context"
	"testing"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Alert rules never go through the frontend migration, so a query with only the legacy
// itemTag.filter must still filter items: each "tag: value" as Equals, combined with OR.
func TestQueryNumericItems_LegacyItemTagFilterOnly(t *testing.T) {
	cases := []struct {
		name         string
		queryJSON    string
		wantTags     []interface{}
		wantEvalType interface{}
	}{
		{
			name:      "legacy filter",
			queryJSON: `{"queryType":"0","group":{"filter":"Servers"},"host":{"filter":"web01"},"item":{"filter":"/.*/"},"itemTag":{"filter":"Env: prod, Application"}}`,
			wantTags: []interface{}{
				map[string]interface{}{"tag": "Application", "value": "", "operator": float64(1)},
				map[string]interface{}{"tag": "Env", "value": "prod", "operator": float64(1)},
			},
			wantEvalType: float64(2),
		},
		{
			name:      "builder rows win over a stale legacy filter",
			queryJSON: `{"queryType":"0","group":{"filter":"Servers"},"host":{"filter":"web01"},"item":{"filter":"/.*/"},"itemTag":{"filter":"Env: dev"},"itemTags":[{"tag":"Env","value":"prod","operator":"1"},{"tag":"Team","operator":"4"}],"itemTagsEvalType":"0"}`,
			wantTags: []interface{}{
				map[string]interface{}{"tag": "Env", "value": "prod", "operator": float64(1)},
				map[string]interface{}{"tag": "Team", "operator": float64(4)},
			},
			wantEvalType: float64(0),
		},
		{
			name:      "no item tag filter",
			queryJSON: `{"queryType":"0","group":{"filter":"Servers"},"host":{"filter":"web01"},"item":{"filter":"/.*/"},"itemTag":{"filter":""}}`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var itemGet zabbix.ApiRequestPayload
			ds := MockZabbixDataSource("", 200)
			ds.zabbix = zabbix.NewZabbixClientWithHandler(t, func(payload zabbix.ApiRequestPayload) string {
				switch payload.Method {
				case "apiinfo.version":
					return `{"result":"7.0.0"}`
				case "hostgroup.get":
					return `{"result":[{"groupid":"1","name":"Servers"}]}`
				case "host.get":
					return `{"result":[{"hostid":"10","name":"web01"}]}`
				case "item.get":
					itemGet = payload
					return `{"result":[]}`
				}
				return `{"result":null}`
			})

			query, err := ReadQuery(backend.DataQuery{RefID: "A", JSON: []byte(tc.queryJSON)})
			require.NoError(t, err)
			_, err = ds.queryNumericItems(context.Background(), &query)
			require.NoError(t, err)

			require.Equal(t, "item.get", itemGet.Method)
			assert.Equal(t, tc.wantTags, toInterfaceSliceOrNil(itemGet.Params["tags"]))
			assert.Equal(t, tc.wantEvalType, itemGet.Params["evaltype"])
		})
	}
}

func toInterfaceSliceOrNil(v interface{}) []interface{} {
	if s, ok := v.([]interface{}); ok {
		return s
	}
	return nil
}
