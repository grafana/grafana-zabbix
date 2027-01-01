---
title: Configure the Zabbix data source
menuTitle: Configure
description: Learn how to configure the Zabbix data source for Grafana, including authentication, trends, Direct DB Connection, and provisioning.
aliases:
  - configuration/
  - configuration/direct-db-datasource/
  - configuration/provisioning/
keywords:
  - grafana
  - zabbix
  - data source
  - configuration
  - provisioning
  - direct db connection
labels:
  products:
    - oss
    - enterprise
    - cloud
weight: 200
review_date: 2026-09-08
---

# Configure the Zabbix data source

This document explains how to configure the Zabbix data source in Grafana, including authentication, trends, Direct DB Connection, and provisioning.

## Before you begin

Before configuring the data source, ensure you have:

- **Grafana permissions:** Organization administrator role.
- **Zabbix API URL:** The full URL to your Zabbix API endpoint, including the `api_jsonrpc.php` path (for example, `http://zabbix.example.com/api_jsonrpc.php`).
- **Zabbix credentials:** A username and password for a Zabbix user, or an API token. Verify the user has permissions to access the host groups and hosts you want to query in Grafana.
- **Zabbix API access:** A user role that allows the Zabbix user to call the Zabbix API. On Zabbix 8.0, API access is disabled by default for most roles. Refer to [Configure Zabbix user permissions](#configure-zabbix-user-permissions).

## Install and enable the Zabbix plugin

Zabbix is an app plugin, so you must install it and then enable it before the data source becomes available. Enabling the plugin is a separate step from installation.

1. Click **Administration** > **Plugins and data** > **Plugins** in the left-side menu.
1. Type `Zabbix` in the search bar and select the **Zabbix** plugin.
1. If the plugin isn't already installed, click **Install**. For other installation methods, refer to [Install Grafana plugins](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/administration/plugin-management/).
1. On the plugin page, click **Enable**. The data source isn't available to add until you enable the plugin.

{{< admonition type="note" >}}
In Grafana Cloud, the Zabbix plugin is installed and enabled for you after you add it from the plugin catalog.
{{< /admonition >}}

## Add the data source

After you enable the plugin, add the data source:

1. Click **Connections** in the left-side menu.
1. Click **Add new connection**.
1. Type `Zabbix` in the search bar.
1. Select **Zabbix**.
1. Click **Add new data source**.

## Configure connection settings

The configuration page groups the settings into sections: **Zabbix connection**, and the optional **TLS/SSL settings**, **HTTP settings**, and **Additional settings**. Optional sections start collapsed unless they contain configured settings. Click a section header to expand or collapse it, or use the **Connect data source** list on the left to jump to a section.

The URL of the Zabbix API is in the **Zabbix connection** section.

| Setting | Description |
|---------|-------------|
| **Name** | The display name for this data source instance. |
| **Default** | Toggle to make this the default data source for new panels. |
| **URL** | The full URL of your Zabbix API endpoint, including `api_jsonrpc.php`. For example: `http://zabbix.example.com/api_jsonrpc.php`. |

## Configure authentication

The Zabbix data source supports two authentication methods. Select the method in the **Auth type** drop-down in the **Zabbix connection** section.

{{< admonition type="note" >}}
For Zabbix 7.0 and later, the plugin sends the authentication token (both session tokens and API tokens) in the `Authorization` HTTP header, as Zabbix requires. If you run Zabbix 7.0 behind a reverse proxy that uses HTTP basic authentication, the plugin keeps the token in the request body instead. Zabbix 7.2 and later don't support HTTP basic authentication for API requests. Keep the plugin up to date so it uses the correct method for your Zabbix version.
{{< /admonition >}}

### User and password

Use a Zabbix user account to authenticate with the API.

| Setting | Description |
|---------|-------------|
| **Username** | The Zabbix username. |
| **Password** | The Zabbix password. Stored securely in Grafana. |

### API token

Use a Zabbix API token to authenticate. API tokens are available in Zabbix 5.4 and later.

| Setting | Description |
|---------|-------------|
| **API Token** | The Zabbix API token. Stored securely in Grafana. |

## Configure Zabbix user permissions

The plugin reads all data through the Zabbix API, so the Zabbix user that the data source authenticates as needs both data permissions and API access. For API token authentication, this is the user that owns the token.

- **Data permissions:** The user must belong to a user group with read access to the host groups you want to query. Zabbix returns only the hosts, items, and problems that the user has permission to see.
- **API access:** The user's role must have access to the Zabbix API enabled, and must allow the methods in [Zabbix API methods used by the plugin](#zabbix-api-methods-used-by-the-plugin).

### Enable API access for the user role

Starting with Zabbix 8.0, access to the API is disabled by default:

- On new Zabbix 8.0 installations, API access is disabled for the built-in **User role**, **Admin role**, and **Guest role**, and for every role you create. Only **Super admin role** has API access.
- On installations upgraded to Zabbix 8.0, existing roles keep their API access settings, but API access is disabled for every role you create after the upgrade.

A user with a role that doesn't have API access can still log in. **Save & test** and every query then fail with a `No permissions to call "<METHOD_NAME>"` error.

To enable API access for a role:

1. In the Zabbix web interface, go to **Users** > **User roles**.
1. Select the role assigned to the Zabbix user that the data source uses. To avoid changing a built-in role, create a dedicated role for Grafana instead and assign it to the user.
1. In the **Access to API** section, select the **Enabled** checkbox.
1. Optional: To restrict the role to the methods that the plugin needs, set **API methods** to **Allow list** and add the methods listed in [Zabbix API methods used by the plugin](#zabbix-api-methods-used-by-the-plugin).
1. Click **Update**.

{{< admonition type="caution" >}}
On Zabbix 8.0, an **Allow list** with no methods denies access to all API methods. Earlier Zabbix versions ignored an empty allow list and allowed all methods. When you upgrade to Zabbix 8.0, the upgrade adds the `*` wildcard to existing roles that have an empty allow list, so those roles keep working. To allow all methods in a new role, select **Deny list** and leave the list empty, or add `*` to the allow list.
{{< /admonition >}}

If you use [per-user authentication](#configure-per-user-authentication), every Zabbix user that a Grafana user maps to needs a role with API access, not only the user configured in the data source.

For more information, refer to [User roles](https://www.zabbix.com/documentation/8.0/en/manual/web_interface/frontend_sections/users/user_roles) in the Zabbix documentation.

### Zabbix API methods used by the plugin

If you restrict a role with an API allow list, add the methods for the features you use. With a deny list, make sure that none of these methods are denied. The list also applies to Zabbix versions earlier than 8.0.

| API method | Used for | Required |
|------------|----------|----------|
| `hostgroup.get` | Host groups in queries, template variables, and the query editor. | Yes |
| `host.get` | Hosts in queries, template variables, and the query editor. Host details in problems. | Yes |
| `item.get` | Items, item tags, and last values. | Yes |
| `history.get` | History data for metric, text, and log queries. | Yes |
| `trend.get` | Trend data for long time ranges. | Yes, unless trends are disabled or read through Direct DB Connection |
| `valuemap.get` | Value mappings for item values. | Only with **Use Zabbix value mapping**. If Zabbix denies it, values show without mappings. |
| `usermacro.get` | User macros queries and macro expansion in item names. | Yes |
| `application.get` | Applications in queries and template variables. | Only on Zabbix versions earlier than 5.4 |
| `problem.get` | Problems queries and the Problems panel. | For problems |
| `trigger.get` | Problems and triggers queries, annotations, and the Problems panel. | For problems, triggers, and annotations |
| `event.get` | Problem history, acknowledgments, and annotations. | For problems, triggers, and annotations |
| `user.get` | Names of the users who acknowledged a problem. | For problems |
| `proxy.get` | Proxy filter and proxy names in problems and triggers queries. | For problems and triggers |
| `alert.get` | Notifications sent for a problem, shown in the problem details. | For the Problems panel |
| `apmlog.get` | Logs queries with the **APM logs** source. | Only on Zabbix 8.0 and later, unless read through a ClickHouse Direct DB Connection |
| `event.acknowledge` | Acknowledging or unacknowledging a problem, adding a message, changing severity, suppressing or unsuppressing a problem, ranking a problem as cause or symptom, or closing a problem from the Problems panel. | Optional |
| `script.get` | Listing the scripts available for a host in the Problems panel. | Optional |
| `script.execute` | Running a script from the Problems panel. | Optional |
| `service.get` | Services queries. | For services and SLA |
| `sla.get` | SLA definitions in services queries. | For services and SLA on Zabbix 6.0 and later |
| `sla.getsli` | SLA and SLI values in services queries. | For services and SLA on Zabbix 6.0 and later |
| `service.getsla` | SLA values in services queries. | For services and SLA, only on Zabbix versions earlier than 6.0 |
| `user.get`, `token.get`, `token.create`, `token.generate` | Looking up the matching Zabbix user and generating an API token for it. Called with the credentials configured in the data source. | For per-user authentication |

The plugin also calls `apiinfo.version` to detect the Zabbix version and, with **User and password** authentication, `user.login` to open a session. Zabbix doesn't require authentication for these two methods, and the API methods list of a role doesn't apply to them.

Some methods also depend on other settings of the role:

- `event.acknowledge` requires the matching options under **Access to actions**, such as **Add problem comments**, **Acknowledge problems**, **Change severity**, **Suppress problems**, **Change problem ranking**, and **Close problems**.
- `script.execute` requires **Execute scripts** under **Access to actions**.
- The `token.*` methods require **Manage API tokens** under **Access to actions**. With per-user authentication, the user configured in the data source manages tokens for other users, which Zabbix allows only for roles with this permission.

## Configure TLS/SSL settings

These settings secure the connection between Grafana and the Zabbix web server. Find them in the **TLS/SSL settings** section.

| Setting | Description |
|---------|-------------|
| **Add self-signed certificate** | Toggle to verify the Zabbix server certificate against your own CA certificate, then paste the CA certificate. |
| **TLS Client Authentication** | Toggle to authenticate Grafana to the Zabbix web server with a client certificate, then enter the server name, client certificate, and client key. |
| **Skip TLS certificate validation** | Toggle to skip verification of the Zabbix server certificate. Use this only for testing. |

## Configure HTTP settings

These settings apply to the HTTP connection between Grafana and the Zabbix web server. Find them in the **HTTP settings** section.

| Setting | Description |
|---------|-------------|
| **Authentication method** | **No Authentication** (default) or **Basic authentication**. Use basic authentication only when the Zabbix web frontend sits behind a reverse proxy that requires its own credentials. It is separate from the Zabbix API credentials in the **Zabbix connection** section. |
| **User** and **Password** | (Basic authentication only) The credentials that the reverse proxy expects. The password is stored securely in Grafana. |
| **HTTP headers** | Custom headers sent with every request to the Zabbix API, for example a token that a reverse proxy requires. Header values are stored securely in Grafana. |

## Configure per-user authentication

Per-user authentication maps each Grafana user to a Zabbix user so that queries respect the role-based access control (RBAC) already configured in Zabbix. When enabled, the plugin authenticates to the Zabbix API as the matching Zabbix user instead of using the shared credentials configured in the **Auth type** section. Find these settings under **Additional settings** > **Per-user authentication**.

{{< admonition type="note" >}}
You need Grafana Admin permissions to configure per-user authentication, because the plugin must list Grafana users to build the exclusion list. If you can't list users, contact your Grafana administrator.
{{< /admonition >}}

The Zabbix user configured in the **Auth type** section looks up the matching Zabbix user and generates an API token for it, so its role needs additional API methods. Every mapped Zabbix user also needs a role with API access. Refer to [Configure Zabbix user permissions](#configure-zabbix-user-permissions).

| Setting | Description |
|---------|-------------|
| **Enable per-user authentication** | Toggle to map Grafana users to Zabbix users. When enabled, the plugin authenticates each request as the matching Zabbix user. |
| **User identity field** | The Grafana user field used to match a Zabbix user. Values: **Username** (default) or **Email**. |
| **Exclude users from per-user authentication** | A list of Grafana users that always use the global Zabbix credentials configured under **Auth type** instead of their own Zabbix identity. Defaults to `admin`. |

## Configure trends

Trends store aggregated historical data (average, minimum, and maximum per hour) and are recommended for displaying long time ranges. Enable trends to improve query performance when viewing data older than your history retention period. Find these settings under **Additional settings** > **Trends**.

| Setting | Description |
|---------|-------------|
| **Enable Trends** | Toggle to enable querying trends data for long time ranges. |
| **After** | Time after which trends are used instead of history. Set this to your history storage period. Default: `7d`. Valid time specifiers: `h` (hours), `d` (days), `M` (months). |
| **Range** | Time range width after which trends are used instead of history. Set this between 4 and 7 days to prevent loading large amounts of history data. Default: `4d`. |

## Configure Zabbix API settings

These settings control caching and connection behavior for the Zabbix API. Find them under **Additional settings** > **Zabbix API**.

| Setting | Description |
|---------|-------------|
| **Cache TTL** | How long the plugin caches metric names in memory. Default: `1h`. |
| **Timeout** | Zabbix API connection timeout in seconds. Default: `30`. |

### Query timeout

Under **Additional settings** > **Query options**, you can set the maximum execution time for database queries initiated by the plugin.

| Setting | Description |
|---------|-------------|
| **Query Timeout** | Maximum execution time in seconds for database queries. Queries exceeding this limit are automatically terminated. Default: `60`. |

## Configure Direct DB Connection

Direct DB Connection lets the plugin query history and trend data directly from the Zabbix database through an existing Grafana SQL, InfluxDB, or ClickHouse data source. This bypasses the Zabbix API for historical data, which is faster on wide time ranges and reduces the amount of data transferred.

Find these settings under **Additional settings** > **Direct DB Connection**.

| Setting | Description |
|---------|-------------|
| **Enable Direct DB Connection** | Toggle to enable direct database queries for history data. |
| **Data Source** | Select an existing MySQL, PostgreSQL, InfluxDB, or ClickHouse data source configured in Grafana that points to your Zabbix database. |
| **Retention Policy** | (InfluxDB only) The retention policy name for fetching long-term stored data. Leave blank if you use only the default retention policy. |

### Set up a database data source

Before enabling Direct DB Connection, you need a MySQL, PostgreSQL, InfluxDB, or ClickHouse data source in Grafana that connects to your Zabbix database. The plugin uses this data source to execute history and trend queries.

To add a database data source:

1. Click **Connections** in the left-side menu.
1. Click **Add new connection**.
1. Select **MySQL**, **PostgreSQL**, **InfluxDB**, or **ClickHouse**.
1. Configure the connection to your Zabbix database. The database name is typically `zabbix`.
1. Click **Save & test**.

For detailed configuration, refer to the [MySQL](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/datasources/mysql/), [PostgreSQL](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/datasources/postgres/), [InfluxDB](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/datasources/influxdb/), or [ClickHouse](https://grafana.com/docs/plugins/grafana-clickhouse-datasource/latest/) data source documentation.

### ClickHouse history storage

Zabbix 8.0 and later can use ClickHouse as the history storage backend. To query it with Direct DB Connection, select a [ClickHouse data source](https://grafana.com/docs/plugins/grafana-clickhouse-datasource/latest/) (`grafana-clickhouse-datasource`) that points to the Zabbix ClickHouse database. Set the **Default database** of the ClickHouse data source to the Zabbix history database (`zabbix` by default), because the plugin doesn't qualify table names with a database name.

Zabbix stores only history data in ClickHouse -- trends are not calculated or stored. The plugin therefore serves all queries, including those over wide time ranges that would normally use trends, from the history tables. ClickHouse aggregates this data efficiently, but make sure the ClickHouse tables' TTL retains data long enough to cover the time ranges you want to query.

### Database security

The plugin needs only read access to the `history`, `history_uint`, `trends`, and `trends_uint` tables. To minimize data exposure, grant read access to only those tables. All queries run from the Grafana server, so you can also restrict connections to the Grafana host.

MySQL example:

```sql
GRANT SELECT ON zabbix.history TO 'grafana'@'<GRAFANA_HOST>' IDENTIFIED BY '<PASSWORD>';
GRANT SELECT ON zabbix.history_uint TO 'grafana'@'<GRAFANA_HOST>' IDENTIFIED BY '<PASSWORD>';
GRANT SELECT ON zabbix.trends TO 'grafana'@'<GRAFANA_HOST>' IDENTIFIED BY '<PASSWORD>';
GRANT SELECT ON zabbix.trends_uint TO 'grafana'@'<GRAFANA_HOST>' IDENTIFIED BY '<PASSWORD>';
```

If you also want to use this data source for other queries, you can grant `SELECT` privileges to the entire Zabbix database:

```sql
GRANT SELECT ON zabbix.* TO 'grafana'@'<GRAFANA_HOST>' IDENTIFIED BY '<PASSWORD>';
```

## Configure problem severity overrides

Zabbix lets administrators rename severities and change their colors globally under **Administration** > **General** > **Trigger displaying options**. The Zabbix data source offers the same kind of global override for Grafana under **Additional settings** > **Problem severity**. It applies to every Problems panel that queries this data source, so you don't have to change the **Colors** options of each panel.

| Setting | Description |
|---------|-------------|
| **Not classified** … **Disaster** | One row per Zabbix severity. Enter a name to override the displayed severity name, and pick a color to override the severity color. Leave the name empty and the color unchanged to keep the plugin defaults. Click the **×** next to the color to reset it to the default. |

How the overrides interact with panel settings:

- A Problems panel that still uses the default name or color for a severity displays the global value from the data source.
- A Problems panel that has its own custom name or color for a severity keeps it. Dashboards saved with custom severity names or colors aren't changed by the global overrides.
- When global overrides are in effect for a panel, the **Colors** section of the panel options shows an information banner, and each affected severity row is marked with a globe icon that shows the global value.
- A panel that mixes several Zabbix data sources takes the overrides from its queries in order. The first data source that defines a name or color for a severity wins for that field.

## Configure other settings

These settings are under **Additional settings** > **Other**.

| Setting | Description |
|---------|-------------|
| **Disable acknowledges for read-only users** | Prevents non-editor users from acknowledging problems in Grafana. |
| **Minimum role to execute scripts** | The lowest Grafana organization role that can run Zabbix scripts from the Problems panel. Values: **Admin** (default), **Editor**, or **Viewer**. Refer to [Control who can run scripts](#control-who-can-run-scripts). |
| **Disable data alignment** | Disables automatic alignment of time series points to the start of their collection interval. Data alignment is required for stacked graphs to render correctly. You can also toggle this per query in the query options. |
| **Show problem annotations on metric panels** | Turns on [panel problem annotations](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/annotations/#annotate-a-panel-with-its-items-problems) for every Metrics and Item ID query that doesn't set them itself, on panels that draw annotations: time series, candlestick, heatmap, state timeline, and status history. Each query can still turn them on or off in its **Problem annotations** section. Off by default. When on, each of these panels that uses this data source makes up to two extra Zabbix API calls per refresh. |

### Control who can run scripts

The Problems panel can run Zabbix scripts, such as `ping` or `traceroute`, on the host of a problem. Scripts run on your monitored hosts, so the plugin checks the Grafana user's organization role before it sends the request to Zabbix.

How the check works depends on which Zabbix credentials the request uses:

- **Shared credentials** (per-user authentication off, or the user is in **Exclude users from per-user authentication**): Zabbix sees every request as the stored Zabbix user and can't tell Grafana users apart. The plugin allows the request only if the user's organization role is at least **Minimum role to execute scripts**. By default, only organization admins can run scripts.
- **Per-user authentication**: the request runs as the user's own Zabbix user, so Zabbix decides. The user's Zabbix user role must allow **Execute scripts**, and the script's **User group** and **Required host permissions** must match the user. The plugin doesn't apply **Minimum role to execute scripts** to these users.

Users who can't run scripts don't see the **Execute script** button in the Problems panel.

{{< admonition type="warning" >}}
If you set **Minimum role to execute scripts** to **Viewer**, anyone who can open a dashboard that uses this data source can run any script that the stored Zabbix user can run, on any host that user can reach. Limit the stored Zabbix user's scripts and host permissions accordingly, or use per-user authentication so that Zabbix checks each user's own permissions.
{{< /admonition >}}

{{< admonition type="warning" >}}
Per-user authentication trusts the Grafana username or email to identify the Zabbix user. Grafana users who can edit their own profile could change it to match another Zabbix user and run scripts with that user's permissions. Use per-user authentication only when an external authentication provider, such as SSO or LDAP, manages your Grafana users, so that they can't change these fields themselves.
{{< /admonition >}}

## Configure gRPC message size limits

Grafana and the Zabbix backend plugin exchange data over gRPC. To bound the plugin's memory usage, the plugin limits the size of a single gRPC message to 32 MB for requests it receives from Grafana and 100 MB for responses it sends back. Very large result sets, such as a Problems query across thousands of hosts or a Direct DB Connection query that returns many series, can exceed these limits and fail with an error like `grpc: received message larger than max`.

If your environment needs larger messages, raise the limits in the `[plugin.alexanderzobnin-zabbix-datasource]` section of the Grafana configuration file. Grafana forwards the settings to the plugin when it starts. These are instance-level settings, so they aren't available in the data source configuration page or in data source provisioning.

```ini
[plugin.alexanderzobnin-zabbix-datasource]
grpc_max_receive_msg_size_mb = 64
grpc_max_send_msg_size_mb = 200
```

| Setting | Description |
|---------|-------------|
| `grpc_max_receive_msg_size_mb` | Maximum size in MB of a single gRPC request the plugin accepts from Grafana. Default: `32`. |
| `grpc_max_send_msg_size_mb` | Maximum size in MB of a single gRPC response the plugin sends to Grafana. Default: `100`. |

Both settings accept whole numbers from `1` to `512`. Values above `512` are clamped to `512`, and invalid values are ignored and logged as a warning when the plugin starts. Restart Grafana after you change these settings.

Larger messages mean higher memory usage in both Grafana and the plugin. Before you raise the limits, consider reducing the size of the result instead: enable trends, use Direct DB Connection for server-side aggregation, apply a **Limit** to Problems queries, or narrow the query with more specific filters.

For more information about the `[plugin.plugin_id]` section and about overriding configuration with environment variables, refer to [Configure Grafana](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/setup-grafana/configure-grafana/#pluginplugin_id).

## Verify the connection

Click **Save & test** to verify the connection. A successful test displays the message "**Zabbix API version**" followed by the detected version number. If Direct DB Connection is enabled, the message also includes the database connector type.

If the test fails, refer to the [troubleshooting guide](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/troubleshooting/) for common connection issues and solutions.

## Connect through Private Data Source Connect

If your Zabbix server isn't directly reachable from Grafana, for example a Grafana Cloud stack connecting to a Zabbix server on a private network, you can use Private Data Source Connect (PDC). The Zabbix data source supports PDC through the Grafana secure SOCKS proxy.

To use PDC:

1. Set up a PDC connection for your Grafana Cloud stack. Refer to [Private data source connect (PDC)](https://grafana.com/docs/grafana-cloud/connect-externally-hosted/private-data-source-connect/).
1. Edit the Zabbix data source and select your PDC connection in the **Private data source connect** settings.
1. Click **Save & test**.

PDC requires Grafana 10.0 or later. In self-managed Grafana, an administrator must enable the secure SOCKS proxy before the setting appears.

## Provision the data source

You can define and configure the Zabbix data source in YAML files as part of Grafana's provisioning system. For more information about provisioning, refer to [Provision Grafana](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/administration/provisioning/#data-sources).

The following example provisions a Zabbix data source with Direct DB Connection using a MySQL database:

```yaml
apiVersion: 1

datasources:
  - name: Zabbix
    type: alexanderzobnin-zabbix-datasource
    url: http://<ZABBIX_HOST>/zabbix/api_jsonrpc.php
    jsonData:
      authType: userLogin
      username: <ZABBIX_USERNAME>
      trends: true
      trendsFrom: '7d'
      trendsRange: '4d'
      cacheTTL: '1h'
      dbConnectionEnable: true
      dbConnectionDatasourceName: <DB_DATASOURCE_NAME>
      dbConnectionRetentionPolicy: ''
      disableReadOnlyUsersAck: false
      # Lowest Grafana org role that can run Zabbix scripts: Admin (default), Editor or Viewer
      scriptExecutionMinRole: Admin
      disableDataAlignment: false
      # Optional: global severity name and color overrides for Problems panels
      severityOverrides:
        - priority: 4
          name: Critical
          color: 'rgb(220, 40, 40)'
        - priority: 5
          name: Outage
    secureJsonData:
      password: <ZABBIX_PASSWORD>
    version: 1
    editable: false

  - name: MySQL Zabbix
    type: mysql
    url: <MYSQL_HOST>:3306
    user: <MYSQL_USER>
    jsonData:
      database: zabbix
    secureJsonData:
      password: <MYSQL_PASSWORD>
```

### Provisioning configuration options

The following table lists all available `jsonData` and `secureJsonData` fields for the Zabbix data source:

| Field | Type | Description |
|-------|------|-------------|
| `authType` | `jsonData` | Authentication method. Values: `userLogin` (default) or `token`. |
| `username` | `jsonData` | Zabbix username (for `userLogin` authentication). |
| `password` | `secureJsonData` | Zabbix password (for `userLogin` authentication). |
| `apiToken` | `secureJsonData` | Zabbix API token (for `token` authentication). |
| `trends` | `jsonData` | Enable trends. Default: `true`. |
| `trendsFrom` | `jsonData` | Time after which trends are used. Default: `7d`. |
| `trendsRange` | `jsonData` | Time range width for switching to trends. Default: `4d`. |
| `cacheTTL` | `jsonData` | Cache lifetime for metric names. Default: `1h`. |
| `timeout` | `jsonData` | Zabbix API connection timeout in seconds. Default: `30`. |
| `queryTimeout` | `jsonData` | Maximum execution time for database queries in seconds. Default: `60`. |
| `dbConnectionEnable` | `jsonData` | Enable Direct DB Connection. Default: `false`. |
| `dbConnectionDatasourceUID` | `jsonData` | UID of the Grafana data source for the Zabbix database. Preferred over `dbConnectionDatasourceName`. |
| `dbConnectionDatasourceName` | `jsonData` | Name of the Grafana data source for the Zabbix database. Resolved to a UID at runtime when `dbConnectionDatasourceUID` isn't set. |
| `dbConnectionRetentionPolicy` | `jsonData` | InfluxDB retention policy name for long-term data. |
| `disableReadOnlyUsersAck` | `jsonData` | Disable acknowledges for read-only users. Default: `false`. |
| `scriptExecutionMinRole` | `jsonData` | Lowest Grafana organization role that can run Zabbix scripts when the request uses the shared credentials. Values: `Admin` (default), `Editor`, or `Viewer`. Any other value is treated as `Admin`. |
| `disableDataAlignment` | `jsonData` | Disable time series data alignment. Default: `false`. |
| `problemAnnotationsByDefault` | `jsonData` | Show problem annotations on Metrics and Item ID queries that don't set them themselves. Default: `false`. |
| `perUserAuth` | `jsonData` | Enable per-user authentication. Default: `false`. |
| `perUserAuthField` | `jsonData` | Grafana user field used to match a Zabbix user. Values: `username` (default) or `email`. |
| `severityOverrides` | `jsonData` | Global severity name and color overrides for Problems panels. A list of objects with `priority` (0-5), and an optional `name` and `color`. Fields that are omitted keep the plugin defaults. |
| `perUserAuthExcludeUsers` | `jsonData` | List of Grafana users that always use the global Zabbix credentials. Default: `["admin"]`. |
| `enableSecureSocksProxy` | `jsonData` | Route the connection through the Grafana secure SOCKS proxy for Private Data Source Connect (PDC). Default: `false`. |

For detailed MySQL and PostgreSQL provisioning options, refer to the [MySQL provisioning](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/datasources/mysql/#provision-the-data-source) and [PostgreSQL provisioning](https://grafana.com/docs/grafana/<GRAFANA_VERSION>/datasources/postgres/#provision-the-data-source) documentation.

### Provision with Terraform

You can provision the Zabbix data source using the [Grafana Terraform provider](https://registry.terraform.io/providers/grafana/grafana/latest/docs). The following example creates a Zabbix data source with user and password authentication:

```hcl
resource "grafana_data_source" "zabbix" {
  type = "alexanderzobnin-zabbix-datasource"
  name = "Zabbix"
  url  = "http://<ZABBIX_HOST>/zabbix/api_jsonrpc.php"

  json_data_encoded = jsonencode({
    username             = "<ZABBIX_USERNAME>"
    trends               = true
    trendsFrom           = "7d"
    trendsRange          = "4d"
    cacheTTL             = "1h"
    dbConnectionEnable   = false
    disableDataAlignment = false
  })

  secure_json_data_encoded = jsonencode({
    password = "<ZABBIX_PASSWORD>"
  })
}
```

For more information about the Grafana Terraform provider, refer to the [Grafana provider documentation](https://registry.terraform.io/providers/grafana/grafana/latest/docs/resources/data_source).

## Next steps

- [Build queries with the Zabbix query editor](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/query-editor/)
- [Use template variables for dynamic dashboards](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/template-variables/)
- [Set up alerting rules](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/alerting/)
- [Troubleshoot the Zabbix data source](https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/troubleshooting/)
