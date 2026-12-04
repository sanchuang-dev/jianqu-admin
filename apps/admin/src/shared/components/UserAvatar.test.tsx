import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { UserAvatar } from './UserAvatar'

describe('user avatar', () => {
  it('shows the uppercase initial when no image is configured', () => {
    const { container } = render(<UserAvatar user={{ username: 'admin', avatarUrl: null }} />)
    expect(screen.getByText('A')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
  })

  it('uses the supplied image, falls back on failure and resets for a new URL', () => {
    const { container, rerender } = render(<UserAvatar user={{ username: 'viewer', avatarUrl: '/avatars/viewer.png' }} />)
    const image = container.querySelector('img')!
    expect(image.getAttribute('src')).toBe('/avatars/viewer.png')
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer')
    fireEvent.error(image)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('V')).toBeTruthy()
    rerender(<UserAvatar user={{ username: 'viewer', avatarUrl: '/avatars/new.png' }} />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/avatars/new.png')
  })
})
