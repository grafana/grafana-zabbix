package zabbix

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
)

// AlertTrigger is a trigger in the problem state from trigger.get, with its last event.
type AlertTrigger struct {
	Priority   string          `json:"priority"`
	Groups     []Group         `json:"groups"`
	HostGroups []Group         `json:"hostgroups"`
	LastEvent  json.RawMessage `json:"lastEvent"`
}

// lastEventAcknowledged returns "" when the trigger has no last event, which Zabbix returns as an empty array.
func (t AlertTrigger) lastEventAcknowledged() string {
	var event struct {
		Acknowledged string `json:"acknowledged"`
	}
	if err := json.Unmarshal(t.LastEvent, &event); err != nil {
		return ""
	}
	return event.Acknowledged
}

// TriggerAlerts is the result of a trigger count request: the triggers, or only their count in count mode.
type TriggerAlerts struct {
	Triggers []AlertTrigger
	Count    *float64
}

// TriggerAlertsOptions holds the filters of a trigger count request.
type TriggerAlertsOptions struct {
	HostIDs        []string
	ApplicationIDs []string
	ItemIDs        []string
	TriggerIDs     []string
	MinSeverity    *int
	Acknowledged   *int
	Count          bool
	Tags           []ProblemTagParam
	TimeFrom       int64
	TimeTill       int64
}

// GetHostAlerts returns the triggers in the problem state on the given hosts.
func (ds *Zabbix) GetHostAlerts(ctx context.Context, opts TriggerAlertsOptions) (TriggerAlerts, error) {
	params := triggerAlertsParams(opts, []string{"hostid", "host", "name"})
	if len(opts.Tags) > 0 {
		params["tags"] = opts.Tags
		params["evaltype"] = 0
	}
	countOutput := opts.Count && !isAcknowledged(opts.Acknowledged, 1)
	if countOutput && isAcknowledged(opts.Acknowledged, 0) {
		params["withLastEventUnacknowledged"] = true
	}
	return ds.getTriggerAlerts(ctx, params, opts, countOutput)
}

// GetHostItemAlerts returns the triggers in the problem state that use the given items.
func (ds *Zabbix) GetHostItemAlerts(ctx context.Context, opts TriggerAlertsOptions) (TriggerAlerts, error) {
	params := triggerAlertsParams(opts, []string{"host", "name"})
	params["selectItems"] = []string{"name", "key_"}
	if len(opts.ItemIDs) > 0 {
		params["itemids"] = opts.ItemIDs
	}
	countOutput := opts.Count && !isAcknowledged(opts.Acknowledged, 1)
	if countOutput && isAcknowledged(opts.Acknowledged, 0) {
		params["withLastEventUnacknowledged"] = true
	}
	return ds.getTriggerAlerts(ctx, params, opts, countOutput)
}

// GetHostProblemAlerts returns the given triggers when they are in the problem state.
func (ds *Zabbix) GetHostProblemAlerts(ctx context.Context, opts TriggerAlertsOptions) (TriggerAlerts, error) {
	params := triggerAlertsParams(opts, []string{"host", "name"})
	params["selectItems"] = []string{"name", "key_"}
	params["triggerids"] = opts.TriggerIDs
	countOutput := opts.Count && !isAcknowledged(opts.Acknowledged, 0) && !isAcknowledged(opts.Acknowledged, 1)
	return ds.getTriggerAlerts(ctx, params, opts, countOutput)
}

func triggerAlertsParams(opts TriggerAlertsOptions, selectHosts []string) ZabbixAPIParams {
	params := ZabbixAPIParams{
		"output":            "extend",
		"hostids":           opts.HostIDs,
		"filter":            map[string]any{"value": 1},
		"expandDescription": true,
		"expandData":        true,
		"expandComment":     true,
		"monitored":         true,
		"skipDependent":     true,
		"selectLastEvent":   "extend",
		"selectHostGroups":  "extend",
		"selectHosts":       selectHosts,
	}
	if opts.MinSeverity != nil {
		params["min_severity"] = *opts.MinSeverity
	}
	if len(opts.ApplicationIDs) > 0 {
		params["applicationids"] = opts.ApplicationIDs
	}
	if opts.TimeFrom != 0 || opts.TimeTill != 0 {
		params["lastChangeSince"] = opts.TimeFrom
		params["lastChangeTill"] = opts.TimeTill
	}
	return params
}

func (ds *Zabbix) getTriggerAlerts(ctx context.Context, params ZabbixAPIParams, opts TriggerAlertsOptions, countOutput bool) (TriggerAlerts, error) {
	version, err := ds.GetVersion(ctx)
	if err != nil {
		return TriggerAlerts{}, err
	}
	if countOutput {
		params["countOutput"] = true
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "trigger.get", Params: params})
	if err != nil {
		return TriggerAlerts{}, err
	}
	if countOutput {
		count, err := strconv.ParseFloat(result.MustString(), 64)
		if err != nil {
			return TriggerAlerts{}, fmt.Errorf("decode trigger.get count: %w", err)
		}
		return TriggerAlerts{Count: &count}, nil
	}

	var triggers []AlertTrigger
	if err := convertTo(result, &triggers); err != nil {
		return TriggerAlerts{}, fmt.Errorf("decode trigger.get result: %w", err)
	}
	filtered := triggers[:0]
	for _, t := range triggers {
		ack := t.lastEventAcknowledged()
		if (isAcknowledged(opts.Acknowledged, 0) && ack != "0") || (isAcknowledged(opts.Acknowledged, 1) && ack != "1") {
			continue
		}
		filtered = append(filtered, t)
	}
	if opts.Count {
		count := float64(len(filtered))
		return TriggerAlerts{Count: &count}, nil
	}
	if version >= 70 {
		for i := range filtered {
			filtered[i].Groups = filtered[i].HostGroups
		}
	}
	return TriggerAlerts{Triggers: filtered}, nil
}

func isAcknowledged(acknowledged *int, value int) bool {
	return acknowledged != nil && *acknowledged == value
}

// FilterProblemsByName keeps the problems whose name matches a regex filter, or the first problem with the exact name.
// It stops at the query deadline, because each regex match can take up to the regexp2 match timeout.
func FilterProblemsByName(ctx context.Context, problems []Problem, filter string) ([]Problem, error) {
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}
	var filtered []Problem
	for _, p := range problems {
		if re == nil {
			if p.Name == filter {
				return []Problem{p}, nil
			}
			continue
		}
		if err := ctx.Err(); err != nil {
			return nil, fmt.Errorf("filter problems by name: %w", err)
		}
		match, err := re.MatchString(p.Name)
		if err != nil {
			return nil, err
		}
		if match {
			filtered = append(filtered, p)
		}
	}
	return filtered, nil
}
