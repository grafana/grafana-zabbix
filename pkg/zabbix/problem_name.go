package zabbix

import (
	"regexp"
	"slices"
	"strings"
)

var regexFilterPattern = regexp.MustCompile(`^/(.+)/([imncsxrde]*)$`)

// minLiteralLength stops a short fragment from narrowing the search too much.
const minLiteralLength = 3

// ProblemNameMatcher returns a function that reports whether a problem name matches filter.
// The filter is a regex (/pattern/flags), a case-insensitive wildcard pattern (*), or an exact name.
func ProblemNameMatcher(filter string) (func(name string) (bool, error), error) {
	re, err := parseFilter(filter)
	if err != nil {
		return nil, err
	}
	if re != nil {
		return re.MatchString, nil
	}
	if strings.Contains(filter, "*") {
		parts := strings.Split(filter, "*")
		for i, part := range parts {
			parts[i] = regexp.QuoteMeta(part)
		}
		wildcard, err := regexp.Compile("(?i)^" + strings.Join(parts, ".*") + "$")
		if err != nil {
			return nil, err
		}
		return func(name string) (bool, error) { return wildcard.MatchString(name), nil }, nil
	}
	return func(name string) (bool, error) { return name == filter, nil }, nil
}

// ProblemNameSearchFor returns the Zabbix search that narrows the problems before filter applies.
// A regex filter narrows to the literals that every match contains, when there are any.
func ProblemNameSearchFor(filter string) ProblemNameSearch {
	if filter == "" {
		return ProblemNameSearch{}
	}
	if regexFilterPattern.MatchString(filter) {
		literals := regexLiterals(filter)
		return ProblemNameSearch{Names: literals, ByAny: len(literals) > 1}
	}
	if strings.Contains(filter, "*") {
		return ProblemNameSearch{Names: []string{filter}, WildcardsEnabled: true}
	}
	return ProblemNameSearch{Names: []string{filter}}
}

// regexLiterals returns substrings such that every string matched by the regex filter
// contains at least one of them, or nil when no such set exists.
func regexLiterals(filter string) []string {
	pattern := regexFilterPattern.FindStringSubmatch(filter)[1]
	// A literal inside a negative look-around must not become a positive search.
	if strings.Contains(pattern, "(?") {
		return nil
	}

	var literals []string
	for _, branch := range splitTopLevelAlternation(stripAnchorsAndOuterGroup([]rune(pattern))) {
		literal := guaranteedLiteral(branch)
		if literal == "" {
			return nil
		}
		if !slices.Contains(literals, literal) {
			literals = append(literals, literal)
		}
	}
	return literals
}

// guaranteedLiteral returns the longest literal that every match of a regex branch contains, or "".
// Classes, escapes, optional characters and optional or alternation groups contribute no literal.
func guaranteedLiteral(pattern []rune) string {
	var runs []string
	var groupMarks []int
	var groupHasAlternation []bool
	var current []rune
	flush := func(dropLast bool) {
		if dropLast && len(current) > 0 {
			current = current[:len(current)-1]
		}
		if len(current) > 0 {
			runs = append(runs, string(current))
		}
		current = current[:0]
	}
	retract := func(mark int) {
		runs = runs[:min(mark, len(runs))]
	}
	skipQuantifier := func(i int) int {
		for i < len(pattern) && pattern[i] != '}' {
			i++
		}
		return i
	}

	for i := 0; i < len(pattern); i++ {
		ch := pattern[i]
		switch {
		case ch == '\\':
			flush(false)
			i++
		case ch == '[':
			flush(false)
			for i++; i < len(pattern) && pattern[i] != ']'; i++ {
				if pattern[i] == '\\' {
					i++
				}
			}
		case ch == '(':
			flush(false)
			groupMarks = append(groupMarks, len(runs))
			groupHasAlternation = append(groupHasAlternation, false)
		case ch == '|' && len(groupHasAlternation) > 0:
			flush(false)
			groupHasAlternation[len(groupHasAlternation)-1] = true
		case ch == ')':
			flush(false)
			mark, hasAlternation := 0, false
			if n := len(groupMarks); n > 0 {
				mark, groupMarks = groupMarks[n-1], groupMarks[:n-1]
				hasAlternation, groupHasAlternation = groupHasAlternation[n-1], groupHasAlternation[:n-1]
			}
			if hasAlternation {
				retract(mark)
			}
			if i+1 < len(pattern) {
				// `+` keeps a group mandatory, the other quantifiers can make it match zero times.
				switch next := pattern[i+1]; next {
				case '?', '*':
					retract(mark)
					i++
				case '{':
					retract(mark)
					i = skipQuantifier(i + 1)
				}
			}
		case ch == '?' || ch == '*':
			flush(true)
		case ch == '{':
			flush(true)
			i = skipQuantifier(i)
		case strings.ContainsRune(".+^$}|", ch):
			flush(false)
		default:
			current = append(current, ch)
		}
	}
	flush(false)

	longest := ""
	for _, run := range runs {
		if len([]rune(run)) > len([]rune(longest)) {
			longest = run
		}
	}
	if len([]rune(longest)) < minLiteralLength {
		return ""
	}
	return longest
}

// stripAnchorsAndOuterGroup strips the outer anchors and any capturing group that
// encloses the whole pattern, so `^(a|b)$` becomes `a|b`.
func stripAnchorsAndOuterGroup(p []rune) []rune {
	if len(p) > 0 && p[0] == '^' {
		p = p[1:]
	}
	if len(p) > 0 && p[len(p)-1] == '$' {
		p = p[:len(p)-1]
	}
	for len(p) > 0 && p[0] == '(' && (len(p) == 1 || p[1] != '?') {
		depth, end, inClass := 0, -1, false
	scan:
		for i := 0; i < len(p); i++ {
			switch ch := p[i]; {
			case ch == '\\':
				i++
			case inClass:
				inClass = ch != ']'
			case ch == '[':
				inClass = true
			case ch == '(':
				depth++
			case ch == ')':
				depth--
				if depth == 0 {
					end = i
					break scan
				}
			}
		}
		if end != len(p)-1 {
			break
		}
		p = p[1 : len(p)-1]
	}
	return p
}

// splitTopLevelAlternation splits a pattern on the `|` that are outside groups and character classes.
func splitTopLevelAlternation(pattern []rune) [][]rune {
	var branches [][]rune
	var current []rune
	depth, inClass := 0, false
	for i := 0; i < len(pattern); i++ {
		ch := pattern[i]
		switch {
		case ch == '\\':
			current = append(current, ch)
			if i+1 < len(pattern) {
				current = append(current, pattern[i+1])
			}
			i++
		case inClass:
			current = append(current, ch)
			inClass = ch != ']'
		case ch == '[':
			inClass = true
			current = append(current, ch)
		case ch == '(':
			depth++
			current = append(current, ch)
		case ch == ')':
			depth--
			current = append(current, ch)
		case ch == '|' && depth == 0:
			branches = append(branches, current)
			current = nil
		default:
			current = append(current, ch)
		}
	}
	return append(branches, current)
}
