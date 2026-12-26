---
title: Zabbix query editor
menuTitle: Query editor
description: Learn how to use the Zabbix query editor to build queries for metrics, problems, triggers, services, and more.
aliases:
  - guides/
  - reference/
  - reference/direct-db-connection/
keywords:
  - grafana
  - zabbix
  - query editor
  - metrics
  - problems
  - triggers
labels:
  products:
    - oss
    - enterprise
    - cloud
weight: 300
review_date: 2026-09-08
---

# Zabbix query editor

The Zabbix query editor lets you build queries to visualize monitoring data from Zabbix. You can query numeric metrics, text data, problems, triggers, IT services, and user macros, and build wide tables with one column per metric. Each query type has its own set of fields and options.

## Before you begin

- [Configure the Zabbix data source](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/configure/).
- Verify your Zabbix user has permissions to access the host groups and hosts you want to query.

## Key concepts

If you're new to Zabbix, the following terms are used throughout this documentation:

| Term | Description |
|------|-------------|
| **Host group** | A logical grouping of hosts in Zabbix, such as "Linux servers" or "Network devices". |
| **Host** | A networked device that Zabbix monitors, identified by name or IP address. |
| **Application** | A grouping of items on a host (Zabbix versions before 5.4). Replaced by item tags in Zabbix 5.4+. |
| **Item** | A specific metric collected from a host, such as CPU load or free memory. |
| **Item tag** | A key-value label attached to an item (Zabbix 5.4+). Replaces applications for organizing items. |
| **Trigger** | A logical expression that evaluates item data and defines a problem threshold. |
| **Problem** | An event generated when a trigger enters a problem state. |
| **IT service** | A business-level service monitored through Zabbix SLA tracking. |

## Query types

Select a query type from the drop-down at the top of the query editor. The available fields change based on the selected type.

### Metrics

Use Metrics queries to retrieve numeric time series data from Zabbix items. This is the most common query type for building graphs and dashboards.

| Field | Description |
|-------|-------------|
| **Group** | The host group to query. Supports regex and template variables. |
| **Host tag** | Filter hosts by tag (Zabbix 5.4+). Click the **+** button to add one or more tag filters. Each filter has a tag name, an operator, and an optional value. Available operators: Exists, Equals, Contains, Does not exist, Does not equal, Does not contain. When multiple filters are active, choose **AND/OR** or **OR** evaluation. Tags inherited from linked templates are matched too. Tag names and values support template variables; a multi-value variable in a tag value matches any of the selected values. |
| **Host** | The host to query. Supports regex and template variables. |
| **Application** | Filter items by application. Visible on Zabbix versions before 5.4. Replaced by **Item tag** on Zabbix 5.4+. |
| **Item tag** | Filter items by tag. Visible on Zabbix 5.4+. Replaces **Application**. Supports template variables. |
| **Item** | The item to query. Supports regex and template variables. |

Expand the **Options** section to access additional settings:

| Option | Description |
|--------|-------------|
| **Trends** | Override the data source trends setting for this query. Values: Default, True, False. |
| **Show disabled items** | Include disabled items in the item drop-down. |
| **Use Zabbix value mapping** | Apply Zabbix value mappings to the returned data. |
| **Disable data alignment** | Disable automatic alignment of data points to collection intervals. |

#### APM metrics

On Zabbix 8.0 and later, a Metrics query can read OpenTelemetry metrics collected by Zabbix application performance monitoring (APM) instead of Zabbix items. Set **Source** to **APM metrics**. The **Source** field isn't shown for Zabbix versions before 8.0.

APM metrics have dimensions: each unique combination of attributes is a separate time series. The query returns one series per attribute set, and the resource attributes and data point attributes become labels of the series, so you can use them in the legend, in field overrides, and in transformations.

{{< admonition type="note" >}}
APM metrics require a telemetry data source configured in Zabbix and a Zabbix user that's allowed to view the metrics. For users that aren't Super admins, Zabbix restricts the returned data by the APM filters of their user groups.
{{< /admonition >}}

| Field | Description |
|-------|-------------|
| **Service** | The OpenTelemetry service name. Leave empty for any service. Supports template variables, including multi-value variables. |
| **Metric** | The metric name. The drop-down shows each metric's type (Gauge, Sum, Histogram, or Exponential histogram) and unit. Supports template variables, including multi-value variables. |
| **Attributes** | Return only the series that match all of the conditions. Click the **+** button to add a condition. Each condition has a scope (**Metric** for data point attributes, **Resource**, or **Scope**), an attribute key, an operator, and a value. Available operators: Equals, Does not equal, Contains, Does not contain, Exists, Does not exist. Keys and values support template variables. |
| **Group by** | Aggregate the series that share the values of the selected labels, like `sum by (label)` in PromQL. Leave empty to return one series per attribute set. |
| **Aggregation** | How grouped gauge and sum series are combined: Sum, Average, Min, or Max. Grouped histograms are always merged bucket by bucket. Visible when **Group by** is set. |
| **Sum as** | How Sum metrics are returned. **Auto** returns the per-second rate for monotonic sums (counters) and the reported values for non-monotonic sums (up-down counters). **Rate** and **Increase** work for both cumulative and delta temporality and handle counter resets. **Raw** returns the values as reported. |
| **Histogram as** | How Histogram and Exponential histogram metrics are returned. **Quantiles** estimates quantiles from the buckets. **Average** divides the sum of the measurements by their count. **Count rate** returns the number of measurements per second. **Buckets** returns one series per bucket with an `le` label, for the Heatmap visualization. |
| **Quantiles** | Comma-separated quantiles between 0 and 1. The default is `0.5, 0.95, 0.99`. Each quantile is a separate series with a `quantile` label. |
| **Legend** | A template for the series names. Use `{{label}}` for a label value and `{{__name__}}` for the metric name, for example `{{service.name}} {{http.route}}`. When empty, the series are named after the metric, followed by the labels that differ between the series. |
| **Point limit** | The maximum number of data points to fetch from Zabbix. The default is 50,000 and the maximum is 500,000. |

The **Service**, **Metric**, and attribute drop-downs list what the plugin finds in the most recent data points of the dashboard time range, because Zabbix has no API that lists metric names. If a metric isn't listed, type its name.

[Functions](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/functions/) apply to APM metrics the same way as to item metrics. The item options (trends, value mapping, and data alignment) don't apply.

Keep the following in mind when you query APM metrics:

- **The Zabbix API returns raw data points.** The Zabbix API can't aggregate or downsample APM metrics, so the plugin fetches every data point in the time range and processes it in the plugin backend. A query over a long time range or over many series can reach the **Point limit**. When it does, the plugin keeps the newest data points and shows a warning on the panel. Narrow the time range, add attribute filters, or raise the limit. **Group by** reduces the number of returned series, but not the number of fetched data points. To have the database downsample the data instead, refer to [APM metrics with Direct DB Connection](#apm-metrics-with-direct-db-connection).
- **Large queries take time.** The plugin fetches the data points in pages of 10,000, so that a response fits in the default PHP memory limit of the Zabbix frontend. Expect roughly one second per page.
- **A query can return at most 1,000 series.** Add attribute filters or group by fewer labels if a query matches more.
- **Rates and quantiles need two data points.** For metrics with cumulative temporality, the first data point of each series in the time range has no value.
- **Summary metrics aren't available.** Zabbix stores Gauge, Sum, Histogram, and Exponential histogram metrics only.
- **Attribute filters don't support regex.** The Zabbix API matches attributes exactly or by substring.

### Text

Use Text queries to retrieve text and log data from Zabbix items with text value types (character, log, text).

| Field | Description |
|-------|-------------|
| **Group** | The host group to query. Supports regex and template variables. |
| **Host** | The host to query. Supports regex and template variables. |
| **Application** | Filter items by application. This field is always visible regardless of Zabbix version. On Zabbix 5.4+, where applications have been removed, leave this field empty. |
| **Item** | The text item to query. Supports regex and template variables. |
| **Text filter** | Filter returned text values by a search string. |
| **Use capture groups** | Extract parts of the text value using regex capture groups in the text filter. |

Expand the **Options** section to access additional settings:

| Option | Description |
|--------|-------------|
| **Show disabled items** | Include disabled items in the item drop-down. |

### Logs

Use Logs queries to retrieve log data from Zabbix. Results are returned as log lines and render in the Logs panel and the Explore logs view.

The **Source** selector chooses where the log lines come from:

- **Item logs** (default) — history of items with the Log value type (`log[]`, `logrt[]`, `eventlog[]` and similar keys). Log entry metadata (severity, source, and event ID for Windows event log items) is mapped to the log line's level and labels.
- **APM logs** — OpenTelemetry log records collected through the Zabbix APM collector (requires Zabbix 8.0 or higher with a configured ClickHouse telemetry data source). OTEL severity, service name, trace/span IDs, and resource/scope/log attributes are mapped to the log line's level and labels. Records are retrieved through the `apmlog.get` API, or read directly from ClickHouse when [Direct DB Connection](#direct-db-connection-behavior) is configured with a ClickHouse data source.

#### Item logs fields

| Field | Description |
|-------|-------------|
| **Group** | The host group to query. Supports regex and template variables. |
| **Host tag** | Filter hosts by tag (Zabbix 5.4+). Click the **+** button to add one or more tag filters. Each filter has a tag name, an operator, and an optional value. When multiple filters are active, choose **AND/OR** or **OR** evaluation. |
| **Host** | The host to query. Supports regex and template variables. |
| **Application** | Filter items by application. Visible on Zabbix versions before 5.4. Replaced by **Item tag** on Zabbix 5.4+. |
| **Item tag** | Filter items by tag. Visible on Zabbix 5.4+. Replaces **Application**. Supports template variables. |
| **Item** | The log item to query. Supports regex and template variables. |
| **Line filter** | A regular expression used to keep only matching log lines. Zabbix first narrows the lines by the fixed text in the expression, for example `Failed` in `Failed.*root`, and returns the newest ones up to **Line limit**. The expression is then applied to those lines. An expression without fixed text of at least three characters, or with a `(?...)` group or a multi-value variable, can't be narrowed, so only the newest lines are searched. If older matches are missing, increase **Line limit** or narrow the time range. If Zabbix stores history in Elasticsearch, this narrowing can fail or miss lines, because Elasticsearch doesn't search log values as plain text. To turn it off, wrap the expression in a `(?:...)` group, for example `(?:Failed password)`. |

#### APM logs fields

| Field | Description |
|-------|-------------|
| **Service** | Exact service name (the OTEL `service.name` resource attribute). Supports template variables. |
| **Min severity** | The minimum OTEL severity to return: Any, Trace, Debug, Info, Warn, Error, or Fatal. |
| **Body** | Case-insensitive substring match on the log body, applied server side. Supports template variables. |
| **Trace ID** | Return only log records that belong to the given trace. |
| **Attributes** | Filter by OTEL attributes. Each filter has a scope (Resource, Scope, or Log), a key, an operator (Contains, Equals, Does not contain, Does not equal, Exists, Does not exist), and a value. |

Expand the **Options** section to access additional settings:

| Option | Description |
|--------|-------------|
| **Show disabled items** | Include disabled items in the item drop-down (Item logs source only). |
| **Line limit** | The maximum number of log lines to return. The most recent lines within the time range are kept. Default: 1000. |

### Services

Use Services queries to retrieve IT service SLA data from Zabbix.

| Field | Description |
|-------|-------------|
| **Service** | The IT service to query. Supports template variables. |
| **SLA** | The SLA definition to query. Supports template variables. |
| **Property** | The SLA property to return: Status, SLI, Uptime, Downtime, or Error budget. |
| **Interval** | The reporting interval: No interval, Auto, 1 hour, 12 hours, 24 hours, 1 week, or 1 month. |

This query type shares the same **Options** as Metrics (Trends, Show disabled items, Use Zabbix value mapping, Disable data alignment).

### Item ID

Use Item ID queries to retrieve data for specific Zabbix items by their numeric IDs. This is useful when you know the exact item IDs.

| Field | Description |
|-------|-------------|
| **Item Ids** | A comma-separated list of Zabbix item IDs. |

This query type shares the same **Options** as Metrics (Trends, Show disabled items, Use Zabbix value mapping, Disable data alignment).

### Triggers

Use Triggers queries to count triggers matching specific criteria. This query type returns numeric data suitable for time series panels.

| Field | Description |
|-------|-------------|
| **Count by** | What to count: All triggers, Problems, or Items. |
| **Group** | The host group to filter. Supports regex and template variables. |
| **Host** | The host to filter. Supports regex and template variables. |
| **Proxy** | Filter by Zabbix proxy (visible when **Count by** is set to Problems). |
| **Application** | Filter by application (Zabbix versions before 5.4). |
| **Item tag** | Filter by item tag (Zabbix 5.4+, visible when **Count by** is set to Items). |
| **Problem** | Filter by problem name (visible when **Count by** is set to Problems). |
| **Item** | Filter by item name (visible when **Count by** is set to Items). |
| **Tags** | Filter by tags in `tag1:value1, tag2:value2` format (Zabbix 5.4+). |
| **Min severity** | Minimum trigger severity: Not classified, Information, Warning, Average, High, or Disaster. |
| **Count** | Toggle to return the count as a numeric value. |

Expand the **Options** section to access additional settings:

| Option | Description |
|--------|-------------|
| **Acknowledged** | Filter by acknowledgment status: all triggers, unacknowledged, or acknowledged. |
| **Use time range** | Restrict results to the dashboard time range. |

### Problems

Use Problems queries to retrieve Zabbix problem events. This query type returns tabular data suitable for table panels and the Problems panel.

| Field | Description |
|-------|-------------|
| **Group** | The host group to filter. Supports regex and template variables. |
| **Host** | The host to filter. Supports regex and template variables. |
| **Proxy** | Filter by Zabbix proxy. |
| **Application** | Filter by application (Zabbix versions before 5.4). |
| **Problem** | Filter by problem name, matched against the trigger name. A plain value must match exactly. Use a `*` wildcard (for example, `High CPU*`) or a regex wrapped in forward slashes (for example, `/CPU/`) for partial matches. |
| **Tags** | Filter by tags. Each tag filter has a tag name, an operator, and a value. All operators offered by Zabbix are supported: Exists, Equals, Contains, Does not exist, Does not equal, and Does not contain. On Zabbix versions before 5.4 only Equals and Contains are available. Tag names and values support template variables. |
| **Tag evaluation** | How to combine multiple tag filters: AND/OR or OR. |
| **Show** | Which problems to display: Problems (current), Recent problems, or History. |
| **Severity** | Filter by one or more severity levels (multi-select). |
| **Problem Type** | Filter cause and symptom problems: All Problems, Cause only, or Symptoms only. Visible on Zabbix 6.4+, which supports cause and symptom event correlation. |

Expand the **Options** section to access additional settings:

| Option | Description |
|--------|-------------|
| **Acknowledged** | Filter by acknowledgment status: all triggers, unacknowledged, or acknowledged. |
| **Sort by** | Sort order: Default, Last change, or Severity. |
| **Use time range** | Restrict results to the dashboard time range. |
| **Suppressed problems** | Include problems that are suppressed in Zabbix, either by a maintenance period or manually from the Zabbix frontend (Zabbix 6.2+). Disabled by default, so suppressed problems are hidden. |
| **Host proxy** | Include proxy information in the results. |
| **Host IP** | Include the host IP address in the results, resolved from the host's IP-based interfaces (interfaces connecting via DNS are ignored; multiple IPs are comma-separated). Requires an additional `host.get` API call, so it's disabled by default. Enable the **Host IP** field in the Problems panel options to display it. |
| **Item value at problem time** | Resolve each problem's item value at its creation time (used by `{ITEM.VALUE}` and operational data) via a `history.get` lookup. Disabled by default because it adds load and can impact performance in large environments with many active problems. Leave off unless you need historical-value accuracy. |
| **Limit** | Maximum number of problems to return. Default: `1001`. |

### User macros

Use User macros queries to retrieve Zabbix user macro values.

| Field | Description |
|-------|-------------|
| **Group** | The host group to query. Supports regex and template variables. |
| **Host** | The host to query. Supports regex and template variables. |
| **Macros** | The macro to query. Supports regex and template variables. |

### Multi-metric Table

Use Multi-metric Table queries to build a flat, wide table with one row per entity or per host and one column per metric. An entity is the object a group of items describes, such as a network interface, disk, or file system discovered by low-level discovery (LLD). The query returns the table ready for a table panel, so you don't need several Metrics queries combined with transformations such as **Reduce**, **Labels to fields**, or **Join by field**.

The following fields select the hosts and add optional identifying columns:

| Field | Description |
|-------|-------------|
| **Group** | The host group to query. Supports regex and template variables. |
| **Host tag** | Filter hosts by tag (Zabbix 5.4+). Works the same way as in [Metrics](#metrics) queries. |
| **Host** | The host to query. Supports regex and template variables. |
| **Show Group column** | Add a Group column with the groups of the row's host that match the **Group** field. |
| **Show Host column** | Add a Host column. The column is added automatically when the rows come from more than one host. |

The **Table Rows** section defines the rows:

| Field | Description |
|-------|-------------|
| **Rows from** | **Item pattern** creates one row per entity found in the items matching **Pattern**, for example one row per network interface. **Hosts** creates one row per host for host-level items such as CPU or memory utilization. The rows are the hosts that have at least one item matching a metric column, and the table always has a Host column. The remaining fields in this section are visible only for **Item pattern**. |
| **Search by** | Match **Pattern** against the item name (**Item Name**) or the item key (**Item Key**). |
| **Pattern** | The items the rows are built from: an exact item name or key, or a regex wrapped in forward slashes, such as `/Interface .*/`. Supports regex and template variables. Metric columns select their items within this set. |
| **Extract pattern** | Optional regex with capture groups, written without slashes, such as `Interface (.*): .*`. The captured values identify the entity, so items on the same host with the same captured values share a row. Without an extract pattern or a tag column, each matching item becomes its own row. |
| **Extracted Columns (from capture groups)** | Click **Add extracted column** to turn a capture group into a column. Set a **Column name** and the **Capture group** number. Visible when **Extract pattern** is set. |
| **Columns from item tags** | Click **Add tag column** to turn the value of an item tag into a column (Zabbix 5.4+). Set the **Tag** and, optionally, a **Column name**, which defaults to the tag name. Tag values identify the entity together with the host and any captured values, so the tag should exist on every item matched by **Pattern**. |

The **Metric Columns** section defines the value columns. Click **Add metric column** to add one:

| Field | Description |
|-------|-------------|
| **Column** | The column header. |
| **Search by** | Match **Pattern** against the item name or the item key. |
| **Value type** | **Numeric** matches numeric (unsigned and float) items. **Text** matches character, log, and text items. Text columns always show the last value and can't show a sparkline. |
| **Pattern** | An exact item name or key, or a regex wrapped in forward slashes, such as `/Bits received/`. Supports regex and template variables. With **Item pattern** rows, the matched items must also match the **Table Rows** pattern. The pattern should match one item per row, for example one item per host with **Hosts** rows. If it matches more, each cell shows the first matching item that has a value and the panel shows a warning. |
| **Aggregation** | How the cell value is calculated: Last, Average, Minimum, Maximum, Sum, Median, or 95th Percentile. **Last** is the most recent value the item collected; the cell is empty if the item never collected a value. The other aggregations are calculated from the item history in the panel time range. |
| **Sparkline** | Return the history of the column in the panel time range as a time series instead of a single value. Refer to [Add sparkline columns to a multi-metric table](#add-sparkline-columns-to-a-multi-metric-table). |

Keep the following in mind when you build a Multi-metric Table query:

- Template variables are supported in **Group**, **Host**, **Host tag**, and both **Pattern** fields. The other fields are used as entered.
- **Pattern** fields follow the same regex rules as the other fields, including flags such as `/i`. **Extract pattern** uses Go regular expression syntax (RE2), which doesn't support lookahead assertions such as `(?!idle)`. An invalid regex in any of these fields fails the query with an error.
- Aggregations other than **Last** and sparklines read item history, not trends, so the trends settings don't apply. Wide time ranges over many items increase the load on the Zabbix API.

## Use regex in queries

You can use JavaScript regular expressions in the **Group**, **Host**, **Application**, **Item tag**, and **Item** fields to match multiple values. Wrap regex patterns in forward slashes (`/pattern/`).

### Select multiple items

To display multiple CPU metrics on one graph, excluding idle time, use a regex in the **Item** field:

```
/CPU (?!idle).* time/
```

This matches items like "CPU user time", "CPU system time", and "CPU iowait time", but excludes "CPU idle time".

### Compare metrics across hosts

To compare the same metric across multiple hosts, use regex in the **Host** field. For example, to show CPU system time for all hosts with names starting with "backend":

- **Group:** `/.*/`
- **Host:** `/^backend/`
- **Item:** `CPU system time`

### Match all values

Use `/.*/` to match all values in a field. For example, setting **Group** to `/.*/` queries across all host groups.

## Apply functions

You can add processing functions to transform and aggregate query results when using **Metrics**, **Item ID**, or **Services** query types. Click the **+** button next to the query to add functions such as `groupBy`, `scale`, `delta`, `rate`, and `movingAverage`.

For a complete list of available functions, refer to the [functions reference](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/functions/).

## Examples

The following examples show common queries and the panel type that best fits each one.

### Graph a single metric for one host

Plot CPU user time for a web server on a time series panel.

- **Query type:** Metrics
- **Group:** `Linux servers`
- **Host:** `web01`
- **Item:** `CPU user time`

### Compare a metric across a host group

Show available memory for every host in a group on one time series panel. Each host appears as a separate series.

- **Query type:** Metrics
- **Group:** `Linux servers`
- **Host:** `/.*/`
- **Item:** `Available memory`

### Show the top five hosts by a metric

Reduce a noisy graph to only the five busiest hosts. Add a function to the query to rank the series.

- **Query type:** Metrics
- **Group:** `Linux servers`
- **Host:** `/.*/`
- **Item:** `CPU utilization`
- **Function:** `top(5, avg)`

### Aggregate multiple series into one

Combine per-core CPU utilization into a single average line by grouping the matched series.

- **Query type:** Metrics
- **Host:** `web01`
- **Item:** `/CPU .* time/`
- **Function:** `aggregateBy(1m, avg)`

### Graph the request rate of a service by route

Graph an OpenTelemetry counter collected by Zabbix APM (Zabbix 8.0+), one line per route:

- **Query type:** Metrics
- **Source:** APM metrics
- **Service:** `checkout`
- **Metric:** `http.server.request.count`
- **Group by:** `http.route`
- **Sum as:** Auto

### Graph latency percentiles from a histogram

Show the 50th, 95th, and 99th percentile of an OpenTelemetry histogram collected by Zabbix APM (Zabbix 8.0+):

- **Query type:** Metrics
- **Source:** APM metrics
- **Metric:** `http.server.request.duration`
- **Group by:** `service.name`
- **Histogram as:** Quantiles
- **Quantiles:** `0.5, 0.95, 0.99`

To show the distribution instead, set **Histogram as** to **Buckets**, use the Heatmap visualization, and set its **Calculate from data** option to **No**.

### List current problems in a table

Display active high-severity problems on a table panel.

- **Query type:** Problems
- **Group:** `/.*/`
- **Host:** `/.*/`
- **Show:** Problems
- **Severity:** High, Disaster

### Count active problems for a stat panel

Show the number of current problems in a host group on a stat panel.

- **Query type:** Triggers
- **Count by:** Problems
- **Group:** `Production`
- **Min severity:** High
- Enable **Count** in the query fields.

### Report an SLA value

Show the service level indicator for an IT service on a stat or gauge panel.

- **Query type:** Services
- **Service:** the IT service to report on
- **SLA:** the SLA definition to evaluate
- **Property:** SLI
- **Interval:** Auto

### Build a wide table of network interfaces

Show inbound and outbound traffic for every network interface in a host group on a table panel, with one row per interface. The item names match the Zabbix 7.0 Linux by Zabbix agent template.

- **Query type:** Multi-metric Table
- **Group:** `Linux servers`
- **Host:** `/.*/`
- **Rows from:** Item pattern
- **Pattern:** `/Interface .*: Bits (received|sent)/`
- **Extract pattern:** `Interface (.*): .*`, with an extracted column named `Interface` for capture group `1`
- **Metric column:** **Column** `In`, **Pattern** `/Bits received/`, **Aggregation** Average
- **Metric column:** **Column** `Out`, **Pattern** `/Bits sent/`, **Aggregation** Average

The table has the columns Host, Interface, In, and Out. On Zabbix 5.4+, if the items carry a tag with the interface name, such as the `interface` tag in the Zabbix 7.0 Linux templates, you can leave **Extract pattern** empty and add a tag column for that tag instead.

### Show host-level metrics in one table

Show CPU and memory utilization for every host in a group on a table panel, with one row per host.

- **Query type:** Multi-metric Table
- **Group:** `Linux servers`
- **Host:** `/.*/`
- **Rows from:** Hosts
- **Metric column:** **Column** `CPU`, **Pattern** `CPU utilization`, **Aggregation** Last
- **Metric column:** **Column** `Memory`, **Pattern** `Memory utilization`, **Aggregation** Last

### Add sparkline columns to a multi-metric table

Show the trend of a metric next to the other columns of a Multi-metric Table query. Enable **Sparkline** on the metric column. The query then returns the column as separate time series, so add the following transformations to the panel:

1. **Time series to table**, which creates one trend column for each sparkline metric column.
1. **Join by field** on the column that identifies a row, such as Host or Interface. When a row is identified by more than one column, such as Host and Interface, use **Merge** instead.

## Direct DB Connection behavior

When [Direct DB Connection](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/configure/#configure-direct-db-connection) is enabled, the plugin retrieves history and trend data directly from the Zabbix database instead of the Zabbix API. This is transparent to the query editor, so you build queries the same way. The key difference is that the database performs server-side aggregation, which reduces data transfer and improves performance on wide time ranges.

The `consolidateBy` function directly controls the aggregation function used in database queries. When using Direct DB Connection, pair it with `groupBy` for accurate results. For example, to group values by 1-hour intervals using the maximum value:

```
consolidateBy(max) | groupBy(1h, max)
```

Without `consolidateBy`, the database aggregates using the default `AVG` function, which may produce unexpected results when combined with `groupBy(interval, max)`.

When the Direct DB Connection data source is ClickHouse (Zabbix 8.0 history storage), all queries are served from the history tables because Zabbix doesn't store trends in ClickHouse. The trends settings of the Zabbix data source have no effect on the returned data in this case.

Multi-metric Table queries always use the Zabbix API, even when Direct DB Connection is enabled.

With a ClickHouse Direct DB Connection, Logs queries with the **APM logs** source also read the OTEL log records directly from the `otel_logs` table instead of the `apmlog.get` API, with the same fields and filter semantics. This offloads the Zabbix frontend and avoids its PHP memory limits on large result sets.

### APM metrics with Direct DB Connection

When the Direct DB Connection data source is ClickHouse and its database holds the Zabbix telemetry tables (`otel_metrics_gauge`, `otel_metrics_sum`, `otel_metrics_histogram`, and `otel_metrics_exponential_histogram`), Metrics queries with the **APM metrics** source read from ClickHouse instead of the Zabbix API. The plugin detects the tables automatically. You build the queries the same way and get the same series, with the following differences:

- **The data is downsampled in ClickHouse.** Each series is reduced to one data point per query interval before it's returned: the average for gauges, the last value for cumulative sums and histograms, and the total for delta sums and histograms. Long time ranges therefore need far fewer data points than through the Zabbix API, where every raw data point is fetched. The **Point limit** applies to the downsampled data points.
- **The drop-downs are complete.** The **Service**, **Metric**, and attribute drop-downs list everything that has data in the dashboard time range, instead of a sample of the most recent data points.
- **Zabbix permissions don't apply.** As with item data, queries run with the credentials of the ClickHouse data source, so the APM filters of Zabbix user groups aren't enforced.
- **Alert rules still use the Zabbix API.** Alert rules are evaluated by the plugin backend, which can't query another data source.

If Zabbix keeps its telemetry data in a different ClickHouse database or server than the one the Direct DB Connection data source points to, the tables aren't found and APM metrics keep using the Zabbix API. For any other Direct DB Connection data source type, APM metrics always use the Zabbix API.

## Next steps

- [Apply functions to transform query results](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/functions/)
- [Use template variables for dynamic dashboards](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/template-variables/)
- [Set up alerting rules](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/alerting/)
