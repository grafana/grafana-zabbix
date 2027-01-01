import React, { PureComponent } from 'react';
import { useAsyncFn } from '../hooks/useAsyncFn';
import { getTemplateSrv } from '@grafana/runtime';
import { parseLegacyVariableQuery, replaceTemplateVars } from '../utils';
import { VariableQuery, VariableQueryData, VariableQueryProps, VariableQueryTypes } from '../types';
import { HostTagFilter, ZabbixTagEvalType } from '../types/query';
import { ZabbixDatasource } from '../datasource';
import { ZabbixInput } from './ZabbixInput';
import { Combobox, ComboboxOption, InlineField, InlineFieldRow, InlineFormLabel, Input, Switch } from '@grafana/ui';
import { HostTagQueryEditor } from './QueryEditor/HostTagQueryEditor';
import { buildHostTagOptions, HostTagAutocompleteOptions, hostTagFiltersEqual } from './QueryEditor/utils';

export class ZabbixVariableQueryEditor extends PureComponent<VariableQueryProps, VariableQueryData> {
  queryTypes: Array<ComboboxOption<VariableQueryTypes>> = [
    { value: VariableQueryTypes.Group, label: 'Group' },
    { value: VariableQueryTypes.Host, label: 'Host' },
    { value: VariableQueryTypes.Application, label: 'Application' },
    { value: VariableQueryTypes.ItemTag, label: 'Item tag' },
    { value: VariableQueryTypes.Item, label: 'Item' },
    { value: VariableQueryTypes.ItemValues, label: 'Item values' },
  ];

  defaults: VariableQueryData = {
    selectedQueryType: { value: VariableQueryTypes.Group, label: 'Group' },
    queryType: VariableQueryTypes.Group,
    group: '/.*/',
    host: '',
    application: '',
    itemTag: '',
    item: '',
    showDisabledItems: false,
    hostTags: [],
    onlyEnabledHosts: false,
  };

  constructor(props: VariableQueryProps) {
    super(props);

    if (this.props.query && typeof this.props.query === 'string') {
      // Backward compatibility
      const query = parseLegacyVariableQuery(this.props.query);
      const selectedQueryType = this.getSelectedQueryType(query.queryType);
      this.state = {
        ...this.defaults,
        ...query,
        legacyQuery: this.props.query,
        selectedQueryType,
        queryType: selectedQueryType.value,
      };
    } else if (this.props.query) {
      const query = this.props.query as VariableQuery;
      const selectedQueryType = this.getSelectedQueryType(query.queryType);
      this.state = {
        ...this.defaults,
        ...query,
        selectedQueryType,
        queryType: selectedQueryType.value,
      };
    } else {
      this.state = this.defaults;
    }
  }

  getSelectedQueryType(queryType?: VariableQueryTypes): ComboboxOption<VariableQueryTypes> {
    return this.queryTypes.find((q) => q.value === queryType) ?? this.defaults.selectedQueryType;
  }

  handleQueryUpdate = (evt: React.ChangeEvent<HTMLInputElement>, prop: string) => {
    const value = evt.currentTarget.value;
    this.setState((prevState: VariableQueryData) => {
      const newQuery = {
        ...prevState,
      };
      newQuery[prop] = value;

      return {
        ...newQuery,
      };
    });
  };

  buildQueryModel(overrides: Partial<VariableQuery> = {}): VariableQuery {
    const {
      queryType,
      group,
      host,
      application,
      itemTag,
      item,
      showDisabledItems,
      hostTags,
      evaltype,
      onlyEnabledHosts,
    } = this.state;
    return {
      queryType,
      group,
      host,
      application,
      itemTag,
      item,
      showDisabledItems,
      hostTags,
      evaltype,
      onlyEnabledHosts,
      ...overrides,
    };
  }

  handleQueryChange = () => {
    const queryModel = this.buildQueryModel();
    this.props.onChange(queryModel, `Zabbix - ${queryModel.queryType}`);
  };

  handleQueryTypeChange = (selectedItem: ComboboxOption<VariableQueryTypes>) => {
    this.setState({
      ...this.state,
      selectedQueryType: selectedItem,
      queryType: selectedItem.value,
    });

    const queryType = selectedItem.value;
    const queryModel = this.buildQueryModel({ queryType });
    this.props.onChange(queryModel, `Zabbix - ${queryType}`);
  };

  handleShowDisabledItemsChange = (evt: React.FormEvent<HTMLInputElement>) => {
    const showDisabledItems = (evt.target as any).checked;
    this.setState((prevState: VariableQueryData) => {
      return {
        ...prevState,
        showDisabledItems: showDisabledItems,
      };
    });

    const queryModel = this.buildQueryModel({ showDisabledItems });
    this.props.onChange(queryModel, `Zabbix - ${queryModel.queryType}`);
  };

  handleOnlyEnabledHostsChange = (evt: React.FormEvent<HTMLInputElement>) => {
    const onlyEnabledHosts = evt.currentTarget.checked;
    this.setState({ ...this.state, onlyEnabledHosts });
    const queryModel = this.buildQueryModel({ onlyEnabledHosts });
    this.props.onChange(queryModel, `Zabbix - ${queryModel.queryType}`);
  };

  handleHostTagsChange = (hostTags: HostTagFilter[]) => {
    // Skip no-op emits.
    if (hostTagFiltersEqual(this.state.hostTags, hostTags)) {
      return;
    }
    this.setState({ ...this.state, hostTags });
    const queryModel = this.buildQueryModel({ hostTags });
    this.props.onChange(queryModel, `Zabbix - ${queryModel.queryType}`);
  };

  handleHostTagEvalTypeChange = (evaltype: ZabbixTagEvalType) => {
    if (this.state.evaltype === evaltype) {
      return;
    }
    this.setState({ ...this.state, evaltype });
    const queryModel = this.buildQueryModel({ evaltype });
    this.props.onChange(queryModel, `Zabbix - ${queryModel.queryType}`);
  };

  render() {
    const {
      selectedQueryType,
      legacyQuery,
      group,
      host,
      application,
      itemTag,
      item,
      showDisabledItems,
      hostTags,
      evaltype,
      onlyEnabledHosts,
    } = this.state;
    const { datasource } = this.props;
    const supportsItemTags = datasource?.zabbix?.isZabbix54OrHigherSync() || false;

    return (
      <>
        <InlineFieldRow>
          <InlineField label="Query Type" labelWidth={18}>
            <Combobox
              width={30}
              value={selectedQueryType}
              options={this.queryTypes}
              onChange={this.handleQueryTypeChange}
            />
          </InlineField>
        </InlineFieldRow>

        <InlineFieldRow>
          <InlineField label="Group" labelWidth={18}>
            <ZabbixInput
              width={30}
              value={group}
              onChange={(evt) => this.handleQueryUpdate(evt, 'group')}
              onBlur={this.handleQueryChange}
            />
          </InlineField>
        </InlineFieldRow>

        {selectedQueryType.value !== VariableQueryTypes.Group && (
          <InlineFieldRow>
            <InlineField label="Host tag" labelWidth={18}>
              <HostTagFilterLoader
                datasource={datasource}
                group={group}
                value={hostTags}
                evalTypeValue={evaltype}
                onHostTagFilterChange={this.handleHostTagsChange}
                onHostTagEvalTypeChange={this.handleHostTagEvalTypeChange}
              />
            </InlineField>
          </InlineFieldRow>
        )}

        {selectedQueryType.value !== VariableQueryTypes.Group && (
          <InlineFieldRow>
            <InlineField label="Host" labelWidth={18}>
              <ZabbixInput
                width={30}
                value={host}
                onChange={(evt) => this.handleQueryUpdate(evt, 'host')}
                onBlur={this.handleQueryChange}
              />
            </InlineField>
          </InlineFieldRow>
        )}

        {selectedQueryType.value !== VariableQueryTypes.Group && (
          <InlineFieldRow>
            <InlineField label="Only enabled hosts" labelWidth={18} style={{ alignItems: 'center' }}>
              <Switch
                id="zabbix-variable-only-enabled-hosts"
                value={onlyEnabledHosts}
                onChange={this.handleOnlyEnabledHostsChange}
              />
            </InlineField>
          </InlineFieldRow>
        )}

        {(selectedQueryType.value === VariableQueryTypes.Application ||
          selectedQueryType.value === VariableQueryTypes.ItemTag ||
          selectedQueryType.value === VariableQueryTypes.Item ||
          selectedQueryType.value === VariableQueryTypes.ItemValues) && (
          <>
            {supportsItemTags && (
              <InlineFieldRow>
                <InlineField label="Item Tag" labelWidth={18}>
                  <ZabbixInput
                    width={30}
                    value={itemTag}
                    onChange={(evt) => this.handleQueryUpdate(evt, 'itemTag')}
                    onBlur={this.handleQueryChange}
                  />
                </InlineField>
              </InlineFieldRow>
            )}

            {!supportsItemTags && (
              <InlineFieldRow>
                <InlineField label="Application" labelWidth={18}>
                  <ZabbixInput
                    width={30}
                    value={application}
                    onChange={(evt) => this.handleQueryUpdate(evt, 'application')}
                    onBlur={this.handleQueryChange}
                  />
                </InlineField>
              </InlineFieldRow>
            )}

            {(selectedQueryType.value === VariableQueryTypes.Item ||
              selectedQueryType.value === VariableQueryTypes.ItemValues) && (
              <InlineFieldRow>
                <InlineField label="Item" labelWidth={18}>
                  <ZabbixInput
                    width={30}
                    value={item}
                    onChange={(evt) => this.handleQueryUpdate(evt, 'item')}
                    onBlur={this.handleQueryChange}
                  />
                </InlineField>
              </InlineFieldRow>
            )}
          </>
        )}

        {legacyQuery && (
          <>
            <InlineFormLabel width={10} tooltip="Original query string, read-only">
              Legacy Query
            </InlineFormLabel>
            <Input value={legacyQuery} readOnly={true} />
          </>
        )}
        {selectedQueryType.value === VariableQueryTypes.Item && (
          <>
            <InlineFieldRow>
              <InlineField label="Show disabled items" labelWidth={18} style={{ alignItems: 'center' }}>
                <Switch value={showDisabledItems} onChange={this.handleShowDisabledItemsChange} />
              </InlineField>
            </InlineFieldRow>
          </>
        )}
      </>
    );
  }
}

interface HostTagFilterLoaderProps {
  datasource: ZabbixDatasource;
  group: string;
  value?: HostTagFilter[];
  evalTypeValue?: ZabbixTagEvalType;
  onHostTagFilterChange: (hostTags: HostTagFilter[]) => void;
  onHostTagEvalTypeChange: (evalType: ZabbixTagEvalType) => void;
}

const EMPTY_OPTIONS: HostTagAutocompleteOptions = { tagOptions: [], valueOptions: {} };

const HostTagFilterLoader: React.FC<HostTagFilterLoaderProps> = ({
  datasource,
  group,
  value,
  evalTypeValue,
  onHostTagFilterChange,
  onHostTagEvalTypeChange,
}) => {
  const [{ loading, value: result }, fetchTags] = useAsyncFn(async () => {
    // zabbix.version is still unset when the editor first opens, and the operator labels depend on
    // it (Zabbix 7.0 renamed some), so resolve it here rather than reading the sync property.
    const version = await datasource.zabbix.getVersion();
    if (!group) {
      return { ...EMPTY_OPTIONS, version };
    }
    const interpolatedGroup = replaceTemplateVars(getTemplateSrv(), group, {});
    const hostsWithTags = await datasource.zabbix.getAllHosts(interpolatedGroup, true);
    return { ...buildHostTagOptions(hostsWithTags ?? []), version };
  }, [datasource, group]);

  React.useEffect(() => {
    fetchTags();
  }, [fetchTags]);

  return (
    <HostTagQueryEditor
      hostTagOptions={result?.tagOptions ?? []}
      hostTagOptionsLoading={loading}
      version={result?.version ?? datasource.zabbix?.version ?? ''}
      value={value}
      evalTypeValue={evalTypeValue}
      hostTagValueOptions={result?.valueOptions}
      onHostTagFilterChange={onHostTagFilterChange}
      onHostTagEvalTypeChange={onHostTagEvalTypeChange}
    />
  );
};
