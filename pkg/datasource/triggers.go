package datasource

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
)

var triggerSeverityNames = [6]string{"Not classified", "Information", "Warning", "Average", "High", "Disaster"}

type triggersQuery struct {
	CountTriggersBy string          `json:"countTriggersBy"`
	Group           QueryFilter     `json:"group"`
	Host            QueryFilter     `json:"host"`
	Application     QueryFilter     `json:"application"`
	ItemTag         QueryFilter     `json:"itemTag"`
	Item            QueryFilter     `json:"item"`
	Proxy           QueryFilter     `json:"proxy"`
	Trigger         QueryFilter     `json:"trigger"`
	Tags            QueryFilter     `json:"tags"`
	Options         triggersOptions `json:"options"`
	Triggers        struct {
		MinSeverity int  `json:"minSeverity"`
		Count       bool `json:"count"`
	} `json:"triggers"`
}

type triggersOptions struct {
	MinSeverity       *int  `json:"minSeverity"`
	Acknowledged      *int  `json:"acknowledged"`
	Count             bool  `json:"count"`
	UseTimeRange      bool  `json:"useTimeRange"`
	Severities        []int `json:"severities"`
	Limit             int   `json:"limit"`
	ShowDisabledItems bool  `json:"showDisabledItems"`
}

// readTriggersQuery applies the query migrations of src/datasource/migrations.ts that change triggers queries.
func readTriggersQuery(q backend.DataQuery) (triggersQuery, error) {
	var query triggersQuery
	if err := json.Unmarshal(q.JSON, &query); err != nil {
		return query, backend.DownstreamError(fmt.Errorf("could not read triggers query: %w", err))
	}
	if query.Triggers.MinSeverity != 0 {
		minSeverity := query.Triggers.MinSeverity
		query.Options.MinSeverity = &minSeverity
	}
	if query.Triggers.Count {
		query.Options.Count = true
	}
	return query, nil
}

func (ds *ZabbixDatasourceInstance) queryTriggers(ctx context.Context, q backend.DataQuery) ([]*data.Frame, error) {
	query, err := readTriggersQuery(q)
	if err != nil {
		return nil, err
	}
	version, err := ds.zabbix.GetVersion(ctx)
	if err != nil {
		return nil, err
	}

	hosts, err := ds.zabbix.GetHosts(ctx, query.Group.Filter, query.Host.Filter, nil, "")
	if err != nil || len(hosts) == 0 {
		return nil, err
	}
	opts := zabbix.TriggerAlertsOptions{
		HostIDs:      make([]string, 0, len(hosts)),
		MinSeverity:  query.Options.MinSeverity,
		Acknowledged: query.Options.Acknowledged,
		Count:        query.Options.Count,
	}
	for _, h := range hosts {
		opts.HostIDs = append(opts.HostIDs, h.ID)
	}
	if query.Application.Filter != "" && version < 54 {
		apps, err := ds.zabbix.GetApps(ctx, query.Group.Filter, query.Host.Filter, query.Application.Filter, nil, "")
		if err != nil {
			return nil, err
		}
		for _, a := range apps {
			opts.ApplicationIDs = append(opts.ApplicationIDs, a.ID)
		}
	}
	timeFrom, timeTo := q.TimeRange.From.Unix(), q.TimeRange.To.Unix()
	if query.Options.UseTimeRange {
		opts.TimeFrom, opts.TimeTill = timeFrom, timeTo
	}

	groups, err := ds.zabbix.GetGroups(ctx, query.Group.Filter)
	if err != nil {
		return nil, err
	}

	var alerts zabbix.TriggerAlerts
	switch query.CountTriggersBy {
	case "items":
		opts.ItemIDs, err = ds.zabbix.GetTriggerItemIDs(ctx, zabbix.TriggerItemsFilter{
			Group:        query.Group.Filter,
			Host:         query.Host.Filter,
			ItemTag:      query.ItemTag.Filter,
			Item:         query.Item.Filter,
			ShowDisabled: query.Options.ShowDisabledItems,
		})
		if err != nil || len(opts.ItemIDs) == 0 {
			return nil, err
		}
		alerts, err = ds.zabbix.GetHostItemAlerts(ctx, opts)
		if err != nil {
			return nil, err
		}
	case "problems":
		opts.TriggerIDs, err = ds.problemTriggerIDs(ctx, query, version, timeFrom, timeTo)
		if err != nil {
			return nil, err
		}
		alerts, err = ds.zabbix.GetHostProblemAlerts(ctx, opts)
		if err != nil {
			return nil, err
		}
	default:
		opts.Tags = legacyTagParams(query.Tags.Filter)
		alerts, err = ds.zabbix.GetHostAlerts(ctx, opts)
		if err != nil {
			return nil, err
		}
	}
	return []*data.Frame{triggersFrame(alerts, groups, q.RefID, timeTo)}, nil
}

func (ds *ZabbixDatasourceInstance) problemTriggerIDs(ctx context.Context, query triggersQuery, version int, timeFrom, timeTo int64) ([]string, error) {
	opts := zabbix.ProblemsOptions{
		Tags:  legacyTagParams(query.Tags.Filter),
		Limit: query.Options.Limit,
	}
	if ack := query.Options.Acknowledged; ack != nil && (*ack == 0 || *ack == 1) {
		acknowledged := *ack == 1
		opts.Acknowledged = &acknowledged
	}
	if minSeverity := query.Options.MinSeverity; minSeverity != nil && *minSeverity != 0 {
		opts.Severities = []int{}
		for severity := 0; severity <= 5; severity++ {
			if severity >= *minSeverity && (query.Options.Severities == nil || slices.Contains(query.Options.Severities, severity)) {
				opts.Severities = append(opts.Severities, severity)
			}
		}
	}
	if query.Options.UseTimeRange {
		opts.TimeFrom, opts.TimeTill = timeFrom, timeTo
	}
	if query.Group.Filter != "" {
		groups, err := ds.zabbix.GetGroups(ctx, query.Group.Filter)
		if err != nil {
			return nil, err
		}
		opts.GroupIDs = make([]string, 0, len(groups))
		for _, g := range groups {
			opts.GroupIDs = append(opts.GroupIDs, g.ID)
		}
	}
	if query.Host.Filter != "" && query.Host.Filter != "/.*/" {
		hosts, err := ds.zabbix.GetHosts(ctx, query.Group.Filter, query.Host.Filter, nil, "")
		if err != nil {
			return nil, err
		}
		opts.HostIDs = make([]string, 0, len(hosts))
		for _, h := range hosts {
			opts.HostIDs = append(opts.HostIDs, h.ID)
		}
	}
	if query.Application.Filter != "" && version < 54 {
		apps, err := ds.zabbix.GetApps(ctx, query.Group.Filter, query.Host.Filter, query.Application.Filter, nil, "")
		if err != nil {
			return nil, err
		}
		opts.ApplicationIDs = make([]string, 0, len(apps))
		for _, a := range apps {
			opts.ApplicationIDs = append(opts.ApplicationIDs, a.ID)
		}
	}

	zbxProblems, err := ds.zabbix.GetProblems(ctx, opts)
	if err != nil {
		return nil, err
	}
	zbxProblems, err = zabbix.FilterProblemsByName(ctx, zbxProblems, query.Trigger.Filter)
	if err != nil {
		return nil, err
	}
	triggerIDs := []string{}
	if len(zbxProblems) == 0 {
		return triggerIDs, nil
	}

	objectIDs := make([]string, 0, len(zbxProblems))
	for _, p := range zbxProblems {
		objectIDs = append(objectIDs, p.ObjectID)
	}
	triggers, err := ds.zabbix.GetTriggersByIDs(ctx, objectIDs, true)
	if err != nil {
		return nil, err
	}
	problems, err := ds.filterProblemsByProxy(ctx, joinProblemsWithTriggers(zbxProblems, triggers, true), query.Proxy.Filter)
	if err != nil {
		return nil, err
	}
	for _, p := range problems {
		triggerIDs = append(triggerIDs, p.TriggerID)
	}
	return triggerIDs, nil
}

// triggersFrame returns the trigger count, or one row of counts per severity for each of groups.
func triggersFrame(alerts zabbix.TriggerAlerts, groups []zabbix.Group, refID string, timeTo int64) *data.Frame {
	if alerts.Count != nil {
		frame := data.NewFrame("Count "+refID,
			data.NewField("Time", nil, []time.Time{time.Unix(timeTo, 0)}),
			data.NewField("Value", nil, []float64{*alerts.Count}),
		)
		frame.RefID = refID
		return frame
	}

	stats := map[string]*[6]int64{}
	for _, t := range alerts.Triggers {
		priority, err := strconv.Atoi(t.Priority)
		for _, g := range t.Groups {
			if stats[g.Name] == nil {
				stats[g.Name] = &[6]int64{}
			}
			if err == nil && priority >= 0 && priority <= 5 {
				stats[g.Name][priority]++
			}
		}
	}

	names := make([]string, 0, len(groups))
	var counts [6][]int64
	for severity := range counts {
		counts[severity] = make([]int64, 0, len(groups))
	}
	for _, g := range groups {
		names = append(names, g.Name)
		for severity := range counts {
			var count int64
			if s := stats[g.Name]; s != nil {
				count = s[severity]
			}
			counts[severity] = append(counts[severity], count)
		}
	}

	fields := data.Fields{data.NewField("Host group", nil, names)}
	var noDecimals uint16
	for severity := 5; severity >= 0; severity-- {
		field := data.NewField(triggerSeverityNames[severity], nil, counts[severity])
		field.Config = &data.FieldConfig{Unit: "none", Decimals: &noDecimals}
		fields = append(fields, field)
	}
	frame := data.NewFrame("Triggers "+refID, fields...)
	frame.RefID = refID
	return frame
}
