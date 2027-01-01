package datasource

import (
	"context"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

const (
	// How far before the time range a value is searched. Items silent for longer stay without data.
	carryLastValueLookback = 7 * 24 * time.Hour
	// shortcut: history.get can't return one value per item, so each item costs one request. Raise the
	// limit if these requests start running in parallel.
	carryLastValueMaxItems = 100
)

// carryMaxGap returns the longest distance between two points that is regular collection and not a gap.
func carryMaxGap(item *zabbix.Item, useTrend bool) time.Duration {
	interval := parseItemUpdateInterval(item.Delay)
	if useTrend {
		hour := time.Hour
		interval = &hour
	}
	if interval == nil || *interval == 0 {
		return time.Second
	}
	return *interval * 3 / 2
}

// getValuesBeforeRange returns, for each item without a value at the start of the time range, its last earlier
// value placed at the start of the range. It also returns the number of items skipped because of the limit.
func (ds *ZabbixDatasourceInstance) getValuesBeforeRange(ctx context.Context, query *QueryModel, items []*zabbix.Item, history zabbix.History, trendValueType string) (zabbix.History, int, error) {
	from := query.TimeRange.From
	useTrend := ds.isUseTrend(query.TimeRange, query)
	before := backend.TimeRange{From: from.Add(-carryLastValueLookback), To: from.Add(-time.Second)}

	firstClock := make(map[string]int64, len(items))
	for _, point := range history {
		if clock, ok := firstClock[point.ItemID]; !ok || point.Clock < clock {
			firstClock[point.ItemID] = point.Clock
		}
	}

	missing := make([]*zabbix.Item, 0)
	for _, item := range items {
		clock, ok := firstClock[item.ID]
		if !ok || time.Unix(clock, 0).Sub(from) > carryMaxGap(item, useTrend) {
			missing = append(missing, item)
		}
	}
	if len(missing) == 0 {
		return nil, 0, nil
	}

	skipped := 0
	var found zabbix.History
	if useTrend {
		trend, err := ds.zabbix.GetTrend(ctx, missing, before)
		if err != nil {
			return nil, 0, err
		}
		found, err = convertTrendToHistory(trend, trendValueType)
		if err != nil {
			return nil, 0, err
		}
	} else {
		if len(missing) > carryLastValueMaxItems {
			skipped = len(missing) - carryLastValueMaxItems
			missing = missing[:carryLastValueMaxItems]
		}
		for _, item := range missing {
			point, err := ds.zabbix.GetLastHistoryPoint(ctx, item, before)
			if err != nil {
				return nil, 0, err
			}
			found = append(found, point...)
		}
	}

	last := make(map[string]zabbix.HistoryPoint, len(missing))
	for _, point := range found {
		if point.Clock >= last[point.ItemID].Clock {
			last[point.ItemID] = point
		}
	}

	values := make(zabbix.History, 0, len(last))
	for _, point := range last {
		point.Clock, point.NS = from.Unix(), 0
		values = append(values, point)
	}
	return values, skipped, nil
}
