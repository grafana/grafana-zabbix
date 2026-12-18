package zabbix

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func (ds *Zabbix) GetHistory(ctx context.Context, items []*Item, timeRange backend.TimeRange) (History, error) {
	history := History{}
	// Zabbix stores history in different tables and `history` param required for query. So in one query it's only
	// possible to get history for items with one type. In order to get history for items with multiple types (numeric unsigned and numeric float),
	// items should be grouped by the `value_type` field.
	groupedItemids := make(map[int][]string, 0)
	for _, item := range items {
		groupedItemids[item.ValueType] = append(groupedItemids[item.ValueType], item.ID)
	}

	for historyType, itemids := range groupedItemids {
		result, err := ds.getHistory(ctx, itemids, historyType, timeRange)
		if err != nil {
			return nil, err
		}

		history = append(history, result...)
	}

	return history, nil
}

func (ds *Zabbix) getHistory(ctx context.Context, itemids []string, historyType int, timeRange backend.TimeRange) (History, error) {
	params := ZabbixAPIParams{
		"output":    "extend",
		"itemids":   itemids,
		"history":   historyType,
		"time_from": timeRange.From.Unix(),
		"time_till": timeRange.To.Unix(),
		"sortfield": "clock",
		"sortorder": "ASC",
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "history.get", Params: params})
	if err != nil {
		return nil, err
	}

	var history History
	err = convertTo(result, &history)
	return history, err
}

func (ds *Zabbix) GetTrend(ctx context.Context, items []*Item, timeRange backend.TimeRange) (Trend, error) {
	itemids := make([]string, 0)
	for _, item := range items {
		itemids = append(itemids, item.ID)
	}

	return ds.getTrend(ctx, itemids, timeRange)
}

func (ds *Zabbix) getTrend(ctx context.Context, itemids []string, timeRange backend.TimeRange) (Trend, error) {
	// trend.get does not support sortfield/sortorder and Zabbix 8.0 rejects them.
	// Trend points are sorted by the datasource after the request.
	params := ZabbixAPIParams{
		"output":    "extend",
		"itemids":   itemids,
		"time_from": timeRange.From.Unix(),
		"time_till": timeRange.To.Unix(),
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "trend.get", Params: params})
	if err != nil {
		return nil, err
	}

	var trend Trend
	err = convertTo(result, &trend)
	return trend, err
}

func (ds *Zabbix) GetItems(
	ctx context.Context,
	groupFilter string,
	hostFilter string,
	itemTags []ItemTagFilter,
	itemTagsEvalType string,
	itemFilter string,
	itemType string,
	showDisabled bool,
	hostTagFilters []HostTagFilter,
	evalType string,
) ([]*Item, error) {
	var allItems []*Item
	hosts, err := ds.GetHosts(ctx, groupFilter, hostFilter, hostTagFilters, evalType)
	if err != nil {
		return nil, err
	}
	if len(hosts) == 0 {
		return allItems, nil
	}

	hostids := make([]string, 0)
	for _, host := range hosts {
		hostids = append(hostids, host.ID)
	}

	itemTags, itemTagsEvalType, err = ds.expandItemTagRegexes(ctx, groupFilter, hostFilter, itemTags, itemTagsEvalType, hostTagFilters, evalType)
	if err != nil {
		return nil, err
	}
	if itemTags != nil && len(itemTags) == 0 {
		// Only regex rows were set and none matched: return nothing rather than every item
		return []*Item{}, nil
	}
	ds.logger.Debug("Fetching items with filters", "hostCount", len(hostids), "itemType", itemType, "showDisabled", showDisabled, "itemTagFilterCount", len(itemTags))
	allItems, err = ds.GetAllItems(ctx, hostids, nil, itemType, showDisabled, itemTags, itemTagsEvalType, false)
	if err != nil {
		return nil, err
	}

	return filterItemsByQuery(ctx, allItems, itemFilter)
}

// expandItemTagRegexes replaces each regex row with Equals rows for the matching "tag: value" item tags
// of the selected hosts. A regex expands to several tag names, and AND/OR would require all of them,
// so OR is forced while a regex row is present. Returns a non-nil empty slice when rows were set but
// none is left, and nil when no rows were set.
func (ds *Zabbix) expandItemTagRegexes(ctx context.Context, groupFilter, hostFilter string, itemTags []ItemTagFilter, itemTagsEvalType string, hostTagFilters []HostTagFilter, evalType string) ([]ItemTagFilter, string, error) {
	if len(itemTags) == 0 {
		return nil, itemTagsEvalType, nil
	}
	expanded := make([]ItemTagFilter, 0, len(itemTags))
	for _, row := range itemTags {
		if !isRegex(row.Tag) {
			expanded = append(expanded, row)
			continue
		}
		tags, err := ds.GetItemTags(ctx, groupFilter, hostFilter, row.Tag, hostTagFilters, evalType)
		if err != nil {
			return nil, "", err
		}
		ds.logger.Debug("Expanded regex item tag filter", "filterPattern", row.Tag, "matchedTagCount", len(tags))
		for _, t := range tags {
			expanded = append(expanded, ItemTagFilter{Tag: t.Tag, Value: t.Value, Operator: TagOperatorEquals})
		}
		itemTagsEvalType = "2"
	}
	return expanded, itemTagsEvalType, nil
}

func (ds *Zabbix) GetItemsBefore54(
	ctx context.Context,
	groupFilter string,
	hostFilter string,
	appFilter string,
	itemFilter string,
	itemType string,
	showDisabled bool,
	hostTagFilters []HostTagFilter,
	evalType string,
) ([]*Item, error) {
	hosts, err := ds.GetHosts(ctx, groupFilter, hostFilter, hostTagFilters, evalType)
	if err != nil {
		return nil, err
	}
	if len(hosts) == 0 {
		return []*Item{}, nil
	}
	hostids := make([]string, 0)
	for _, host := range hosts {
		hostids = append(hostids, host.ID)
	}

	apps, err := ds.GetApps(ctx, groupFilter, hostFilter, appFilter, hostTagFilters, evalType)
	if err != nil {
		return nil, err
	}

	appids := make([]string, 0)
	for _, app := range apps {
		appids = append(appids, app.ID)
	}

	var allItems []*Item
	if len(appids) > 0 {
		allItems, err = ds.GetAllItems(ctx, nil, appids, itemType, showDisabled, nil, "", false)
	} else if appFilter == "" && len(hostids) > 0 {
		allItems, err = ds.GetAllItems(ctx, hostids, nil, itemType, showDisabled, nil, "", false)
	}
	if err != nil {
		return nil, err
	}

	return filterItemsByQuery(ctx, allItems, itemFilter)
}

func filterItemsByQuery(ctx context.Context, items []*Item, filter string) ([]*Item, error) {
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}

	filteredItems := make([]*Item, 0)
	for _, i := range items {
		if err := ctx.Err(); err != nil {
			return nil, fmt.Errorf("filter items: %w", err)
		}
		name := i.Name
		if re != nil {
			match, err := re.MatchString(name)
			if err != nil {
				return nil, err
			}
			if match {
				filteredItems = append(filteredItems, i)
			}
		} else if name == filter {
			filteredItems = append(filteredItems, i)
		}

	}

	return filteredItems, nil
}

func (ds *Zabbix) GetApps(ctx context.Context, groupFilter string, hostFilter string, appFilter string, hostTagFilters []HostTagFilter, evalType string) ([]Application, error) {
	hosts, err := ds.GetHosts(ctx, groupFilter, hostFilter, hostTagFilters, evalType)
	if err != nil {
		return nil, err
	}
	if len(hosts) == 0 {
		return []Application{}, nil
	}
	hostids := make([]string, 0)
	for _, host := range hosts {
		hostids = append(hostids, host.ID)
	}
	allApps, err := ds.GetAllApps(ctx, hostids)
	if err != nil {
		return nil, err
	}

	return filterAppsByQuery(ctx, allApps, appFilter)
}

func filterAppsByQuery(ctx context.Context, items []Application, filter string) ([]Application, error) {
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}

	filteredItems := make([]Application, 0)
	for _, i := range items {
		if err := ctx.Err(); err != nil {
			return nil, fmt.Errorf("filter applications: %w", err)
		}
		name := i.Name
		if re != nil {
			match, err := re.MatchString(name)
			if err != nil {
				return nil, err
			}
			if match {
				filteredItems = append(filteredItems, i)
			}
		} else if name == filter {
			filteredItems = append(filteredItems, i)
		}

	}

	return filteredItems, nil
}

func (ds *Zabbix) GetItemTags(ctx context.Context, groupFilter string, hostFilter string, tagFilter string, hostTagFilters []HostTagFilter, evalType string) ([]Tag, error) {
	hosts, err := ds.GetHosts(ctx, groupFilter, hostFilter, hostTagFilters, evalType)
	if err != nil {
		return nil, err
	}
	if len(hosts) == 0 {
		return []Tag{}, nil
	}
	hostids := make([]string, 0)
	for _, host := range hosts {
		hostids = append(hostids, host.ID)
	}

	var allItems []*Item
	itemType := "num"
	showDisabled := false

	allItems, err = ds.GetAllItems(ctx, hostids, nil, itemType, showDisabled, nil, "", false)
	if err != nil {
		return nil, err
	}

	var allTags []Tag
	tagsMap := make(map[string]Tag)
	for _, item := range allItems {
		for _, itemTag := range item.Tags {
			tagStr := itemTagToString(itemTag)
			tagsMap[tagStr] = itemTag
		}
	}
	for _, t := range tagsMap {
		allTags = append(allTags, t)
	}

	return filterTags(ctx, allTags, tagFilter)
}

func filterTags(ctx context.Context, items []Tag, filter string) ([]Tag, error) {
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}

	filteredItems := make([]Tag, 0)
	for _, i := range items {
		if err := ctx.Err(); err != nil {
			return nil, fmt.Errorf("filter item tags: %w", err)
		}
		tagStr := itemTagToString(i)
		if re != nil {
			match, err := re.MatchString(tagStr)
			if err != nil {
				return nil, err
			}
			if match {
				filteredItems = append(filteredItems, i)
			}
		} else if tagStr == filter {
			filteredItems = append(filteredItems, i)
		}

	}

	return filteredItems, nil
}

func (ds *Zabbix) GetHosts(ctx context.Context, groupFilter string, hostFilter string, hostTagFilters []HostTagFilter, evalType string) ([]Host, error) {
	groups, err := ds.GetGroups(ctx, groupFilter)
	if err != nil {
		return nil, err
	}
	groupids := make([]string, 0)
	for _, group := range groups {
		groupids = append(groupids, group.ID)
	}
	allHosts, err := ds.GetAllHosts(ctx, groupids, hostTagFilters, evalType)
	if err != nil {
		return nil, err
	}

	return filterHostsByQuery(ctx, allHosts, hostFilter)
}

func filterHostsByQuery(ctx context.Context, items []Host, filter string) ([]Host, error) {
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}

	filteredItems := make([]Host, 0)
	for _, i := range items {
		if err := ctx.Err(); err != nil {
			return nil, fmt.Errorf("filter hosts: %w", err)
		}
		name := i.Name
		if re != nil {
			match, err := re.MatchString(name)
			if err != nil {
				return nil, err
			}
			if match {
				filteredItems = append(filteredItems, i)
			}
		} else if name == filter {
			filteredItems = append(filteredItems, i)
		}

	}

	return filteredItems, nil
}

func (ds *Zabbix) GetGroups(ctx context.Context, groupFilter string) ([]Group, error) {
	allGroups, err := ds.GetAllGroups(ctx)
	if err != nil {
		return nil, err
	}

	return filterGroupsByQuery(ctx, allGroups, groupFilter)
}

func filterGroupsByQuery(ctx context.Context, items []Group, filter string) ([]Group, error) {
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}

	filteredItems := make([]Group, 0)
	for _, i := range items {
		if err := ctx.Err(); err != nil {
			return nil, fmt.Errorf("filter host groups: %w", err)
		}
		name := i.Name
		if re != nil {
			match, err := re.MatchString(name)
			if err != nil {
				return nil, err
			}
			if match {
				filteredItems = append(filteredItems, i)
			}
		} else if name == filter {
			filteredItems = append(filteredItems, i)
		}

	}

	return filteredItems, nil
}

func (ds *Zabbix) GetAllItems(ctx context.Context, hostids []string, appids []string, itemtype string, showDisabled bool, itemTags []ItemTagFilter, itemTagsEvalType string, withLastValue bool) ([]*Item, error) {
	output := []string{"itemid", "name", "key_", "value_type", "hostid", "status", "state", "units", "valuemapid", "delay"}

	// Add lastvalue if requested
	if withLastValue {
		output = append(output, "lastvalue", "lastclock")
	}

	params := ZabbixAPIParams{
		"output":         output,
		"sortfield":      "name",
		"webitems":       true,
		"filter":         map[string]interface{}{},
		"selectHosts":    []string{"hostid", "name"},
		"hostids":        hostids,
		"applicationids": appids,
	}

	filter := params["filter"].(map[string]interface{})
	switch itemtype {
	case "num":
		filter["value_type"] = []int{0, 3}
	case "text":
		filter["value_type"] = []int{1, 2, 4}
	}

	if ds.version >= 54 {
		params["selectTags"] = "extend"
		tagsParams := make([]map[string]interface{}, 0, len(itemTags))
		for _, f := range itemTags {
			if f.Tag == "" {
				continue
			}
			tagParam := map[string]interface{}{"tag": f.Tag, "operator": f.Operator.Int()}
			// Exists and Does not exist ignore the value
			if f.Operator != "4" && f.Operator != "5" {
				tagParam["value"] = f.Value
			}
			tagsParams = append(tagsParams, tagParam)
		}
		if len(tagsParams) > 0 {
			// tags order should be handled for higher cache hit ratio
			sort.SliceStable(tagsParams, func(i, j int) bool {
				a, b := tagsParams[i], tagsParams[j]
				if a["tag"] != b["tag"] {
					return a["tag"].(string) < b["tag"].(string)
				}
				av, _ := a["value"].(string)
				bv, _ := b["value"].(string)
				if av != bv {
					return av < bv
				}
				return a["operator"].(int) < b["operator"].(int)
			})
			params["tags"] = tagsParams
			// OR by default; AND/OR requires every distinct tag name to match
			params["evaltype"] = 2
			if itemTagsEvalType == "0" {
				params["evaltype"] = 0
			}
		}
	}

	if !showDisabled {
		params["monitored"] = true
	}

	// lastvalue/lastclock are live metric values, so a request asking for them must not be served
	// from (or stored in) the response cache that item.get otherwise uses for item metadata.
	request := ds.Request
	if withLastValue {
		request = ds.requestUncached
	}

	result, err := request(ctx, &ZabbixAPIRequest{Method: "item.get", Params: params})
	if err != nil {
		return nil, err
	}

	var items []*Item
	err = convertTo(result, &items)
	if err != nil {
		return nil, err
	}

	sortItemsByNameTieBreak(items)
	items = expandItems(items)
	return items, err
}

func (ds *Zabbix) GetItemsByIDs(ctx context.Context, itemids []string) ([]*Item, error) {
	params := ZabbixAPIParams{
		"itemids":     itemids,
		"output":      []string{"itemid", "name", "key_", "value_type", "hostid", "status", "state", "units", "valuemapid", "delay"},
		"webitems":    true,
		"selectHosts": []string{"hostid", "name"},
	}

	// Item tags were introduced in Zabbix 5.4; older versions don't support selectTags.
	if ds.version >= 54 {
		params["selectTags"] = "extend"
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "item.get", Params: params})
	if err != nil {
		return nil, err
	}

	var items []*Item
	err = convertTo(result, &items)
	if err != nil {
		return nil, err
	}

	items = expandItems(items)
	return items, err
}

func (ds *Zabbix) GetAllApps(ctx context.Context, hostids []string) ([]Application, error) {
	params := ZabbixAPIParams{
		"output":  "extend",
		"hostids": hostids,
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "application.get", Params: params})
	if err != nil {
		return nil, err
	}

	var apps []Application
	err = convertTo(result, &apps)
	return apps, err
}

func (ds *Zabbix) GetAllHosts(ctx context.Context, groupids []string, hostTagFilters []HostTagFilter, evalType string) ([]Host, error) {
	params := ZabbixAPIParams{
		"output":    []string{"hostid", "name", "host"},
		"sortfield": "name",
		"groupids":  groupids,
	}

	activeFilters := make([]map[string]interface{}, 0)
	for _, f := range hostTagFilters {
		if f.Tag != "" {
			activeFilters = append(activeFilters, map[string]interface{}{
				"tag":      f.Tag,
				"value":    f.Value,
				"operator": f.Operator.Int(),
			})
		}
	}

	if len(activeFilters) > 0 {
		eval := 0
		if evalType == "2" {
			eval = 2
		}
		params["evaltype"] = eval
		params["tags"] = activeFilters

		version, err := ds.GetVersion(ctx)
		if err != nil {
			ds.logger.Warn("Failed to detect Zabbix version for inheritedTags", "error", err)
		} else if version >= 50 {
			params["inheritedTags"] = true
		}
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "host.get", Params: params})
	if err != nil {
		return nil, err
	}

	var hosts []Host
	err = convertTo(result, &hosts)
	return hosts, err
}

func (ds *Zabbix) GetAllGroups(ctx context.Context) ([]Group, error) {
	params := ZabbixAPIParams{
		"output":     []string{"name", "groupid"},
		"sortfield":  "name",
		"with_hosts": true,
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "hostgroup.get", Params: params})
	if err != nil {
		return nil, err
	}

	var groups []Group
	err = convertTo(result, &groups)
	return groups, err
}

// GetHostGroupNames returns, per host ID, the names of the groups matching groupFilter that the
// host belongs to, sorted by name.
func (ds *Zabbix) GetHostGroupNames(ctx context.Context, groupFilter string) (map[string][]string, error) {
	groups, err := ds.GetGroups(ctx, groupFilter)
	if err != nil {
		return nil, err
	}
	names := make(map[string][]string)
	if len(groups) == 0 {
		return names, nil
	}
	groupids := make([]string, 0, len(groups))
	for _, group := range groups {
		groupids = append(groupids, group.ID)
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "hostgroup.get", Params: ZabbixAPIParams{
		"output":      []string{"name", "groupid"},
		"groupids":    groupids,
		"selectHosts": []string{"hostid"},
		"sortfield":   "name",
	}})
	if err != nil {
		return nil, err
	}

	var groupsWithHosts []struct {
		Name  string `json:"name"`
		Hosts []struct {
			ID string `json:"hostid"`
		} `json:"hosts"`
	}
	if err := convertTo(result, &groupsWithHosts); err != nil {
		return nil, err
	}
	for _, group := range groupsWithHosts {
		for _, host := range group.Hosts {
			names[host.ID] = append(names[host.ID], group.Name)
		}
	}
	return names, nil
}

func (ds *Zabbix) GetValueMappings(ctx context.Context) ([]ValueMap, error) {
	params := ZabbixAPIParams{
		"output":         "extend",
		"selectMappings": "extend",
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "valuemap.get", Params: params})
	if err != nil {
		return nil, err
	}

	var valuemaps []ValueMap
	err = convertTo(result, &valuemaps)
	return valuemaps, err
}

// GetFullVersion returns the Zabbix API version, e.g. "6.4.5".
//
// The version rarely changes for a running Zabbix instance, but Request()
// (see zabbix.go) checks it on every single API call to pick the right
// request dialect. Without caching, that turns every logical Zabbix API
// call the plugin makes into two HTTP requests instead of one, which under
// real dashboard load (many panels, autorefresh, several users) is enough
// to exhaust the connection/worker limits of the Zabbix web frontend and
// makes it start answering with 502/503. Cache the result in a dedicated
// cache (not the ZabbixAPIRequest-keyed ZabbixCache used for
// host.get/item.get/etc.) so the version is only re-fetched once per cache
// TTL, and so an unrelated apiinfo.version call routed through Request()
// can never read this string value back expecting a *simplejson.Json.
const versionCacheKey = "version"

func (ds *Zabbix) GetFullVersion(ctx context.Context) (string, error) {
	if cached, ok := ds.versionCache.Get(versionCacheKey); ok {
		if version, ok := cached.(string); ok && version != "" {
			return version, nil
		}
	}

	result, err := ds.request(ctx, "apiinfo.version", ZabbixAPIParams{})
	if err != nil {
		return "", err
	}

	var version string
	err = convertTo(result, &version)
	if err != nil {
		return "", err
	}

	ds.versionCache.Set(versionCacheKey, version)

	return version, nil
}

func (ds *Zabbix) GetVersion(ctx context.Context) (int, error) {
	fullStringVersion, err := ds.GetFullVersion(ctx)
	if err != nil {
		return 0, err
	}

	version := strings.Replace(fullStringVersion[0:3], ".", "", 1)
	versionNum, err := strconv.Atoi(version)
	return versionNum, err
}
