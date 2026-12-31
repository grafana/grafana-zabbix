package datasource

import (
	"context"
	"net/http/httptest"
	"testing"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestZabbixAPIQueryResponse(t *testing.T) {
	tests := []struct {
		name     string
		response string
		expected string
	}{
		{
			name:     "result is passed through unchanged",
			response: `{"result":[{"itemid":"1","big":12345678901234567890,"tags":[],"map":{}}]}`,
			expected: `{"result":[{"itemid":"1","big":12345678901234567890,"tags":[],"map":{}}]}`,
		},
		{
			name:     "empty result is kept",
			response: `{"result":[]}`,
			expected: `{"result":[]}`,
		},
		{
			name:     "null result is omitted",
			response: `{"result":null}`,
			expected: `{}`,
		},
		{
			name:     "missing result is omitted",
			response: `{"jsonrpc":"2.0"}`,
			expected: `{}`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client := zabbix.NewZabbixClientWithResponses(t, map[string]string{
				"apiinfo.version": `{"result":"7.0.0"}`,
				"host.get":        tt.response,
			})
			ds := &ZabbixDatasourceInstance{zabbix: client}

			// host.get is cached, so the second request is served from the cache.
			for range 2 {
				result, err := ds.ZabbixAPIQuery(context.Background(), &zabbix.ZabbixAPIRequest{Method: "host.get"})
				require.NoError(t, err)

				rw := httptest.NewRecorder()
				writeResponse(rw, result)
				assert.Equal(t, tt.expected, rw.Body.String())
			}
		})
	}
}
