package zabbix

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
)

// Object is a Zabbix API object that keeps every field it was decoded with, so fields
// the plugin does not model reach the data frame unchanged.
type Object map[string]json.RawMessage

// Get returns the string value of key, or "" when the key is missing or not a string.
func (o Object) Get(key string) string {
	var s string
	if err := json.Unmarshal(o[key], &s); err != nil {
		return ""
	}
	return s
}

// Has reports whether the object has key.
func (o Object) Has(key string) bool {
	_, ok := o[key]
	return ok
}

// Set stores value as the string value of key.
func (o Object) Set(key, value string) {
	o[key], _ = json.Marshal(value)
}

// Clone returns a shallow copy of the object.
func (o Object) Clone() Object {
	c := make(Object, len(o))
	for k, v := range o {
		c[k] = v
	}
	return c
}

// Problem is a problem object from problem.get, or a problem event from event.get.
type Problem struct {
	EventID         string          `json:"eventid"`
	ObjectID        string          `json:"objectid"`
	Clock           string          `json:"clock"`
	Name            string          `json:"name"`
	Severity        string          `json:"severity"`
	Acknowledged    string          `json:"acknowledged"`
	Acknowledges    []Object        `json:"acknowledges"`
	Suppressed      string          `json:"suppressed"`
	SuppressionData json.RawMessage `json:"suppression_data"`
	Tags            json.RawMessage `json:"tags"`
	Opdata          string          `json:"opdata"`
}

// Trigger is a trigger object from trigger.get.
type Trigger struct {
	Description     string          `json:"description"`
	Comments        string          `json:"comments"`
	Value           string          `json:"value"`
	URL             string          `json:"url"`
	Expression      string          `json:"expression"`
	CorrelationMode string          `json:"correlation_mode"`
	CorrelationTag  string          `json:"correlation_tag"`
	ManualClose     string          `json:"manual_close"`
	State           string          `json:"state"`
	Error           string          `json:"error"`
	Groups          json.RawMessage `json:"groups"`
	HostGroups      json.RawMessage `json:"hostgroups"`
	Hosts           []Object        `json:"hosts"`
	Items           []Object        `json:"items"`
}

// User is a user object from user.get.
type User struct {
	UserID   string `json:"userid"`
	Username string `json:"username"`
	Name     string `json:"name"`
	Surname  string `json:"surname"`
}

// HostInterfaces is a host from host.get with its interfaces.
type HostInterfaces struct {
	HostID     string          `json:"hostid"`
	Interfaces []HostInterface `json:"interfaces"`
}

// HostInterface is a host interface from host.get selectInterfaces.
type HostInterface struct {
	IP    string `json:"ip"`
	UseIP string `json:"useip"`
}

// HistoryRecord is a history value with the value kept as text, so all value types decode.
type HistoryRecord struct {
	ItemID string `json:"itemid"`
	Clock  string `json:"clock"`
	Value  string `json:"value"`
}

// UserMacro is a host or global macro from usermacro.get. Value is nil for secret macros.
type UserMacro struct {
	Macro  string  `json:"macro"`
	Value  *string `json:"value"`
	HostID *string `json:"hostid"`
}

// ProblemTagParam is one entry of the tags filter of problem.get and event.get.
type ProblemTagParam struct {
	Tag      string  `json:"tag"`
	Value    *string `json:"value,omitempty"`
	Operator int     `json:"operator"`
}

// ProblemNameSearch narrows problem.get and event.get by problem name.
type ProblemNameSearch struct {
	Names            []string
	WildcardsEnabled bool
	ByAny            bool
}

// ProblemsOptions holds the filters of a problem.get or event.get request.
// A nil slice or pointer means no filter.
type ProblemsOptions struct {
	GroupIDs       []string
	HostIDs        []string
	ApplicationIDs []string
	Recent         *bool
	Severities     []int
	Acknowledged   *bool
	Tags           []ProblemTagParam
	EvalType       string
	Limit          int
	Search         ProblemNameSearch
	Symptom        *bool
	TimeFrom       int64
	TimeTill       int64
}

// GetProblems returns the problems that match opts from problem.get.
func (ds *Zabbix) GetProblems(ctx context.Context, opts ProblemsOptions) ([]Problem, error) {
	version, err := ds.GetVersion(ctx)
	if err != nil {
		return nil, err
	}

	params := ZabbixAPIParams{
		"output":                "extend",
		"selectAcknowledges":    "extend",
		"selectSuppressionData": "extend",
		"selectTags":            "extend",
		"source":                "0",
		"object":                "0",
		"sortfield":             []string{"eventid"},
		"sortorder":             "DESC",
		"evaltype":              "0",
	}
	if opts.Recent != nil {
		params["recent"] = *opts.Recent
	}
	setIDs(params, "groupids", opts.GroupIDs)
	setIDs(params, "hostids", opts.HostIDs)
	setIDs(params, "applicationids", opts.ApplicationIDs)
	if opts.Acknowledged != nil {
		params["acknowledged"] = *opts.Acknowledged
	}
	if opts.TimeFrom != 0 || opts.TimeTill != 0 {
		params["time_from"] = opts.TimeFrom
		params["time_till"] = opts.TimeTill
	}
	setProblemFilters(params, opts, version)

	return requestList[Problem](ctx, ds, "problem.get", params)
}

// GetProblemEvents returns the problem events that match opts from event.get.
func (ds *Zabbix) GetProblemEvents(ctx context.Context, opts ProblemsOptions) ([]Problem, error) {
	version, err := ds.GetVersion(ctx)
	if err != nil {
		return nil, err
	}

	suppressionData := []string{"maintenanceid", "suppress_until"}
	if version >= 62 {
		suppressionData = []string{"maintenanceid", "userid", "suppress_until"}
	}
	params := ZabbixAPIParams{
		"output":                "extend",
		"time_from":             opts.TimeFrom,
		"time_till":             opts.TimeTill,
		"value":                 "1",
		"source":                "0",
		"object":                "0",
		"evaltype":              "0",
		"sortfield":             []string{"eventid"},
		"sortorder":             "DESC",
		"selectTags":            "extend",
		"selectAcknowledges":    "extend",
		"selectSuppressionData": suppressionData,
	}
	setIDs(params, "groupids", opts.GroupIDs)
	setIDs(params, "hostids", opts.HostIDs)
	setIDs(params, "applicationids", opts.ApplicationIDs)
	setProblemFilters(params, opts, version)

	return requestList[Problem](ctx, ds, "event.get", params)
}

func setProblemFilters(params ZabbixAPIParams, opts ProblemsOptions, version int) {
	if opts.Severities != nil {
		params["severities"] = opts.Severities
	}
	if len(opts.Tags) > 0 {
		params["tags"] = opts.Tags
	}
	if opts.EvalType != "" {
		params["evaltype"] = opts.EvalType
	}
	if opts.Limit != 0 {
		params["limit"] = opts.Limit
	}
	switch len(opts.Search.Names) {
	case 0:
	case 1:
		params["search"] = map[string]any{"name": opts.Search.Names[0]}
	default:
		params["search"] = map[string]any{"name": opts.Search.Names}
	}
	if opts.Search.WildcardsEnabled {
		params["searchWildcardsEnabled"] = true
	}
	if opts.Search.ByAny {
		params["searchByAny"] = true
	}
	if version >= 64 && opts.Symptom != nil {
		params["symptom"] = *opts.Symptom
	}
}

func setIDs(params ZabbixAPIParams, key string, ids []string) {
	if ids != nil {
		params[key] = ids
	}
}

// GetTriggersByIDs returns the monitored triggers with the given IDs, keyed by trigger ID.
// expandComment asks Zabbix to expand macros in the trigger comments.
func (ds *Zabbix) GetTriggersByIDs(ctx context.Context, triggerIDs []string, expandComment bool) (map[string]Trigger, error) {
	version, err := ds.GetVersion(ctx)
	if err != nil {
		return nil, err
	}

	proxyField := "proxyid"
	if version < 70 {
		proxyField = "proxy_hostid"
	}
	params := ZabbixAPIParams{
		"output":            "extend",
		"triggerids":        triggerIDs,
		"expandDescription": true,
		"expandData":        true,
		"expandExpression":  true,
		"monitored":         true,
		"skipDependent":     true,
		"selectHostGroups":  []string{"name", "groupid"},
		"selectHosts":       []string{"hostid", "name", "host", "maintenance_status", "description", proxyField},
		"selectItems":       []string{"itemid", "name", "key_", "lastvalue", "value_type"},
		"preservekeys":      "1",
	}
	// Zabbix expands the comment when the key is present, whatever its value.
	if expandComment {
		params["expandComment"] = true
	}

	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "trigger.get", Params: params})
	if err != nil {
		return nil, err
	}
	// With preservekeys, Zabbix returns an empty array instead of an empty object.
	if _, err := result.Array(); err == nil {
		return map[string]Trigger{}, nil
	}

	var triggers map[string]Trigger
	if err := convertTo(result, &triggers); err != nil {
		return nil, fmt.Errorf("decode trigger.get result: %w", err)
	}
	if version >= 70 {
		for id, t := range triggers {
			t.Groups = t.HostGroups
			triggers[id] = t
		}
	}
	return triggers, nil
}

// GetUsers returns the Zabbix users that the data source credentials can read.
func (ds *Zabbix) GetUsers(ctx context.Context) ([]User, error) {
	params := ZabbixAPIParams{"output": []string{"userid", "username", "name", "surname"}}
	return requestList[User](ctx, ds, "user.get", params)
}

// GetProxies returns the proxies with their name in the "host" field before Zabbix 7.0
// and in the "name" field from Zabbix 7.0.
func (ds *Zabbix) GetProxies(ctx context.Context) ([]Object, error) {
	version, err := ds.GetVersion(ctx)
	if err != nil {
		return nil, err
	}

	nameField := "name"
	if version < 70 {
		nameField = "host"
	}
	params := ZabbixAPIParams{"output": []string{"proxyid", nameField}}
	return requestList[Object](ctx, ds, "proxy.get", params)
}

// GetFilteredProxies returns the proxies whose name matches filter, with the name read
// from the "host" field of the proxy.get result.
func (ds *Zabbix) GetFilteredProxies(ctx context.Context, filter string) ([]Object, error) {
	proxies, err := ds.GetProxies(ctx)
	if err != nil {
		return nil, err
	}
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}

	var filtered []Object
	for _, proxy := range proxies {
		name := proxy.Get("host")
		if re == nil {
			if name == filter {
				return []Object{proxy}, nil
			}
			continue
		}
		match, err := re.MatchString(name)
		if err != nil {
			return nil, err
		}
		if match {
			filtered = append(filtered, proxy)
		}
	}
	return filtered, nil
}

// GetHostInterfaces returns the IP and connection type of the interfaces of the given hosts.
func (ds *Zabbix) GetHostInterfaces(ctx context.Context, hostIDs []string) ([]HostInterfaces, error) {
	params := ZabbixAPIParams{
		"output":           []string{"hostid"},
		"hostids":          hostIDs,
		"selectInterfaces": []string{"ip", "useip"},
	}
	return requestList[HostInterfaces](ctx, ds, "host.get", params)
}

// GetHistoryRecords returns the history of the given items, with one history.get request
// for each value type. A zero limit returns all records.
func (ds *Zabbix) GetHistoryRecords(ctx context.Context, items []Object, timeFrom, timeTill int64, limit int) ([]HistoryRecord, error) {
	itemIDsByType := map[string][]string{}
	for _, item := range items {
		valueType := item.Get("value_type")
		itemIDsByType[valueType] = append(itemIDsByType[valueType], item.Get("itemid"))
	}
	valueTypes := make([]string, 0, len(itemIDsByType))
	for valueType := range itemIDsByType {
		valueTypes = append(valueTypes, valueType)
	}
	sort.Strings(valueTypes)

	var records []HistoryRecord
	for _, valueType := range valueTypes {
		params := ZabbixAPIParams{
			"output":    "extend",
			"history":   valueType,
			"itemids":   itemIDsByType[valueType],
			"sortfield": "clock",
			"sortorder": "ASC",
			"time_from": timeFrom,
		}
		if timeTill != 0 {
			params["time_till"] = timeTill
		}
		if limit != 0 {
			params["limit"] = limit
		}
		history, err := requestList[HistoryRecord](ctx, ds, "history.get", params)
		if err != nil {
			return nil, err
		}
		records = append(records, history...)
	}
	return records, nil
}

// GetHostMacros returns the user macros defined on the given hosts.
func (ds *Zabbix) GetHostMacros(ctx context.Context, hostIDs []string) ([]UserMacro, error) {
	params := ZabbixAPIParams{"output": "extend", "hostids": hostIDs}
	return requestList[UserMacro](ctx, ds, "usermacro.get", params)
}

// GetGlobalMacros returns the global user macros.
func (ds *Zabbix) GetGlobalMacros(ctx context.Context) ([]UserMacro, error) {
	params := ZabbixAPIParams{"output": "extend", "globalmacro": true}
	return requestList[UserMacro](ctx, ds, "usermacro.get", params)
}

func requestList[T any](ctx context.Context, ds *Zabbix, method string, params ZabbixAPIParams) ([]T, error) {
	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: method, Params: params})
	if err != nil {
		return nil, err
	}
	var list []T
	if err := convertTo(result, &list); err != nil {
		return nil, fmt.Errorf("decode %s result: %w", method, err)
	}
	return list, nil
}
