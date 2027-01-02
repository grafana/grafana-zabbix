import React, { useEffect } from 'react';
import { ZabbixDatasource } from '../../datasource';
import { useItemPickerOptions } from '../../hooks/useItemPickerOptions';
import { ZBXItem } from '../../types';
import { ZabbixMetricsQuery } from '../../types/query';
import { ItemPickers } from './ItemPickers';

export interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  onChange: (query: ZabbixMetricsQuery) => void;
  onItemCountChange?: (count: number) => void;
}

const countMatchingItems = (items: ZBXItem[], itemFilter: string): number => {
  if (!itemFilter) {
    return items.length;
  }
  if (itemFilter.startsWith('/') && itemFilter.endsWith('/')) {
    const filterRegex = new RegExp(itemFilter.slice(1, -1));
    return items.filter((item) => filterRegex.test(item.name)).length;
  }
  return items.filter((item) => item.name.includes(itemFilter)).length;
};

export const MetricsQueryEditor = ({ query, datasource, onChange, onItemCountChange }: Props) => {
  const suggestions = useItemPickerOptions(datasource, query, { itemType: 'num' });
  const items = suggestions.items.value;
  const { itemFilter } = suggestions;

  useEffect(() => {
    if (!items) {
      return;
    }
    let count: number;
    try {
      count = countMatchingItems(items, itemFilter);
    } catch {
      // The user is still typing the regex: keep the last count instead of crashing the editor.
      return;
    }
    onItemCountChange?.(count);
  }, [items, itemFilter, onItemCountChange]);

  return <ItemPickers query={query} datasource={datasource} suggestions={suggestions} onChange={onChange} />;
};
