---
title: Zabbix functions reference
menuTitle: Functions
description: Reference for all data processing functions available in the Zabbix data source query editor.
aliases:
  - reference/functions/
keywords:
  - grafana
  - zabbix
  - functions
  - transform
  - aggregate
  - alias
labels:
  products:
    - oss
    - enterprise
    - cloud
weight: 350
review_date: 2026-09-08
---

# Zabbix functions reference

Functions let you transform, aggregate, and manipulate time series data returned by Zabbix queries. Add functions to a query by clicking the **+** button next to the query row in the query editor. Functions are available for the **Metrics**, **Item ID**, and **Services** query types.

## Chain functions

You can add several functions to a query. They're applied in order, top to bottom, with each function receiving the output of the one before it. For example, the following pipeline first aligns points to 1-minute intervals, then keeps only the five highest series:

```
groupBy(1m, avg)
top(5, avg)
```

Reorder functions in the editor by dragging them. Remove a function by clicking the **x** next to it.

## Where functions run

Most functions are evaluated in the plugin backend, which means they also work in Grafana alert rules. The alias functions (`setAlias`, `setAliasByRegex`, `replaceAlias`) are resolved by the frontend, so they don't affect alert evaluation. For details on using functions in alerts, refer to [Functions in alert rules](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/alerting/#functions-in-alert-rules).

## Built-in variables

The following built-in variables are available for use as function parameters:

| Variable | Description |
|----------|-------------|
| `$__range_ms` | Panel time range in milliseconds. |
| `$__range_s` | Panel time range in seconds. |
| `$__range` | Panel time range as a string (`30s`, `1m`, `1h`). |
| `$__range_series` | Invokes the function over all series values. |

```
groupBy($__range, avg)
percentile($__range_series, 95)
```

## Transform functions

Transform functions operate on each individual time series.

### groupBy

```
groupBy(interval, function)
```

Consolidates points within each `interval` into a single point using the specified `function`. Supported functions: `avg`, `min`, `max`, `sum`, `count`, `median`, `first`, `last`.

```
groupBy(10m, avg)
groupBy(1h, median)
```

### scale

```
scale(factor)
```

Multiplies each data point by `factor`.

```
scale(100)
scale(0.01)
```

### offset

```
offset(value)
```

Adds `value` to each data point.

### delta

```
delta()
```

Calculates the difference between consecutive values. For per-second rate calculations, use `rate()` instead.

### rate

```
rate()
```

Calculates the per-second rate of increase. Resistant to counter resets, making it suitable for converting growing counters into per-second rates.

### movingAverage

```
movingAverage(windowSize)
```

Calculates a moving average over a fixed number of past points specified by `windowSize`.

```
movingAverage(60)
```

If the metric has 1-second resolution, a window size of 60 corresponds to a 1-minute window.

### exponentialMovingAverage

```
exponentialMovingAverage(windowSize)
```

Calculates an exponential moving average (EMA) using the formula:

\[ \text{ema}(current) = constant \times currentValue + (1 - constant) \times \text{ema}(previous) \]

Where `constant = 2 / (windowSize + 1)`.

If `windowSize` is less than 1 (for example, `0.1`), the constant is set directly to `windowSize` rather than being calculated.

{{< admonition type="note" >}}
The first N points (where N equals the window size) use an approximation. The plugin assumes previous N points have the same average as the first N points rather than fetching additional historical data. Don't rely on the accuracy of the first N data points.
{{< /admonition >}}

```
exponentialMovingAverage(60)
```

### percentile

```
percentile(interval, N)
```

Consolidates points within each `interval` into a single point at the Nth percentile.

```
percentile(1h, 99)
percentile($__range_series, 95)
```

### removeAboveValue

```
removeAboveValue(N)
```

Replaces data points with `null` if the value is greater than `N`.

```
removeAboveValue(100)
```

### removeBelowValue

```
removeBelowValue(N)
```

Replaces data points with `null` if the value is less than `N`.

```
removeBelowValue(0)
```

### transformNull

```
transformNull(N)
```

Replaces `null` values with `N`.

```
transformNull(0)
```

## Aggregate functions

Aggregate functions combine multiple time series into one.

### aggregateBy

```
aggregateBy(interval, function)
```

Combines all time series by consolidating points within each `interval` using the specified `function`. Supported functions: `avg`, `min`, `max`, `sum`, `count`, `median`, `first`, `last`.

```
aggregateBy(10m, avg)
aggregateBy(1h, median)
```

### sumSeries

```
sumSeries()
```

Adds all time series together, returning the sum at each data point. This function requires interpolation of each time series, which may cause high CPU load. Combine with `groupBy()` to reduce load.

### percentileAgg

```
percentileAgg(interval, N)
```

Combines all time series by consolidating points within each `interval` at the Nth percentile.

```
percentileAgg(1h, 99)
percentileAgg($__range_series, 95)
```

### average (deprecated)

```
average(interval)
```

{{< admonition type="caution" >}}
Deprecated and no longer supported in current plugin versions. Use `aggregateBy(interval, avg)` instead. You may still see this function in older dashboards, where it now returns a "function not supported" error until you migrate it.
{{< /admonition >}}

### min (deprecated)

```
min(interval)
```

{{< admonition type="caution" >}}
Deprecated and no longer supported in current plugin versions. Use `aggregateBy(interval, min)` instead. You may still see this function in older dashboards, where it now returns a "function not supported" error until you migrate it.
{{< /admonition >}}

### max (deprecated)

```
max(interval)
```

{{< admonition type="caution" >}}
Deprecated and no longer supported in current plugin versions. Use `aggregateBy(interval, max)` instead. You may still see this function in older dashboards, where it now returns a "function not supported" error until you migrate it.
{{< /admonition >}}

## Filter functions

Filter functions reduce the number of time series returned.

### top

```
top(N, value)
```

Returns the top N series sorted by `value`. Supported values: `avg`, `min`, `max`, `sum`, `count`, `median`, `first`, `last`.

```
top(10, avg)
top(5, max)
```

### bottom

```
bottom(N, value)
```

Returns the bottom N series sorted by `value`. Supported values: `avg`, `min`, `max`, `sum`, `count`, `median`, `first`, `last`.

```
bottom(5, avg)
```

### sortSeries

```
sortSeries(direction)
```

Sorts multiple time series by name in the specified `direction`. Supported values: `asc`, `desc`.

```
sortSeries(asc)
sortSeries(desc)
```

## Trend functions

Trend functions control how trend data is returned.

### trendValue

```
trendValue(valueType)
```

Specifies which trend value Zabbix returns when querying trends data. Supported values: `avg`, `min`, `max`, `sum`, `count`. The function has no effect on trends queries that also use `consolidateBy`, which takes precedence.

When the number of data points exceeds the graph width in pixels, the plugin consolidates trends with the same function, so `trendValue(max)` keeps the peaks and `trendValue(min)` keeps the lows. Through the Zabbix API, `trendValue(count)` adds up the hourly counts.

To show the minimum, average, and maximum of an item over a long time range, as Zabbix graphs do, add three queries for the same item: one with `trendValue(min)`, one with `trendValue(avg)`, and one with `trendValue(max)`.

This works when the plugin reads trends through the Zabbix API. With Direct DB Connection, queries for the same item can return the same values, even if they use different functions. The time range must be long enough to use trends. Refer to [Configure trends](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/configure/#configure-trends).

## Time functions

Time functions shift data along the time axis.

### timeShift

```
timeShift(interval)
```

Shifts the time series by the specified `interval`. Without a sign or with a minus sign, the data shifts backward in time. With a plus sign, it shifts forward.

```
timeShift(24h)   -- shift back 24 hours
timeShift(-24h)  -- same as timeShift(24h)
timeShift(+1d)   -- shift forward 1 day
```

## Alias functions

Alias functions change the display names of time series. The following template variables are available in `setAlias()` and `replaceAlias()`:

| Variable | Description |
|----------|-------------|
| `$__zbx_item`, `$__zbx_item_name` | Item name. |
| `$__zbx_item_key` | Item key. |
| `$__zbx_item_interval` | Item collection interval (delay). |
| `$__zbx_item_id` | ID of the item. Not set on series built from several items, for example by `sumSeries()`. |
| `$__zbx_host_name` | Visible name of the host. |
| `$__zbx_host` | Technical name of the host. |
| `$__zbx_host_id` | ID of the host. |
| `$__zbx_item_tag_<name>` | Value of the item tag with the given name. Tag names are sanitized to alphanumeric characters and underscores (for example, `App Name` becomes `$__zbx_item_tag_App_Name`, and `!!!` becomes `$__zbx_item_tag___`). Empty tag names are skipped. A tag that exists but has no value resolves to an empty string; a tag that is not present on the item is left unresolved (the literal token remains in the output). When multiple values exist for the same tag name, they are joined with `, `. Requires Zabbix 5.4 or later. |

```
setAlias($__zbx_host_name: $__zbx_item)       -- backend01: CPU user time
setAlias(Item key: $__zbx_item_key)            -- Item key: system.cpu.load[percpu,avg1]
setAlias($__zbx_item_tag_service)              -- checkout (from item tag "service: checkout")
```

### setAlias

```
setAlias(alias)
```

Replaces the metric name with the given `alias`.

```
setAlias(load)
```

### setAliasByRegex

```
setAliasByRegex(regex)
```

Returns the part of the metric name that matches the `regex`.

```
setAliasByRegex(Zabbix busy [a-zA-Z]+)
```

### replaceAlias

```
replaceAlias(pattern, newAlias)
```

Replaces parts of the metric name using `pattern` (a regex or plain string). When using regex, the following replacement patterns are supported:

| Pattern | Inserts |
|---------|---------|
| `$$` | A literal `$`. |
| `$&` | The matched substring. |
| `` $` `` | The portion of the string before the match. |
| `$'` | The portion of the string after the match. |
| `$n` | The nth parenthesized capture group (where n is 0-99). |

For more details, refer to [String.prototype.replace()](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/replace).

```
-- Given: "CPU system time"
replaceAlias(/CPU (.*) time/, $1)                    -- system

-- Given: "backend01: CPU system time"
replaceAlias(/CPU (.*) time/, $1)                    -- backend01: system
replaceAlias(/.*CPU (.*) time/, $1)                  -- system
replaceAlias(/(.*): CPU (.*) time/, $1 - $2)         -- backend01 - system
```

{{< admonition type="note" >}}
Grafana dashboard transforms such as "Join by label" are applied to raw query data and override alias functions. If this causes issues, use [Rename by regex](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/panels-visualizations/query-transform-data/transform-data/#rename-by-regex) or [Value mappings with regex](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/panels-visualizations/configure-value-mappings/#regex) instead.
{{< /admonition >}}

## Special functions

### consolidateBy

```
consolidateBy(consolidationFunc)
```

Changes the consolidation function used when the number of data points exceeds the graph width in pixels. By default, the plugin uses `avg`, or the value selected with `trendValue` when it queries trends. Valid values: `sum`, `avg`, `min`, `max`, `count`.

When using [Direct DB Connection](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/configure/#configure-direct-db-connection), this function directly controls the SQL aggregation function. Pair it with `groupBy` for accurate results:

```
consolidateBy(max) | groupBy(1h, max)
```
