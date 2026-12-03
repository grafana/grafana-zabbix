package zabbix

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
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

// TriggerItemsFilter holds the item filters of a triggers query that counts by items.
type TriggerItemsFilter struct {
	Group        string
	Host         string
	ItemTag      string
	Item         string
	ShowDisabled bool
}

type triggerItem struct {
	ItemID string `json:"itemid"`
	Name   string `json:"name"`
	Key    string `json:"key_"`
	HostID string `json:"hostid"`
	Status string `json:"status"`
	Hosts  []struct {
		HostID string `json:"hostid"`
	} `json:"hosts"`
	Tags []Tag `json:"tags"`
}

var itemNameMacroPattern = regexp.MustCompile(`\{\$[A-Z0-9_.]+\}`)

// GetTriggerItemIDs returns the numeric items of a triggers query that counts by items. It
// follows the item lookup of the frontend, which differs from GetItems for metrics queries.
func (ds *Zabbix) GetTriggerItemIDs(ctx context.Context, filter TriggerItemsFilter) ([]string, error) {
	items, err := ds.getFrontendItems(ctx, filter.Group, filter.Host, filter.ItemTag, "num", filter.ShowDisabled)
	if err != nil {
		return nil, err
	}
	re, err := parseFilter(filter.Item)
	if err != nil {
		return nil, err
	}
	var itemIDs []string
	for _, item := range items {
		match := item.Name == filter.Item
		if re != nil {
			if err := ctx.Err(); err != nil {
				return nil, fmt.Errorf("filter items by name: %w", err)
			}
			if match, err = re.MatchString(item.Name); err != nil {
				return nil, err
			}
		}
		if match {
			itemIDs = append(itemIDs, item.ItemID)
		}
	}
	return itemIDs, nil
}

// getFrontendItems is getAllItems of src/datasource/zabbix/zabbix.ts. The frontend never awaits
// its Zabbix 5.4 check there, so it always takes the 5.4 path and ignores applications.
func (ds *Zabbix) getFrontendItems(ctx context.Context, groupFilter, hostFilter, itemTagFilter, itemType string, showDisabled bool) ([]triggerItem, error) {
	hosts, err := ds.GetHosts(ctx, groupFilter, hostFilter, nil, "")
	if err != nil || len(hosts) == 0 {
		return nil, err
	}
	hostIDs := make([]string, 0, len(hosts))
	for _, h := range hosts {
		hostIDs = append(hostIDs, h.ID)
	}
	if isRegex(itemTagFilter) {
		tags, err := ds.getFrontendItemTags(ctx, groupFilter, hostFilter, itemTagFilter)
		if err != nil || len(tags) == 0 {
			return nil, err
		}
		itemTagFilter = strings.Join(tags, ",")
	}

	version, err := ds.GetVersion(ctx)
	if err != nil {
		return nil, err
	}
	params := ZabbixAPIParams{
		"output":      []string{"itemid", "name", "key_", "value_type", "hostid", "status", "state", "units", "valuemapid", "delay"},
		"sortfield":   "name",
		"webitems":    true,
		"filter":      map[string]any{},
		"selectHosts": []string{"hostid", "name", "host"},
		"hostids":     hostIDs,
	}
	switch itemType {
	case "num":
		params["filter"] = map[string]any{"value_type": []int{0, 3}}
	case "text":
		params["filter"] = map[string]any{"value_type": []int{1, 2, 4}}
	}
	if version >= 54 {
		params["selectTags"] = "extend"
		if itemTagFilter != "" {
			var tags []map[string]string
			for _, tagStr := range strings.Split(itemTagFilter, ",") {
				tag := parseItemTag(tagStr)
				tags = append(tags, map[string]string{"tag": tag.Tag, "value": tag.Value, "operator": "1"})
			}
			params["tags"] = tags
			params["evaltype"] = 2
		}
	}
	items, err := requestList[triggerItem](ctx, ds, "item.get", params)
	if err != nil {
		return nil, err
	}

	var enabled []triggerItem
	var itemHostIDs []string
	for _, item := range items {
		item.Name = expandFrontendItemName(item.Name, item.Key)
		if !showDisabled && item.Status != "0" {
			continue
		}
		enabled = append(enabled, item)
		for _, h := range item.Hosts {
			if !slices.Contains(itemHostIDs, h.HostID) {
				itemHostIDs = append(itemHostIDs, h.HostID)
			}
		}
	}
	macros, err := ds.GetHostMacros(ctx, append([]string{}, itemHostIDs...))
	if err != nil {
		return nil, err
	}
	for i := range enabled {
		enabled[i].Name = replaceItemNameMacros(enabled[i], macros)
	}
	return enabled, nil
}

// getFrontendItemTags is getItemTags of src/datasource/zabbix/zabbix.ts. It returns the
// "tag: value" text of the item tags that match the regex filter.
func (ds *Zabbix) getFrontendItemTags(ctx context.Context, groupFilter, hostFilter, tagFilter string) ([]string, error) {
	items, err := ds.getFrontendItems(ctx, groupFilter, hostFilter, "", "", false)
	if err != nil {
		return nil, err
	}
	re, err := parseFilter(tagFilter)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var tags []string
	for _, item := range items {
		for _, t := range item.Tags {
			if key := t.Tag + t.Value; !seen[key] {
				seen[key] = true
				if err := ctx.Err(); err != nil {
					return nil, fmt.Errorf("filter item tags: %w", err)
				}
				name := itemTagToString(t)
				if match, err := re.MatchString(name); err != nil {
					return nil, err
				} else if match {
					tags = append(tags, name)
				}
			}
		}
	}
	return tags, nil
}

// expandFrontendItemName replaces $1, $2 and so on with the item key parameters, the first
// occurrence of each only, as the frontend does. A key without parameters removes $1.
func expandFrontendItemName(name, key string) string {
	params := splitKeyParams(jsSubstring(key, strings.Index(key, "[")+1, strings.LastIndex(key, "]")))
	for i := len(params); i >= 1; i-- {
		placeholder := "$" + strconv.Itoa(i)
		if idx := strings.Index(name, placeholder); idx >= 0 {
			name = name[:idx] + jsSubstitution(params[i-1], name, idx, idx+len(placeholder)) + name[idx+len(placeholder):]
		}
	}
	return name
}

// replaceItemNameMacros is replaceMacro of src/datasource/utils.ts. Its macro pattern escapes
// only the "$", so a "." in a macro name matches any character.
func replaceItemNameMacros(item triggerItem, macros []UserMacro) string {
	name := item.Name
	for _, macro := range itemNameMacroPattern.FindAllString(item.Name, -1) {
		i := slices.IndexFunc(macros, func(m UserMacro) bool {
			global := m.HostID == nil || *m.HostID == ""
			return (global || *m.HostID == item.HostID) && m.Macro == macro
		})
		if i < 0 || macros[i].Value == nil || *macros[i].Value == "" {
			continue
		}
		var pattern strings.Builder
		for _, r := range macro {
			if r == '.' {
				pattern.WriteRune(r)
			} else {
				pattern.WriteString(regexp.QuoteMeta(string(r)))
			}
		}
		re, err := regexp.Compile(pattern.String())
		if err != nil {
			continue
		}
		if loc := re.FindStringIndex(name); loc != nil {
			name = name[:loc[0]] + jsSubstitution(*macros[i].Value, name, loc[0], loc[1]) + name[loc[1]:]
		}
	}
	return name
}

// jsSubstring is String.prototype.substring, which clamps negative indexes to 0 and swaps reversed ones.
func jsSubstring(s string, start, end int) string {
	start, end = min(max(start, 0), len(s)), min(max(end, 0), len(s))
	if start > end {
		start, end = end, start
	}
	return s[start:end]
}

// jsSubstitution expands the $$, $&, $` and $' patterns of a String.prototype.replace replacement
// for the match s[start:end].
func jsSubstitution(replacement, s string, start, end int) string {
	if !strings.Contains(replacement, "$") {
		return replacement
	}
	var out strings.Builder
	for i := 0; i < len(replacement); i++ {
		if replacement[i] != '$' || i+1 == len(replacement) {
			out.WriteByte(replacement[i])
			continue
		}
		switch replacement[i+1] {
		case '$':
			out.WriteByte('$')
		case '&':
			out.WriteString(s[start:end])
		case '`':
			out.WriteString(s[:start])
		case '\'':
			out.WriteString(s[end:])
		default:
			out.WriteByte('$')
			continue
		}
		i++
	}
	return out.String()
}
