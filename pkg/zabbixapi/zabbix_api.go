package zabbixapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"syscall"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/metrics"
	"golang.org/x/net/context/ctxhttp"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

var (
	ErrNotAuthenticated = errors.New("zabbix api: not authenticated")
)

type perUserTokenKey struct{}

// WithPerUserToken returns a context carrying a per-request authentication token.
// When present, this token is used for the request instead of the shared/stored
// auth, which keeps per-user authentication safe under concurrent requests.
func WithPerUserToken(ctx context.Context, token string) context.Context {
	return context.WithValue(ctx, perUserTokenKey{}, token)
}

// PerUserTokenFromContext returns the per-request token set by WithPerUserToken,
// or an empty string if none is present.
func PerUserTokenFromContext(ctx context.Context) string {
	if v, ok := ctx.Value(perUserTokenKey{}).(string); ok {
		return v
	}
	return ""
}

type tokenRefresherKey struct{}

// TokenRefresher regenerates a per-user token after Zabbix rejected the given
// one. It returns the replacement token. Implementations must evict the
// rejected token from any cache and must authenticate the regeneration calls
// with the stored credentials, never with the rejected token.
type TokenRefresher func(ctx context.Context, rejected string) (string, error)

// WithTokenRefresher returns a context carrying a TokenRefresher. Pass nil to
// clear a previously set refresher (used to prevent refresh loops on retry).
func WithTokenRefresher(ctx context.Context, refresher TokenRefresher) context.Context {
	return context.WithValue(ctx, tokenRefresherKey{}, refresher)
}

// TokenRefresherFromContext returns the TokenRefresher set by
// WithTokenRefresher, or nil if none is present.
func TokenRefresherFromContext(ctx context.Context) TokenRefresher {
	if v, ok := ctx.Value(tokenRefresherKey{}).(TokenRefresher); ok {
		return v
	}
	return nil
}

// effectiveAuth resolves the auth token to use for a request: the per-request
// token from context if set, otherwise the shared/stored token.
func (api *ZabbixAPI) effectiveAuth(ctx context.Context) string {
	if token := PerUserTokenFromContext(ctx); token != "" {
		return token
	}
	return api.auth
}

// ZabbixAPI is a simple client responsible for making request to Zabbix API
type ZabbixAPI struct {
	url        *url.URL
	dsSettings backend.DataSourceInstanceSettings
	httpClient *http.Client
	logger     log.Logger
	auth       string
}

type ZabbixAPIParams = map[string]interface{}

// New returns new ZabbixAPI instance initialized with given URL or error.
func New(dsSettings backend.DataSourceInstanceSettings, client *http.Client) (*ZabbixAPI, error) {
	apiLogger := log.New()
	zabbixURL, err := url.Parse(dsSettings.URL)
	if err != nil {
		return nil, err
	}

	return &ZabbixAPI{
		url:        zabbixURL,
		dsSettings: dsSettings,
		logger:     apiLogger,
		httpClient: client,
	}, nil
}

// GetUrl gets new API URL
func (api *ZabbixAPI) GetUrl() *url.URL {
	return api.url
}

// SetUrl sets new API URL
func (api *ZabbixAPI) SetUrl(api_url string) error {
	zabbixURL, err := url.Parse(api_url)
	if err != nil {
		return err
	}

	api.url = zabbixURL
	return nil
}

// GetAuth returns API authentication token
func (api *ZabbixAPI) GetAuth() string {
	return api.auth
}

// SetAuth sets API authentication token
func (api *ZabbixAPI) SetAuth(auth string) {
	api.auth = auth
}

// Request performs API request
func (api *ZabbixAPI) Request(ctx context.Context, method string, params ZabbixAPIParams, version int) (json.RawMessage, error) {
	auth := api.effectiveAuth(ctx)
	if auth == "" {
		return nil, backend.DownstreamError(ErrNotAuthenticated)
	}

	return api.request(ctx, method, params, auth, version)
}

func (api *ZabbixAPI) RequestWithArrayParams(ctx context.Context, method string, params []interface{}, version int) (json.RawMessage, error) {
	auth := api.effectiveAuth(ctx)
	if auth == "" {
		return nil, backend.DownstreamError(ErrNotAuthenticated)
	}

	return api.requestWithArrayParams(ctx, method, params, auth, version)
}

// Request performs API request without authentication token
func (api *ZabbixAPI) RequestUnauthenticated(ctx context.Context, method string, params ZabbixAPIParams, version int) (json.RawMessage, error) {
	return api.request(ctx, method, params, "", version)
}

func (api *ZabbixAPI) request(ctx context.Context, method string, params ZabbixAPIParams, auth string, version int) (json.RawMessage, error) {
	apiRequest := map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  method,
		"params":  normalizeParams(ctx, method, params, version),
	}

	// Zabbix v7.0 and later deprecated `auth` parameter and replaced it with using Auth header.
	// In v7.0 with HTTP basic auth enabled (reverse proxy scenario), auth still needs to be in request body.
	if auth != "" && (version < 70 || (version <= 70 && api.dsSettings.BasicAuthEnabled)) {
		apiRequest["auth"] = auth
	}

	reqBodyJSON, err := json.Marshal(apiRequest)
	if err != nil {
		return nil, err
	}

	metrics.ZabbixAPIQueryTotal.WithLabelValues(method).Inc()

	if auth != "" && version >= 70 && version > 70 && api.dsSettings.BasicAuthEnabled {
		return nil, backend.DownstreamErrorf("basic auth is not supported for Zabbix v7.2 and later")
	}

	// Build a fresh *http.Request for every attempt: the request body reader
	// is consumed after it's written to the wire, so a retry needs its own copy.
	newReq := func() (*http.Request, error) {
		req, err := http.NewRequest(http.MethodPost, api.url.String(), bytes.NewReader(reqBodyJSON))
		if err != nil {
			return nil, err
		}
		if auth != "" && version >= 70 && !api.dsSettings.BasicAuthEnabled {
			req.Header.Add("Authorization", fmt.Sprintf("Bearer %s", auth))
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "Grafana/grafana-zabbix")
		return req, nil
	}

	response, err := makeHTTPRequest(ctx, api.httpClient, newReq)
	if err != nil {
		return nil, err
	}

	return handleAPIResult(response)
}

// requestWithArrayParams performs API request with parameters as an array
// This is used for methods that require an array of parameters instead of a map
// currently `token.generate` method
func (api *ZabbixAPI) requestWithArrayParams(ctx context.Context, method string, params []interface{}, auth string, version int) (json.RawMessage, error) {
	apiRequest := map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  method,
		"params":  params,
	}

	// Zabbix v7.0 and later deprecated `auth` parameter and replaced it with using Auth header.
	// In v7.0 with HTTP basic auth enabled (reverse proxy scenario), auth still needs to be in request body.
	if auth != "" && (version < 70 || (version <= 70 && api.dsSettings.BasicAuthEnabled)) {
		apiRequest["auth"] = auth
	}

	reqBodyJSON, err := json.Marshal(apiRequest)
	if err != nil {
		return nil, err
	}

	metrics.ZabbixAPIQueryTotal.WithLabelValues(method).Inc()

	if auth != "" && version > 70 && api.dsSettings.BasicAuthEnabled {
		return nil, backend.DownstreamErrorf("basic auth is not supported for Zabbix v7.2 and later")
	}

	// Build a fresh *http.Request for every attempt: the request body reader
	// is consumed after it's written to the wire, so a retry needs its own copy.
	newReq := func() (*http.Request, error) {
		req, err := http.NewRequest(http.MethodPost, api.url.String(), bytes.NewReader(reqBodyJSON))
		if err != nil {
			return nil, err
		}
		if auth != "" && version >= 70 && !api.dsSettings.BasicAuthEnabled {
			req.Header.Add("Authorization", fmt.Sprintf("Bearer %s", auth))
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "Grafana/grafana-zabbix")
		return req, nil
	}

	response, err := makeHTTPRequest(ctx, api.httpClient, newReq)
	if err != nil {
		return nil, err
	}

	return handleAPIResult(response)
}

// Login performs API authentication and returns authentication token.
func (api *ZabbixAPI) Login(ctx context.Context, username string, password string, version int) (string, error) {
	params := ZabbixAPIParams{
		"username": username,
		"password": password,
	}

	result, err := api.request(ctx, "user.login", params, "", version)
	if err != nil {
		return "", err
	}

	var auth string
	if err := json.Unmarshal(result, &auth); err != nil {
		return "", backend.DownstreamError(fmt.Errorf("could not read user.login response: %w", err))
	}
	return auth, nil
}

// Login method for Zabbix prior to 5.4
func (api *ZabbixAPI) LoginDeprecated(ctx context.Context, username string, password string, version int) (string, error) {
	params := ZabbixAPIParams{
		"user":     username,
		"password": password,
	}

	result, err := api.request(ctx, "user.login", params, "", version)
	if err != nil {
		return "", err
	}

	var auth string
	if err := json.Unmarshal(result, &auth); err != nil {
		return "", backend.DownstreamError(fmt.Errorf("could not read user.login response: %w", err))
	}
	return auth, nil
}

// Authenticate performs API authentication and sets authentication token.
func (api *ZabbixAPI) Authenticate(ctx context.Context, username string, password string, version int) error {
	auth, err := api.Login(ctx, username, password, version)
	if isDeprecatedUserParamError(err) {
		api.logger.Debug("user.login method error, switching to deprecated user parameter", "error", err)
		auth, err = api.LoginDeprecated(ctx, username, password, version)
		if err != nil {
			return err
		}
	} else if err != nil {
		return err
	}

	api.SetAuth(auth)
	return nil
}

// AuthenticateWithToken performs authentication with API token.
func (api *ZabbixAPI) AuthenticateWithToken(ctx context.Context, token string) error {
	if token == "" {
		return backend.DownstreamError(errors.New("API token is empty"))
	}
	api.SetAuth(token)
	return nil
}

// User is a Zabbix user returned by user.get
type User struct {
	ID       string `json:"userid"`
	Username string `json:"username"`
}

// GetUserByIdentity queries Zabbix for users by username or email
func (api *ZabbixAPI) GetUserByIdentity(ctx context.Context, field, value string, version int) ([]User, error) {
	params := map[string]interface{}{
		"filter": map[string]interface{}{
			field: value,
		},
		"output": "extend",
	}
	result, err := api.Request(ctx, "user.get", params, version)
	if err != nil {
		return nil, err
	}

	var users []User
	if err := json.Unmarshal(result, &users); err != nil {
		return nil, backend.DownstreamError(fmt.Errorf("could not read user.get response: %w", err))
	}
	return users, nil
}

// GenerateUserAPIToken generates or retrieves a Zabbix API token for a user
func (api *ZabbixAPI) GenerateUserAPIToken(ctx context.Context, userId string, userName string, version int) (string, error) {
	// Check for existing token with the desired name
	getParams := map[string]interface{}{
		"userids": userId,
		"output":  "extend",
		"filter": map[string]interface{}{
			"name": "Zabbix-Grafana-Token_" + userName,
		},
	}
	resp, err := api.Request(ctx, "token.get", getParams, version)
	if err != nil {
		return "", err
	}

	var existingTokens []struct {
		ID string `json:"tokenid"`
	}
	if err := json.Unmarshal(resp, &existingTokens); err != nil {
		return "", backend.DownstreamError(fmt.Errorf("could not read token.get response: %w", err))
	}

	var tokenId string
	if len(existingTokens) > 0 {
		// Token exists, use its tokenid
		tokenId = existingTokens[0].ID
		api.logger.Debug("found existing token", "tokenid", tokenId)
	} else {
		// Token does not exist, create a new one
		createParams := map[string]interface{}{
			"userid": userId,
			"name":   "Zabbix-Grafana-Token_" + userName,
		}

		createResp, err := api.Request(ctx, "token.create", createParams, version)
		if err != nil {
			return "", err
		}

		// token.create returns an object: {"tokenids": ["<id>"]}
		// json.Number accepts the id both as a string and as a number.
		var created struct {
			TokenIDs []json.Number `json:"tokenids"`
		}
		if err := json.Unmarshal(createResp, &created); err != nil {
			return "", backend.DownstreamError(fmt.Errorf("could not read token.create response: %w", err))
		}
		if len(created.TokenIDs) == 0 {
			return "", errors.New("failed to create Zabbix API token, tokenids array is empty")
		}

		tokenId = created.TokenIDs[0].String()
		if tokenId == "" {
			return "", errors.New("failed to create Zabbix API token, tokenid is empty")
		}
		api.logger.Debug("created new token", "tokenid", tokenId)
	}

	// Generate the actual token value
	genParams := []interface{}{
		tokenId,
	}
	genResp, err := api.RequestWithArrayParams(ctx, "token.generate", genParams, version)
	if err != nil {
		return "", err
	}

	var generated []struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(genResp, &generated); err != nil {
		return "", backend.DownstreamError(fmt.Errorf("could not read token.generate response: %w", err))
	}
	if len(generated) == 0 {
		return "", errors.New("failed to generate Zabbix API token, response is empty")
	}

	token := generated[0].Token
	if token == "" {
		return "", errors.New("failed to generate Zabbix API token, token string is empty")
	}

	api.logger.Debug("Generated token successfully")
	return token, nil
}

func isDeprecatedUserParamError(err error) bool {
	if err == nil {
		return false
	} else if strings.Contains(err.Error(), `unexpected parameter "user`) {
		return true
	}
	return false
}

// handleAPIResult returns the undecoded result of an API response, so that callers decode it only
// once, straight into the type they need. A missing result is returned as JSON null.
func handleAPIResult(response []byte) (json.RawMessage, error) {
	var resp struct {
		Error  json.RawMessage `json:"error"`
		Result json.RawMessage `json:"result"`
	}
	// Unlike json.Unmarshal, the decoder ignores anything that follows the JSON document.
	if err := json.NewDecoder(bytes.NewBuffer(response)).Decode(&resp); err != nil {
		return nil, backend.DownstreamError(err)
	}
	if resp.Error != nil {
		var apiError struct {
			Message string `json:"message"`
			Data    string `json:"data"`
		}
		if err := json.Unmarshal(resp.Error, &apiError); err != nil {
			return nil, backend.DownstreamError(fmt.Errorf("unexpected Zabbix API error format: %s", resp.Error))
		}
		return nil, backend.DownstreamError(fmt.Errorf("%s %s", apiError.Message, apiError.Data))
	}
	if resp.Result == nil {
		return json.RawMessage("null"), nil
	}
	return resp.Result, nil
}

// StatusError carries the actual upstream HTTP status code alongside the
// error, so callers outside this package (e.g. the resource handler backing
// the query-editor autocomplete) can report the real status instead of a
// generic 500 - which is what the frontend's retry-on-502/503/504 logic
// actually keys off of.
type StatusError struct {
	StatusCode int
	err        error
}

func (e *StatusError) Error() string {
	if e.err != nil {
		return e.err.Error()
	}
	return fmt.Sprintf("request failed, status: %d", e.StatusCode)
}
func (e *StatusError) Unwrap() error { return e.err }

// preResponseError marks a failure that happened before any response was
// received from the server - i.e. the request is guaranteed to never have
// reached it. Only these are safe to retry, even for non-idempotent calls
// like user.login or script.execute.
type preResponseError struct{ err error }

func (e *preResponseError) Error() string { return e.err.Error() }
func (e *preResponseError) Unwrap() error { return e.err }

// makeHTTPRequest performs the HTTP round trip, reusing pooled connections
// (no more forced req.Close=true - see doHTTPRequestOnce for why).
func makeHTTPRequest(ctx context.Context, httpClient *http.Client, newReq func() (*http.Request, error)) ([]byte, error) {
	body, err := doHTTPRequestOnce(ctx, httpClient, newReq)
	if err != nil && isRetryableConnError(err) {
		// The pooled connection was closed by the server/proxy in the small
		// window between Go picking it from the idle pool and writing the
		// request to it (classic keep-alive race, e.g. grafana-zabbix#1295).
		// Nothing reached the server in that case, so retrying once with a
		// brand-new connection is always safe, even for non-idempotent
		// calls like user.login.
		log.DefaultLogger.Debug("Retrying Zabbix API request after transient connection error", "error", err)
		body, err = doHTTPRequestOnce(ctx, httpClient, newReq)
	}
	if err != nil {
		if backend.IsDownstreamHTTPError(err) {
			return nil, backend.DownstreamError(err)
		}
		return nil, err
	}
	return body, nil
}

// isRetryableConnError reports whether err is a network-level failure that
// can only happen before the server ever saw the request (a stale pooled
// connection being closed right as it's reused), making a retry safe. Errors
// that happen while reading an already-received response (e.g. a truncated
// body after a 200) are deliberately excluded even though they can present
// the same io.EOF-shaped error - by then the server has already processed
// the call, so retrying could re-run a non-idempotent action.
func isRetryableConnError(err error) bool {
	var preErr *preResponseError
	if !errors.As(err, &preErr) {
		return false
	}
	return errors.Is(err, io.EOF) ||
		errors.Is(err, io.ErrUnexpectedEOF) ||
		errors.Is(err, syscall.ECONNRESET)
}

// doHTTPRequestOnce performs a single HTTP attempt. Connection-level errors
// (nothing received yet) are wrapped in preResponseError so the caller can
// decide whether a retry is safe; HTTP-status-level errors are classified
// here (and carry the real status via StatusError) since they're never retry
// candidates - the server has already responded by then.
func doHTTPRequestOnce(ctx context.Context, httpClient *http.Client, newReq func() (*http.Request, error)) ([]byte, error) {
	req, err := newReq()
	if err != nil {
		return nil, err
	}

	res, err := ctxhttp.Do(ctx, httpClient, req)
	if err != nil {
		return nil, &preResponseError{err: err}
	}
	defer func() {
		if err := res.Body.Close(); err != nil {
			log.DefaultLogger.Warn("Error closing response body", "error", err)
		}
	}()

	if res.StatusCode != http.StatusOK {
		statusErr := fmt.Errorf("request failed, status: %v", res.Status)
		if backend.ErrorSourceFromHTTPStatus(res.StatusCode) == backend.ErrorSourceDownstream {
			return nil, &StatusError{StatusCode: res.StatusCode, err: backend.DownstreamError(statusErr)}
		}

		return nil, &StatusError{StatusCode: res.StatusCode, err: statusErr}
	}

	// The server already sent a 200 and we're mid-body here - a read failure
	// (even an io.EOF-shaped one) is intentionally left unwrapped so
	// isRetryableConnError never matches it: the call has already been
	// processed by Zabbix, so it must not be retried.
	body, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, err
	}
	return body, nil
}
