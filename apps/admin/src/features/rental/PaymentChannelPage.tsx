import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, Card, Descriptions, Empty, Form, Input, Modal, Radio, Space, Spin, Steps, Tabs, Tag, Typography, Upload } from 'antd'
import { UploadOutlined } from '@ant-design/icons'
import type { MerchantCandidateInput, PaymentChannelStatus, Session } from '@starter/contracts'
import { api, ApiError } from '../../shared/api'
import { RequestAlert, RequestPageError, useOperationFeedback, useSubmitGuard } from '../../shared/feedback'
import { PageHeader } from '../../components/PageHeader'
import { PaymentRuntimePanel } from './PaymentRuntimePanel'
import { PaymentDiagnosisPanel } from './PaymentDiagnosisPanel'
import './payment-channel.css'

const date = (value: number) => new Date(value).toLocaleString()
type PemField = 'merchantCertificate' | 'merchantPrivateKey' | 'trustPem'

function PemInput({ label, field, description, value, saved, disabled, error, onRead, onError }: {
  label: string; field: PemField; description: string; value?: string; saved: boolean; disabled: boolean; error?: string;
  onRead: (field: PemField, value: string | undefined) => void; onError: (field: PemField, error: string) => void
}) {
  const reading = useRef(0)
  useEffect(() => () => { reading.current++ }, [])
  return <Form.Item label={label} extra={description} validateStatus={error ? 'error' : undefined} help={error}>
    <Space direction="vertical">
      <Upload accept=".pem,.crt,.cer,.key" multiple={false} maxCount={1} disabled={disabled}
        fileList={[]} showUploadList={false}
        beforeUpload={async file => {
          const current = ++reading.current
          onRead(field, undefined)
          if (file.size > 4096 || file.size < 1) {
            onError(field, '文件大小必须在 1–4096 字节之间，请选择解压后的单个 PEM 文件')
            return Upload.LIST_IGNORE
          }
          onError(field, '正在读取文件，请稍候')
          try {
            const text = await file.text()
            if (current !== reading.current) return Upload.LIST_IGNORE
            if (!text.trimStart().startsWith('-----BEGIN ')) {
              onError(field, '请选择 PEM 文本文件，不支持压缩包或二进制证书')
            } else onRead(field, text)
          } catch { if (current === reading.current) onError(field, '无法读取文件，请重新选择') }
          // Local selection only. Never let Upload perform its own HTTP request or preview.
          return Upload.LIST_IGNORE
        }}>
        <Button disabled={disabled} icon={<UploadOutlined />} aria-label={'选择' + label}>{value || saved ? '更换文件' : '选择文件'}</Button>
      </Upload>
      <Typography.Text type="secondary">{value ? '已选择新文件，保存后由服务器校验' : saved ? '已保存，可留空沿用' : '尚未选择文件'}</Typography.Text>
      {(value || error) && <Button size="small" disabled={disabled} onClick={() => { reading.current++; onRead(field, undefined) }}>{saved ? '沿用已保存文件' : '清除本次选择'}</Button>}
    </Space>
  </Form.Item>
}

function MerchantWizard({ status, session, onSaved, onCancel }: {
  status: PaymentChannelStatus; session: Session; onSaved: () => Promise<void>; onCancel: () => void
}) {
  const current = status.candidate
  const [step, setStep] = useState(0)
  const [draft, setDraft] = useState<MerchantCandidateInput>({
    baseVersion: current?.version ?? null, mchid: current?.mchid ?? '', appId: current?.appId ?? '',
    trustMode: current?.trustMode ?? 'public_key',
    ...(current?.trustMode === 'public_key' ? { trustId: current.trustId } : {}),
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<unknown>(null)
  const feedback = useOperationFeedback()
  const guard = useSubmitGuard()
  const same = Boolean(current && current.mchid === draft.mchid && current.appId === draft.appId)
  const sameTrust = same && current?.trustMode === draft.trustMode
  function change<K extends keyof MerchantCandidateInput>(key: K, value: MerchantCandidateInput[K]) {
    setDraft(old => {
      if ((key === 'mchid' || key === 'appId') && old[key] !== value) {
        const next: MerchantCandidateInput = { ...old, [key]: value, merchantCertificate: undefined, merchantPrivateKey: undefined, apiV3Key: undefined, trustPem: undefined, trustId: undefined }
        if (current?.mchid === next.mchid && current.appId === next.appId && current.trustMode === next.trustMode && next.trustMode === 'public_key') next.trustId = current.trustId
        return next
      }
      return { ...old, [key]: value }
    })
    setFields(old => { const next = { ...old }; delete next[key]; if (key === 'mchid' || key === 'appId') for (const name of ['merchantCertificate', 'merchantPrivateKey', 'apiV3Key', 'trustPem', 'trustId']) delete next[name]; return next })
  }
  function fieldError(field: string, message: string) { setFields(old => ({ ...old, [field]: message })) }
  function next() {
    if (step === 0) {
      const invalid: Record<string, string> = {}
      if (!/^[0-9]{6,32}$/.test(draft.mchid)) invalid.mchid = '请输入微信支付商户号'
      if (!/^wx[A-Za-z0-9]{1,64}$/.test(draft.appId)) invalid.appId = '请输入以 wx 开头的已授权 AppID'
      setFields(old => { const next = { ...old }; delete next.mchid; delete next.appId; return { ...next, ...invalid } })
      if (Object.keys(invalid).length) return
    }
    if (step === 1) {
      const invalid: Record<string, string> = {}
      for (const name of ['merchantCertificate', 'merchantPrivateKey', 'trustPem']) if (fields[name]) invalid[name] = fields[name]!
      if (!same && !draft.merchantCertificate && !invalid.merchantCertificate) invalid.merchantCertificate = '请选择商户 API 证书'
      if (!same && !draft.merchantPrivateKey && !invalid.merchantPrivateKey) invalid.merchantPrivateKey = '请选择商户 API 私钥'
      if ((!same || draft.apiV3Key) && !/^[!-~]{32}$/.test(draft.apiV3Key ?? '')) invalid.apiV3Key = '请输入 32 字节 APIv3 密钥'
      if (!sameTrust && !draft.trustPem && !invalid.trustPem) invalid.trustPem = '请选择验签凭据'
      if (draft.trustMode === 'public_key' && (!sameTrust || draft.trustPem || draft.trustId) && !/^PUB_KEY_ID_[A-Za-z0-9_]{1,100}$/.test(draft.trustId ?? '')) invalid.trustId = '请输入微信支付公钥 ID'
      setFields(invalid)
      if (Object.keys(invalid).length) return
    }
    setStep(step + 1)
  }
  async function save() {
    await guard.run(async () => {
      setError(null)
      try {
        await api.saveMerchantCandidate(draft, session.csrfToken)
        setDraft({ baseVersion: null, mchid: '', appId: '', trustMode: 'public_key' })
        feedback.success('候选配置已保存，未改变真实收款状态')
        await onSaved()
      } catch (e) {
        if (e instanceof ApiError && e.fields.length) {
          setFields(Object.fromEntries(e.fields.map(f => [f.field, f.message])))
          setStep(e.fields.some(f => f.field === 'mchid' || f.field === 'appId') ? 0 : 1)
        } else setError(e)
      }
    })
  }
  const fieldProps = (name: string) => ({ validateStatus: fields[name] ? 'error' as const : undefined, help: fields[name] })
  const pem = (field: PemField, label: string, description: string, saved: boolean) =>
    <PemInput key={label} label={label} field={field} description={description} value={draft[field]} saved={saved} disabled={guard.pending}
      error={fields[field]} onRead={change} onError={fieldError} />
  return <Modal open centered width={1000} title={current ? '更新商户候选配置' : '接入微信支付'}
    closable={!guard.pending} keyboard={!guard.pending} maskClosable={false}
    onCancel={() => { if (!guard.pending) onCancel() }}
    footer={<Space>
      <Button disabled={guard.pending} onClick={onCancel}>取消</Button>
      <Button disabled={!step || guard.pending} onClick={() => setStep(step - 1)}>上一步</Button>
      {step < 2 ? <Button type="primary" onClick={next}>下一步</Button> : <Button type="primary" loading={guard.pending} onClick={() => void save()}>校验并保存候选配置</Button>}
    </Space>}>
    <div className="merchant-wizard">
      <aside className="merchant-wizard-steps" aria-label="接入步骤">
        <Steps direction="vertical" current={step} items={[
          { title: '商户身份', description: '商户号与 AppID' },
          { title: '安全凭据', description: '证书、密钥与验签' },
          { title: '校验并保存', description: '确认候选配置' },
        ]} />
      </aside>
      <section className="merchant-wizard-form" aria-label={['商户身份表单', '安全凭据表单', '校验并保存表单'][step]}>
        <Typography.Title level={4} style={{ marginTop: 0 }}>{['商户身份', '安全凭据', '校验并保存'][step]}</Typography.Title>
      <RequestAlert error={error} />
      <Form layout="vertical" disabled={guard.pending}>
        {step === 0 && <>
          <Alert type="info" showIcon style={{ marginBottom: 16 }} title={<span>在 <a href="https://pay.weixin.qq.com/" target="_blank" rel="noreferrer">微信支付商户平台</a> 确认 Native 权限和 AppID 绑定。本次仅保存配置。</span>} />
          <Form.Item label="微信支付商户号" required extra="商户平台 → 账户中心 → 商户信息" {...fieldProps('mchid')}><Input aria-label="微信支付商户号" value={draft.mchid} onChange={e => change('mchid', e.target.value.trim())} /></Form.Item>
          <Form.Item label="已授权 AppID" required extra="商户平台 → 产品中心 → AppID 账号管理" {...fieldProps('appId')}><Input aria-label="已授权 AppID" value={draft.appId} onChange={e => change('appId', e.target.value.trim())} /></Form.Item>
          {current && !same && <Alert type="warning" title="商户身份已改变，需重新导入全部凭据" />}
        </>}
        {step === 1 && <>
          <Typography.Paragraph type="secondary">商户平台 → 账户中心 → API 安全。先解压官方证书包，分别选择 apiclient_cert.pem 与 apiclient_key.pem；系统自动提取序列号、有效期并检查匹配关系。</Typography.Paragraph>
          {pem('merchantCertificate', '商户 API 证书', '选择 apiclient_cert.pem', same)}
          {pem('merchantPrivateKey', '商户 API 私钥', '选择同一套 apiclient_key.pem；保存后不回显', same)}
          <Form.Item label="APIv3 密钥" extra={same ? '留空沿用已保存的密钥；不要为本次配置重置其他业务的密钥。' : '输入商户平台已设置的 32 字节密钥。'} {...fieldProps('apiV3Key')}>
            <Input.Password aria-label="APIv3 密钥" autoComplete="off" value={draft.apiV3Key ?? ''} onChange={e => change('apiV3Key', e.target.value || undefined)} />
          </Form.Item>
          <Form.Item label="验签方式"><Radio.Group value={draft.trustMode} onChange={e => {
            const mode = e.target.value as MerchantCandidateInput['trustMode']
            setFields(old => { const next = { ...old }; delete next.trustPem; delete next.trustId; return next })
            setDraft(old => ({ ...old, trustMode: mode, trustPem: undefined, trustId: mode === current?.trustMode && same && mode === 'public_key' ? current.trustId : undefined }))
          }} options={[{ value: 'public_key', label: '微信支付公钥（推荐）' }, { value: 'platform_certificate', label: '微信支付平台证书' }]} /></Form.Item>
          {draft.trustMode === 'public_key' && <Form.Item label="微信支付公钥 ID" extra="商户平台 → API 安全 → 微信支付公钥" {...fieldProps('trustId')}>
            <Input aria-label="微信支付公钥 ID" value={draft.trustId ?? ''} onChange={e => change('trustId', e.target.value.trim() || undefined)} />
          </Form.Item>}
          {pem('trustPem', draft.trustMode === 'public_key' ? '微信支付公钥' : '微信支付平台证书', '选择与当前验签方式对应的 PEM 文件', sameTrust)}
        </>}
        {step === 2 && <>
          <Alert type="info" showIcon style={{ marginBottom: 16 }} title="保存时校验证书、密钥与有效期；连接及真实交易需另行验证。" />
          <Descriptions column={1} items={[
            { key: 'mchid', label: '商户号', children: draft.mchid },
            { key: 'appid', label: 'AppID', children: draft.appId },
            { key: 'mode', label: '验签方式', children: draft.trustMode === 'public_key' ? '微信支付公钥' : '平台证书' },
            { key: 'notify', label: '支付通知地址', children: status.notifyUrl ?? '未绑定部署' },
            { key: 'receive', label: '真实收款', children: '保存候选不改变现有渠道状态' },
          ]} />
        </>}
      </Form>
      </section>
    </div>
  </Modal>
}

export function PaymentChannelPage({ session }: { session: Session }) {
  const [open, setOpen] = useState(false)
  const [activeTab, setActiveTab] = useState('merchant')
  const query = useQuery({ queryKey: ['account', session.user.id, 'payment-channel'], queryFn: ({ signal }) => api.paymentChannelStatus(signal), gcTime: 0 })
  const status = query.data
  if (query.isError && !status) return <RequestPageError error={query.error} onRetry={() => void query.refetch()} />
  if (!status) return <div className="page-loading"><Spin /></div>
  const candidate = status.candidate
  return <div className="page">
    <PageHeader title="支付渠道" description="管理商户候选资料，配置不等于启用真实收款"
      extra={<Button loading={query.isFetching} disabled={open} onClick={() => void query.refetch()}>刷新</Button>}
      subnav={<Tabs activeKey={activeTab} onChange={setActiveTab} items={[
        { key: 'merchant', label: '商户配置' },
        { key: 'diagnosis', label: '接入诊断' },
        { key: 'runtime', label: '渠道启停' },
        { key: 'simulation', label: 'TEST 模拟支付' },
      ]} />} />
    <div className="page-stack">
      <RequestAlert error={query.error} />
      {status.storage === 'unavailable' && <Alert type="warning" showIcon title="安全配置存储不可用" description="请联系系统管理员检查当前部署身份及独立加密主密钥，现有支付渠道不受影响。" />}
      <Card>
        <div hidden={activeTab !== 'merchant'}>
          <Space direction="vertical" size="middle" style={{width: '100%'}}>
        <Space wrap><Typography.Text strong>微信支付 · Native</Typography.Text><Tag color={status.nativeEnabled ? 'success' : 'default'}>{status.nativeEnabled ? '真实收款已启用' : '真实收款未启用'}</Tag></Space>
        <Descriptions column={1} items={[
          { key: 'environment', label: '业务环境', children: status.environment ?? '未绑定' },
          { key: 'native', label: '现行运行时凭据', children: status.nativeConfigured ? '已配置' : '未配置' },
          { key: 'candidate', label: '候选资料', children: candidate ? <Tag color="success">已保存 · 候选</Tag> : '未保存' },
          ...(candidate ? [
            { key: 'merchant', label: '商户号', children: candidate.mchid },
            { key: 'appId', label: 'AppID', children: candidate.appId },
            { key: 'serial', label: '商户证书序列号', children: candidate.merchantSerial },
            { key: 'expiry', label: '商户证书有效期至', children: date(candidate.merchantValidUntil) },
            { key: 'mode', label: '验签方式', children: candidate.trustMode === 'public_key' ? '微信支付公钥' : '平台证书' },
            { key: 'trust', label: '验签凭据 ID', children: candidate.trustId },
            ...(candidate.trustValidUntil === null ? [] : [{ key: 'trustExpiry', label: '平台证书有效期至', children: date(candidate.trustValidUntil) }]),
            { key: 'saved', label: '保存时间', children: date(candidate.savedAt) },
          ] : []),
          { key: 'notify', label: '支付通知地址', children: status.notifyUrl ? <Typography.Text copyable>{status.notifyUrl}</Typography.Text> : '未绑定' },
          { key: 'diagnosis', label: '真实交易验证', children: '尚未验证' },
        ]} />
        <Button type="primary" disabled={status.storage !== 'ready' || query.isError} onClick={() => setOpen(true)}>{candidate ? '更新候选配置' : '开始接入微信支付'}</Button></Space>
        </div>
        <div hidden={activeTab !== 'diagnosis'}>
          {candidate
            ? <PaymentDiagnosisPanel key={candidate.version} version={candidate.version} session={session} onStale={() => void query.refetch()} />
            : <Empty description="请先保存商户配置"><Button type="primary" onClick={() => setActiveTab('merchant')}>前往商户配置</Button></Empty>}
        </div>
        <div hidden={activeTab !== 'runtime'}>
          {activeTab==='runtime' && <PaymentRuntimePanel key={candidate?.version??'empty'} session={session} onChanged={()=>query.refetch()} />}
        </div>
        <div hidden={activeTab !== 'simulation'}>
          <Space direction="vertical" size="middle">
            <Tag color={status.simulated ? 'warning' : 'default'}>{status.simulated ? '已启用 · 不产生真实扣款' : '未启用'}</Tag>
            <Typography.Text type="secondary">仅用于 TEST 环境工程联调，不产生真实资金交易。</Typography.Text>
          </Space>
        </div>
      </Card>
      {open && <MerchantWizard status={status} session={session} onCancel={() => setOpen(false)} onSaved={async () => { setOpen(false); await query.refetch(); setActiveTab('diagnosis') }} />}
    </div>
  </div>
}
