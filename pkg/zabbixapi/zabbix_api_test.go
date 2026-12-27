package zabbixapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/stretchr/testify/assert"
)

var version = 65

// TestRetryOnTransientConnectionError verifies the fix for the connection
// storm: a single pre-response network failure (the classic stale
// pooled-connection race, grafana-zabbix#1295) is retried once with a fresh
// connection and the call still succeeds, instead of forcing every request
// to open a brand-new connection (the old req.Close=true workaround).
func TestRetryOnTransientConnectionError(t *testing.T) {
	httpClient, attempts := NewFlakyTestClient(1, io.EOF, `{"result":"sampleResult"}`, 200)
	zabbixApi, err := New(backend.DataSourceInstanceSettings{URL: "http://zabbix.org/zabbix"}, httpClient)
	assert.NoError(t, err)

	resp, err := zabbixApi.RequestUnauthenticated(context.Background(), "test.get", map[string]interface{}{}, version)

	assert.NoError(t, err)
	assert.JSONEq(t, `"sampleResult"`, string(resp))
	assert.Equal(t, 2, *attempts, "expected exactly one retry after the transient EOF")
}

// TestRetryOnTransientConnectionErrorGivesUp verifies the retry is bounded:
// a second consecutive connection failure is not retried again and
// surfaces as an error, rather than looping forever.
func TestRetryOnTransientConnectionErrorGivesUp(t *testing.T) {
	httpClient, attempts := NewFlakyTestClient(2, io.EOF, `{"result":"sampleResult"}`, 200)
	zabbixApi, err := New(backend.DataSourceInstanceSettings{URL: "http://zabbix.org/zabbix"}, httpClient)
	assert.NoError(t, err)

	_, err = zabbixApi.RequestUnauthenticated(context.Background(), "test.get", map[string]interface{}{}, version)

	assert.Error(t, err)
	assert.Equal(t, 2, *attempts, "should not retry more than once")
}

// TestNonRetryableErrorIsNotRetried verifies only the specific pre-response
// network errors are retried - an arbitrary transport error surfaces
// immediately, on the first attempt.
func TestNonRetryableErrorIsNotRetried(t *testing.T) {
	httpClient, attempts := NewFlakyTestClient(1, errors.New("boom"), `{"result":"sampleResult"}`, 200)
	zabbixApi, err := New(backend.DataSourceInstanceSettings{URL: "http://zabbix.org/zabbix"}, httpClient)
	assert.NoError(t, err)

	_, err = zabbixApi.RequestUnauthenticated(context.Background(), "test.get", map[string]interface{}{}, version)

	assert.Error(t, err)
	assert.Equal(t, 1, *attempts, "non-retryable errors must not be retried")
}

// TestBodyReadFailureAfterOKIsNotRetried covers the case flagged in review:
// a body-read error can look identical (io.ErrUnexpectedEOF) to the
// pre-response stale-connection race, but by the time we're reading the
// body the server has already sent a 200 and processed the call - retrying
// here could re-run a non-idempotent action like user.login.
func TestBodyReadFailureAfterOKIsNotRetried(t *testing.T) {
	httpClient, attempts := NewTruncatedBodyTestClient(200, io.ErrUnexpectedEOF)
	zabbixApi, err := New(backend.DataSourceInstanceSettings{URL: "http://zabbix.org/zabbix"}, httpClient)
	assert.NoError(t, err)

	_, err = zabbixApi.RequestUnauthenticated(context.Background(), "user.login", map[string]interface{}{}, version)

	assert.Error(t, err)
	assert.Equal(t, 1, *attempts, "a body-read failure after a 200 must never be retried")
}

// TestNon200ResponseCarriesUpstreamStatusCode verifies the error returned
// for a non-200 response can be unwrapped to the real HTTP status code, so
// callers like the resource handler can report it instead of a generic 500.
func TestNon200ResponseCarriesUpstreamStatusCode(t *testing.T) {
	zabbixApi, err := MockZabbixAPI(`{"error":{"message":"service unavailable"}}`, 503)
	assert.NoError(t, err)

	_, err = zabbixApi.RequestUnauthenticated(context.Background(), "test.get", map[string]interface{}{}, version)

	assert.Error(t, err)
	var statusErr *StatusError
	if assert.True(t, errors.As(err, &statusErr), "expected error chain to contain *StatusError") {
		assert.Equal(t, 503, statusErr.StatusCode)
	}
}

func TestZabbixAPIUnauthenticatedQuery(t *testing.T) {
	zabbixApi, _ := MockZabbixAPI(`{"result":"sampleResult"}`, 200)
	resp, err := zabbixApi.RequestUnauthenticated(context.Background(), "test.get", map[string]interface{}{}, version)

	assert.JSONEq(t, `"sampleResult"`, string(resp))
	assert.Nil(t, err)
}

func TestLogin(t *testing.T) {
	zabbixApi, _ := MockZabbixAPI(`{"result":"secretauth"}`, 200)
	err := zabbixApi.Authenticate(context.Background(), "user", "password", version)

	assert.Nil(t, err)
	assert.Equal(t, "secretauth", zabbixApi.auth)
}

func TestZabbixAPI(t *testing.T) {
	tests := []struct {
		name                string
		auth                string
		mockApiResponse     string
		mockApiResponseCode int
		expectedResult      string
		expectedError       error
		version             int
	}{
		{
			name:                "Simple request",
			auth:                "secretauth",
			mockApiResponse:     `{"result":"sampleResult"}`,
			mockApiResponseCode: 200,
			expectedResult:      "sampleResult",
			expectedError:       nil,
		},
		{
			name:                "Request should return error if API not authenticated",
			auth:                "",
			mockApiResponse:     `{"result":"sampleResult"}`,
			mockApiResponseCode: 200,
			expectedResult:      "",
			expectedError:       backend.DownstreamError(ErrNotAuthenticated),
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			zabbixApi, _ := MockZabbixAPI(tt.mockApiResponse, tt.mockApiResponseCode)
			zabbixApi.auth = tt.auth
			resp, err := zabbixApi.Request(context.Background(), "test.get", map[string]interface{}{}, version)

			if tt.expectedError != nil {
				assert.Equal(t, err, tt.expectedError)
			} else {
				assert.NotNil(t, resp)
				// assert.Equal(t, tt.expectedResult, resp)
				assert.Nil(t, err)
			}
		})
	}
}

func TestHandleAPIResult(t *testing.T) {
	tests := []struct {
		name          string
		response      string
		expectedData  string
		expectedError string
		isDownstream  bool
	}{
		{
			name:         "Valid JSON with result",
			response:     `{"result": {"data": "test"}}`,
			expectedData: `{"data": "test"}`,
		},
		{
			name:          "Invalid JSON",
			response:      `{"result": invalid}`,
			expectedError: "invalid character 'i' looking for beginning of value",
			isDownstream:  true,
		},
		{
			name:          "API error response",
			response:      `{"error": {"message": "Authentication failed", "data": "Session terminated"}}`,
			expectedError: "Authentication failed Session terminated",
			isDownstream:  true,
		},
		{
			name:         "Empty result",
			response:     `{"result": []}`,
			expectedData: `[]`,
		},
		{
			name:         "Null result",
			response:     `{"result": null}`,
			expectedData: `null`,
		},
		{
			name:         "Missing result",
			response:     `{"jsonrpc": "2.0", "id": 2}`,
			expectedData: `null`,
		},
		{
			name:         "Data after the JSON document is ignored",
			response:     `{"result": "test"}<br />Warning`,
			expectedData: `"test"`,
		},
		{
			name:          "Empty response",
			response:      ``,
			expectedError: "EOF",
			isDownstream:  true,
		},
		{
			name:          "Unexpected error format",
			response:      `{"error": "Forbidden"}`,
			expectedError: `unexpected Zabbix API error format: "Forbidden"`,
			isDownstream:  true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result, err := handleAPIResult([]byte(tt.response))

			if tt.expectedError != "" {
				assert.Error(t, err)
				assert.Equal(t, tt.expectedError, err.Error())
				if tt.isDownstream {
					assert.True(t, backend.IsDownstreamError(err), "error should be a downstream error")
				}
				return
			}

			assert.NoError(t, err)
			assert.JSONEq(t, tt.expectedData, string(result))
		})
	}
}

func TestRequestAuthMechanismByVersion(t *testing.T) {
	tests := []struct {
		name              string
		version           int
		basicAuthEnabled  bool
		expectBodyAuth    bool
		expectBearer      bool
		expectErrorSubstr string
	}{
		{
			name:             "v6.0 uses auth in body",
			version:          60,
			expectBodyAuth:   true,
			expectBearer:     false,
			basicAuthEnabled: false,
		},
		{
			name:             "v7.0 without basic auth uses bearer header",
			version:          70,
			expectBodyAuth:   false,
			expectBearer:     true,
			basicAuthEnabled: false,
		},
		{
			name:             "v7.0 with basic auth keeps auth in body",
			version:          70,
			expectBodyAuth:   true,
			expectBearer:     false,
			basicAuthEnabled: true,
		},
		{
			name:              "v7.2 with basic auth is not supported",
			version:           72,
			basicAuthEnabled:  true,
			expectErrorSubstr: "basic auth is not supported for Zabbix v7.2 and later",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var requestBody map[string]interface{}
			var authHeader string

			testClient := NewTestClient(func(req *http.Request) *http.Response {
				body, err := io.ReadAll(req.Body)
				assert.NoError(t, err)

				err = json.Unmarshal(body, &requestBody)
				assert.NoError(t, err)

				authHeader = req.Header.Get("Authorization")
				return &http.Response{
					StatusCode: 200,
					Body:       io.NopCloser(strings.NewReader(`{"result":"ok"}`)),
					Header:     make(http.Header),
				}
			})

			dsSettings := backend.DataSourceInstanceSettings{
				URL:              "http://localhost/api_jsonrpc.php",
				BasicAuthEnabled: tt.basicAuthEnabled,
			}

			api, err := New(dsSettings, testClient)
			assert.NoError(t, err)
			api.SetAuth("session-token")

			_, err = api.Request(context.Background(), "hostgroup.get", map[string]interface{}{}, tt.version)
			if tt.expectErrorSubstr != "" {
				assert.Error(t, err)
				assert.Contains(t, err.Error(), tt.expectErrorSubstr)
				return
			}

			assert.NoError(t, err)
			_, hasAuth := requestBody["auth"]
			assert.Equal(t, tt.expectBodyAuth, hasAuth)
			if tt.expectBodyAuth {
				assert.Equal(t, "session-token", requestBody["auth"])
			}

			if tt.expectBearer {
				assert.Equal(t, "Bearer session-token", authHeader)
			} else {
				assert.Empty(t, authHeader)
			}
		})
	}
}
