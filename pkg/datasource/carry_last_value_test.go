package datasource

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const carryFrom, carryTo = int64(1700000000), int64(1700010800)

func carryQuery(carry bool) *QueryModel {
	return &QueryModel{
		QueryType:     MODE_ITEMID,
		ItemIDs:       "1",
		Options:       QueryOptions{CarryLastValue: carry, UseTrends: "false"},
		TimeRange:     backend.TimeRange{From: time.Unix(carryFrom, 0), To: time.Unix(carryTo, 0)},
		MaxDataPoints: 1000,
		Interval:      10 * time.Second,
	}
}

// carryDatasource returns inRange for the panel range and previous for the single-value lookups before it.
func carryDatasource(t *testing.T, itemCount int, inRange, previous string, lookups *int) *ZabbixDatasourceInstance {
	ds := MockZabbixDataSource("", 200)
	ds.zabbix = zabbix.NewZabbixClientWithHandler(t, func(payload zabbix.ApiRequestPayload) string {
		switch payload.Method {
		case "apiinfo.version":
			return `{"result":"7.0.0"}`
		case "item.get":
			items := make([]string, 0, itemCount)
			for i := 1; i <= itemCount; i++ {
				items = append(items, fmt.Sprintf(`{"itemid":"%d","name":"Item %d","key_":"k","value_type":"3","delay":"1m","hosts":[{"hostid":"10","name":"web01"}]}`, i, i))
			}
			return `{"result":[` + strings.Join(items, ",") + `]}`
		case "history.get":
			if payload.Params["limit"] == nil {
				return `{"result":` + inRange + `}`
			}
			*lookups++
			assert.Equal(t, "DESC", payload.Params["sortorder"])
			assert.Equal(t, float64(carryFrom-1), payload.Params["time_till"])
			assert.Equal(t, float64(carryFrom-7*24*3600), payload.Params["time_from"])
			return `{"result":` + previous + `}`
		}
		return `{"result":null}`
	})
	return ds
}

func framePoints(frame *data.Frame) map[int64]float64 {
	points := map[int64]float64{}
	for i := 0; i < frame.Rows(); i++ {
		if v := frame.Fields[1].At(i).(*float64); v != nil {
			points[frame.Fields[0].At(i).(time.Time).Unix()] = *v
		}
	}
	return points
}

func TestCarryLastValue(t *testing.T) {
	const previous = `[{"itemid":"1","clock":"1699990000","value":"4","ns":"0"}]`

	t.Run("no value in the range", func(t *testing.T) {
		lookups := 0
		ds := carryDatasource(t, 1, `[]`, previous, &lookups)
		frames, err := ds.queryItemIdData(context.Background(), carryQuery(true))
		require.NoError(t, err)
		require.Len(t, frames, 1)
		assert.Equal(t, map[int64]float64{carryFrom: 4, carryTo: 4}, framePoints(frames[0]))
	})

	t.Run("a change inside the range", func(t *testing.T) {
		lookups := 0
		ds := carryDatasource(t, 1, `[{"itemid":"1","clock":"1700003600","value":"9","ns":"0"}]`, previous, &lookups)
		frames, err := ds.queryItemIdData(context.Background(), carryQuery(true))
		require.NoError(t, err)
		require.Len(t, frames, 1)
		assert.Equal(t, map[int64]float64{carryFrom: 4, 1700003599: 4, 1700003600: 9, carryTo: 9}, framePoints(frames[0]))
	})

	t.Run("no lookup when the item already has a value at the start", func(t *testing.T) {
		lookups := 0
		ds := carryDatasource(t, 1, `[{"itemid":"1","clock":"1700000030","value":"9","ns":"0"}]`, previous, &lookups)
		_, err := ds.queryItemIdData(context.Background(), carryQuery(true))
		require.NoError(t, err)
		assert.Zero(t, lookups)
	})

	t.Run("off by default", func(t *testing.T) {
		lookups := 0
		ds := carryDatasource(t, 1, `[]`, previous, &lookups)
		frames, err := ds.queryItemIdData(context.Background(), carryQuery(false))
		require.NoError(t, err)
		assert.Empty(t, frames)
		assert.Zero(t, lookups)
	})

	t.Run("does not extend past the current time", func(t *testing.T) {
		lookups := 0
		ds := carryDatasource(t, 1, `[]`, `[{"itemid":"1","clock":"1","value":"4","ns":"0"}]`, &lookups)
		query := carryQuery(true)
		query.TimeRange.To = time.Now().Add(24 * time.Hour)
		frames, err := ds.queryItemIdData(context.Background(), query)
		require.NoError(t, err)
		require.Len(t, frames, 1)
		last := frames[0].Fields[0].At(frames[0].Rows() - 1).(time.Time)
		assert.WithinDuration(t, time.Now(), last, time.Minute)
	})

	t.Run("downsampling leaves no gaps", func(t *testing.T) {
		lookups := 0
		ds := carryDatasource(t, 1, `[{"itemid":"1","clock":"1700003600","value":"9","ns":"0"}]`, previous, &lookups)
		query := carryQuery(true)
		query.MaxDataPoints = 3
		query.Interval = 10 * time.Minute
		frames, err := ds.queryItemIdData(context.Background(), query)
		require.NoError(t, err)
		require.Len(t, frames, 1)
		assert.Greater(t, frames[0].Rows(), 10)
		assert.Len(t, framePoints(frames[0]), frames[0].Rows())
	})

	t.Run("warns when there are too many items to look up", func(t *testing.T) {
		lookups := 0
		ds := carryDatasource(t, 130, `[]`, previous, &lookups)
		frames, err := ds.queryItemIdData(context.Background(), carryQuery(true))
		require.NoError(t, err)
		assert.Equal(t, 100, lookups)
		require.NotEmpty(t, frames)
		require.NotNil(t, frames[0].Meta)
		require.Len(t, frames[0].Meta.Notices, 1)
		assert.Contains(t, frames[0].Meta.Notices[0].Text, "30 items")
	})

	t.Run("trends use the previous trend values", func(t *testing.T) {
		ds := MockZabbixDataSource("", 200)
		ds.zabbix = zabbix.NewZabbixClientWithHandler(t, func(payload zabbix.ApiRequestPayload) string {
			switch payload.Method {
			case "apiinfo.version":
				return `{"result":"7.0.0"}`
			case "item.get":
				return `{"result":[{"itemid":"1","name":"Item 1","key_":"k","value_type":"3","delay":"1m","hosts":[{"hostid":"10","name":"web01"}]}]}`
			case "trend.get":
				if payload.Params["time_from"] == float64(carryFrom) {
					return `{"result":[]}`
				}
				// trend.get returns rows in no guaranteed order
				return `{"result":[{"itemid":"1","clock":"1699999200","value_avg":"7"},{"itemid":"1","clock":"1699900000","value_avg":"2"}]}`
			}
			t.Errorf("unexpected request: %s", payload.Method)
			return `{"result":null}`
		})
		query := carryQuery(true)
		query.Options.UseTrends = "true"
		frames, err := ds.queryItemIdData(context.Background(), query)
		require.NoError(t, err)
		require.Len(t, frames, 1)
		assert.Equal(t, map[int64]float64{carryFrom: 7, carryTo: 7}, framePoints(frames[0]))
	})
}
