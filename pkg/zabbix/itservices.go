package zabbix

import (
	"context"
	"fmt"
)

// Service is an IT service from service.get.
type Service struct {
	ServiceID string `json:"serviceid"`
	Name      string `json:"name"`
	Status    string `json:"status"`
}

// SLA is an SLA from sla.get.
type SLA struct {
	SLAID string `json:"slaid"`
	Name  string `json:"name"`
}

// SLIResponse is the result of sla.getsli. SLI holds one row for each period, with one entry for each service.
type SLIResponse struct {
	Periods    []SLIPeriod `json:"periods"`
	ServiceIDs []StringInt `json:"serviceids"`
	SLI        [][]Object  `json:"sli"`
}

// SLIPeriod is a reporting period of sla.getsli.
type SLIPeriod struct {
	PeriodFrom int64 `json:"period_from"`
	PeriodTo   int64 `json:"period_to"`
}

// GetServices returns the IT services with the given IDs, or all IT services when serviceIDs is nil.
func (ds *Zabbix) GetServices(ctx context.Context, serviceIDs []string) ([]Service, error) {
	params := ZabbixAPIParams{"output": "extend"}
	setIDs(params, "serviceids", serviceIDs)
	return requestList[Service](ctx, ds, "service.get", params)
}

// GetSLAs returns all SLAs.
func (ds *Zabbix) GetSLAs(ctx context.Context) ([]SLA, error) {
	return requestList[SLA](ctx, ds, "sla.get", ZabbixAPIParams{"output": "extend"})
}

// GetSLI returns the SLI of the given services for an SLA, split into periods.
func (ds *Zabbix) GetSLI(ctx context.Context, slaID string, serviceIDs []string, periodFrom, periodTo int64, periods int) (SLIResponse, error) {
	params := ZabbixAPIParams{
		"slaid":       slaID,
		"serviceids":  serviceIDs,
		"period_from": periodFrom,
		"period_to":   periodTo,
		"periods":     periods,
	}
	result, err := ds.Request(ctx, &ZabbixAPIRequest{Method: "sla.getsli", Params: params})
	if err != nil {
		return SLIResponse{}, err
	}
	var sli SLIResponse
	if err := convertTo(result, &sli); err != nil {
		return SLIResponse{}, fmt.Errorf("decode sla.getsli result: %w", err)
	}
	return sli, nil
}

// FilterByName returns the items whose name matches filter: every match of a regex filter
// (/pattern/flags), or else the first item with exactly that name.
func FilterByName[T any](ctx context.Context, items []T, name func(T) string, filter string) ([]T, error) {
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}
	var filtered []T
	for _, item := range items {
		if re == nil {
			if name(item) == filter {
				return []T{item}, nil
			}
			continue
		}
		if err := ctx.Err(); err != nil {
			return nil, fmt.Errorf("filter by name: %w", err)
		}
		match, err := re.MatchString(name(item))
		if err != nil {
			return nil, err
		}
		if match {
			filtered = append(filtered, item)
		}
	}
	return filtered, nil
}
