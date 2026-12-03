package datasource

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/alexanderzobnin/grafana-zabbix/pkg/zabbix"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
)

// ErrITServiceQueryWithoutSLAFilter is returned for IT service queries saved before SLA filters existed.
var ErrITServiceQueryWithoutSLAFilter = errors.New("IT service queries without an SLA filter are not supported in the backend, open the query in the query editor and save it")

const (
	minSLAIntervalSeconds = 3600
	maxSLIPeriods         = 100
)

var momentDurationPattern = regexp.MustCompile(`^(\d+)(y|M|w|d|h|m|s)`)

// timeNow is the time of the Service status frame.
var timeNow = time.Now

type itServiceQuery struct {
	ITServiceFilter string          `json:"itServiceFilter"`
	ITService       json.RawMessage `json:"itservice"`
	SLAFilter       *string         `json:"slaFilter"`
	SLAProperty     json.RawMessage `json:"slaProperty"`
	SLAInterval     string          `json:"slaInterval"`
	Functions       []QueryFunction `json:"functions"`
}

func (ds *ZabbixDatasourceInstance) queryITServices(ctx context.Context, q backend.DataQuery) ([]*data.Frame, error) {
	var query itServiceQuery
	if err := json.Unmarshal(q.JSON, &query); err != nil {
		return nil, backend.DownstreamError(fmt.Errorf("could not read IT service query: %w", err))
	}
	slaProperty := query.slaProperty()
	if query.SLAInterval == "" {
		query.SLAInterval = "none"
	}
	hasLegacyService := len(query.ITService) > 0 && string(query.ITService) != "null"
	if (!hasLegacyService && query.ITServiceFilter == "") || slaProperty == "" {
		return nil, nil
	}
	if query.SLAFilter == nil {
		return nil, backend.DownstreamError(ErrITServiceQueryWithoutSLAFilter)
	}

	timeFrom, timeTo, err := shiftTimeRange(q.TimeRange.From.Unix(), q.TimeRange.To.Unix(), query.Functions)
	if err != nil {
		return nil, backend.DownstreamError(err)
	}

	allServices, err := ds.zabbix.GetServices(ctx, nil)
	if err != nil {
		return nil, err
	}
	services, err := zabbix.FilterByName(ctx, allServices, func(s zabbix.Service) string { return s.Name }, query.ITServiceFilter)
	if err != nil {
		return nil, err
	}
	serviceIDs := make([]string, 0, len(services))
	for _, s := range services {
		serviceIDs = append(serviceIDs, s.ServiceID)
	}

	if slaProperty == "status" {
		statuses, err := ds.zabbix.GetServices(ctx, serviceIDs)
		if err != nil {
			return nil, err
		}
		return []*data.Frame{serviceStatusFrame(q.RefID, statuses)}, nil
	}

	allSLAs, err := ds.zabbix.GetSLAs(ctx)
	if err != nil {
		return nil, err
	}
	slas, err := zabbix.FilterByName(ctx, allSLAs, func(s zabbix.SLA) string { return s.Name }, *query.SLAFilter)
	if err != nil || len(slas) == 0 {
		return nil, err
	}
	periods, err := sliPeriods(timeFrom, timeTo, query.SLAInterval, q.Interval)
	if err != nil {
		return nil, backend.DownstreamError(err)
	}
	responses := make([]zabbix.SLIResponse, 0, len(slas))
	for _, sla := range slas {
		sli, err := ds.zabbix.GetSLI(ctx, sla.SLAID, serviceIDs, timeFrom, timeTo, periods)
		if err != nil {
			return nil, err
		}
		responses = append(responses, sli)
	}
	return []*data.Frame{sliFrame(q.RefID, responses, slas, services, legacySLIProperty(slaProperty))}, nil
}

// slaProperty also reads the {"property": ...} object of queries saved by old versions.
func (q itServiceQuery) slaProperty() string {
	var property string
	if err := json.Unmarshal(q.SLAProperty, &property); err == nil {
		return property
	}
	var legacy struct {
		Property string `json:"property"`
	}
	if err := json.Unmarshal(q.SLAProperty, &legacy); err == nil {
		return legacy.Property
	}
	return ""
}

func legacySLIProperty(property string) string {
	switch property {
	case "sla":
		return "sli"
	case "okTime":
		return "uptime"
	case "downtimeTime":
		return "downtime"
	}
	return property
}

// shiftTimeRange applies the timeShift functions as the frontend does, with moment.js unit sizes.
func shiftTimeRange(from, to int64, functions []QueryFunction) (int64, int64, error) {
	for _, f := range functions {
		if f.Def.Name != "timeShift" || len(f.Params) == 0 {
			continue
		}
		interval, ok := f.Params[0].(string)
		if !ok {
			return 0, 0, fmt.Errorf("timeShift: interval must be a string, got %v", f.Params[0])
		}
		unsigned := strings.TrimLeft(interval, "+-")
		sign := int64(1)
		if interval[:len(interval)-len(unsigned)] == "+" {
			sign = -1
		}
		shift, err := momentSeconds(unsigned)
		if err != nil {
			return 0, 0, fmt.Errorf("timeShift: %w", err)
		}
		from, to = from-sign*shift, to-sign*shift
	}
	return from, to, nil
}

// momentSeconds returns the length of a "<number><unit>" interval as moment.duration() computes it.
func momentSeconds(interval string) (int64, error) {
	match := momentDurationPattern.FindStringSubmatch(interval)
	if match == nil {
		return 0, fmt.Errorf("invalid interval %q", interval)
	}
	n, err := strconv.ParseInt(match[1], 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid interval %q: %w", interval, err)
	}
	monthDays := func(months int64) int64 { return int64(math.Round(float64(months) * 146097 / 4800)) }
	switch match[2] {
	case "y":
		return monthDays(12*n) * 86400, nil
	case "M":
		return monthDays(n) * 86400, nil
	case "w":
		return n * 7 * 86400, nil
	case "d":
		return n * 86400, nil
	case "h":
		return n * 3600, nil
	case "m":
		return n * 60, nil
	}
	return n, nil
}

// sliPeriods returns the number of sla.getsli periods for the SLA interval, at most maxSLIPeriods.
func sliPeriods(from, to int64, slaInterval string, queryInterval time.Duration) (int, error) {
	var interval int64
	switch slaInterval {
	case "none":
		return 1, nil
	case "auto":
		interval = max(autoSLAInterval(queryInterval.Milliseconds()*100)/1000, minSLAIntervalSeconds)
	default:
		var err error
		if interval, err = momentSeconds(slaInterval); err != nil {
			return 0, fmt.Errorf("SLA interval: %w", err)
		}
	}
	if interval <= 0 {
		return 0, nil
	}
	start := int64(math.Floor(float64(from)/float64(interval))) * interval
	end := int64(math.Ceil(float64(to)/float64(interval))) * interval
	return int(min(max((end-start)/interval, 0), maxSLIPeriods)), nil
}

// autoSLAInterval is rangeUtil.roundInterval of @grafana/data from one hour up. Shorter intervals
// round to less than minSLAIntervalSeconds, which replaces them.
func autoSLAInterval(ms int64) int64 {
	steps := []struct{ below, interval int64 }{
		{5_400_000, 3_600_000},
		{9_000_000, 7_200_000},
		{16_200_000, 10_800_000},
		{32_400_000, 21_600_000},
		{86_400_000, 43_200_000},
		{604_800_000, 86_400_000},
		{1_814_400_000, 604_800_000},
		{3_628_800_000, 2_592_000_000},
	}
	for _, s := range steps {
		if ms < s.below {
			return s.interval
		}
	}
	return 31_536_000_000
}

func serviceStatusFrame(refID string, services []zabbix.Service) *data.Frame {
	fields := data.Fields{data.NewField("Time", nil, []time.Time{timeNow()})}
	for _, s := range services {
		var status *float64
		if v, err := strconv.ParseFloat(s.Status, 64); err == nil {
			status = &v
		}
		fields = append(fields, data.NewField(s.Name, nil, []*float64{status}))
	}
	frame := data.NewFrame("Service status", fields...)
	frame.RefID = refID
	return frame
}

// sliFrame names each value field after its service, with the SLA name appended when there are several SLAs.
func sliFrame(refID string, responses []zabbix.SLIResponse, slas []zabbix.SLA, services []zabbix.Service, property string) *data.Frame {
	times := make([]time.Time, 0, len(responses[0].Periods))
	for _, p := range responses[0].Periods {
		times = append(times, time.UnixMilli(p.PeriodFrom*1000))
	}
	fields := data.Fields{data.NewField("Time", nil, times)}

	for i, sli := range responses {
		values := map[int][]*float64{}
		for _, row := range sli.SLI {
			for j, entry := range row {
				var v *float64
				_ = json.Unmarshal(entry[property], &v)
				values[j] = append(values[j], v)
			}
		}
		for j, id := range sli.ServiceIDs {
			name := id.String()
			for _, s := range services {
				if s.ServiceID == id.String() && (len(responses) == 1 || s.Name != "") {
					name = s.Name
					break
				}
			}
			if len(responses) > 1 {
				name = name + ": " + slas[i].Name
			}
			fields = append(fields, data.NewField(name, nil, values[j]))
		}
	}

	frame := data.NewFrame("SLI", fields...)
	frame.RefID = refID
	return frame
}
