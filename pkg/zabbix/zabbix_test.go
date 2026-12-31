package zabbix

import (
	"context"
	"testing"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/settings"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var emptyParams = map[string]interface{}{}

func TestLogin(t *testing.T) {
	zabbixClient, _ := MockZabbixClient(BasicDatasourceInfo, `{"result":"secretauth"}`, 200)
	err := zabbixClient.Authenticate(context.Background())

	assert.NoError(t, err)
	assert.Equal(t, "secretauth", zabbixClient.api.GetAuth())
}

func TestLoginError(t *testing.T) {
	zabbixClient, _ := MockZabbixClient(BasicDatasourceInfo, `{"result":""}`, 500)
	err := zabbixClient.Authenticate(context.Background())

	assert.Error(t, err)
	assert.Equal(t, "", zabbixClient.api.GetAuth())
}

// If the web server drops the Authorization header, Zabbix accepts user.login
// but rejects every request that follows it.
func TestRequestReLogin(t *testing.T) {
	tests := []struct {
		name           string
		initialAuth    string
		rejections     int
		expectedLogins int
		expectedCalls  int
		expectError    bool
	}{
		{name: "expired session is renewed", initialAuth: "expired", rejections: 1, expectedLogins: 1, expectedCalls: 2},
		{name: "rejected again after re-login", initialAuth: "expired", rejections: 10, expectedLogins: 1, expectedCalls: 2, expectError: true},
		{name: "rejected after first login", initialAuth: "", rejections: 10, expectedLogins: 1, expectedCalls: 1, expectError: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			logins, calls := 0, 0
			zabbixClient := NewZabbixClientWithHandler(t, func(payload ApiRequestPayload) string {
				switch payload.Method {
				case "apiinfo.version":
					return `{"result":"7.0.0"}`
				case "user.login":
					logins++
					return `{"result":"session"}`
				default:
					calls++
					if calls <= tt.rejections {
						return `{"error":{"code":-32602,"message":"Invalid params.","data":"Not authorized."}}`
					}
					return `{"result":"ok"}`
				}
			})
			zabbixClient.api.SetAuth(tt.initialAuth)

			_, err := zabbixClient.Request(context.Background(), &ZabbixAPIRequest{Method: "hostgroup.get", Params: emptyParams})

			if tt.expectError {
				assert.ErrorContains(t, err, "Not authorized.")
			} else {
				assert.NoError(t, err)
			}
			assert.Equal(t, tt.expectedLogins, logins)
			assert.Equal(t, tt.expectedCalls, calls)
		})
	}
}

func TestZabbixAPIQuery(t *testing.T) {
	zabbixClient, _ := MockZabbixClient(BasicDatasourceInfo, `{"result":"test"}`, 200)
	resp, err := zabbixClient.Request(context.Background(), &ZabbixAPIRequest{Method: "test.get", Params: emptyParams})

	assert.NoError(t, err)

	result, err := resp.String()
	assert.NoError(t, err)
	assert.Equal(t, "test", result)
}

func TestCachedQuery(t *testing.T) {
	// Using methods with caching enabled
	query := &ZabbixAPIRequest{Method: "host.get", Params: emptyParams}
	zabbixClient, _ := MockZabbixClient(BasicDatasourceInfo, `{"result":"testOld"}`, 200)

	// Run query first time
	resp, err := zabbixClient.Request(context.Background(), query)

	assert.NoError(t, err)
	result, _ := resp.String()
	assert.Equal(t, "testOld", result)

	// Mock request with new value
	zabbixClient, _ = MockZabbixClientResponse(zabbixClient, `{"result":"testNew"}`, 200)
	// Should not run actual API query and return first result
	resp, err = zabbixClient.Request(context.Background(), query)

	assert.NoError(t, err)
	result, _ = resp.String()
	assert.Equal(t, "testOld", result)
}

func TestNonCachedQuery(t *testing.T) {
	// Using methods with caching disabled
	query := &ZabbixAPIRequest{Method: "history.get", Params: emptyParams}
	zabbixClient, _ := MockZabbixClient(BasicDatasourceInfo, `{"result":"testOld"}`, 200)

	// Run query first time
	resp, err := zabbixClient.Request(context.Background(), query)

	assert.NoError(t, err)
	result, _ := resp.String()
	assert.Equal(t, "testOld", result)

	// Mock request with new value
	zabbixClient, _ = MockZabbixClientResponse(zabbixClient, `{"result":"testNew"}`, 200)
	// Should not run actual API query and return first result
	resp, err = zabbixClient.Request(context.Background(), query)

	assert.NoError(t, err)
	result, _ = resp.String()
	assert.Equal(t, "testNew", result)
}

func TestServiceQueryIsNotCached(t *testing.T) {
	serviceCalls := 0
	zabbixClient := NewZabbixClientWithHandler(t, func(payload ApiRequestPayload) string {
		switch payload.Method {
		case "apiinfo.version":
			return `{"result":"6.4.0"}`
		case "service.get":
			serviceCalls++
			if serviceCalls == 1 {
				return `{"result":"statusOld"}`
			}
			return `{"result":"statusNew"}`
		default:
			return `{"result":null}`
		}
	})
	query := &ZabbixAPIRequest{Method: "service.get", Params: emptyParams}

	resp, err := zabbixClient.Request(context.Background(), query)
	assert.NoError(t, err)
	result, _ := resp.String()
	assert.Equal(t, "statusOld", result)

	resp, err = zabbixClient.Request(context.Background(), query)

	assert.NoError(t, err)
	result, _ = resp.String()
	assert.Equal(t, "statusNew", result)
	assert.Equal(t, 2, serviceCalls)
}

// TestVersionCacheDoesNotCollideWithAPIRequestCache covers a bug flagged in
// review: the version used to be cached under a ZabbixAPIRequest key in the
// same keyspace as regular *simplejson.Json API responses. A caller
// invoking apiinfo.version through the generic Request() path with the same
// key (e.g. &ZabbixAPIRequest{Method: "apiinfo.version"}, Params left nil -
// exactly what the version cache itself used to write under) would then
// read the cached string back, fail the *simplejson.Json type assertion,
// and silently get an empty object instead of the real version.
func TestVersionCacheDoesNotCollideWithAPIRequestCache(t *testing.T) {
	zabbixClient := NewZabbixClientWithHandler(t, func(payload ApiRequestPayload) string {
		if payload.Method == "apiinfo.version" {
			return `{"result":"6.4.5"}`
		}
		return `{"result":"ok"}`
	})

	version, err := zabbixClient.GetFullVersion(context.Background())
	assert.NoError(t, err)
	assert.Equal(t, "6.4.5", version)

	resp, err := zabbixClient.Request(context.Background(), &ZabbixAPIRequest{Method: "apiinfo.version"})
	assert.NoError(t, err)

	result, err := resp.String()
	assert.NoError(t, err)
	assert.Equal(t, "6.4.5", result, "apiinfo.version routed through Request() must return the real version, not an empty object from a cache-type collision")
}

func TestVersionIsCachedAcrossRequests(t *testing.T) {
	versionCalls := 0
	zabbixClient := NewZabbixClientWithHandler(t, func(payload ApiRequestPayload) string {
		switch payload.Method {
		case "apiinfo.version":
			versionCalls++
			return `{"result":"6.4.0"}`
		default:
			return `{"result":"ok"}`
		}
	})

	// Every Request() internally checks the API version to pick the right
	// dialect. Before the fix, that meant a live apiinfo.version HTTP call
	// on every single Request() - doubling the load sent to Zabbix.
	for i := 0; i < 5; i++ {
		_, err := zabbixClient.Request(context.Background(), &ZabbixAPIRequest{Method: "history.get", Params: emptyParams})
		assert.NoError(t, err)
	}

	assert.Equal(t, 1, versionCalls, "apiinfo.version should be fetched once and cached, not on every Request()")
}

func TestItemTagCache(t *testing.T) {
	callCount := 0
	zabbixClient := NewZabbixClientWithHandler(t, func(payload ApiRequestPayload) string {
		switch payload.Method {
		case "apiinfo.version":
			return `{"result":"6.4.0"}`
		case "item.get":
			callCount++
			if callCount == 1 {
				return `{"result":[{"itemid":"1","name":"test1"}]}`
			}
			return `{"result":[{"itemid":"2","name":"test2"}]}`
		default:
			return `{"result":null}`
		}
	})
	// tag filtering is on >= 54 version
	zabbixClient.settings.AuthType = settings.AuthTypeToken
	items, err := zabbixClient.GetAllItems(
		context.Background(),
		nil,
		nil,
		"num",
		false,
		"Application: test, interface: test",
		false, // do not select last value
	)

	assert.NoError(t, err)
	if assert.Len(t, items, 1) {
		item := items[0]
		assert.Equal(t, "1", item.ID)
		assert.Equal(t, "test1", item.Name)
	}

	zabbixClient, _ = MockZabbixClientResponse(
		zabbixClient,
		// intentionally different response to test if the cache hits
		`{"result":[{"itemid":"2","name":"test2"}]}`,
		200,
	)
	zabbixClient.api.SetAuth("test")
	items, err = zabbixClient.GetAllItems(
		context.Background(),
		nil,
		nil,
		"num",
		false,
		// change tag order
		"interface: test, Application: test",
		false, // do not select last value
	)

	assert.NoError(t, err)
	if assert.Len(t, items, 1) {
		item := items[0]
		// test if it still uses cached response
		assert.Equal(t, "1", item.ID)
		assert.Equal(t, "test1", item.Name)
	}
}

func TestGetItemsWithLastValue_WithHostTags(t *testing.T) {
	var hostGetParams map[string]interface{}
	client := NewZabbixClientWithHandler(t, func(payload ApiRequestPayload) string {
		switch payload.Method {
		case "apiinfo.version":
			return `{"result":"7.0.0"}`
		case "hostgroup.get":
			return `{"result":[{"groupid":"1","name":"Servers"}]}`
		case "host.get":
			hostGetParams = payload.Params
			return `{"result":[{"hostid":"10","name":"web01"}]}`
		case "item.get":
			return `{"result":[{"itemid":"100","name":"CPU utilization","lastvalue":"5","lastclock":"1700000000"}]}`
		}
		return `{"result":null}`
	})

	hostTags := []HostTagFilter{{Tag: "env", Value: "prod", Operator: "1"}}
	items, err := client.GetItemsWithLastValue(context.Background(), "Servers", "/.*/", "", "", "/CPU/", "num", hostTags, "2")
	require.NoError(t, err)
	require.Len(t, items, 1)

	require.NotNil(t, hostGetParams, "host.get must be called")
	assert.EqualValues(t, 2, hostGetParams["evaltype"])
	tags, ok := hostGetParams["tags"].([]interface{})
	require.True(t, ok, "host tag filters must be sent to host.get")
	require.Len(t, tags, 1)
	assert.Equal(t, "env", tags[0].(map[string]interface{})["tag"])
}
