package datasource

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
)

// Limits of the history.get lookup of the item values at problem start, see https://github.com/grafana/grafana-zabbix/issues/2427.
const (
	historyLookbackSeconds  = 3600
	maxHistoryWindowSeconds = 4 * 3600
	historyFetchLimit       = 50000
)

const (
	tagOperatorEquals       = 1
	tagOperatorExists       = 4
	tagOperatorDoesNotExist = 5
)

var userMacroPattern = regexp.MustCompile(`\{\$[A-Z0-9_.]+\}`)

type problemsQuery struct {
	Schema       int                `json:"schema"`
	ShowProblems string             `json:"showProblems"`
	Group        QueryFilter        `json:"group"`
	Host         QueryFilter        `json:"host"`
	Application  QueryFilter        `json:"application"`
	Proxy        QueryFilter        `json:"proxy"`
	Trigger      QueryFilter        `json:"trigger"`
	Tags         QueryFilter        `json:"tags"`
	ProblemTags  []problemTagFilter `json:"problemTags"`
	EvalType     zabbix.StringInt   `json:"evaltype"`
	Options      problemsOptions    `json:"options"`
	Triggers     struct {
		MinSeverity int `json:"minSeverity"`
	} `json:"triggers"`
	Datasource json.RawMessage `json:"datasource"`
}

type problemsOptions struct {
	MinSeverity              int    `json:"minSeverity"`
	Severities               []int  `json:"severities"`
	SortProblems             string `json:"sortProblems"`
	Acknowledged             *int   `json:"acknowledged"`
	HostsInMaintenance       bool   `json:"hostsInMaintenance"`
	HostProxy                bool   `json:"hostProxy"`
	HostIP                   bool   `json:"hostIp"`
	Limit                    int    `json:"limit"`
	UseTimeRange             bool   `json:"useTimeRange"`
	Symptom                  *bool  `json:"symptom"`
	FetchHistoricalItemValue bool   `json:"fetchHistoricalItemValue"`
}

type problemTagFilter struct {
	Tag      string           `json:"tag"`
	Value    string           `json:"value"`
	Operator zabbix.StringInt `json:"operator"`
}

// problemDTO is the ProblemDTO of src/datasource/types.ts that the Problems panel reads.
type problemDTO struct {
	TriggerID          string             `json:"triggerid"`
	EventID            string             `json:"eventid"`
	Timestamp          int64              `json:"timestamp"`
	Name               string             `json:"name"`
	Severity           string             `json:"severity"`
	Acknowledged       string             `json:"acknowledged"`
	Acknowledges       []zabbix.Object    `json:"acknowledges,omitzero"`
	Tags               json.RawMessage    `json:"tags,omitempty"`
	Suppressed         string             `json:"suppressed"`
	SuppressionData    json.RawMessage    `json:"suppression_data,omitempty"`
	Description        string             `json:"description"`
	Comments           string             `json:"comments"`
	Value              string             `json:"value"`
	Opdata             *string            `json:"opdata,omitempty"`
	Groups             json.RawMessage    `json:"groups,omitempty"`
	Hosts              []zabbix.Object    `json:"hosts,omitzero"`
	Items              []zabbix.Object    `json:"items,omitzero"`
	URL                string             `json:"url"`
	Expression         string             `json:"expression"`
	CorrelationMode    string             `json:"correlation_mode"`
	CorrelationTag     string             `json:"correlation_tag"`
	ManualClose        string             `json:"manual_close"`
	State              string             `json:"state"`
	Error              string             `json:"error"`
	HostInMaintenance  bool               `json:"hostInMaintenance"`
	Maintenance        bool               `json:"maintenance"`
	ShowAckButton      bool               `json:"showAckButton"`
	ActionCapabilities actionCapabilities `json:"actionCapabilities"`
	Datasource         json.RawMessage    `json:"datasource,omitempty"`
}

type actionCapabilities struct {
	Unacknowledge bool `json:"unacknowledge"`
	Suppress      bool `json:"suppress"`
}

func readProblemsQuery(q backend.DataQuery) (problemsQuery, error) {
	var query problemsQuery
	if err := json.Unmarshal(q.JSON, &query); err != nil {
		return query, backend.DownstreamError(fmt.Errorf("could not read problems query: %w", err))
	}
	query.migrate()
	return query, nil
}

// migrate applies the query migrations of src/datasource/migrations.ts that change problems queries.
func (q *problemsQuery) migrate() {
	if q.Options.SortProblems == "priority" {
		q.Options.SortProblems = "severity"
	}
	if q.Triggers.MinSeverity != 0 {
		q.Options.MinSeverity = q.Triggers.MinSeverity
	}
	if q.Schema < 12 && q.Options.MinSeverity != 0 {
		q.Options.Severities = nil
		for severity := 0; severity <= 5; severity++ {
			if severity >= q.Options.MinSeverity {
				q.Options.Severities = append(q.Options.Severities, severity)
			}
		}
	}
	if q.Schema < 13 && q.Tags.Filter != "" && len(q.ProblemTags) == 0 {
		for _, t := range parseTags(q.Tags.Filter) {
			if t.tag != "" {
				q.ProblemTags = append(q.ProblemTags, problemTagFilter{Tag: t.tag, Value: deref(t.value), Operator: "1"})
			}
		}
		q.Tags.Filter = ""
	}
}

func (ds *ZabbixDatasourceInstance) queryProblems(ctx context.Context, q backend.DataQuery, pluginCtx backend.PluginContext) ([]*data.Frame, error) {
	query, err := readProblemsQuery(q)
	if err != nil {
		return nil, err
	}
	version, err := ds.zabbix.GetVersion(ctx)
	if err != nil {
		return nil, err
	}

	problems, err := ds.getProblems(ctx, query, q.TimeRange, version)
	if err != nil {
		return nil, err
	}
	users, err := ds.zabbix.GetUsers(ctx)
	if err != nil {
		return nil, err
	}
	proxies := map[string]zabbix.Object{}
	if query.Options.HostProxy {
		list, err := ds.zabbix.GetProxies(ctx)
		if err != nil {
			return nil, err
		}
		for _, proxy := range list {
			proxies[proxy.Get("proxyid")] = proxy
		}
	}

	showAckButton := !ds.Settings.DisableReadOnlyUsersAck || isEditor(pluginCtx.User)
	capabilities := actionCapabilities{Unacknowledge: version >= 50, Suppress: version >= 62}
	for i := range problems {
		p := &problems[i]
		p.HostInMaintenance = slices.ContainsFunc(p.Hosts, func(h zabbix.Object) bool { return h.Get("maintenance_status") == "1" })
		p.Maintenance = p.Suppressed == "1"
		p.ShowAckButton = showAckButton
		p.ActionCapabilities = capabilities
	}

	problems, err = filterProblems(ctx, problems, query)
	if err != nil {
		return nil, err
	}
	sortProblems(problems, query.Options.SortProblems)

	datasource := query.Datasource
	if len(datasource) == 0 || string(datasource) == "null" {
		datasource, err = json.Marshal(map[string]string{
			"type": pluginCtx.DataSourceInstanceSettings.Type,
			"uid":  pluginCtx.DataSourceInstanceSettings.UID,
		})
		if err != nil {
			return nil, err
		}
	}
	for i := range problems {
		problems[i].Datasource = datasource
	}

	formatAcknowledges(problems, users)
	setHostProxies(problems, proxies)
	if query.Options.HostIP {
		if err := ds.setHostIPs(ctx, problems); err != nil {
			return nil, err
		}
	}

	frame, err := problemsFrame(q.RefID, problems)
	if err != nil {
		return nil, err
	}
	return []*data.Frame{frame}, nil
}

func (ds *ZabbixDatasourceInstance) getProblems(ctx context.Context, query problemsQuery, timeRange backend.TimeRange, version int) ([]problemDTO, error) {
	showProblems := query.ShowProblems
	if showProblems == "" {
		showProblems = "problems"
	}
	history := showProblems == "history" || query.Options.UseTimeRange

	recent := showProblems == "recent"
	opts := zabbix.ProblemsOptions{
		Recent:   &recent,
		Tags:     problemTagParams(query),
		EvalType: query.EvalType.String(),
		Limit:    query.Options.Limit,
		Search:   zabbix.ProblemNameSearchFor(query.Trigger.Filter),
		Symptom:  query.Options.Symptom,
	}
	if ack := query.Options.Acknowledged; ack != nil && (*ack == 0 || *ack == 1) {
		acknowledged := *ack == 1
		opts.Acknowledged = &acknowledged
	}
	if len(query.Options.Severities) > 0 {
		opts.Severities = []int{}
		for severity := 0; severity <= 5; severity++ {
			if slices.Contains(query.Options.Severities, severity) {
				opts.Severities = append(opts.Severities, severity)
			}
		}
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
	if query.Host.Filter != "" && (history || query.Host.Filter != "/.*/") {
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

	var zbxProblems []zabbix.Problem
	var err error
	if history {
		opts.TimeFrom, opts.TimeTill = timeRange.From.Unix(), timeRange.To.Unix()
		zbxProblems, err = ds.zabbix.GetProblemEvents(ctx, opts)
	} else {
		zbxProblems, err = ds.zabbix.GetProblems(ctx, opts)
	}
	if err != nil || len(zbxProblems) == 0 {
		return nil, err
	}

	triggerIDs := make([]string, 0, len(zbxProblems))
	for _, p := range zbxProblems {
		triggerIDs = append(triggerIDs, p.ObjectID)
	}
	// Comment macros are expanded per problem when the item values at problem start are fetched.
	triggers, err := ds.zabbix.GetTriggersByIDs(ctx, triggerIDs, !query.Options.FetchHistoricalItemValue)
	if err != nil {
		return nil, err
	}
	problems := joinProblemsWithTriggers(zbxProblems, triggers, !history)

	if query.Options.FetchHistoricalItemValue {
		problems, err = ds.addItemValuesAtProblemStart(ctx, problems)
		if err != nil {
			return nil, err
		}
	}
	return ds.filterProblemsByProxy(ctx, problems, query.Proxy.Filter)
}

// joinProblemsWithTriggers takes the description of an event.get problem from its trigger, and gives it no operational data.
func joinProblemsWithTriggers(problems []zabbix.Problem, triggers map[string]zabbix.Trigger, fromProblemGet bool) []problemDTO {
	dtos := make([]problemDTO, 0, len(problems))
	for _, p := range problems {
		t, ok := triggers[p.ObjectID]
		if !ok {
			continue
		}
		timestamp, _ := strconv.ParseInt(p.Clock, 10, 64)
		dto := problemDTO{
			TriggerID:       p.ObjectID,
			EventID:         p.EventID,
			Timestamp:       timestamp,
			Name:            p.Name,
			Severity:        p.Severity,
			Acknowledged:    p.Acknowledged,
			Acknowledges:    p.Acknowledges,
			Tags:            p.Tags,
			Suppressed:      p.Suppressed,
			SuppressionData: p.SuppressionData,
			Description:     t.Description,
			Comments:        t.Comments,
			Value:           t.Value,
			Groups:          t.Groups,
			Hosts:           t.Hosts,
			Items:           t.Items,
			URL:             t.URL,
			Expression:      t.Expression,
			CorrelationMode: t.CorrelationMode,
			CorrelationTag:  t.CorrelationTag,
			ManualClose:     t.ManualClose,
			State:           t.State,
			Error:           t.Error,
		}
		if fromProblemGet {
			opdata := p.Opdata
			dto.Opdata = &opdata
			if p.Name != "" {
				dto.Description = p.Name
			}
		}
		dtos = append(dtos, dto)
	}
	return dtos
}

func (ds *ZabbixDatasourceInstance) filterProblemsByProxy(ctx context.Context, problems []problemDTO, proxyFilter string) ([]problemDTO, error) {
	if proxyFilter == "" || proxyFilter == "/.*/" {
		return problems, nil
	}
	proxies, err := ds.zabbix.GetFilteredProxies(ctx, proxyFilter)
	if err != nil {
		return nil, err
	}
	proxyIDs := make([]string, 0, len(proxies))
	for _, proxy := range proxies {
		proxyIDs = append(proxyIDs, proxy.Get("proxyid"))
	}
	return slices.DeleteFunc(problems, func(p problemDTO) bool {
		return !slices.ContainsFunc(p.Hosts, func(h zabbix.Object) bool {
			return slices.Contains(proxyIDs, hostProxyID(h))
		})
	}), nil
}

// hostProxyID reads "proxyid" from Zabbix 7.0 and "proxy_hostid" before.
func hostProxyID(host zabbix.Object) string {
	if id := host.Get("proxyid"); id != "" {
		return id
	}
	return host.Get("proxy_hostid")
}

// addItemValuesAtProblemStart also expands the host, item and user macros in the problem texts.
func (ds *ZabbixDatasourceInstance) addItemValuesAtProblemStart(ctx context.Context, problems []problemDTO) ([]problemDTO, error) {
	if len(problems) == 0 {
		return problems, nil
	}
	var items, itemsWithType []zabbix.Object
	seenItems := map[string]bool{}
	needsUserMacros := false
	minTimestamp, maxTimestamp := problems[0].Timestamp, problems[0].Timestamp
	for _, p := range problems {
		for _, item := range p.Items {
			if id := item.Get("itemid"); !seenItems[id] {
				seenItems[id] = true
				items = append(items, item)
			}
		}
		needsUserMacros = needsUserMacros || userMacroPattern.MatchString(p.Description) ||
			userMacroPattern.MatchString(p.Comments) || userMacroPattern.MatchString(deref(p.Opdata))
		minTimestamp, maxTimestamp = min(minTimestamp, p.Timestamp), max(maxTimestamp, p.Timestamp)
	}
	for _, item := range items {
		if item.Has("value_type") {
			itemsWithType = append(itemsWithType, item)
		}
	}
	if len(itemsWithType) == 0 && !needsUserMacros {
		return problems, nil
	}

	// A long-open problem must not widen the history.get window without bound.
	timeFrom := max(minTimestamp-historyLookbackSeconds, maxTimestamp-maxHistoryWindowSeconds)
	timeTill := maxTimestamp + 60

	var history []zabbix.HistoryRecord
	var hostMacros, globalMacros []zabbix.UserMacro
	var err error
	if len(itemsWithType) > 0 {
		history, err = ds.zabbix.GetHistoryRecords(ctx, itemsWithType, timeFrom, timeTill, historyFetchLimit)
		if err != nil {
			return nil, err
		}
	}
	if needsUserMacros {
		var hostIDs []string
		for _, p := range problems {
			for _, h := range p.Hosts {
				if id := h.Get("hostid"); id != "" && !slices.Contains(hostIDs, id) {
					hostIDs = append(hostIDs, id)
				}
			}
		}
		if len(hostIDs) > 0 {
			hostMacros, err = ds.zabbix.GetHostMacros(ctx, hostIDs)
			if err != nil {
				return nil, err
			}
		}
		globalMacros, err = ds.zabbix.GetGlobalMacros(ctx)
		if err != nil {
			return nil, err
		}
	}

	historyByItem := map[string][]zabbix.HistoryRecord{}
	for _, record := range history {
		historyByItem[record.ItemID] = append(historyByItem[record.ItemID], record)
	}

	for i := range problems {
		p := &problems[i]
		values := make([]itemValues, 0, len(p.Items))
		updatedItems := make([]zabbix.Object, 0, len(p.Items))
		for _, item := range p.Items {
			v := itemValues{}
			if item.Has("lastvalue") {
				lastValue := item.Get("lastvalue")
				v.lastValue = &lastValue
			}
			if record, ok := valueAtTime(historyByItem[item.Get("itemid")], p.Timestamp); ok {
				v.valueAtStart = &record.Value
				item = item.Clone()
				item.Set("lastvalue", record.Value)
			}
			values = append(values, v)
			updatedItems = append(updatedItems, item)
		}

		var hostIDs []string
		for _, h := range p.Hosts {
			if id := h.Get("hostid"); id != "" {
				hostIDs = append(hostIDs, id)
			}
		}
		expand := func(text string) string {
			if text == "" {
				return text
			}
			if len(p.Hosts) > 0 {
				text = strings.ReplaceAll(text, "{HOST.NAME}", p.Hosts[0].Get("name"))
				text = strings.ReplaceAll(text, "{HOST.HOST}", p.Hosts[0].Get("host"))
			}
			text = expandItemMacros(text, values)
			return expandUserMacros(text, hostMacros, globalMacros, hostIDs)
		}
		p.Description = expand(p.Description)
		p.Comments = expand(p.Comments)
		if p.Opdata != nil {
			opdata := expand(*p.Opdata)
			p.Opdata = &opdata
		}
		p.Items = updatedItems
	}
	return problems, nil
}

type itemValues struct {
	valueAtStart *string
	lastValue    *string
}

func valueAtTime(history []zabbix.HistoryRecord, timestamp int64) (zabbix.HistoryRecord, bool) {
	for i := len(history) - 1; i >= 0; i-- {
		if clock, err := strconv.ParseFloat(history[i].Clock, 64); err == nil && clock <= float64(timestamp) {
			return history[i], true
		}
	}
	return zabbix.HistoryRecord{}, false
}

func expandItemMacros(text string, items []itemValues) string {
	if len(items) == 0 {
		return text
	}
	value := func(v itemValues) string { return deref(cmp.Or(v.valueAtStart, v.lastValue)) }
	text = strings.ReplaceAll(text, "{ITEM.VALUE}", value(items[0]))
	text = strings.ReplaceAll(text, "{ITEM.LASTVALUE}", deref(items[0].lastValue))
	for i, v := range items {
		text = strings.ReplaceAll(text, fmt.Sprintf("{ITEM%d.VALUE}", i+1), value(v))
		text = strings.ReplaceAll(text, fmt.Sprintf("{ITEM%d.LASTVALUE}", i+1), deref(v.lastValue))
	}
	return text
}

// expandUserMacros prefers a macro of the problem hosts to a global macro, and skips a macro without a value, such as a secret macro.
func expandUserMacros(text string, hostMacros, globalMacros []zabbix.UserMacro, hostIDs []string) string {
	return userMacroPattern.ReplaceAllStringFunc(text, func(name string) string {
		i := slices.IndexFunc(hostMacros, func(m zabbix.UserMacro) bool {
			return m.Macro == name && m.HostID != nil && slices.Contains(hostIDs, *m.HostID)
		})
		if i >= 0 && hostMacros[i].Value != nil {
			return *hostMacros[i].Value
		}
		i = slices.IndexFunc(globalMacros, func(m zabbix.UserMacro) bool { return m.Macro == name })
		if i >= 0 && globalMacros[i].Value != nil {
			return *globalMacros[i].Value
		}
		return name
	})
}

// filterProblems stops at the query deadline, because each regex match can take up to the regexp2 match timeout.
func filterProblems(ctx context.Context, problems []problemDTO, query problemsQuery) ([]problemDTO, error) {
	if filter := query.Trigger.Filter; filter != "" {
		match, err := zabbix.ProblemNameMatcher(filter)
		if err != nil {
			return nil, err
		}
		filtered := problems[:0]
		for _, p := range problems {
			if err := ctx.Err(); err != nil {
				return nil, fmt.Errorf("filter problems by name: %w", err)
			}
			ok, err := match(p.Name)
			if err != nil {
				return nil, err
			}
			if ok {
				filtered = append(filtered, p)
			}
		}
		problems = filtered
	}
	if !query.Options.HostsInMaintenance {
		problems = slices.DeleteFunc(problems, func(p problemDTO) bool { return p.Maintenance })
	}
	return problems, nil
}

// sortProblems compares event IDs as strings, as the frontend does.
func sortProblems(problems []problemDTO, sortBy string) {
	switch sortBy {
	case "severity":
		sort.SliceStable(problems, func(i, j int) bool {
			if problems[i].Severity != problems[j].Severity {
				return problems[i].Severity > problems[j].Severity
			}
			return problems[i].EventID > problems[j].EventID
		})
	case "lastchange":
		sort.SliceStable(problems, func(i, j int) bool {
			if problems[i].Timestamp != problems[j].Timestamp {
				return problems[i].Timestamp > problems[j].Timestamp
			}
			return problems[i].EventID > problems[j].EventID
		})
	}
}

// formatAcknowledges formats the acknowledge time in UTC, because the backend has no viewer time zone.
func formatAcknowledges(problems []problemDTO, users []zabbix.User) {
	usersByID := make(map[string]zabbix.User, len(users))
	for _, u := range users {
		usersByID[u.UserID] = u
	}
	for _, p := range problems {
		for _, ack := range p.Acknowledges {
			user, ok := usersByID[ack.Get("userid")]
			if !ok && ack.Get("userid") == "1" {
				user = zabbix.User{Username: "Admin"}
			}
			ack.Set("user", user.Username)
			ack.Set("name", user.Name)
			ack.Set("surname", user.Surname)
			if clock, err := strconv.ParseInt(ack.Get("clock"), 10, 64); err == nil {
				ack.Set("time", time.Unix(clock, 0).UTC().Format("2006-01-02 15:04:05"))
			}
		}
	}
}

func setHostProxies(problems []problemDTO, proxies map[string]zabbix.Object) {
	for _, p := range problems {
		if len(p.Hosts) == 0 {
			continue
		}
		host := p.Hosts[0]
		proxyID := hostProxyID(host)
		if proxyID == "0" {
			continue
		}
		proxy, ok := proxies[proxyID]
		if !ok {
			host.Set("proxy", "")
			continue
		}
		if name, ok := proxy["host"]; ok {
			host["proxy"] = name
		} else {
			delete(host, "proxy")
		}
	}
}

func (ds *ZabbixDatasourceInstance) setHostIPs(ctx context.Context, problems []problemDTO) error {
	var hostIDs []string
	for _, p := range problems {
		if len(p.Hosts) > 0 {
			if id := p.Hosts[0].Get("hostid"); id != "" && !slices.Contains(hostIDs, id) {
				hostIDs = append(hostIDs, id)
			}
		}
	}
	if len(hostIDs) == 0 {
		return nil
	}
	hosts, err := ds.zabbix.GetHostInterfaces(ctx, hostIDs)
	if err != nil {
		return err
	}
	interfacesByHost := make(map[string][]zabbix.HostInterface, len(hosts))
	for _, h := range hosts {
		interfacesByHost[h.HostID] = h.Interfaces
	}
	for _, p := range problems {
		if len(p.Hosts) == 0 {
			continue
		}
		var ips []string
		for _, iface := range interfacesByHost[p.Hosts[0].Get("hostid")] {
			if iface.UseIP == "1" && iface.IP != "" {
				ips = append(ips, iface.IP)
			}
		}
		p.Hosts[0].Set("hostIp", strings.Join(ips, ", "))
	}
	return nil
}

func problemTagParams(query problemsQuery) []zabbix.ProblemTagParam {
	if len(query.ProblemTags) == 0 {
		return legacyTagParams(query.Tags.Filter)
	}

	var params []zabbix.ProblemTagParam
	for _, f := range query.ProblemTags {
		tag := strings.TrimSpace(trimRegexAnchors(f.Tag))
		value := strings.TrimSpace(trimRegexAnchors(f.Value))
		operator := f.Operator.Int()
		switch {
		case tag == "":
		case operator == tagOperatorExists || operator == tagOperatorDoesNotExist:
			params = append(params, zabbix.ProblemTagParam{Tag: tag, Operator: operator})
		case value == "" && strings.Contains(tag, ":"):
			// A template variable in the tag field can expand to the "tag:value, ..." text of the legacy filter.
			for _, t := range parseTags(tag) {
				if t.tag != "" {
					v := deref(t.value)
					params = append(params, zabbix.ProblemTagParam{Tag: t.tag, Value: &v, Operator: operator})
				}
			}
		default:
			params = append(params, zabbix.ProblemTagParam{Tag: tag, Value: &value, Operator: operator})
		}
	}
	return params
}

// legacyTagParams parses the free-text tags filter, which template variables wrap in regex anchors.
func legacyTagParams(filter string) []zabbix.ProblemTagParam {
	var params []zabbix.ProblemTagParam
	for _, t := range parseTags(trimRegexAnchors(filter)) {
		params = append(params, zabbix.ProblemTagParam{Tag: t.tag, Value: t.value, Operator: tagOperatorEquals})
	}
	return params
}

func trimRegexAnchors(s string) string {
	return strings.Replace(strings.Replace(s, "/^", "", 1), "$/", "", 1)
}

type parsedTag struct {
	tag   string
	value *string
}

// parseTags parses "tag1:value1, tag2:value2", with a nil value for a tag without a colon.
func parseTags(s string) []parsedTag {
	if s == "" {
		return nil
	}
	var tags []parsedTag
	for _, part := range strings.Split(s, ",") {
		fields := strings.Split(strings.TrimSpace(part), ":")
		t := parsedTag{tag: strings.TrimSpace(fields[0])}
		if len(fields) > 1 {
			value := strings.TrimSpace(fields[1])
			t.value = &value
		}
		tags = append(tags, t)
	}
	return tags
}

func isEditor(user *backend.User) bool {
	return user != nil && (user.Role == roleEditor || user.Role == roleAdmin)
}

func problemsFrame(refID string, problems []problemDTO) (*data.Frame, error) {
	values := make([]json.RawMessage, 0, len(problems))
	for _, p := range problems {
		value, err := json.Marshal(p)
		if err != nil {
			return nil, fmt.Errorf("encode problem %s: %w", p.EventID, err)
		}
		values = append(values, value)
	}
	field := data.NewField("Problems", nil, values)
	field.Config = &data.FieldConfig{Custom: map[string]any{"type": "problems"}}
	frame := data.NewFrame("problems", field)
	frame.RefID = refID
	return frame, nil
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
