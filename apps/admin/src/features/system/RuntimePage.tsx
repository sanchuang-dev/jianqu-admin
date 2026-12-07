import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, Card, Col, Descriptions, Progress, Row, Spin, Statistic, Tag, Typography, theme } from 'antd'
import { useNavigate } from 'react-router'
import type { RuntimeSnapshot, Session } from '@starter/contracts'
import type { EChartsOption } from 'echarts'
import { api, ApiError } from '../../shared/api'
import { RequestAlert, RequestPageError } from '../../shared/feedback'
import { PageHeader } from '../../components/PageHeader'
import { Chart } from '../../shared/components/Chart'
import { appendReading, bytesLabel, usedPercent, durationLabel } from './runtime-display'
import './runtime.css'

export function RuntimePage({ session }: { session: Session }) {
  const navigate = useNavigate()
  const { token } = theme.useToken()
  const [history, setHistory] = useState<RuntimeSnapshot[]>([])
  const query = useQuery({
    queryKey: ['account', session.user.id, 'system-runtime'],
    queryFn: ({ signal }) => api.runtime(signal),
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    gcTime: 0,
  })
  const snapshot = query.data
  const memoryPercent = snapshot ? usedPercent(snapshot.system.memoryTotalBytes, snapshot.system.memoryAvailableBytes) : null
  useEffect(() => {
    if (snapshot) setHistory(current => appendReading(current, snapshot))
  }, [snapshot])
  const denied = query.error instanceof ApiError && [401, 403].includes(query.error.status)
  if (denied || (!snapshot && query.isError)) return <RequestPageError error={query.error} onRetry={() => void query.refetch()} onBack={() => navigate('/')} />
  const option: EChartsOption = {
    animation: false, aria: { enabled: true },
    grid: { left: 48, right: 22, top: 40, bottom: 34 },
    tooltip: { trigger: 'axis' }, legend: { top: 0 },
    color: [token.colorPrimary, token.colorSuccess],
    xAxis: { type: 'time', axisLabel: { formatter: '{HH}:{mm}:{ss}' } },
    yAxis: { type: 'value', min: 0, max: 100, axisLabel: { formatter: '{value}%' } },
    series: [
      { name: '系统 CPU', type: 'line', showSymbol: false, connectNulls: false, data: history.map(r => [r.sampledAt, r.system.cpuPercent]) },
      { name: '系统内存', type: 'line', showSymbol: false, connectNulls: false, data: history.map(r => [r.sampledAt, usedPercent(r.system.memoryTotalBytes, r.system.memoryAvailableBytes)]) },
    ],
  }
  return <div className="page">
    <PageHeader title="运行环境" description={snapshot ? '每 5 秒刷新 · 最近采样 ' + new Date(snapshot.sampledAt).toLocaleTimeString() + '（本地时间）' : '查看服务与资源运行状态'}
      status={snapshot ? <Tag color={query.isError ? 'warning' : snapshot.database.ready ? 'success' : 'error'}>{query.isError ? '采样中断' : snapshot.database.ready ? '数据库正常' : '数据库异常'}</Tag> : undefined}
      extra={<Button loading={query.isFetching} onClick={() => void query.refetch()}>刷新</Button>} />
    {!snapshot ? <div className="page-loading"><Spin /></div> : <div className="page-stack">
      {query.isError && <RequestAlert error={query.error} onRetry={() => void query.refetch()} />}
      <Typography.Text type="secondary">系统指标为 OS 可见值（内存按总量减空闲量），可能包含容器所在宿主机资源；进程 CPU 以单核 100% 计。未取得的指标显示 —。</Typography.Text>
      <Row gutter={[12, 12]} className="runtime-card-row" align="stretch">
        <Col xs={24} sm={12} xl={6}>
          <RuntimeMetricCard title="系统 CPU" value={snapshot.system.cpuPercent ?? '—'} percent={snapshot.system.cpuPercent} detail={snapshot.system.logicalCpus + ' 个逻辑处理器'} />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <RuntimeMetricCard title="系统内存使用率" value={memoryPercent ?? '—'} percent={memoryPercent} detail={bytesLabel(Math.max(0, snapshot.system.memoryTotalBytes - snapshot.system.memoryAvailableBytes)) + ' / ' + bytesLabel(snapshot.system.memoryTotalBytes)} />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <RuntimeMetricCard title="API 进程内存 RSS" value={bytesLabel(snapshot.process.rssBytes)} detail={'Heap ' + bytesLabel(snapshot.process.heapUsedBytes) + ' / ' + bytesLabel(snapshot.process.heapTotalBytes)} />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <RuntimeMetricCard title="服务运行时间" value={durationLabel(snapshot.process.uptimeSeconds)} detail={'进程 CPU ' + (snapshot.process.cpuPercent == null ? '—' : snapshot.process.cpuPercent + '%')} />
        </Col>
      </Row>
      <Card title="资源趋势" extra={<Typography.Text type="secondary">本次打开页面 · 最多 60 个采样</Typography.Text>}><Chart option={option} label="系统 CPU 和内存使用趋势" height={260} /></Card>
      <Row gutter={[12, 12]} className="runtime-card-row" align="stretch">
        <Col xs={24} xl={12}><Card title="运行环境"><Descriptions column={1} size="small" items={[
          { key: 'env', label: '业务环境', children: snapshot.deploymentEnvironment === 'TEST' ? 'TEST · Proto / 隔离联调' : snapshot.deploymentEnvironment === 'PROD' ? 'PROD · 正式环境' : snapshot.environment === 'development' ? '本地开发' : '未绑定' },
          { key: 'runtimeEnv', label: 'Node 运行模式', children: snapshot.environment },
          { key: 'rentalSim', label: 'TEST 租赁模拟结算', children: snapshot.rentalTestSimulation === 'enabled'
            ? <Tag color="warning">已启用 · 仅模拟，不产生真实扣款</Tag>
            : snapshot.rentalTestSimulation === 'disabled' ? <Tag>未启用 · 测试下单不可用</Tag> : '不适用（非 TEST）' },
          { key: 'os', label: '操作系统', children: snapshot.runtime.platform + ' / ' + snapshot.runtime.architecture + ' / ' + snapshot.runtime.osRelease },
          { key: 'node', label: 'Node.js', children: snapshot.runtime.nodeVersion },
          { key: 'version', label: '后台版本', children: snapshot.runtime.appVersion },
          { key: 'build', label: '运行构建', children: snapshot.runtime.buildId ? <Typography.Text copyable style={{ overflowWrap: 'anywhere' }}>{snapshot.runtime.buildId}</Typography.Text> : '未注入' },
          { key: 'id', label: '应用 ID', children: snapshot.runtime.appId },
          { key: 'parallel', label: '可用并行度', children: snapshot.process.availableParallelism },
          { key: 'limit', label: '进程约束内存', children: bytesLabel(snapshot.process.memoryLimitBytes) },
        ]} /></Card></Col>
        <Col xs={24} xl={12}><Card title="存储与数据库"><Descriptions column={1} size="small" items={[
          { key: 'disk', label: '数据库所在卷', children: snapshot.system.disk ? bytesLabel(snapshot.system.disk.availableBytes) + ' 可用 / ' + bytesLabel(snapshot.system.disk.totalBytes) : '不可用' },
          { key: 'db', label: '数据库', children: 'SQLite' },
          { key: 'ready', label: '连接状态', children: snapshot.database.ready ? '正常' : '异常' },
          { key: 'latency', label: '探测耗时', children: snapshot.database.queryMs == null ? '—' : snapshot.database.queryMs + ' ms' },
          { key: 'main', label: '数据库主文件', children: bytesLabel(snapshot.database.mainFileBytes) },
          { key: 'wal', label: 'WAL 文件', children: bytesLabel(snapshot.database.walFileBytes) },
          { key: 'window', label: 'CPU 采样间隔', children: snapshot.sampleWindowMs == null ? '等待第二次采样' : (snapshot.sampleWindowMs / 1000).toFixed(1) + ' s' },
        ]} /></Card></Col>
      </Row>
      {!snapshot.database.ready && <Alert type="error" showIcon title="数据库探测失败" />}
    </div>}
  </div>
}

/** Align the metric, optional indicator and supporting line without inventing a progress value. */
function RuntimeMetricCard({ title, value, detail, percent }: {
  title: string
  value: string | number
  detail: string
  percent?: number | null
}) {
  return <Card className="runtime-metric-card" styles={{ body: { display: 'flex', flexDirection: 'column', flex: 1, gap: 4 } }}>
    <Statistic title={title} value={value} suffix={percent != null ? '%' : undefined} precision={typeof value === 'number' ? 1 : undefined} />
    {percent != null && <Progress percent={percent} showInfo={false} />}
    <Typography.Text type="secondary" className="runtime-metric-detail">{detail}</Typography.Text>
  </Card>
}
