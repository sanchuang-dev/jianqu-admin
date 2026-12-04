import { Card, Col, Row, theme } from 'antd'
import type { EChartsOption } from 'echarts'
import { Chart } from '../shared/components/Chart'
import { PageHeader } from '../components/PageHeader'

const periods = ['一月', '二月', '三月', '四月', '五月', '六月']
const sample = [24, 38, 31, 52, 45, 63]

export function ChartPreviewPage() {
  const { token } = theme.useToken()
  const axes = { grid: { left: 42, right: 20, top: 28, bottom: 36 }, xAxis: { type: 'category' as const, data: periods }, yAxis: { type: 'value' as const }, tooltip: { trigger: 'axis' as const }, animation: false, aria: { enabled: true } }
  const line: EChartsOption = { ...axes, series: [{ name: '样例数量', type: 'line', data: sample, smooth: true }] }
  const bar: EChartsOption = { ...axes, series: [{ name: '样例数量', type: 'bar', data: sample, barMaxWidth: 30, itemStyle: { borderRadius: [4, 4, 0, 0] } }] }
  const pie: EChartsOption = {
    animation: false, aria: { enabled: true }, tooltip: { trigger: 'item' },
    color: [token.colorPrimary, token.colorPrimaryBorder, token.colorTextQuaternary],
    legend: { bottom: 0 },
    series: [{ type: 'pie', radius: ['38%', '66%'], center: ['50%', '45%'], data: [{ name: '分类 A', value: 48 }, { name: '分类 B', value: 32 }, { name: '分类 C', value: 20 }] }],
  }
  return <div className="page">
    <PageHeader title="图表" description="ECharts 折线图、柱状图、环形图（静态验收样例）。" />
    <section className="page-stack" aria-label="图表组件验收">
    <Row gutter={[16, 16]}>
      <Col xs={24} xl={8}><Card title="趋势"><Chart option={line} label="样例趋势折线图" /></Card></Col>
      <Col xs={24} xl={8}><Card title="数量"><Chart option={bar} label="样例数量柱状图" /></Card></Col>
      <Col xs={24} xl={8}><Card title="构成"><Chart option={pie} label="样例构成环形图" /></Card></Col>
    </Row>
    </section>
  </div>
}
