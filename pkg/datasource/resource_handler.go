package datasource

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbixapi"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

// Resource handler describes handlers for the resources populated by plugin in plugin.go, like:
// mux.HandleFunc("/", ds.RootHandler)
// mux.HandleFunc("/zabbix-api", ds.ZabbixAPIHandler)

func (ds *ZabbixDatasource) RootHandler(rw http.ResponseWriter, req *http.Request) {
	ds.logger.Debug("Received resource call", "url", req.URL.String(), "method", req.Method)

	// "/" is the mux catch-all; reject anything but the literal root path.
	if req.URL.Path != "/" {
		ds.logger.Error("Rejected resource call to an unsupported path", "path", req.URL.Path, "method", req.Method)
		writeError(rw, http.StatusForbidden, ErrUnsupportedResourcePath)
		return
	}

	_, err := rw.Write([]byte("Hello from Zabbix data source!"))
	if err != nil {
		ds.logger.Warn("Error writing response")
	}

	rw.WriteHeader(http.StatusOK)
}

func (ds *ZabbixDatasource) ZabbixAPIHandler(rw http.ResponseWriter, req *http.Request) {
	if !isAllowedResourcePath(req.Method, req.URL.Path) {
		ds.logger.Warn("Rejected resource call to an unsupported path/method", "path", req.URL.Path, "method", req.Method)
		writeError(rw, http.StatusForbidden, ErrUnsupportedResourcePath)
		return
	}

	body, err := io.ReadAll(req.Body)
	defer func() {
		if err := req.Body.Close(); err != nil {
			log.DefaultLogger.Warn("Error closing request body", "error", err)
		}
	}()
	if err != nil || len(body) == 0 {
		writeError(rw, http.StatusBadRequest, err)
		return
	}

	var reqData ZabbixAPIResourceRequest
	err = json.Unmarshal(body, &reqData)
	if err != nil {
		ds.logger.Error("Cannot unmarshal request", "error", err.Error())
		writeError(rw, http.StatusInternalServerError, err)
		return
	}

	// Validate API method is allowed (guardrail)
	if err := ValidateAPIMethod(reqData.Method); err != nil {
		ds.logger.Warn("Blocked API method", "method", reqData.Method)
		writeError(rw, http.StatusForbidden, err)
		return
	}

	ctx := req.Context()
	pluginCxt := backend.PluginConfigFromContext(ctx)
	dsInstance, err := ds.getDSInstance(ctx, pluginCxt)
	if err != nil {
		ds.logger.Error("Error loading datasource", "error", err)
		writeError(rw, http.StatusInternalServerError, err)
		return
	}

	// Block mutating methods (script.execute, event.acknowledge) for callers
	// whose Grafana role is too low, before anything reaches Zabbix.
	role := ""
	if user := backend.UserFromContext(ctx); user != nil {
		role = user.Role
	}
	if err := authorizeAPIMethod(reqData.Method, role, dsInstance.Settings.DisableReadOnlyUsersAck); err != nil {
		ds.logger.Warn("Blocked method for insufficient role", "method", reqData.Method, "role", role)
		writeError(rw, http.StatusForbidden, err)
		return
	}

	// Apply per-user authentication with caching. The returned context carries
	// the resolved per-user token and must be used for the query below.
	ctx, err = ds.applyPerUserAuth(ctx, dsInstance, pluginCxt.DataSourceInstanceSettings.UID)
	if err != nil {
		ds.logger.Error("Per-user authentication failed", "error", err)
		writeError(rw, http.StatusForbidden, err)
		return
	}

	apiReq := &zabbix.ZabbixAPIRequest{Method: reqData.Method, Params: reqData.Params}

	// Bound resource calls (metric-picker autocomplete: groups/hosts/items/apps)
	// with the same query timeout used for regular metric queries in
	// QueryData (see datasource.go), so a slow/overloaded Zabbix can't hang
	// this call indefinitely and trip Grafana's own outer gateway timeout.
	// Derived from ctx so the per-user auth token is preserved.
	queryTimeout := dsInstance.Settings.QueryTimeout
	if queryTimeout <= 0 {
		queryTimeout = 60 * time.Second
	}
	resourceCtx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()

	result, err := dsInstance.ZabbixAPIQuery(resourceCtx, apiReq)
	if err != nil {
		ds.logger.Error("Zabbix API request error", "error", err)
		// Surface the real upstream status (e.g. 502/503/504 from an
		// overloaded Zabbix) instead of always reporting 500, so the
		// frontend's retry-on-transient-error logic (which keys off the
		// actual HTTP status of this response) has something to match.
		writeError(rw, statusCodeFromError(err, http.StatusInternalServerError), err)
		return
	}

	writeResponse(rw, result)
}

func (ds *ZabbixDatasource) DBConnectionPostProcessingHandler(rw http.ResponseWriter, req *http.Request) {
	if !isAllowedResourcePath(req.Method, req.URL.Path) {
		ds.logger.Error("Rejected resource call to an unsupported path/method", "path", req.URL.Path, "method", req.Method)
		writeError(rw, http.StatusForbidden, ErrUnsupportedResourcePath)
		return
	}

	body, err := io.ReadAll(req.Body)
	defer func() {
		if err := req.Body.Close(); err != nil {
			log.DefaultLogger.Warn("Error closing request body", "error", err)
		}
	}()
	if err != nil || len(body) == 0 {
		writeError(rw, http.StatusBadRequest, err)
		return
	}

	var reqData DBConnectionPostProcessingRequest
	err = json.Unmarshal(body, &reqData)
	if err != nil {
		ds.logger.Error("Cannot unmarshal request", "error", err.Error())
		writeError(rw, http.StatusInternalServerError, err)
		return
	}

	ctx := req.Context()
	pluginCxt := backend.PluginConfigFromContext(ctx)
	dsInstance, err := ds.getDSInstance(ctx, pluginCxt)
	if err != nil {
		ds.logger.Error("Error loading datasource", "error", err)
		writeError(rw, http.StatusInternalServerError, err)
		return
	}

	// Apply per-user authentication with caching. The returned context carries
	// the resolved per-user token and must be used for the processing below.
	ctx, err = ds.applyPerUserAuth(ctx, dsInstance, pluginCxt.DataSourceInstanceSettings.UID)
	if err != nil {
		ds.logger.Error("Per-user authentication failed", "error", err)
		writeError(rw, http.StatusForbidden, err)
		return
	}

	reqData.Query.TimeRange.From = time.Unix(reqData.TimeRange.From, 0)
	reqData.Query.TimeRange.To = time.Unix(reqData.TimeRange.To, 0)

	frames, err := dsInstance.applyDataProcessing(ctx, &reqData.Query, reqData.Series, true)
	if err != nil {
		writeError(rw, http.StatusInternalServerError, err)
	}

	resultJson, err := json.Marshal(frames)
	if err != nil {
		writeError(rw, http.StatusInternalServerError, err)
	}

	rw.Header().Add("Content-Type", "application/json")
	rw.WriteHeader(http.StatusOK)

	_, err = rw.Write(resultJson)
	if err != nil {
		ds.logger.Warn("Error writing response")
	}

}

// FeatureFlagsHandler returns the flags that frontend-only queries depend on, since the
// frontend has no OpenFeature client of its own.
func (ds *ZabbixDatasource) FeatureFlagsHandler(rw http.ResponseWriter, req *http.Request) {
	if !isAllowedResourcePath(req.Method, req.URL.Path) {
		ds.logger.Warn("Rejected resource call to an unsupported path/method", "path", req.URL.Path, "method", req.Method)
		writeError(rw, http.StatusForbidden, ErrUnsupportedResourcePath)
		return
	}

	writeResponse(rw, &ZabbixAPIResourceResponse{
		Result: map[string]bool{"metricsDataplane": isMetricsDataplaneEnabled(req.Context())},
	})
}

func writeResponse(rw http.ResponseWriter, result *ZabbixAPIResourceResponse) {
	resultJson, err := json.Marshal(*result)
	if err != nil {
		writeError(rw, http.StatusInternalServerError, err)
	}

	rw.Header().Add("Content-Type", "application/json")
	rw.WriteHeader(http.StatusOK)

	_, err = rw.Write(resultJson)
	if err != nil {
		log.DefaultLogger.Warn("Error writing response")
	}
}

// statusCodeFromError extracts the upstream HTTP status code carried by a
// *zabbixapi.StatusError, if any, falling back to fallback otherwise.
func statusCodeFromError(err error, fallback int) int {
	var statusErr *zabbixapi.StatusError
	if errors.As(err, &statusErr) {
		return statusErr.StatusCode
	}
	return fallback
}

func writeError(rw http.ResponseWriter, statusCode int, err error) {
	data := make(map[string]interface{})

	data["error"] = http.StatusText(statusCode)
	if err != nil {
		data["message"] = err.Error()
	} else {
		data["message"] = "empty request body"
	}

	var b []byte
	if b, err = json.Marshal(data); err != nil {
		rw.WriteHeader(statusCode)
		return
	}

	rw.Header().Add("Content-Type", "application/json")
	rw.WriteHeader(statusCode)

	_, err = rw.Write(b)
	if err != nil {
		log.DefaultLogger.Warn("Error writing response")
	}
}
