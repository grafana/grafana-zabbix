import { DataSourceApi } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import _ from 'lodash';
import { compactQuery } from '../../../utils';
import {
  consolidateByFunc,
  consolidateByTrendColumns,
  DEFAULT_QUERY_LIMIT,
  HISTORY_TO_TABLE_MAP,
  TREND_TO_TABLE_MAP,
} from '../dbConnector';
import { SQLConnectorOptions } from '../types';
import mysql from './mysql';
import postgres from './postgres';

const supportedDatabases = {
  mysql: 'mysql',
  postgresOld: 'postgres',
  postgresNew: 'grafana-postgresql-datasource',
};

// Reads no rows, but fails if any of the tables is missing or not readable
const TEST_QUERY = 'SELECT 1 FROM history, history_uint, trends, trends_uint WHERE 1 = 0';

export class SQLConnector {
  private limit: number;
  private sqlDialect: typeof postgres | typeof mysql;

  constructor(
    private datasource: DataSourceApi,
    options: SQLConnectorOptions
  ) {
    this.limit = options.limit || DEFAULT_QUERY_LIMIT;
    this.sqlDialect = null;
    this.loadSQLDialect();
  }

  loadSQLDialect() {
    if (
      this.datasource.type === supportedDatabases.postgresOld ||
      this.datasource.type === supportedDatabases.postgresNew
    ) {
      this.sqlDialect = postgres;
    } else {
      this.sqlDialect = mysql;
    }
  }

  /**
   * Check the SQL data source and that it can read the Zabbix history and trends tables.
   */
  async testDataSource() {
    const result = await this.datasource.testDatasource();
    if (result.status && result.status === 'error') {
      return Promise.reject({
        data: {
          message: `SQL connection error: ${result.message}`,
        },
      });
    }
    try {
      await this.invokeSQLQuery(TEST_QUERY);
    } catch (error: any) {
      // A failed query carries the database error in its result, not in `data.message`
      const queryError = error?.data?.results?.A?.error;
      return Promise.reject(queryError ? { data: { message: `SQL connection error: ${queryError}` } } : error);
    }
    return {
      ...result,
      dsType: this.datasource.type,
      dsName: this.datasource.name,
    };
  }

  getHistory(items, timeFrom, timeTill, options) {
    const { aggFunction, intervalSec } = getAggFunc(timeFrom, timeTill, options);

    // Group items by value type and perform request for each value type
    const grouped_items = _.groupBy(items, 'value_type');
    const promises = _.map(grouped_items, (items, value_type) => {
      const itemids = _.map(items, 'itemid').join(', ');
      const table = HISTORY_TO_TABLE_MAP[value_type];
      let query = this.sqlDialect.historyQuery(itemids, table, timeFrom, timeTill, intervalSec, aggFunction);

      query = compactQuery(query);
      return this.invokeSQLQuery(query);
    });

    return Promise.all(promises).then((results) => {
      return _.flatten(results);
    });
  }

  getTrends(items, timeFrom, timeTill, options) {
    const { consolidateBy } = options;
    const { aggFunction, intervalSec } = getAggFunc(timeFrom, timeTill, options);

    // Group items by value type and perform request for each value type
    const grouped_items = _.groupBy(items, 'value_type');
    const promises = _.map(grouped_items, (items, value_type) => {
      const itemids = _.map(items, 'itemid').join(', ');
      const table = TREND_TO_TABLE_MAP[value_type];
      let valueColumn = _.includes(['avg', 'min', 'max', 'sum'], consolidateBy) ? consolidateBy : 'avg';
      valueColumn = consolidateByTrendColumns[valueColumn];
      let query = this.sqlDialect.trendsQuery(
        itemids,
        table,
        timeFrom,
        timeTill,
        intervalSec,
        aggFunction,
        valueColumn
      );

      query = compactQuery(query);
      return this.invokeSQLQuery(query);
    });

    return Promise.all(promises).then((results) => {
      return _.flatten(results);
    });
  }

  invokeSQLQuery(query) {
    const queryDef = {
      refId: 'A',
      format: 'time_series',
      datasource: {
        type: this.datasource.type,
        uid: this.datasource.uid,
      },
      rawSql: query,
      maxDataPoints: this.limit,
    };

    return getBackendSrv()
      .datasourceRequest({
        url: '/api/ds/query',
        method: 'POST',
        data: {
          queries: [queryDef],
        },
      })
      .then((response) => {
        const results = (response.data as { results?: any }).results;
        if (results && results['A']) {
          return results['A'].frames;
        } else {
          return null;
        }
      });
  }
}

function getAggFunc(timeFrom, timeTill, options) {
  const { intervalMs } = options;
  let { consolidateBy } = options;
  let intervalSec = Math.ceil(intervalMs / 1000);

  // The interval must match the time range exactly n times, otherwise
  // the resulting first and last data points will yield invalid values in the
  // calculated average value in downsampleSeries - when using consolidateBy(avg)
  const numOfIntervals = Math.ceil((timeTill - timeFrom) / intervalSec);
  intervalSec = Math.ceil((timeTill - timeFrom) / numOfIntervals);

  consolidateBy = consolidateBy || 'avg';
  const aggFunction = consolidateByFunc[consolidateBy];
  return { aggFunction, intervalSec };
}
