import { DownOutlined, LogoutOutlined } from '@ant-design/icons'
import { Button, Dropdown } from 'antd'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { roleLabels } from '@starter/contracts'
import { useAdminAuth } from '../auth-context'
import { useSubmitGuard } from '../../shared/feedback'
import { UserAvatar } from '../../shared/components/UserAvatar'

export function AccountMenu() {
  const { session, busy, onLogout } = useAdminAuth()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const submission = useSubmitGuard()
  const pending = busy || submission.pending
  const { username, role } = session.user

  return (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      open={open && !pending}
      onOpenChange={next => setOpen(next)}
      menu={{
        items: [
          { key: 'role', label: roleLabels[role], disabled: true },
          { key: 'profile', label: '个人资料' },
          { type: 'divider' },
          { key: 'logout', label: '退出登录', icon: <LogoutOutlined aria-hidden="true" />, disabled: pending },
        ],
        onClick: ({ key }) => {
          if (pending) return
          if (key === 'profile') { setOpen(false); navigate('/profile'); return }
          if (key !== 'logout') return
          setOpen(false)
          void submission.run(onLogout)
        },
      }}
    >
      <Button
        type="text"
        className="app-account-trigger"
        aria-label={`账户菜单：${username}`}
        aria-haspopup="menu"
        aria-expanded={open && !pending}
        loading={pending}
        disabled={pending}
      >
        <UserAvatar user={session.user} />
        <span className="app-account-name" title={username}>{username}</span>
        <DownOutlined aria-hidden="true" className="app-account-chevron" />
      </Button>
    </Dropdown>
  )
}
