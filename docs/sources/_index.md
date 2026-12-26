---
title: Zabbix data source
menuTitle: Zabbix
description: Use the Zabbix data source to visualize monitoring data from Zabbix in Grafana dashboards.
aliases:
  - features/
  - installation/
  - installation/upgrade/
  - installation/building-from-sources/
  - /docs/plugins/alexanderzobnin-zabbix-app/latest/features/
  - /docs/plugins/alexanderzobnin-zabbix-app/latest/installation/
  - /docs/plugins/alexanderzobnin-zabbix-app/latest/installation/upgrade/
  - /docs/plugins/alexanderzobnin-zabbix-app/latest/installation/building-from-sources/
keywords:
  - grafana
  - zabbix
  - data source
  - monitoring
  - plugin
labels:
  products:
    - oss
    - enterprise
    - cloud
weight: 100
review_date: 2026-09-08
---

# Zabbix data source

The Zabbix data source connects Grafana to your Zabbix monitoring infrastructure. You can query metrics, display problems and triggers, monitor IT service SLA data, create annotations from Zabbix events, and build interactive dashboards with template variables. The plugin also supports querying historical data directly from the Zabbix database for improved performance on large time ranges.

## Requirements

- Grafana 11.6.0 or later.
- The Zabbix plugin installed and enabled in your Grafana instance. Zabbix is an app plugin, so after you install it you must also enable it on the plugin page before the data source becomes available. Refer to [Install the plugin](#install-the-plugin) for installation and upgrade instructions, or to [Install and enable the Zabbix plugin](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/configure/#install-and-enable-the-zabbix-plugin) for step-by-step instructions.
- A running Zabbix server of a [supported version](#supported-zabbix-versions) with API access enabled.
- A Zabbix user account with read permissions for the host groups and hosts you want to query. The user's role must be allowed to use the Zabbix API. On new Zabbix 8.0 installations, API access is disabled by default for every role except **Super admin role**; enable it under **Users** > **User roles** in Zabbix.

## Supported Zabbix versions

The plugin supports the three most recent Zabbix LTS releases, and the latest standard release for as long as Zabbix supports it.

| Zabbix version | Type | Status |
|----------------|------|--------|
| 8.0 | LTS | Supported |
| 7.4 | Standard | Supported until Zabbix ends support for it |
| 7.0 | LTS | Supported |
| 6.0 | LTS | Supported |
| 5.0 and earlier | LTS | Not supported |

Each supported version is covered by the plugin's integration tests. When Zabbix releases a new LTS version, the oldest of the three leaves the list. Older Zabbix versions may still work, but they aren't tested and fixes for them aren't accepted.

## Install the plugin

Install the plugin by using one of the following methods:

- In Grafana, go to **Administration** > **Plugins and data** > **Plugins**, search for **Zabbix**, and click **Install**.
- Use the Grafana CLI:

  ```sh
  grafana cli plugins install alexanderzobnin-zabbix-app
  ```

  > **Note:** In Grafana versions that ship the standalone `grafana-cli` binary, run `grafana-cli plugins install alexanderzobnin-zabbix-app` instead. The standalone binary is deprecated in favor of the `grafana cli` subcommand.

For other methods, including provisioning and Docker environments, refer to [Install Grafana plugins](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/administration/plugin-management/).

Restart Grafana after you install the plugin.

## Upgrade the plugin

Upgrade the plugin to the latest version by using one of the following methods:

- In Grafana, go to **Administration** > **Plugins and data** > **Plugins**, select **Zabbix**, and click **Update** if a newer version is available.
- Use the Grafana CLI:

  ```sh
  grafana cli plugins update alexanderzobnin-zabbix-app
  ```

Restart Grafana after you upgrade the plugin.

## Supported features

| Feature | Supported |
|---------|-----------|
| Metrics | Yes |
| Alerting | Yes |
| Annotations | Yes |
| Template variables | Yes |
| Problems panel | Yes |
| Direct DB Connection | Yes |

## Get started

The following documents help you set up and use the Zabbix data source:

- [Configure the Zabbix data source](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/configure/)
- [Zabbix query editor](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/query-editor/)
- [Functions reference](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/functions/)
- [Template variables](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/template-variables/)
- [Annotations](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/annotations/)
- [Alerting](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/alerting/)
- [Troubleshooting](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/troubleshooting/)

## Additional features

After configuring the data source, you can:

- **Query multiple metrics** using regex to select items across hosts and groups.
- **Apply processing functions** such as `groupBy`, `scale`, `delta`, `rate`, `movingAverage`, and `percentile` to transform and aggregate data.
- **Create template variables** to build dynamic, reusable dashboards that switch between host groups, hosts, and items.
- **Display Zabbix problems** using the Problems panel to monitor active triggers.
- **Annotate graphs** with Zabbix events filtered by severity and acknowledgment status.
- **Use Direct DB Connection** to query history data from MySQL, PostgreSQL, InfluxDB, or ClickHouse for faster performance on wide time ranges.
- **Use [Explore](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/explore/)** to query Zabbix data without building a dashboard.
- **Set up [alerting rules](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/alerting/)** based on Zabbix data.
- **Use [Grafana Assistant](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/administration/assistant/)** to explore your Zabbix infrastructure, inspect problems, and build dashboards from natural language prompts.

## Grafana Assistant

[Grafana Assistant](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/administration/assistant/) is an AI-powered observability agent that works with your Zabbix data using natural language prompts. After you configure the data source, you can ask the Assistant to:

- **Discover resources** by listing host groups, hosts, and items across your Zabbix infrastructure.
- **Inspect problems** by retrieving active problems and filtering them by severity.
- **Build dashboards** by querying metrics and generating ready-to-use time series panels from your prompts.

Grafana Assistant is available in Grafana Cloud and in self-managed Grafana connected to a Grafana Cloud stack. To learn more, refer to [Grafana Assistant](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/administration/assistant/).

## Pre-built dashboards

The plugin includes three pre-built dashboards that you can import from the data source configuration page:

- **Zabbix System Status:** Overview of active problems and system health.
- **Zabbix Template Linux Server:** Linux server monitoring with CPU, memory, disk, and network metrics.
- **Zabbix Server Dashboard:** Zabbix server performance and internal metrics.

To import a dashboard, navigate to **Connections** > **Data sources**, select your Zabbix data source, and click the **Dashboards** tab.

## Plugin updates

Always ensure that your plugin version is up-to-date so you have access to all current features and improvements. Navigate to **Administration** > **Plugins and data** > **Plugins** to check for updates.

{{< admonition type="note" >}}
Plugins are automatically updated in Grafana Cloud.
{{< /admonition >}}

## Related resources

- [Zabbix data source plugin on GitHub](https://github.com/grafana/grafana-zabbix)
- [Zabbix documentation](https://www.zabbix.com/documentation/)
- [Grafana community forum](https://community.grafana.com/)
