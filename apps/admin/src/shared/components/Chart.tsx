import { useEffect, useRef, useState } from 'react'
import { Alert, Empty, Spin, theme } from 'antd'
import type { EChartsOption, EChartsType } from 'echarts'

/** Renderer only. Pages own data, loading, errors and aggregation. */
export function Chart({ option, label, height = 280, empty = false }: {
  option: EChartsOption
  label: string
  height?: number
  empty?: boolean
}) {
  const element = useRef<HTMLDivElement>(null)
  const instance = useRef<EChartsType | null>(null)
  const { token } = theme.useToken()
  const next = {
    color: [token.colorPrimary, token.colorInfo, token.colorSuccess, token.colorWarning, token.colorTextSecondary],
    textStyle: { color: token.colorText },
    ...option,
  }
  const latest = useRef<EChartsOption>(next)
  latest.current = next
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    if (empty) return
    const host = element.current
    if (!host) return
    let disposed = false
    let chart: EChartsType | undefined
    let observer: ResizeObserver | undefined
    setState('loading')
    void import('../charts/engine').then(({ createChart }) => {
      if (disposed) return
      function render() {
        if (disposed || !host || host.clientWidth === 0 || host.clientHeight === 0) return
        try {
          if (!chart) {
            chart = createChart(host)
            instance.current = chart
            chart.setOption(latest.current, { notMerge: true })
          } else chart.resize()
          setState('ready')
        } catch {
          chart?.dispose()
          chart = undefined
          instance.current = null
          setState('error')
        }
      }
      observer = new ResizeObserver(render)
      observer.observe(host)
      render()
    }).catch(() => { if (!disposed) setState('error') })
    return () => {
      disposed = true
      observer?.disconnect()
      chart?.dispose()
      instance.current = null
    }
  }, [empty])

  useEffect(() => {
    if (!instance.current || empty) return
    try { instance.current.setOption(latest.current, { notMerge: true }) }
    catch { setState('error') }
  }, [option, token, empty])

  if (empty) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无图表数据" />
  return <div style={{ position: 'relative', minWidth: 0 }}>
    <div ref={element} role="img" aria-label={label} style={{ height, width: '100%', visibility: state === 'ready' ? 'visible' : 'hidden' }} />
    {state !== 'ready' && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
      {state === 'loading' ? <Spin /> : <Alert type="error" showIcon title="图表加载失败" />}
    </div>}
  </div>
}
