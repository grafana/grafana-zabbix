package zabbix

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/dlclark/regexp2"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func (item *Item) ExpandItemName() string {
	name := item.Name
	key := item.Key

	if !strings.Contains(key, "[") {
		return name
	}

	keyParamsStr := key[strings.Index(key, "[")+1 : strings.LastIndex(key, "]")]
	keyParams := splitKeyParams(keyParamsStr)

	for i := len(keyParams); i >= 1; i-- {
		name = strings.ReplaceAll(name, fmt.Sprintf("$%v", i), keyParams[i-1])
	}

	return name
}

// sortItemsByNameTieBreak makes the order of items that share a name deterministic, like the
// frontend's sortItemsByNameTieBreak. The items are expected to be sorted by name already (item.get
// with sortfield "name") and that order is kept, so the name collation stays the one of the Zabbix
// database. Zabbix before 8.0 returned items with equal names in itemid order, but Zabbix 8.0 returns
// them in arbitrary order, so each run of equal names is ordered by host name, then by itemid.
// It must run before expandItems: item.get sorts by the raw name, so legacy names with positional
// macros ($1) only form runs of equal names before they are expanded.
func sortItemsByNameTieBreak(items []*Item) {
	hostName := func(item *Item) string {
		if len(item.Hosts) > 0 {
			return item.Hosts[0].Name
		}
		return ""
	}
	for start := 0; start < len(items); {
		end := start + 1
		for end < len(items) && items[end].Name == items[start].Name {
			end++
		}
		run := items[start:end]
		sort.Slice(run, func(i, j int) bool {
			hostI, hostJ := hostName(run[i]), hostName(run[j])
			if hostI != hostJ {
				return hostI < hostJ
			}
			// Item IDs are numeric strings: a shorter ID is a smaller number.
			if len(run[i].ID) != len(run[j].ID) {
				return len(run[i].ID) < len(run[j].ID)
			}
			return run[i].ID < run[j].ID
		})
		start = end
	}
}

func expandItems(items []*Item) []*Item {
	for i := 0; i < len(items); i++ {
		items[i].Name = items[i].ExpandItemName()
	}
	return items
}

func splitKeyParams(paramStr string) []string {
	params := []string{}
	quoted := false
	inArray := false
	splitSymbol := ","
	param := ""

	for _, r := range paramStr {
		symbol := string(r)
		if symbol == `"` && inArray {
			param += symbol
		} else if symbol == `"` && quoted {
			quoted = false
		} else if symbol == `"` && !quoted {
			quoted = true
		} else if symbol == "[" && !quoted {
			inArray = true
		} else if symbol == "]" && !quoted {
			inArray = false
		} else if symbol == splitSymbol && !quoted && !inArray {
			params = append(params, param)
			param = ""
		} else {
			param += symbol
		}
	}

	params = append(params, param)
	return params
}


// safeRegexpCompile compiles a regex with timeout protection
func safeRegexpCompile(pattern string) (*regexp2.Regexp, error) {
	// Channel to receive compilation result
	resultCh := make(chan struct {
		regex *regexp2.Regexp
		err   error
	}, 1)
	
	// Compile regex in goroutine with timeout
	go func() {
		regex, err := regexp2.Compile(pattern, regexp2.RE2)
		resultCh <- struct {
			regex *regexp2.Regexp
			err   error
		}{regex, err}
	}()
	
	// Wait for compilation or timeout
	select {
	case result := <-resultCh:
		return result.regex, result.err
	case <-time.After(5 * time.Second):
		return nil, fmt.Errorf("regex compilation timeout (5s) - pattern may be too complex")
	}
}

// ParseFilter parses a "/regex/flags" filter the way every group, host and item filter of the
// plugin is parsed. It returns nil and no error for a plain filter, which must match exactly.
func ParseFilter(filter string) (*regexp2.Regexp, error) {
	return parseFilter(filter)
}

func parseFilter(filter string) (*regexp2.Regexp, error) {
	vaildREModifiers := "imncsxrde"
	regex := regexp.MustCompile(`^/(.+)/([imncsxrde]*)$`)
	flagRE := regexp.MustCompile(fmt.Sprintf("[%s]+", vaildREModifiers))

	matches := regex.FindStringSubmatch(filter)
	if len(matches) <= 1 {
		return nil, nil
	}

	regexPattern := matches[1]

	pattern := ""
	if matches[2] != "" {
		if flagRE.MatchString(matches[2]) {
			pattern += "(?" + matches[2] + ")"
		} else {
			return nil, backend.DownstreamErrorf("error parsing regexp: unsupported flags `%s` (expected [%s])", matches[2], vaildREModifiers)
		}
	}
	pattern += regexPattern

	// Security: Compile regex with timeout protection
	compiled, err := safeRegexpCompile(pattern)
	if err != nil {
		return nil, backend.DownstreamErrorf("error parsing regexp: %v", err)
	}

	// Set match timeout for runtime DoS protection (5 second timeout)
	compiled.MatchTimeout = 5 * time.Second

	return compiled, nil
}

func isRegex(filter string) bool {
	regex := regexp.MustCompile(`^/(.+)/([imncsxrde]*)$`)
	return regex.MatchString(filter)
}

func itemTagToString(tag Tag) string {
	if tag.Value != "" {
		return fmt.Sprintf("%s: %s", tag.Tag, tag.Value)
	} else {
		return tag.Tag
	}
}

// ParseLegacyItemTags converts the free-text item tag filter ("tag: value, tag2") into builder rows.
// The legacy filter matched with Equals; a regex stays a single row and is expanded at query time.
func ParseLegacyItemTags(filter string) []ItemTagFilter {
	filter = strings.TrimSpace(filter)
	if filter == "" {
		return nil
	}
	if isRegex(filter) {
		return []ItemTagFilter{{Tag: filter, Operator: TagOperatorEquals}}
	}
	rows := make([]ItemTagFilter, 0)
	for _, tagStr := range strings.Split(filter, ",") {
		tag := parseItemTag(tagStr)
		if tag.Tag != "" {
			rows = append(rows, ItemTagFilter{Tag: tag.Tag, Value: tag.Value, Operator: TagOperatorEquals})
		}
	}
	return rows
}

func parseItemTag(tagStr string) Tag {
	tag := Tag{}
	firstIdx := strings.Index(tagStr, ":")
	if firstIdx > 0 {
		tag.Tag = strings.TrimSpace(tagStr[:firstIdx])
		if firstIdx < len(tagStr)-1 {
			tag.Value = strings.TrimSpace(tagStr[firstIdx+1:])
		}
	} else {
		tag.Tag = strings.TrimSpace(tagStr)
	}
	return tag
}
