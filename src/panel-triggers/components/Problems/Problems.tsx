import React, { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import moment from 'moment/moment';
import { cx } from '@emotion/css';
import { AckProblemData } from '../AckModal';
import { ProblemsPanelOptions, RTResized } from '../../types';
import { ProblemDTO, ZBXAlert, ZBXEvent, ZBXGroup, ZBXTag } from '../../../datasource/types';
import { APIExecuteScriptResponse, ZBXScript } from '../../../datasource/zabbix/connectors/zabbix_api/types';
import { TimeRange } from '@grafana/data';
import { DataSourceRef, TimeZone } from '@grafana/schema';
import { HostCell } from './Cells/HostCell';
import { SeverityCell } from './Cells/SeverityCell';
import { StatusIconCellV8 } from './Cells/StatusIconCell';
import { StatusCellV8 } from './Cells/StatusCell';
import { AckCell } from './Cells/AckCell';
import { TagCell } from './Cells/TagCell';
import { LastChangeCell } from './Cells/LastChangeCell';
import { DataLinksCell } from './Cells/DataLinksCell';
import { getProblemsDataLinks } from '../../dataLinks';
import {
  ColumnFiltersState,
  ColumnResizeMode,
  SortingState,
  Table,
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { reportInteraction } from '@grafana/runtime';
import { Checkbox } from '@grafana/ui';
import { BulkAcknowledge, isSelectable, ProblemSelection, useProblemSelection } from './BulkAcknowledge';
import { ProblemDetails } from './ProblemDetails';
import { getDataSourceName, useDataSourceNames } from '../../datasourceNames';
import { capitalizeFirstLetter, parseCustomTagColumns } from './utils';

export interface ProblemListProps {
  problems: ProblemDTO[];
  panelOptions: ProblemsPanelOptions;
  loading?: boolean;
  timeRange?: TimeRange;
  timeZone?: TimeZone;
  range?: TimeRange;
  pageSize?: number;
  fontSize?: number;
  panelId?: number;
  getProblemEvents: (problem: ProblemDTO) => Promise<ZBXEvent[]>;
  getProblemAlerts: (problem: ProblemDTO) => Promise<ZBXAlert[]>;
  getScripts: (problem: ProblemDTO) => Promise<ZBXScript[]>;
  onExecuteScript: (problem: ProblemDTO, scriptid: string, scope: string) => Promise<APIExecuteScriptResponse>;
  onProblemAck?: (problem: ProblemDTO, data: AckProblemData) => void;
  /** Update several problems from the same data source */
  onProblemsAck?: (problems: ProblemDTO[], data: AckProblemData) => Promise<unknown>;
  onTagClick?: (tag: ZBXTag, datasource: DataSourceRef, ctrlKey?: boolean, shiftKey?: boolean) => void;
  onPageSizeChange?: (pageSize: number, pageIndex: number) => void;
  onColumnResize?: (newResized: RTResized) => void;
}

const columnHelper = createColumnHelper<ProblemDTO>();

// Read from the table meta: closing over the selection would rebuild the columns
// on every click, which remounts the checkboxes and loses the keyboard focus.
const getSelection = (table: Table<ProblemDTO>) => (table.options.meta as { selection: ProblemSelection }).selection;

const selectColumn = columnHelper.display({
  id: 'select',
  size: 40,
  enableResizing: false,
  header: ({ table }) => {
    const { isSelected, toggle } = getSelection(table);
    const pageProblems = table
      .getRowModel()
      .rows.map((row) => row.original)
      .filter(isSelectable);
    const allSelected = pageProblems.length > 0 && pageProblems.every(isSelected);
    return (
      <Checkbox
        aria-label="Select all problems on this page"
        value={allSelected}
        indeterminate={!allSelected && pageProblems.some(isSelected)}
        onChange={(e) => toggle(pageProblems, e.currentTarget.checked)}
      />
    );
  },
  cell: ({ row, table }) => {
    const { isSelected, toggle } = getSelection(table);
    return (
      <Checkbox
        aria-label={`Select problem ${row.original.name}`}
        disabled={!isSelectable(row.original)}
        value={isSelected(row.original)}
        onChange={(e) => toggle([row.original], e.currentTarget.checked)}
      />
    );
  },
});

const buildCustomTagColumns = (customTagColumns?: string) => {
  const tagNames = parseCustomTagColumns(customTagColumns);

  return tagNames.map((tagName) =>
    columnHelper.accessor(
      (row) => {
        const tags = row.tags ?? [];
        const values = tags
          .filter((t) => t.tag === tagName)
          .map((t) => t.value)
          .filter(Boolean);

        return values.length ? values.join(', ') : '';
      },
      {
        id: `problem-tag_${tagName}`,
        header: capitalizeFirstLetter(tagName),
        size: 150,
        sortingFn: 'alphanumeric',
        meta: {
          className: `problem-tag_${tagName}`,
        },
        cell: ({ getValue }) => <span>{getValue() as string}</span>,
      }
    )
  );
};

// Join group names the same way the cell renders them, so sorting compares
// the visible text instead of falling back to comparing arrays.
const joinGroupNames = (groups?: ZBXGroup[]): string => (groups ?? []).map((g) => g.name).join(', ');

// Derive the table's sorting state from the "Sort by" panel option, so the panel
// keeps the configured ordering instead of forcing its own.
const getSortingFromOption = (sortProblems?: ProblemsPanelOptions['sortProblems']): SortingState => {
  switch (sortProblems) {
    case 'priority':
      return [{ id: 'priority', desc: true }];
    case 'lastchange':
      return [{ id: 'lastchange', desc: true }];
    default:
      return [];
  }
};

export const ProblemList = (props: ProblemListProps) => {
  const {
    pageSize,
    fontSize,
    problems,
    panelOptions,
    onProblemAck,
    onProblemsAck,
    onPageSizeChange,
    onColumnResize,
    onTagClick,
    loading,
    timeRange,
    timeZone,
    panelId,
    getProblemEvents,
    getProblemAlerts,
    getScripts,
    onExecuteScript,
  } = props;

  const rootRef = useRef(null);
  const selection = useProblemSelection(problems);
  const bulkAcknowledge = !!panelOptions.bulkAcknowledge && problems.some(isSelectable);
  const datasourceNames = useDataSourceNames(problems.map((problem) => problem.datasource));

  // Define columns inside component to access props via closure
  const columns = useMemo(() => {
    const highlightNewerThan = panelOptions.highlightNewEvents && panelOptions.highlightNewerThan;

    const customTagColumns = buildCustomTagColumns(panelOptions.customTagColumns);

    return [
      selectColumn,
      columnHelper.accessor('host', {
        header: 'Host',
        size: 120,
        enableSorting: true,
        sortingFn: 'alphanumeric',
        cell: ({ cell }) => <HostCell name={cell.getValue()} maintenance={cell.row.original.hostInMaintenance} />,
      }),
      columnHelper.accessor('hostTechName', {
        header: 'Host (Technical Name)',
        size: 170,
        enableSorting: true,
        sortingFn: 'alphanumeric',
        cell: ({ cell }) => <HostCell name={cell.getValue()} maintenance={cell.row.original.hostInMaintenance} />,
      }),
      columnHelper.accessor('hostIp', {
        header: 'Host IP',
        size: 120,
        enableSorting: true,
        sortingFn: 'alphanumeric',
      }),
      columnHelper.accessor('groups', {
        header: 'Host Groups',
        size: 150,
        sortingFn: (rowA, rowB) =>
          joinGroupNames(rowA.original.groups).localeCompare(joinGroupNames(rowB.original.groups)),
        cell: ({ cell }) => <span>{joinGroupNames(cell.getValue())}</span>,
      }),
      columnHelper.accessor('proxy', {
        header: 'Proxy',
        size: 120,
        enableSorting: true,
        sortingFn: 'alphanumeric',
      }),
      columnHelper.accessor('priority', {
        header: 'Severity',
        size: 80,
        sortDescFirst: true,
        sortingFn: (rowA, rowB) => {
          const a = parseInt(rowA.original.severity ?? '0', 10);
          const b = parseInt(rowB.original.severity ?? '0', 10);
          return a - b;
        },
        meta: {
          className: 'problem-severity',
        },
        cell: ({ cell }) => (
          <SeverityCell
            cell={cell}
            problemSeverityDesc={panelOptions.triggerSeverity}
            markAckEvents={panelOptions.markAckEvents}
            ackEventColor={panelOptions.ackEventColor}
            okColor={panelOptions.okEventColor}
          />
        ),
      }),
      columnHelper.display({
        id: 'statusIcon',
        header: 'Status Icon',
        size: 50,
        meta: {
          className: 'problem-status-icon',
        },
        cell: ({ cell }) => (
          <StatusIconCellV8
            cellValue={cell.row.original.value}
            row={cell.row}
            highlightNewerThan={highlightNewerThan}
          />
        ),
      }),
      columnHelper.accessor('value', {
        header: 'Status',
        size: 70,
        enableSorting: false,
        cell: ({ cell }) => <StatusCellV8 cell={cell} highlightNewerThan={highlightNewerThan} />,
      }),
      columnHelper.accessor('name', {
        header: 'Problem',
        size: 250,
        minSize: 200,
        enableSorting: true,
        sortingFn: 'alphanumeric',
        cell: ({ cell }) => <span className="problem-description">{cell.getValue()}</span>,
      }),
      columnHelper.accessor('opdata', {
        header: 'Operational data',
        size: 150,
        sortingFn: 'alphanumeric',
      }),
      columnHelper.accessor('acknowledged', {
        header: 'Ack',
        size: 70,
        enableSorting: false,
        cell: ({ cell }) => <AckCell acknowledges={cell.row.original.acknowledges} />,
      }),
      ...customTagColumns,
      columnHelper.accessor('tags', {
        header: 'Tags',
        size: 150,
        enableSorting: false,
        meta: {
          className: 'problem-tags',
        },
        cell: ({ cell }) => (
          <TagCell
            tags={cell.getValue()}
            dataSource={cell.row.original.datasource as DataSourceRef}
            handleTagClick={onTagClick}
          />
        ),
      }),
      columnHelper.accessor('datasource', {
        header: 'Datasource',
        size: 120,
        enableSorting: true,
        // Sort by the visible name instead of comparing refs or raw uids
        sortingFn: (rowA, rowB) =>
          getDataSourceName(rowA.original.datasource, datasourceNames).localeCompare(
            getDataSourceName(rowB.original.datasource, datasourceNames)
          ),
        cell: ({ cell }) => <span>{getDataSourceName(cell.getValue(), datasourceNames)}</span>,
      }),
      columnHelper.accessor('timestamp', {
        id: 'age',
        header: 'Age',
        size: 100,
        enableSorting: true,
        // Age counts backwards from timestamp: a newer timestamp is a smaller age.
        sortingFn: (rowA, rowB) => Number(rowB.original.timestamp) - Number(rowA.original.timestamp),
        meta: {
          className: 'problem-age',
        },
        cell: ({ cell }) => <span>{moment.unix(cell.row.original.timestamp).fromNow(true)}</span>,
      }),
      columnHelper.accessor('timestamp', {
        id: 'lastchange',
        header: 'Time',
        size: 150,
        enableSorting: true,
        sortingFn: (rowA, rowB) => Number(rowA.original.timestamp) - Number(rowB.original.timestamp),
        meta: {
          className: 'last-change',
        },
        cell: ({ cell }) => (
          <LastChangeCell
            original={cell.row.original}
            customFormat={panelOptions.customLastChangeFormat && panelOptions.lastChangeFormat}
            timeZone={timeZone}
          />
        ),
      }),
      columnHelper.display({
        header: null,
        id: 'expander',
        size: 60,
        meta: {
          className: 'custom-expander',
        },
        cell: ({ row }) => (
          <button
            onClick={row.getToggleExpandedHandler()}
            style={{ cursor: 'pointer' }}
            className={row.getIsExpanded() ? 'expanded' : ''}
          >
            <i className="fa fa-info-circle" />
          </button>
        ),
      }),
      columnHelper.display({
        id: 'dataLinks',
        header: null,
        size: 60,
        minSize: 60,
        maxSize: 300,
        cell: ({ row }) => {
          const links = getProblemsDataLinks(panelOptions.dataLinks, row.original);
          return <DataLinksCell links={links} />;
        },
      }),
    ];
  }, [panelOptions, datasourceNames, timeZone]);

  // Convert resizedColumns from old format to column sizing state
  const getColumnSizingFromResized = (resized?: RTResized): Record<string, number> => {
    if (!resized || resized.length === 0) {
      return {};
    }
    const sizing: Record<string, number> = {};
    resized.forEach((col) => {
      sizing[col.id] = col.value;
    });
    return sizing;
  };

  const [columnSizing, setColumnSizing] = useState<Record<string, number>>(
    getColumnSizingFromResized(panelOptions.resizedColumns)
  );
  const [columnResizeMode] = useState<ColumnResizeMode>('onChange');

  const [sorting, setSorting] = useState<SortingState>(() => getSortingFromOption(panelOptions.sortProblems));
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [globalFilter, setGlobalFilter] = useState('');

  // Follow the "Sort by" panel option when it is changed in the editor
  useEffect(() => {
    setSorting(getSortingFromOption(panelOptions.sortProblems));
  }, [panelOptions.sortProblems]);

  // Clear global filter when the option is disabled
  useEffect(() => {
    if (!panelOptions.showSearchFilter) {
      setGlobalFilter('');
    }
  }, [panelOptions.showSearchFilter]);

  // Default pageSize to 10 if not provided
  const effectivePageSize = pageSize || 10;

  // Pagination state
  const [pagination, setPagination] = useState({
    pageIndex: 0,
    pageSize: effectivePageSize,
  });

  // Update pagination when pageSize prop changes
  useEffect(() => {
    setPagination((prev) => ({
      ...prev,
      pageSize: effectivePageSize,
    }));
  }, [effectivePageSize]);

  // Column visibility state derived from panelOptions
  const columnVisibility = useMemo(
    () => ({
      select: bulkAcknowledge,
      host: panelOptions.hostField,
      hostTechName: panelOptions.hostTechNameField,
      hostIp: panelOptions.hostIpField,
      groups: panelOptions.hostGroups,
      proxy: panelOptions.hostProxy,
      priority: panelOptions.severityField,
      statusIcon: panelOptions.statusIcon,
      value: panelOptions.statusField,
      opdata: panelOptions.opdataField,
      acknowledged: panelOptions.ackField,
      tags: panelOptions.showTags,
      datasource: panelOptions.showDatasourceName,
      age: panelOptions.ageField,
      dataLinks: Array.isArray(panelOptions.dataLinks) && panelOptions.dataLinks.length > 0,
    }),
    [panelOptions, bulkAcknowledge]
  );

  // https://github.com/TanStack/table/issues/6137
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table's useReactTable returns functions that cannot be memoized
  const table = useReactTable({
    data: problems,
    columns,
    enableColumnResizing: true,
    columnResizeMode,
    state: {
      columnSizing,
      pagination,
      columnVisibility,
      sorting,
      columnFilters,
      globalFilter,
    },
    onPaginationChange: setPagination,
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    meta: {
      panelOptions,
      selection,
    },
    onColumnSizingChange: (updater) => {
      const newSizing = typeof updater === 'function' ? updater(columnSizing) : updater;
      setColumnSizing(newSizing);

      // Convert to old format for compatibility
      const resized: RTResized = Object.entries(newSizing).map(([id, value]) => ({
        id,
        value: value as number,
      }));

      onColumnResize?.(resized);
    },
    getRowCanExpand: () => true,
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  // Leave out the problems hidden by the search, so nobody acknowledges what they can't see
  const searchedProblems = new Set(table.getFilteredRowModel().rows.map((row) => row.original));
  const selectedProblems = selection.selected.filter((problem) => searchedProblems.has(problem));

  const handleTagClick = (tag: ZBXTag, datasource: DataSourceRef, ctrlKey?: boolean, shiftKey?: boolean) => {
    onTagClick?.(tag, datasource, ctrlKey, shiftKey);
  };

  // Helper functions for pagination interactions
  const reportPageChange = (action: 'next' | 'prev') => {
    reportInteraction('grafana_zabbix_panel_page_change', { action });
  };

  const reportPageSizeChange = (pageSize: number) => {
    reportInteraction('grafana_zabbix_panel_page_size_change', { pageSize });
  };

  const handlePageInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputValue = e.target.value;
    if (!inputValue) {
      return;
    }
    const pageNumber = Number(inputValue);
    const maxPage = table.getPageCount();

    // Clamp the value between 1 and maxPage
    const clampedPage = Math.max(1, Math.min(pageNumber, maxPage));
    const newPageIndex = clampedPage - 1;

    if (newPageIndex !== table.getState().pagination.pageIndex) {
      reportPageChange(newPageIndex > table.getState().pagination.pageIndex ? 'next' : 'prev');
      table.setPageIndex(newPageIndex);
    }
  };

  const handlePageInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    // On blur, ensure the input shows a valid value
    const inputValue = e.target.value;
    if (!inputValue) {
      e.target.value = String(table.getState().pagination.pageIndex + 1);
      return;
    }
    const pageNumber = Number(inputValue);
    const maxPage = table.getPageCount();
    const clampedPage = Math.max(1, Math.min(pageNumber, maxPage));
    e.target.value = String(clampedPage);
  };

  const handlePreviousPage = () => {
    reportPageChange('prev');
    table.previousPage();
  };

  const handleNextPage = () => {
    reportPageChange('next');
    table.nextPage();
  };

  const handlePageSizeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newPageSize = Number(e.target.value);
    reportPageSizeChange(newPageSize);
    table.setPageSize(newPageSize);
    onPageSizeChange?.(newPageSize, table.getState().pagination.pageIndex);
  };

  // Calculate page size options
  const pageSizeOptions = React.useMemo(() => {
    let options = [5, 10, 20, 25, 50, 100];
    if (pageSize) {
      options.push(pageSize);
      options = Array.from(new Set(options)).sort((a, b) => a - b);
    }
    return options;
  }, [pageSize]);

  return (
    <div className={cx('panel-problems', { [`font-size--${fontSize}`]: !!fontSize })} ref={rootRef}>
      <div className={`react-table-v8-wrapper ${loading ? 'is-loading' : ''}`}>
        {loading && (
          <div className="-loading -active">
            <div className="-loading-inner">Loading...</div>
          </div>
        )}
        {panelOptions.showSearchFilter && (
          <div className="problems-toolbar">
            <input
              className="problems-search-input"
              type="text"
              placeholder="Search problems..."
              value={globalFilter}
              onChange={(e) => {
                setGlobalFilter(e.target.value);
                table.setPageIndex(0);
              }}
            />
          </div>
        )}
        <table className="react-table-v8">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th
                    key={header.id}
                    style={{ width: `${header.getSize()}px` }}
                    className={header.column.getCanSort() ? 'sortable-header' : ''}
                  >
                    <span
                      className="header-content"
                      onClick={header.column.getCanSort() ? header.column.getToggleSortingHandler() : undefined}
                    >
                      {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                      {header.column.getCanSort() && (
                        <span className="sort-indicator">
                          {{ asc: ' ▲', desc: ' ▼' }[header.column.getIsSorted() as string] ?? ' ⇅'}
                        </span>
                      )}
                    </span>
                    {header.column.getCanResize() && (
                      <div
                        onMouseDown={header.getResizeHandler()}
                        onTouchStart={header.getResizeHandler()}
                        className={`resizer ${header.column.getIsResizing() ? 'isResizing' : ''}`}
                      />
                    )}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={table.getAllColumns().length} className="no-data-cell">
                  <div className="rt-noData">No problems found</div>
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row, rowIndex) => (
                <Fragment key={row.id}>
                  <tr className={rowIndex % 2 === 1 ? 'even-row' : 'odd-row'}>
                    {row.getVisibleCells().map((cell) => {
                      const className = (cell.column.columnDef.meta as any)?.className;
                      return (
                        <td key={cell.id} className={className} style={{ width: `${cell.column.getSize()}px` }}>
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                  {row.getIsExpanded() && (
                    <tr className={rowIndex % 2 === 1 ? 'even-row-expanded' : 'odd-row-expanded'}>
                      <td colSpan={row.getVisibleCells().length}>
                        <ProblemDetails
                          original={row.original}
                          datasourceName={getDataSourceName(row.original.datasource, datasourceNames)}
                          rootWidth={rootRef?.current?.clientWidth || 0}
                          timeRange={timeRange}
                          timeZone={timeZone}
                          showTimeline={panelOptions.problemTimeline}
                          allowDangerousHTML={panelOptions.allowDangerousHTML}
                          panelId={panelId}
                          panelProblems={problems}
                          getProblemEvents={getProblemEvents}
                          getProblemAlerts={getProblemAlerts}
                          getScripts={getScripts}
                          onProblemAck={onProblemAck}
                          onExecuteScript={onExecuteScript}
                          onTagClick={handleTagClick}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
      <div className="pagination-v8">
        <div className="pagination-v8-controls">
          {bulkAcknowledge && (
            <BulkAcknowledge
              selected={selectedProblems}
              onAcknowledge={onProblemsAck}
              onAcknowledged={(acknowledged) => selection.toggle(acknowledged, false)}
            />
          )}
          <button
            className="pagination-v8-btn -btn"
            onClick={handlePreviousPage}
            disabled={!table.getCanPreviousPage()}
          >
            Previous
          </button>
          <span className="pagination-v8-info">
            Page{' '}
            <input
              type="number"
              className="pagination-v8-page-input"
              value={table.getState().pagination.pageIndex + 1}
              onChange={handlePageInputChange}
              onBlur={handlePageInputBlur}
              min={1}
              max={table.getPageCount()}
            />{' '}
            of <strong>{table.getPageCount()}</strong>
          </span>
          <select
            name="pagination-v8-select"
            className="pagination-v8-select"
            value={table.getState().pagination.pageSize}
            onChange={handlePageSizeChange}
          >
            {pageSizeOptions.map((size) => (
              <option key={size} value={size}>
                {size} rows
              </option>
            ))}
          </select>
          <button className="pagination-v8-btn -btn" onClick={handleNextPage} disabled={!table.getCanNextPage()}>
            Next
          </button>
        </div>
      </div>
    </div>
  );
};
