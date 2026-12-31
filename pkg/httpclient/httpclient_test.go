package httpclient

import (
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestGetTLSSkipVerify(t *testing.T) {
	tests := []struct {
		name     string
		jsonData string
		expected bool
	}{
		{name: "enabled", jsonData: `{"tlsSkipVerify": true}`, expected: true},
		{name: "disabled", jsonData: `{"tlsSkipVerify": false}`, expected: false},
		{name: "missing", jsonData: `{}`, expected: false},
		{name: "not a boolean", jsonData: `{"tlsSkipVerify": "true"}`, expected: false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			skipVerify, err := getTLSSkipVerify(&backend.DataSourceInstanceSettings{JSONData: []byte(tt.jsonData)})
			require.NoError(t, err)
			assert.Equal(t, tt.expected, skipVerify)
		})
	}
}
