import { DataFrame, dataFrameToJSON, DataQueryResponse, DataSourceApi } from '@grafana/data';
import _ from 'lodash';
import { lastValueFrom, Observable } from 'rxjs';
import { compactQuery } from '../../../utils';
import { consolidateByTrendColumns, HISTORY_TO_TABLE_MAP } from '../dbConnector';
import { InfluxDBConnectorOptions } from '../types';

const consolidateByFunc = {
  avg: 'MEAN',
  min: 'MIN',
  max: 'MAX',
  sum: 'SUM',
  count: 'COUNT',
};

export class InfluxDBConnector {
  private retentionPolicy: string;

  constructor(
    private datasource: DataSourceApi,
    options: InfluxDBConnectorOptions
  ) {
    this.retentionPolicy = options.retentionPolicy;
  }

  /**
   * Try to invoke test query for one of Zabbix database tables.
   */
  async testDataSource() {
    const result = await this.datasource.testDatasource();
    if (result.status && result.status === 'error') {
      return Promise.reject({
        data: {
          message: `InfluxDB connection error: ${result.message}`,
        },
      });
    }
    return {
      ...result,
      dsType: this.datasource.type,
      dsName: this.datasource.name,
    };
  }

  getHistory(items, timeFrom, timeTill, options) {
    const { intervalMs, retentionPolicy } = options;
    let { consolidateBy } = options;
    const intervalSec = Math.ceil(intervalMs / 1000);

    const range = { timeFrom, timeTill };
    consolidateBy = consolidateBy || 'avg';

    // Group items by value type and perform request for each value type
    const grouped_items = _.groupBy(items, 'value_type');
    const promises = _.map(grouped_items, (items, value_type) => {
      const itemids = _.map(items, 'itemid');
      const table = HISTORY_TO_TABLE_MAP[value_type];
      const query = this.buildHistoryQuery(itemids, table, range, intervalSec, consolidateBy, retentionPolicy);
      return this.invokeInfluxDBQuery(query);
    });

    return Promise.all(promises)
      .then(_.flatten)
      .then((results) => {
        return handleInfluxHistoryResponse(results);
      });
  }

  getTrends(items, timeFrom, timeTill, options) {
    options.retentionPolicy = this.retentionPolicy;
    return this.getHistory(items, timeFrom, timeTill, options);
  }

  buildHistoryQuery(itemids, table, range, intervalSec, aggFunction, retentionPolicy) {
    const { timeFrom, timeTill } = range;
    const measurement = retentionPolicy ? `"${retentionPolicy}"."${table}"` : `"${table}"`;
    const where_clause = this.buildWhereClause(itemids);
    let value = 'value';
    let source = measurement;
    let aggregation = consolidateByFunc[aggFunction] || aggFunction;
    if (retentionPolicy) {
      value = consolidateByTrendColumns[aggFunction] || 'value_avg';
      if (aggFunction === 'count') {
        // Each trend point already holds the number of values of its hour
        value = 'num';
        aggregation = 'SUM';
      } else if (aggFunction === 'sum') {
        // InfluxQL can't aggregate an expression directly
        value = 'value_sum';
        source = `(SELECT "num" * "value_avg" AS "value_sum" FROM ${measurement} WHERE ${where_clause})`;
      }
    }
    const query = `SELECT ${aggregation}("${value}")
                   FROM ${source}
                   WHERE ${where_clause}
                     AND "time" >= ${timeFrom}s
                     AND "time" <= ${timeTill}s
                   GROUP BY time(${intervalSec}s), "itemid" fill(none)`;
    return compactQuery(query);
  }

  buildWhereClause(itemids) {
    const itemidsWhere = itemids.map((itemid) => `"itemid" = '${itemid}'`).join(' OR ');
    return `(${itemidsWhere})`;
  }

  async invokeInfluxDBQuery(query) {
    const queryRequest: any = {
      targets: [{ refId: 'A', query, rawQuery: true }],
    };
    const result = this.datasource.query(queryRequest) as Observable<DataQueryResponse>;
    const response = await lastValueFrom(result);
    const error = response.errors?.[0] ?? response.error;
    if (error) {
      throw new Error(`InfluxDB error: ${error.message}`);
    }
    return response.data;
  }
}

///////////////////////////////////////////////////////////////////////////////

// Names each value field after its item, as expected by responseHandler.dataResponseToTimeSeries()
function handleInfluxHistoryResponse(frames: DataFrame[]) {
  return frames.map((frame) =>
    dataFrameToJSON({
      ...frame,
      fields: frame.fields.map((field) => ({ ...field, name: field.labels?.itemid ?? field.name })),
    })
  );
}
