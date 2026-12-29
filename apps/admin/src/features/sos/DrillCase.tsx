import { useEffect, useState } from 'react'
import { Alert, Button, Descriptions, Divider, Flex, Popconfirm, Select, Space, Tag, Typography } from 'antd'
import { drillElders, drillHasVerification, drillProfiles, type DrillAction, type DrillProgress,
  type DrillProgressAction, type DrillRow } from '@starter/contracts'

export type CaseTask = { id: string, step: DrillProgress } | { id: string, action: DrillAction, version: number }
type Props = { row: DrillRow, username: string, pending: boolean, submit: (task: CaseTask) => Promise<void> }
const stages = { received: '等待接警', accepted: '已接警', closed: '已办结' }
const labels = {
  elder_no_answer: '本人未接', elder_reached: '已联系本人', family_no_answer: '联系人未接', family_reached: '已联系指定人员',
  helper_no_answer: '现场人员未接', helper_agreed: '现场人员愿意前往', helper_en_route: '现场人员已出发',
  helper_arrived: '现场人员已到达', escalated: '已升级至值班负责人',
  handoff: '申请交班', cancel_handoff: '撤回交班', takeover: '确认接班',
  accept: '确认接警', confirmed: '演练完成', cancelled: '核实误触',
} satisfies Record<DrillProgressAction | DrillAction, string>
const observations: DrillProgressAction[] = ['elder_no_answer', 'elder_reached', 'family_no_answer', 'family_reached',
  'helper_no_answer', 'helper_agreed', 'helper_en_route', 'helper_arrived', 'escalated']
const stamp = (t: number) => new Date(t).toLocaleString('zh-CN', { hour12: false })

function Position({ row }: { row: DrillRow }) {
  const p = row.position
  const deadline = p?.source === 'phone' ? p.sampledAt + 600000 : 0
  const [, refresh] = useState(0)
  useEffect(() => {
    if (!deadline) return
    const expire = () => { if (Date.now() >= deadline) refresh(n => n + 1) }
    const timer = window.setTimeout(expire, Math.max(0, deadline - Date.now()))
    document.addEventListener('visibilitychange', expire)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', expire)
    }
  }, [deadline])
  if (row.closedAt) return <>已办结，位置已清除</>
  if (deadline && Date.now() >= deadline) return <>手机位置已过期，请回拨核实方位</>
  if (!p) return <Space wrap><span>无可用位置</span><span>请先回拨核实方位</span></Space>
  return <Space orientation="vertical" size={2}>
    <strong>{p.source === 'phone' ? '手机位置 · 仅供参考' : '模拟坐标'}</strong>
    <span>纬度 {p.latitude.toFixed(5)}　经度 {p.longitude.toFixed(5)}</span>
    <span>精度约 {Math.ceil(p.accuracyM)} 米 · {stamp(p.sampledAt)}</span>
    {Date.now() - p.sampledAt > 60000 && <Tag color="warning">超过 1 分钟，位置可能已变化</Tag>}
  </Space>
}

function Controls({ row, username, pending, submit }: Props) {
  const [observation, setObservation] = useState<DrillProgressAction>()
  const id = row.receiptId
  const step = (action: DrillProgressAction) => submit({ id, step: { action, version: row.version } })
  const confirm = (action: DrillAction | 'handoff' | 'takeover' | 'cancel_handoff', description: string) =>
    <Popconfirm title={labels[action] + ' · ' + id.slice(0, 8)} description={description}
      onConfirm={() => action === 'accept' || action === 'confirmed' || action === 'cancelled'
        ? submit({ id, action, version: row.version }) : step(action)} okButtonProps={{ loading: pending }}>
      <Button disabled={pending} type={action === 'accept' || action === 'takeover' || action === 'confirmed' ? 'primary' : 'default'}>
        {labels[action]}
      </Button>
    </Popconfirm>
  if (row.stage === 'received') return confirm('accept', '由当前账号负责跟进，直至办结或他人确认接班。')
  if (row.ownerUnavailable) return confirm('takeover', '原负责人已失去接警权限，确认由你接管并继续处置。')
  if (row.owner !== username) return row.handoffPending ? confirm('takeover', '接班后由你负责继续核实和处置。') : null
  return <Flex vertical gap={10}>
    <Space wrap>
      <Select aria-label="模拟联络结果" placeholder="选择模拟联络结果" style={{ width: 208 }} value={observation}
        disabled={pending} onChange={setObservation} options={observations.map(value => ({ value, label: labels[value] }))} />
      <Button type="primary" disabled={pending || !observation} onClick={() => {
        if (observation) void step(observation).then(() => setObservation(undefined), () => { /* Desk renders the request error. */ })
      }}>记录进展</Button>
      {row.handoffPending ? confirm('cancel_handoff', '仍由你负责跟进。') : confirm('handoff', '接班人确认前，仍由你负责。')}
    </Space>
    {drillHasVerification(row.history) ? <Space wrap>
      {confirm('confirmed', '已向本人或到场人员核实处置结果，可清除位置并反馈办结。')}
      {confirm('cancelled', '已向本人或到场人员核实为误触，可清除位置并反馈结果。')}
    </Space> : <Typography.Text type="secondary">先记录已联系本人或现场人员已到达，再核实结果办结。</Typography.Text>}
  </Flex>
}

export function DrillCase(props: Props) {
  const { row } = props
  const profile = drillProfiles[row.elderId]
  const waiting = row.stage === 'received'
  return <section aria-label={'演练单 ' + row.receiptId.slice(0, 8)}>
    <Divider style={{ marginTop: 0 }} />
    <Flex vertical gap={10}>
      <Space wrap>
        <Tag color={waiting ? 'warning' : row.closedAt ? 'default' : 'processing'}>{stages[row.stage]}</Tag>
        <strong>{drillElders[row.elderId]}</strong> · {row.receiptId.slice(0, 8)}
        {row.owner && !row.closedAt && !row.ownerUnavailable && <strong>当前负责 · {row.owner}</strong>}
      </Space>
      {waiting && Date.now() - row.receivedAt >= 60000 &&
        <Alert type="warning" showIcon title="演练等待已满 1 分钟，请值班负责人协调接警" />}
      {row.ownerUnavailable && <Alert type="error" title={'原负责人 ' + row.owner + ' 无接警权限，请管理员接班'} />}
      {!row.ownerUnavailable && row.handoffPending && <Alert type="warning" title="等待接班确认，原负责人继续跟进" />}
      <Descriptions column={1} size="small">
        <Descriptions.Item label="系统收件">{stamp(row.receivedAt)} · 按键时间未知</Descriptions.Item>
        <Descriptions.Item label="已收通道"><Space wrap>
          {row.wifiAt && <span>工牌 Wi-Fi · {stamp(row.wifiAt)}</span>}
          {row.cellularAt && <span>手机蜂窝中继 · {stamp(row.cellularAt)}</span>}
        </Space></Descriptions.Item>
        {!row.closedAt && <Descriptions.Item label="登记常住地">{profile.residence} · 当前位置待核实</Descriptions.Item>}
        <Descriptions.Item label="定位"><Position row={row} /></Descriptions.Item>
        {!row.closedAt && <Descriptions.Item label="演练档案">
          <Flex vertical gap={2}>
            <span>{profile.companion} · 回拨{profile.callback}</span>
            <span>首选　{profile.primary}</span><span>备用　{profile.alternate}</span><span>到场　{profile.onsite}</span>
          </Flex>
        </Descriptions.Item>}
        {row.acceptedAt && <Descriptions.Item label="接警">{row.acceptedBy} · {stamp(row.acceptedAt)}</Descriptions.Item>}
        {row.closedAt && row.outcome && <Descriptions.Item label="处置">{row.outcome === 'cancelled' && !row.history.length
          ? '演练取消' : labels[row.outcome]} · {row.closedBy} · {stamp(row.closedAt)}</Descriptions.Item>}
      </Descriptions>
      {!row.closedAt && <Controls key={row.version} {...props} />}
      {row.history.length > 0 && <details open={!row.closedAt}>
        <summary>处置记录 · {row.history.length} 条</summary>
        <ol>{row.history.map((item, index) => <li key={index}>
          {labels[item.action]} · {item.by} · {stamp(item.at)}
        </li>)}</ol>
      </details>}
    </Flex>
  </section>
}
