import { Avatar, theme } from 'antd'
import { useState } from 'react'
import type { Identity } from '@starter/contracts'

export function UserAvatar({ user, size = 26 }: {
  user: Pick<Identity, 'username' | 'avatarUrl'>
  size?: number
}) {
  // Reset image failure when the identity or URL changes.
  return <AvatarImage key={JSON.stringify([user.username, user.avatarUrl])} user={user} size={size} />
}

function AvatarImage({ user, size }: {
  user: Pick<Identity, 'username' | 'avatarUrl'>
  size: number
}) {
  const [failed, setFailed] = useState(false)
  const { token } = theme.useToken()
  const initial = Array.from(user.username.trim())[0]?.toUpperCase() ?? '?'
  const src = user.avatarUrl && !failed
    ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" draggable={false} onError={() => setFailed(true)} />
    : undefined
  return <Avatar size={size} src={src} aria-hidden="true" style={{ flexShrink: 0, background: token.colorPrimaryBg, color: token.colorPrimary }}>{initial}</Avatar>
}
