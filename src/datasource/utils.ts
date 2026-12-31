import _ from 'lodash';
// eslint-disable-next-line
import moment from 'moment';
import * as c from './constants';
import { VariableQuery, VariableQueryTypes, ZBXItemTag } from './types';
import {
  DataFrame,
  DataQueryRequest,
  FieldType,
  getValueFormats,
  MappingType,
  rangeUtil,
  ScopedVars,
  TIME_SERIES_TIME_FIELD_NAME,
  ValueMapping,
} from '@grafana/data';
import * as metricFunctions from './metricFunctions';
import dataProcessor from './dataProcessor';
import { ItemTagFilter, MetricFunc, ProblemTagFilter, ZabbixMetricsQuery } from './types/query';
import { TagOperatorValue } from './components/QueryEditor/types';
import { TemplateSrv } from '@grafana/runtime';

/*
 * This regex matches 3 types of variable reference with an optional format specifier
 * \$(\w+)                          $var1
 * \[\[([\s\S]+?)(?::(\w+))?\]\]    [[var2]] or [[var2:fmt2]]
 * \${(\w+)(?::(\w+))?}             ${var3} or ${var3:fmt3}
 */
export const variableRegex = /\$(\w+)|\[\[([\s\S]+?)(?::(\w+))?\]\]|\${(\w+)(?:\.([^:^\}]+))?(?::(\w+))?}/g;

/**
 * Expand Zabbix item name
 *
 * @param  {string} name item name, ie "CPU $2 time"
 * @param  {string} key  item key, ie system.cpu.util[,system,avg1]
 * @return {string}      expanded name, ie "CPU system time"
 */
export function expandItemName(name: string, key: string): string {
  // extract params from key:
  // "system.cpu.util[,system,avg1]" --> ["", "system", "avg1"]
  const key_params_str = key.substring(key.indexOf('[') + 1, key.lastIndexOf(']'));
  const key_params = splitKeyParams(key_params_str);

  // replace item parameters
  for (let i = key_params.length; i >= 1; i--) {
    name = name.replace('$' + i, key_params[i - 1]);
  }
  return name;
}

export function expandItems(items: any[]) {
  _.forEach(items, (item) => {
    item.item = item.name;
    item.name = expandItemName(item.item, item.key_);
    return item;
  });
  return items;
}

function splitKeyParams(paramStr) {
  const params = [];
  let quoted = false;
  let in_array = false;
  const split_symbol = ',';
  let param = '';

  _.forEach(paramStr, (symbol) => {
    if (symbol === '"' && in_array) {
      param += symbol;
    } else if (symbol === '"' && quoted) {
      quoted = false;
    } else if (symbol === '"' && !quoted) {
      quoted = true;
    } else if (symbol === '[' && !quoted) {
      in_array = true;
    } else if (symbol === ']' && !quoted) {
      in_array = false;
    } else if (symbol === split_symbol && !quoted && !in_array) {
      params.push(param);
      param = '';
    } else {
      param += symbol;
    }
  });

  params.push(param);
  return params;
}

const MACRO_PATTERN = /{\$[A-Z0-9_\.]+}/g;

export function containsMacro(itemName) {
  return MACRO_PATTERN.test(itemName);
}

export function replaceMacro(item, macros, isTriggerItem?) {
  let itemName = isTriggerItem ? item.url : item.name;
  const item_macros = itemName.match(MACRO_PATTERN);
  _.forEach(item_macros, (macro) => {
    const host_macros = _.filter(macros, (m) => {
      if (m.hostid) {
        if (isTriggerItem) {
          // Trigger item can have multiple hosts
          // Check all trigger host ids against macro host id
          let hostIdFound = false;
          _.forEach(item.hosts, (h) => {
            if (h.hostid === m.hostid) {
              hostIdFound = true;
            }
          });
          return hostIdFound;
        } else {
          // Check app host id against macro host id
          return m.hostid === item.hostid;
        }
      } else {
        // Add global macros
        return true;
      }
    });

    const macro_def = _.find(host_macros, { macro: macro });
    if (macro_def && macro_def.value) {
      const macro_value = macro_def.value;
      const macro_regex = new RegExp(escapeMacro(macro));
      itemName = itemName.replace(macro_regex, macro_value);
    }
  });

  return itemName;
}

function escapeMacro(macro) {
  macro = macro.replace(/\$/, '\\$');
  return macro;
}

export function parseLegacyVariableQuery(query: string): VariableQuery {
  let queryType: VariableQueryTypes;
  const parts = [];

  // Split query. Query structure: group.host.app.item
  _.each(splitTemplateQuery(query), (part) => {
    // Replace wildcard to regex
    if (part === '*') {
      part = '/.*/';
    }
    parts.push(part);
  });
  const template = _.zipObject(['group', 'host', 'app', 'item'], parts);

  if (parts.length === 4 && template.app === '/.*/') {
    // Search for all items, even it's not belong to any application
    template.app = '';
  }

  switch (parts.length) {
    case 1:
      queryType = VariableQueryTypes.Group;
      break;
    case 2:
      queryType = VariableQueryTypes.Host;
      break;
    case 3:
      queryType = VariableQueryTypes.Application;
      break;
    case 4:
      queryType = VariableQueryTypes.Item;
      break;
  }

  const variableQuery: VariableQuery = {
    queryType,
    group: template.group || '',
    host: template.host || '',
    application: template.app || '',
    item: template.item || '',
  };

  return variableQuery;
}

/**
 * Split template query to parts of zabbix entities
 * group.host.app.item -> [group, host, app, item]
 * {group}{host.com} -> [group, host.com]
 */
export function splitTemplateQuery(query) {
  const splitPattern = /\{[^\{\}]*\}|\{\/.*\/\}/g;
  let split;

  if (isContainsBraces(query)) {
    const result = query.match(splitPattern);
    split = _.map(result, (part) => {
      return _.trim(part, '{}');
    });
  } else {
    split = query.split('.');
  }

  return split;
}

function isContainsBraces(query) {
  const bracesPattern = /^\{.+\}$/;
  return bracesPattern.test(query);
}

// Pattern for testing regex
const regexPattern = /^\/(.*)\/([gmi]*)$/m;

export function isRegex(str) {
  return regexPattern.test(str);
}

export function getRangeScopedVars(range) {
  const msRange = range.to.diff(range.from);
  const sRange = Math.round(msRange / 1000);
  const regularRange = rangeUtil.secondsToHms(msRange / 1000);
  return {
    __range_ms: { text: msRange, value: msRange },
    __range_s: { text: sRange, value: sRange },
    __range: { text: regularRange, value: regularRange },
    __range_series: { text: c.RANGE_VARIABLE_VALUE, value: c.RANGE_VARIABLE_VALUE },
  };
}

export function buildRegex(str) {
  const matches = str.match(regexPattern);
  const pattern = matches[1];
  const flags = matches[2] !== '' ? matches[2] : undefined;
  return new RegExp(pattern, flags);
}

/**
 * Converts a wildcard pattern (where `*` matches any sequence of characters, the
 * same semantics as the Zabbix API `search` parameter with `searchWildcardsEnabled`)
 * into an anchored, case-insensitive RegExp. Used to evaluate wildcard problem-name
 * filters client-side consistently with the server-side narrowing.
 */
export function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[\\^$+?.()|[\]{}]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${escaped}$`, 'i');
}

/**
 * Returns true when `value` matches the given problem-name `filter`. The filter may
 * be a JS regex (`/pattern/flags`), a wildcard pattern (containing `*`), or a plain
 * string (exact match). Shared by the panel/query and annotation code paths so the
 * client-side filter stays consistent with the server-side Zabbix `search` narrowing.
 */
export function matchesProblemName(value: string, filter: string): boolean {
  if (isRegex(filter)) {
    return buildRegex(filter).test(value);
  }
  if (filter.includes('*')) {
    return wildcardToRegex(filter).test(value);
  }
  return value === filter;
}

// Minimum length for an extracted literal, so a tiny fragment doesn't over-narrow.
const MIN_LITERAL_LENGTH = 3;

/**
 * Walks a single regex branch (no top-level alternation) and returns the longest
 * substring that MUST appear literally in every match of that branch, or null if none
 * qualifies. Conservative: character classes are skipped (alternatives, not guaranteed),
 * optionally-quantified characters are dropped, escaped characters end the run, and a
 * group quantified with `?`, `*` or `{...}` has ALL of its contents retracted — nothing
 * inside an optional group is guaranteed. So does a group containing an alternation
 * (`CPU (user|system)`): no single branch of it is guaranteed. A group quantified with
 * `+` (one or more) keeps its contents. Look-around groups never reach this function
 * (the caller bails on `(?` patterns).
 */
function guaranteedLiteralForBranch(pattern: string): string | null {
  // Metacharacters that terminate a literal run while keeping the run intact.
  // `(` and `)` are handled separately to support retracting optional groups.
  const terminators = new Set(['.', '+', '^', '$', '}', '|']);
  const runs: string[] = [];
  // For each open group, the number of runs committed before it — used to retract
  // every run the group contributed when it turns out to be optional or an alternation.
  const groupMarks: number[] = [];
  // For each open group, whether a `|` appeared directly inside it.
  const groupHasAlternation: boolean[] = [];
  let current = '';
  const flush = (dropLast: boolean) => {
    if (dropLast) {
      current = current.slice(0, -1);
    }
    if (current) {
      runs.push(current);
    }
    current = '';
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      // Escaped char: end the current run and skip the escaped char (stay conservative).
      flush(false);
      i++;
    } else if (ch === '[') {
      // Character class: its contents are alternatives, not a guaranteed literal — skip it.
      flush(false);
      i++;
      while (i < pattern.length && pattern[i] !== ']') {
        if (pattern[i] === '\\') {
          i++;
        }
        i++;
      }
    } else if (ch === '(') {
      flush(false);
      groupMarks.push(runs.length);
      groupHasAlternation.push(false);
    } else if (ch === '|' && groupHasAlternation.length > 0) {
      flush(false);
      groupHasAlternation[groupHasAlternation.length - 1] = true;
    } else if (ch === ')') {
      flush(false);
      const mark = groupMarks.pop() ?? 0;
      const hasAlternation = groupHasAlternation.pop() ?? false;
      const next = pattern[i + 1];
      // Only one branch of an alternation group matches, so none of its runs is guaranteed.
      if (hasAlternation) {
        runs.length = mark;
      }
      // `?` / `*` make the whole group optional and `{...}` may (e.g. {0,2}) — none of
      // the runs committed inside it are guaranteed, so retract them all. `+` keeps the
      // group mandatory (at least one occurrence), so its runs stay.
      if (next === '?' || next === '*' || next === '{') {
        runs.length = mark;
        i++;
        if (next === '{') {
          while (i < pattern.length && pattern[i] !== '}') {
            i++;
          }
        }
      }
    } else if (ch === '?' || ch === '*' || ch === '{') {
      // Preceding char is optional / variably quantified — drop it from the literal.
      flush(true);
      if (ch === '{') {
        while (i < pattern.length && pattern[i] !== '}') {
          i++;
        }
      }
    } else if (terminators.has(ch)) {
      flush(false);
    } else {
      current += ch;
    }
  }
  flush(false);

  const longest = runs.reduce((a, b) => (b.length > a.length ? b : a), '');
  return longest.length >= MIN_LITERAL_LENGTH ? longest : null;
}

/** Strips outer anchors and a single whole-pattern capturing group, e.g. `^(a|b)$` → `a|b`. */
function stripAnchorsAndOuterGroup(pattern: string): string {
  let p = pattern;
  if (p.startsWith('^')) {
    p = p.slice(1);
  }
  if (p.endsWith('$')) {
    p = p.slice(0, -1);
  }
  // Unwrap a capturing group only when it encloses the ENTIRE remaining pattern.
  while (p.startsWith('(') && !p.startsWith('(?')) {
    let depth = 0;
    let end = -1;
    let inClass = false;
    for (let i = 0; i < p.length; i++) {
      const ch = p[i];
      if (ch === '\\') {
        i++;
      } else if (inClass) {
        if (ch === ']') {
          inClass = false;
        }
      } else if (ch === '[') {
        inClass = true;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === p.length - 1) {
      p = p.slice(1, -1);
    } else {
      break;
    }
  }
  return p;
}

/** Splits a pattern on TOP-LEVEL `|` only (ignoring `|` inside groups or character classes). */
function splitTopLevelAlternation(pattern: string): string[] {
  const branches: string[] = [];
  let depth = 0;
  let inClass = false;
  let current = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      current += ch + (pattern[i + 1] ?? '');
      i++;
    } else if (inClass) {
      current += ch;
      if (ch === ']') {
        inClass = false;
      }
    } else if (ch === '[') {
      inClass = true;
      current += ch;
    } else if (ch === '(') {
      depth++;
      current += ch;
    } else if (ch === ')') {
      depth--;
      current += ch;
    } else if (ch === '|' && depth === 0) {
      branches.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  branches.push(current);
  return branches;
}

/**
 * Extracts literal substrings such that EVERY string matched by the regex contains at
 * least one of them — usable as a coarse server-side `search` (OR) pre-filter that
 * narrows the result set before the precise regex runs client-side. Zabbix cannot
 * evaluate regular expressions, so this is the only way to push regex filters down.
 *
 * Returns null (no safe narrowing) when:
 *  - the pattern uses look-around / inline-group constructs (`(?...)`), because a literal
 *    inside a NEGATIVE look-ahead would otherwise be pushed as a positive search and
 *    return exactly the rows the user wants excluded; or
 *  - any top-level alternation branch has no guaranteed literal (narrowing on the other
 *    branches would drop that branch's valid matches).
 */
export function extractRegexLiterals(regexStr: string): string[] | null {
  if (!isRegex(regexStr)) {
    return null;
  }
  const pattern = regexStr.match(regexPattern)?.[1];
  if (!pattern) {
    return null;
  }
  // Look-arounds / inline groups: literals around them aren't guaranteed, and a negative
  // look-around literal would be actively wrong — don't narrow at the source.
  if (pattern.includes('(?')) {
    return null;
  }

  const branches = splitTopLevelAlternation(stripAnchorsAndOuterGroup(pattern));
  const literals: string[] = [];
  for (const branch of branches) {
    const literal = guaranteedLiteralForBranch(branch);
    if (!literal) {
      // One un-narrowable branch means narrowing the rest would drop its matches.
      return null;
    }
    literals.push(literal);
  }
  return Array.from(new Set(literals));
}

/**
 * Best-effort extraction of a single literal substring guaranteed to appear in every
 * match of a non-alternation regex. Returns null for alternations, look-arounds, or when
 * no literal qualifies. (Thin wrapper over {@link extractRegexLiterals}.)
 */
export function extractRegexLiteral(regexStr: string): string | null {
  const literals = extractRegexLiterals(regexStr);
  return literals && literals.length === 1 ? literals[0] : null;
}

/**
 * Builds the Zabbix API `search` parameters for a problem-name filter so filtering can
 * happen at the source instead of after fetching every problem. Plain strings and
 * wildcard patterns map directly to a `search` on the problem `name`; regex filters are
 * narrowed by their guaranteed literal substring(s) — a top-level alternation pushes all
 * branch literals as an OR (`searchByAny`). Returns an empty object when no server-side
 * narrowing is possible (e.g. look-around regexes), leaving the client-side filter to do
 * the precise work.
 */
export function buildProblemNameSearchParams(filter?: string): {
  search?: { name: string | string[] };
  searchWildcardsEnabled?: boolean;
  searchByAny?: boolean;
} {
  if (!filter) {
    return {};
  }
  if (isRegex(filter)) {
    const literals = extractRegexLiterals(filter);
    if (!literals || !literals.length) {
      return {};
    }
    if (literals.length === 1) {
      return { search: { name: literals[0] } };
    }
    return { search: { name: literals }, searchByAny: true };
  }
  if (filter.includes('*')) {
    return { search: { name: filter }, searchWildcardsEnabled: true };
  }
  return { search: { name: filter } };
}

/**
 * Returns substrings such that every item name matched by `filter` contains at least
 * one of them, for a Zabbix `search` (OR) pre-filter on item names, or undefined when no
 * safe narrowing exists. Unlike problem names, wildcards get no special meaning: item
 * filters are either a regex or an exact name.
 */
export function getItemNameSearchValues(filter?: string): string[] | undefined {
  if (!filter) {
    return undefined;
  }
  if (!isRegex(filter)) {
    return [filter];
  }
  return extractRegexLiterals(filter) ?? undefined;
}

// Need for template variables replace
// From Grafana's templateSrv.js
export function escapeRegex(value) {
  return value.replace(/[\\^$*+?.()|[\]{}\/]/g, '\\$&');
}

/**
 * Parses Zabbix item update interval (returns milliseconds). Returns 0 in case of custom intervals.
 */
export function parseItemInterval(interval: string): number {
  const normalizedInterval = normalizeZabbixInterval(interval);
  if (normalizedInterval) {
    return parseInterval(normalizedInterval);
  }
  return 0;
}

function normalizeZabbixInterval(interval: string): string {
  const intervalPattern = /(^[\d]+)(y|M|w|d|h|m|s)?/g;
  const parsedInterval = intervalPattern.exec(interval);
  if (!parsedInterval || !interval || (parsedInterval.length > 2 && !parsedInterval[2])) {
    return '';
  }
  return parsedInterval[1] + (parsedInterval.length > 2 ? parsedInterval[2] : 's');
}

// Returns interval in milliseconds
export function parseInterval(interval: string): number {
  const intervalPattern = /(^[\d]+)(y|M|w|d|h|m|s)/g;
  const momentInterval: any[] = intervalPattern.exec(interval);
  const duration = moment.duration(Number(momentInterval[1]), momentInterval[2]);
  return duration.valueOf() as number;
}

export function parseTimeShiftInterval(interval) {
  const intervalPattern = /^([\+\-]*)([\d]+)(y|M|w|d|h|m|s)/g;
  const momentInterval: any[] = intervalPattern.exec(interval);
  let duration: any = 0;

  if (momentInterval[1] === '+') {
    duration = 0 - (moment.duration(Number(momentInterval[2]), momentInterval[3]).valueOf() as any);
  } else {
    duration = moment.duration(Number(momentInterval[2]), momentInterval[3]).valueOf();
  }

  return duration;
}

/**
 * Format acknowledges.
 *
 * @param  {array} acknowledges array of Zabbix acknowledge objects
 * @return {string} HTML-formatted table
 */
export function formatAcknowledges(acknowledges) {
  if (acknowledges.length) {
    let formatted_acknowledges =
      '<br><br>Acknowledges:<br><table><tr><td><b>Time</b></td>' + '<td><b>User</b></td><td><b>Comments</b></td></tr>';
    _.each(
      _.map(acknowledges, (ack) => {
        const timestamp = moment.unix(ack.clock);
        return (
          '<tr><td><i>' +
          timestamp.format('DD MMM YYYY HH:mm:ss') +
          '</i></td><td>' +
          // Zabbix 5.4 renamed the user login field from alias to username
          (ack.username ?? ack.alias) +
          ' (' +
          ack.name +
          ' ' +
          ack.surname +
          ')' +
          '</td><td>' +
          ack.message +
          '</td></tr>'
        );
      }),
      (ack) => {
        formatted_acknowledges = formatted_acknowledges.concat(ack);
      }
    );
    formatted_acknowledges = formatted_acknowledges.concat('</table>');
    return formatted_acknowledges;
  } else {
    return '';
  }
}

/**
 * Apply function one by one: `sequence([a(), b(), c()]) = c(b(a()))`
 * @param {*} funcsArray functions to apply
 */
export function sequence(funcsArray) {
  return function (result) {
    for (let i = 0; i < funcsArray.length; i++) {
      result = funcsArray[i].call(this, result);
    }
    return result;
  };
}

/**
 * Replaces any space-like symbols (tabs, new lines, spaces) by single whitespace.
 */
export function compactQuery(query: string) {
  return query.replace(/\s+/g, ' ').trim();
}

export function getArrayDepth(a, level = 0) {
  if (a.length === 0) {
    return 1;
  }
  const elem = a[0];
  if (_.isArray(elem)) {
    return getArrayDepth(elem, level + 1);
  }
  return level + 1;
}

/**
 * Checks whether its argument represents a numeric value.
 */
export function isNumeric(n: any): boolean {
  return !isNaN(parseFloat(n)) && isFinite(n);
}

/**
 * Parses tags string into array of {tag: value} objects
 */
export function parseTags(tagStr: string): any[] {
  if (!tagStr) {
    return [];
  }

  let tags: any[] = _.map(tagStr.split(','), (tag) => tag.trim());
  tags = _.map(tags, (tag) => {
    const tagParts = tag.split(':');
    return { tag: tagParts[0]?.trim(), value: tagParts[1]?.trim() };
  });
  return tags;
}

/**
 * Converts the legacy free-text problem tags filter ("tag1:value1, tag2:value2") into
 * structured tag filters. Legacy filters were always queried with the Equals operator.
 */
export function parseLegacyProblemTags(tagStr: string): ProblemTagFilter[] {
  return parseTags(tagStr)
    .filter((t) => t.tag)
    .map((t) => ({ tag: t.tag, value: t.value ?? '', operator: TagOperatorValue.Equals }));
}

/**
 * Builds the `tags` parameter of problem.get/event.get from structured tag filters.
 * Skips filters without a tag name, converts operators to the numbers Zabbix expects
 * and omits the value for Exists/Does not exist, which ignore it.
 */
export function problemTagsToQueryParam(problemTags: ProblemTagFilter[]): any[] {
  const apiTags = [];
  for (const tagFilter of problemTags) {
    // Template variable interpolation wraps values into a regex-like string, trim it.
    const tag = trimRegexAnchors(tagFilter.tag ?? '').trim();
    const value = trimRegexAnchors(tagFilter.value ?? '').trim();
    const operator = Number(tagFilter.operator ?? TagOperatorValue.Contains);
    if (!tag) {
      continue;
    }
    if (operator === Number(TagOperatorValue.Exists) || operator === Number(TagOperatorValue.DoesNotExist)) {
      apiTags.push({ tag, operator });
    } else if (!value && tag.includes(':')) {
      // A template variable in the tag field may expand to the legacy "tag:value" text
      // format (possibly comma-separated) — split it like the old free-text filter did.
      for (const parsed of parseTags(tag)) {
        if (parsed.tag) {
          apiTags.push({ tag: parsed.tag, value: parsed.value ?? '', operator });
        }
      }
    } else {
      apiTags.push({ tag, value, operator });
    }
  }
  return apiTags;
}

function trimRegexAnchors(str: string): string {
  return str.replace('/^', '').replace('$/', '');
}

/**
 * Converts the legacy free-text item tag filter ("tag: value, tag2") into item tag builder rows.
 * The legacy filter matched with Equals; a regex stays a single row and is expanded at query time.
 */
export function parseLegacyItemTags(filter: string): ItemTagFilter[] {
  const trimmed = (filter ?? '').trim();
  if (!trimmed) {
    return [];
  }
  if (isRegex(trimmed)) {
    return [{ tag: trimmed, value: '', operator: TagOperatorValue.Equals }];
  }
  return trimmed
    .split(',')
    .map(parseItemTag)
    .filter((t) => t.tag)
    .map((t) => ({ tag: t.tag, value: t.value, operator: TagOperatorValue.Equals }));
}

/**
 * Builds the `tags` parameter of item.get from item tag rows: skips rows without a tag name and
 * omits the value for Exists/Does not exist, which ignore it.
 */
export function itemTagsToQueryParam(itemTags: ItemTagFilter[]): any[] {
  return itemTags
    .filter((f) => f.tag)
    .map((f) =>
      f.operator === TagOperatorValue.Exists || f.operator === TagOperatorValue.DoesNotExist
        ? { tag: f.tag, operator: f.operator }
        : { tag: f.tag, value: f.value ?? '', operator: f.operator }
    );
}

// Parses string representation of tag into the object
export function parseItemTag(tagStr: string): ZBXItemTag {
  const itemTag: ZBXItemTag = { tag: '', value: '' };
  const firstIdx = tagStr.indexOf(':');
  if (firstIdx > 0) {
    itemTag.tag = tagStr.slice(0, firstIdx).trim();
    itemTag.value = tagStr.slice(Math.min(firstIdx + 1, tagStr.length)).trim();
  } else {
    itemTag.tag = tagStr.trim();
  }
  return itemTag;
}

export function itemTagToString(t: ZBXItemTag): string {
  return t.value ? `${t.tag}: ${t.value}` : t.tag;
}

export function sanitizeTagName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_');
}

export function addItemTagScopedVars(scopedVars: Record<string, { value: string }>, tags?: ZBXItemTag[]): void {
  if (!tags || tags.length === 0) {
    return;
  }

  const tagValues: Record<string, string[]> = {};
  for (const tag of tags) {
    const sanitized = sanitizeTagName(tag.tag);
    if (!sanitized) {
      continue;
    }
    const key = `__zbx_item_tag_${sanitized}`;
    if (!tagValues[key]) {
      tagValues[key] = [];
    }
    tagValues[key].push(tag.value || '');
  }

  for (const [key, values] of Object.entries(tagValues)) {
    scopedVars[key] = { value: values.sort().join(', ') };
  }
}

export function mustArray(result: any): any[] {
  return result || [];
}

const getUnitsMap = () => ({
  '%': 'percent',
  b: 'decbits', // bits(SI)
  bps: 'bps', // bits/sec(SI)
  B: 'bytes', // bytes(IEC)
  Bps: 'binBps', // bytes/sec(IEC)
  // 'unixtime': 'dateTimeAsSystem',
  uptime: 'dtdhms',
  qps: 'qps', // requests/sec (rps)
  iops: 'iops', // I/O ops/sec (iops)
  Hz: 'hertz', // Hertz (1/s)
  V: 'volt', // Volt (V)
  C: 'celsius', // Celsius (°C)
  RPM: 'rotrpm', // Revolutions per minute (rpm)
  dBm: 'dBm', // Decibel-milliwatt (dBm)
});

const getKnownGrafanaUnits = () => {
  const units = {};
  const categories = getValueFormats();
  for (const category of categories) {
    for (const unitDesc of category.submenu) {
      const unit = unitDesc.value;
      units[unit] = unit;
    }
  }
  return units;
};

const unitsMap = getUnitsMap();
const knownGrafanaUnits = getKnownGrafanaUnits();

export function convertZabbixUnit(zabbixUnit: string): string {
  let unit = unitsMap[zabbixUnit];
  if (!unit) {
    unit = knownGrafanaUnits[zabbixUnit];
  }
  return unit;
}

export function getValueMapping(item, valueMappings: any[]): ValueMapping[] | null {
  const { valuemapid } = item;
  const mapping = valueMappings?.find((m) => m.valuemapid === valuemapid);
  if (!mapping) {
    return null;
  }

  return (mapping.mappings as any[]).map((m) => {
    const valueMapping: ValueMapping = {
      type: MappingType.ValueToText,
      // Grafana looks the raw value up as options[rawValue]
      options: {
        [m.value]: { text: m.newvalue },
      },
    };
    return valueMapping;
  });
}

/** Replace a raw item value with its exact-match (type 0) Zabbix mapping text, or return it unchanged. */
export function mapValueWithZabbixMapping(item, valueMappings: any[] | undefined, value) {
  const mapping = valueMappings?.find((m) => m.valuemapid === item?.valuemapid);
  const entry = (mapping?.mappings as any[] | undefined)?.find(
    (m) => (m.type === undefined || String(m.type) === '0') && m.value === String(value)
  );
  return entry ? entry.newvalue : value;
}

export function isProblemsDataFrame(data: DataFrame): boolean {
  return (
    data.fields.length && data.fields[0].type === FieldType.other && data.fields[0].config.custom['type'] === 'problems'
  );
}

export function isMacrosDataFrame(data: DataFrame): boolean {
  return data.name === 'macros';
}

export function isLogsDataFrame(data: DataFrame): boolean {
  return data.meta?.preferredVisualisationType === 'logs';
}

export function nonTimeSeriesDataFrame(data: DataFrame): boolean {
  return !data.fields.find((f) => f.type === FieldType.time || f.name === TIME_SERIES_TIME_FIELD_NAME);
}

// Swap n and k elements.
export function swap<T>(list: T[], n: number, k: number): T[] {
  if (list === null || list.length < 2 || k > list.length - 1 || k < 0 || n > list.length - 1 || n < 0) {
    return list;
  }

  const newList: T[] = new Array(list.length);
  for (let i = 0; i < list.length; i++) {
    if (i === n) {
      newList[i] = list[k];
    } else if (i === k) {
      newList[i] = list[n];
    } else {
      newList[i] = list[i];
    }
  }
  return newList;
}

export function bindFunctionDefs(functionDefs, category) {
  const aggregationFunctions = _.map(metricFunctions.getCategories()[category], 'name');
  const aggFuncDefs = _.filter(functionDefs, (func) => {
    return _.includes(aggregationFunctions, func.def.name) && func.params.length > 0;
  });

  return _.map(aggFuncDefs, (func) => {
    const funcInstance = metricFunctions.createFuncInstance(func.def, func.params);
    return funcInstance.bindFunction(dataProcessor.metricFunctions);
  });
}

export function getConsolidateBy(target) {
  let consolidateBy;
  const funcDef = _.find(target.functions, (func) => {
    return func.def.name === 'consolidateBy';
  });
  if (funcDef && funcDef.params && funcDef.params.length) {
    consolidateBy = funcDef.params[0];
  }
  return consolidateBy;
}

export function formatMetric(metricObj) {
  return {
    text: metricObj.name,
    expandable: false,
  };
}

/**
 * Custom formatter for template variables.
 * Default Grafana "regex" formatter returns
 * value1|value2
 * This formatter returns
 * (value1|value2)
 * This format needed for using in complex regex with
 * template variables, for example
 * /CPU $cpu_item.*time/ where $cpu_item is system,user,iowait
 */
export function zabbixTemplateFormat(value) {
  if (typeof value === 'string') {
    return escapeRegex(value);
  }

  const escapedValues = _.map(value, escapeRegex);
  return '(' + escapedValues.join('|') + ')';
}

/**
 * Like zabbixTemplateFormat, but a multi-value variable becomes a non-capturing group (?:a|b), so it does
 * not consume a capture group number in a pattern that extracts part of the text.
 */
export function zabbixTextFilterFormat(value) {
  if (typeof value === 'string') {
    return escapeRegex(value);
  }

  return '(?:' + _.map(value, escapeRegex).join('|') + ')';
}

export function zabbixItemIdsTemplateFormat(value) {
  if (typeof value === 'string') {
    return value;
  }
  return value.join(',');
}

/**
 * If template variables are used in request, replace it using regex format
 * and wrap with '/' for proper multi-value work. Example:
 * $variable selected as a, b, c
 * We use filter $variable
 * $variable    -> a|b|c    -> /a|b|c/
 * /$variable/  -> /a|b|c/  -> /a|b|c/
 */
export function replaceTemplateVars(
  templateSrv: TemplateSrv,
  target: string,
  scopedVars: ScopedVars,
  format: any = zabbixTemplateFormat
) {
  let replacedTarget = templateSrv.replace(target, scopedVars, format);
  if (target && target !== replacedTarget && !isRegex(replacedTarget)) {
    replacedTarget = '/^' + replacedTarget + '$/';
  }
  return replacedTarget;
}

// Grafana's template variable syntax: $var, ${var}, ${var:format}, ${var.field}, [[var]] and [[var:format]].
const templateVariablePattern = /\$(\w+)|\[\[(\w+?)(?::(\w+))?\]\]|\${(\w+)(?:\.([^:^}]+))?(?::([^}]+))?}/;

/**
 * Like replaceTemplateVars, but a plain (exact-match) pattern also gets the text around its variables
 * regex-escaped: `net.if.in[$iface]` becomes `/^net\.if\.in\[eth0\]$/`, which still matches the key
 * literally, where replaceTemplateVars would turn `[eth0]` into a character class. A `/regex/`
 * pattern is left to replaceTemplateVars, since its text is already a regex.
 *
 * Each variable reference is replaced on its own, so its value keeps replaceTemplateVars' meaning:
 * selected values are escaped, and a custom "All" value, which Grafana inserts without formatting,
 * stays a regex (a custom All value of `.*` matches every key).
 */
export function replaceTemplateVarsInPattern(templateSrv: TemplateSrv, target: string, scopedVars: ScopedVars) {
  if (!target || isRegex(target)) {
    return replaceTemplateVars(templateSrv, target, scopedVars);
  }
  const references = new RegExp(templateVariablePattern.source, 'g');
  let result = '';
  let literalStart = 0;
  let replaced = false;
  let match: RegExpExecArray | null;
  while ((match = references.exec(target)) !== null) {
    const reference = match[0];
    const value = templateSrv.replace(reference, scopedVars, zabbixTemplateFormat);
    result += escapeRegex(target.slice(literalStart, match.index));
    if (value === reference) {
      // Not a variable of this dashboard: keep it as literal text.
      result += escapeRegex(reference);
    } else {
      result += value;
      replaced = true;
    }
    literalStart = match.index + reference.length;
  }
  if (!replaced) {
    return target;
  }
  result += escapeRegex(target.slice(literalStart));
  // As in replaceTemplateVars: a pattern that is only a variable whose value is already a regex,
  // such as a custom All value of `/.*/` or a `${var:raw}` regex, is used as it is.
  return isRegex(result) ? result : '/^' + result + '$/';
}

/**
 * Interpolate template variables in a Text query filter. The filter is applied to the item value
 * as a regular expression pattern (not a /.../ literal), so the result must not be wrapped in
 * '/^...$/' the way replaceTemplateVars() does for the Zabbix API filters. Variable values are
 * regex-escaped, and a multi-value variable becomes a non-capturing (?:a|b|c) group so the filter's own
 * capture group numbering is preserved.
 */
export function replaceTextFilterVars(templateSrv: TemplateSrv, target: string, scopedVars: ScopedVars) {
  if (!target) {
    return target;
  }
  return templateSrv.replace(target, scopedVars, zabbixTextFilterFormat);
}

/**
 * Interpolate `target` with a plain (non-regex) replace, returning one string per selected value
 * when it references a multi-value variable: `$cls` with `Database` and `web` selected gives
 * ['Database', 'web'] rather than the glob `{Database,web}`. Distinct multi-value variables expand
 * to their cartesian product; repeated references to one variable take the same value. Returns []
 * when a referenced multi-value variable has nothing selected.
 */
export function expandMultiValueTemplateVar(
  templateSrv: TemplateSrv,
  target: string,
  scopedVars: ScopedVars = {}
): string[] {
  // Probe pass: record every multi-value reference in order of occurrence, keyed by variable name
  // so repeated references share a dimension (falling back to the occurrence when the name is
  // unavailable).
  const occurrences: string[] = [];
  const dimensions = new Map<string, string[]>();
  templateSrv.replace(target, scopedVars, (value: string | string[], variable?: { name?: string }) => {
    if (Array.isArray(value)) {
      const key = variable?.name ? `var:${variable.name}` : `occurrence:${occurrences.length}`;
      occurrences.push(key);
      if (!dimensions.has(key)) {
        dimensions.set(key, value.map(String));
      }
    }
    return '';
  });

  if (dimensions.size === 0) {
    return [templateSrv.replace(target, scopedVars)];
  }

  let combos: Array<Map<string, string>> = [new Map()];
  for (const [key, values] of dimensions) {
    combos = combos.flatMap((combo) => values.map((value) => new Map(combo).set(key, value)));
  }

  // The formatter is invoked in the same order on every pass, so the n-th array reference maps to
  // the n-th recorded occurrence.
  return combos.map((combo) => {
    let index = 0;
    return templateSrv.replace(target, scopedVars, (value: string | string[]) =>
      Array.isArray(value) ? combo.get(occurrences[index++]) : String(value ?? '')
    );
  });
}

const ALL_VARIABLE_VALUE = '$__all';

/**
 * True when `target` references a dashboard variable that currently has "All" selected and is not
 * overridden by `scopedVars`. Grafana substitutes a custom all value (for example `.*`) without
 * calling the formatter passed to `templateSrv.replace`, so expandMultiValueTemplateVar() would
 * otherwise send that value literally.
 */
export function referencesAllValue(templateSrv: TemplateSrv, target: string, scopedVars: ScopedVars = {}): boolean {
  if (!target) {
    return false;
  }
  const names = new Set<string>();
  for (const match of target.matchAll(variableRegex)) {
    names.add(match[1] ?? match[2] ?? match[4]);
  }
  if (names.size === 0) {
    return false;
  }
  const variables = templateSrv.getVariables?.() ?? [];
  for (const name of names) {
    if (scopedVars[name] !== undefined) {
      continue;
    }
    const value = (variables.find((v) => v.name === name) as any)?.current?.value;
    if (value === ALL_VARIABLE_VALUE || (Array.isArray(value) && value[0] === ALL_VARIABLE_VALUE)) {
      return true;
    }
  }
  return false;
}

export function replaceVariablesInFuncParams(
  templateSrv: TemplateSrv,
  functions: MetricFunc[],
  scopedVars: ScopedVars
) {
  return functions?.map((func) => {
    const interpolatedParams = func?.params?.map((param) => {
      if (typeof param === 'number') {
        return +templateSrv.replace(param.toString(), scopedVars);
      } else {
        return templateSrv.replace(param, scopedVars);
      }
    });

    return {
      ...func,
      params: interpolatedParams,
    };
  });
}

export function getRequestTarget(request: DataQueryRequest<any>, refId: string): any {
  for (let i = 0; i < request.targets.length; i++) {
    const target = request.targets[i];
    if (target.refId === refId) {
      return target;
    }
  }
  return null;
}

export const getTriggersOptions = (target: ZabbixMetricsQuery, timeRange) => {
  const [timeFrom, timeTo] = timeRange;
  const options: any = {
    minSeverity: target.options?.minSeverity,
    acknowledged: target.options?.acknowledged,
    count: target.options?.count,
  };
  if (target.options?.useTimeRange) {
    options.timeFrom = timeFrom;
    options.timeTo = timeTo;
  }
  return options;
};
