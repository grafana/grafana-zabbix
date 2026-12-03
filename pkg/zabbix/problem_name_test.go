package zabbix

import (
	"reflect"
	"testing"
)

func TestProblemNameSearchFor(t *testing.T) {
	tests := []struct {
		filter string
		want   ProblemNameSearch
	}{
		{filter: "", want: ProblemNameSearch{}},
		{filter: "High CPU load", want: ProblemNameSearch{Names: []string{"High CPU load"}}},
		{filter: "CPU*", want: ProblemNameSearch{Names: []string{"CPU*"}, WildcardsEnabled: true}},
		{filter: "/CPU load/", want: ProblemNameSearch{Names: []string{"CPU load"}}},
		{filter: "/^CPU load.*$/", want: ProblemNameSearch{Names: []string{"CPU load"}}},
		{filter: "/CPU loads?/", want: ProblemNameSearch{Names: []string{"CPU load"}}},
		{filter: "/Disk[0-9]+ full/", want: ProblemNameSearch{Names: []string{" full"}}},
		{filter: "/a.b/", want: ProblemNameSearch{}},
		{filter: "/(Datastore free space|Unavailable by ICMP|Zabbix agent is not available)/", want: ProblemNameSearch{
			Names: []string{"Datastore free space", "Unavailable by ICMP", "Zabbix agent is not available"},
			ByAny: true,
		}},
		{filter: "/Datastore free space|Unavailable by ICMP/", want: ProblemNameSearch{
			Names: []string{"Datastore free space", "Unavailable by ICMP"},
			ByAny: true,
		}},
		{filter: "/(CPU load|.*)/", want: ProblemNameSearch{}},
		{filter: "/^(?!.*Zabbix agent).*/", want: ProblemNameSearch{}},
		{filter: "/foo(?=bar)/", want: ProblemNameSearch{}},
		{filter: "/^CPU (user|system)$/", want: ProblemNameSearch{Names: []string{"CPU "}}},
		{filter: "/CPU (user|system) time/", want: ProblemNameSearch{Names: []string{" time"}}},
		{filter: "/Disk (sda|sdb) is full/", want: ProblemNameSearch{Names: []string{" is full"}}},
		{filter: "/(user|system) %/", want: ProblemNameSearch{}},
		{filter: "/^(CPU|Memory) (user|system)$/", want: ProblemNameSearch{}},
		{filter: "/((ab|cd)efg)/", want: ProblemNameSearch{Names: []string{"efg"}}},
		{filter: "/(user|system)/", want: ProblemNameSearch{Names: []string{"user", "system"}, ByAny: true}},
		{filter: "/Memory used|CPU (user|system)/", want: ProblemNameSearch{Names: []string{"Memory used", "CPU "}, ByAny: true}},
		{filter: "/(Critical failure)?CPU load/", want: ProblemNameSearch{Names: []string{"CPU load"}}},
		{filter: "/(Very long prefix)*CPU load/", want: ProblemNameSearch{Names: []string{"CPU load"}}},
		{filter: "/(Prefix here){0,2}CPU load/", want: ProblemNameSearch{Names: []string{"CPU load"}}},
		{filter: "/(Foo bar|Baz qux)?Common part/", want: ProblemNameSearch{Names: []string{"Common part"}}},
		{filter: "/((Inner)?Outer)?Trailing text/", want: ProblemNameSearch{Names: []string{"Trailing text"}}},
		{filter: "/(Mandatory prefix)+CPU/", want: ProblemNameSearch{Names: []string{"Mandatory prefix"}}},
		{filter: "/(Critical failure)?.*/", want: ProblemNameSearch{}},
		{filter: "/^System \\[.*\\]: .*/", want: ProblemNameSearch{Names: []string{"System "}}},
	}
	for _, tc := range tests {
		t.Run(tc.filter, func(t *testing.T) {
			if got := ProblemNameSearchFor(tc.filter); !reflect.DeepEqual(got, tc.want) {
				t.Errorf("ProblemNameSearchFor(%q) = %+v, want %+v", tc.filter, got, tc.want)
			}
		})
	}
}

func TestProblemNameMatcher(t *testing.T) {
	tests := []struct {
		filter string
		name   string
		want   bool
	}{
		{filter: "CPU load", name: "CPU load", want: true},
		{filter: "CPU load", name: "High CPU load", want: false},
		{filter: "*cpu*", name: "High CPU load", want: true},
		{filter: "cpu*", name: "High CPU load", want: false},
		{filter: "Disk (sda)*", name: "Disk (sda) is full", want: true},
		{filter: "/cpu/i", name: "High CPU load", want: true},
		{filter: "/^cpu/", name: "High CPU load", want: false},
	}
	for _, tc := range tests {
		t.Run(tc.filter+"/"+tc.name, func(t *testing.T) {
			match, err := ProblemNameMatcher(tc.filter)
			if err != nil {
				t.Fatalf("ProblemNameMatcher(%q) error: %v", tc.filter, err)
			}
			got, err := match(tc.name)
			if err != nil {
				t.Fatalf("match(%q) error: %v", tc.name, err)
			}
			if got != tc.want {
				t.Errorf("ProblemNameMatcher(%q)(%q) = %v, want %v", tc.filter, tc.name, got, tc.want)
			}
		})
	}
}
