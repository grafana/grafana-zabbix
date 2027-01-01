package datasource

import (
	"context"
	"net/http"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
)

const userHeaderName = "X-Grafana-User"

// withUserHeader makes the requests sent to Zabbix with the returned context carry
// the login of the Grafana user. Grafana adds the header to the plugin request only
// when send_user_header is enabled, so an empty incoming header means "don't send".
func withUserHeader(ctx context.Context, incomingHeader string) context.Context {
	user := backend.UserFromContext(ctx)
	if incomingHeader == "" || user == nil || user.Login == "" {
		return ctx
	}

	// Browsers can set any header on resource calls, so take the login from the
	// user Grafana authenticated and never from the incoming header.
	login := user.Login
	return httpclient.WithContextualMiddleware(ctx, httpclient.MiddlewareFunc(
		func(_ httpclient.Options, next http.RoundTripper) http.RoundTripper {
			return httpclient.RoundTripperFunc(func(req *http.Request) (*http.Response, error) {
				req.Header.Set(userHeaderName, login)
				return next.RoundTrip(req)
			})
		}))
}
