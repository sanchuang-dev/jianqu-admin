import type { ReactNode } from 'react'
import { Grid } from 'antd'
import { useSearchParams } from 'react-router'
import { DataPanel, type PanelAction, type PanelColumn } from '../../shared/components/DataPanel'

interface ListProps<Row extends object> {
  id: string
  label: string
  rows: Row[]
  rowKey: (row: Row) => string
  searchText: (row: Row) => string
  columns: PanelColumn<Row, never>[]
  summary: (row: Row) => ReactNode
  actions?: (row: Row) => PanelAction<Row>[]
  refresh: () => void
  extra?: ReactNode
}

// The overview is a single snapshot. Filtering only applies to its returned rows.
export function ComputeList<Row extends object>(props: ListProps<Row>) {
  const [params, setParams] = useSearchParams()
  const keyword = params.get('q') ?? ''
  const match = keyword.toLowerCase()
  const rows = props.rows.filter(row => props.searchText(row).toLowerCase().includes(match))
  const compact = Grid.useBreakpoint().xs
  return <DataPanel<Row, { keyword: string }, never>
    id={props.id + (compact ? '-compact' : '')} label={props.label} rowKey={props.rowKey}
    pagination={false} data={{ rows, total: rows.length, loading: false }}
    columns={compact ? [{ key: 'summary', title: props.label, hideable: false, width: 180, render: (_, row) => props.summary(row) }] : props.columns}
    renderCard={props.summary} rowActions={props.actions} onRefresh={props.refresh} toolbarExtra={props.extra}
    initialFilters={{ keyword: '' }} filters={[{ key: 'keyword', label: '当前列表', kind: 'text', placeholder: '筛选已加载的数据' }]}
    query={{ filters: { keyword }, page: 1, pageSize: Math.max(1, rows.length) }}
    onQueryChange={({ filters }) => {
      const next = new URLSearchParams(params)
      const value = filters.keyword?.trim()
      if (value) next.set('q', value)
      else next.delete('q')
      setParams(next, { replace: true })
    }}
  />
}
