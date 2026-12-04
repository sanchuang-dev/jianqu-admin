import { useState } from 'react'
import { Button, Card, Form, Input, Space, Spin, Empty, Segmented, Typography } from 'antd'
import { ApiError } from '../shared/api'
import { RequestAlert, RequestPageError, fieldErrorsFor, useOperationFeedback, useSubmitGuard, useDangerConfirm } from '../shared/feedback'
import { PageHeader } from '../components/PageHeader'
import { PageInfoAlert } from '../components/PageInfoHelp'

const fieldFailure = new ApiError(400, 'invalid_input', 'preview-field', [{ field: 'title', message: '名称不可使用（样例）' }])
const networkFailure = new ApiError(0, 'network_error', 'preview-network')
const errors = {
  forbidden: new ApiError(403, 'forbidden', 'preview-forbidden'),
  missing: new ApiError(404, 'not_found', 'preview-missing'),
  network: networkFailure,
}
type ErrorMode = keyof typeof errors

export function FeedbackPreviewPage() {
  const feedback = useOperationFeedback()
  const confirm = useDangerConfirm()
  const submission = useSubmitGuard()
  const [form] = Form.useForm<{ title: string }>()
  const [mode, setMode] = useState<ErrorMode>('forbidden')
  const [localError, setLocalError] = useState<unknown>(networkFailure)
  const [sampleExists, setSampleExists] = useState(true)
  return <div className="page">
    <PageHeader title="反馈与表单" description="统一请求反馈、错误状态、表单校验与确认交互（仅作用于本页样例）。" />
    <div className="page-stack">
      <Card title="操作反馈">
        <Space wrap>
          <Button onClick={() => feedback.success('样例操作成功')}>成功提示</Button>
          <Button onClick={() => feedback.failure(networkFailure)}>失败提示</Button>
          <Button danger disabled={!sampleExists} onClick={() => confirm('删除样例？', '仅删除本页临时样例。', async () => { setSampleExists(false); feedback.success('样例已删除') })}>危险操作确认</Button>
          <Button disabled={sampleExists} onClick={() => setSampleExists(true)}>恢复样例</Button>
        </Space>
      </Card>
      <Card title="表单与提交">
        <Form form={form} layout="vertical" style={{ maxWidth: 480 }} disabled={submission.pending} onFinish={() => void submission.run(async () => {
          await new Promise(resolve => setTimeout(resolve, 500))
          form.setFields(fieldErrorsFor(fieldFailure, ['title'] as const))
        })}>
          <Form.Item name="title" label="样例名称" rules={[{ required: true, whitespace: true, message: '请输入名称' }]}><Input /></Form.Item>
          <Button type="primary" htmlType="submit" loading={submission.pending}>模拟提交</Button>
        </Form>
      </Card>
      <Card title="局部状态">
        <Space orientation="vertical" style={{ width: '100%' }} size={16}>
          <Space><Spin /><Typography.Text type="secondary">加载中</Typography.Text></Space>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
          <RequestAlert error={localError} onRetry={() => setLocalError(null)} />
          {localError == null && <Button onClick={() => setLocalError(networkFailure)}>恢复错误样例</Button>}
        </Space>
      </Card>
      <Card title="页面异常状态" extra={<Segmented value={mode} onChange={setMode} options={[{label:'无权限',value:'forbidden'},{label:'不存在',value:'missing'},{label:'网络错误',value:'network'}]} />}>
        <RequestPageError error={errors[mode]} onRetry={() => feedback.success('样例重试')} onBack={() => feedback.success('样例返回操作')} />
      </Card>
      <PageInfoAlert type="info" title="反馈边界" description="请求层负责错误归类，页面负责反馈位置。以上使用真实公共反馈组件，不访问业务接口。" />
    </div>
  </div>
}
