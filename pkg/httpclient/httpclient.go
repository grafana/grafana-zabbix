package httpclient

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net/http"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

// New creates new HTTP client.
func New(ctx context.Context, dsInfo *backend.DataSourceInstanceSettings, timeout time.Duration) (*http.Client, error) {
	clientOptions, err := dsInfo.HTTPClientOptions(ctx)
	if err != nil {
		return nil, err
	}

	clientOptions.Timeouts.Timeout = timeout

	tlsSkipVerify, err := getTLSSkipVerify(dsInfo)
	if err != nil {
		return nil, err
	}

	clientOptions.ConfigureTLSConfig = func(opts httpclient.Options, tlsConfig *tls.Config) {
		// grafana-plugin-sdk-go has a bug and InsecureSkipVerify only set if TLS Client Auth enabled, so it should be set
		// manually here
		tlsConfig.InsecureSkipVerify = tlsSkipVerify
	}

	client, err := httpclient.New(clientOptions)
	if err != nil {
		log.DefaultLogger.Error("Failed to create HTTP client", err)
		return nil, err
	}

	return client, nil
}

func getTLSSkipVerify(ds *backend.DataSourceInstanceSettings) (bool, error) {
	var jsonData map[string]interface{}
	if err := json.Unmarshal(ds.JSONData, &jsonData); err != nil {
		return false, err
	}

	tlsSkipVerify, _ := jsonData["tlsSkipVerify"].(bool)
	return tlsSkipVerify, nil
}
