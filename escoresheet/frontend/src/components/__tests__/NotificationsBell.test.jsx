import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, opts) => (opts && typeof opts === 'object' ? `${key}:${opts.name ?? opts.count ?? ''}` : key),
    i18n: { language: 'en' }
  })
}))

const api = vi.hoisted(() => ({
  list: vi.fn(),
  markRead: vi.fn(async () => ({ data: { unread: 0 }, error: null, status: 200 }))
}))
vi.mock('../../lib/accountApi', () => ({ notificationsApi: api, errorKeyOf: () => 'manage.errors.generic' }))
const ui = vi.hoisted(() => ({ errors: [] }))
vi.mock('../../ui', async (orig) => ({ ...(await orig()), toast: { error: (m) => ui.errors.push(m), success: () => {} } }))

import NotificationsBell from '../manage/NotificationsBell'

const notice = (over = {}) => ({
  id: 'n-1',
  kind: 'signup',
  created_at: '2026-11-11T10:00:00Z',
  read: false,
  target: 'accounts/u-9',
  user: { id: 'u-9', email: 'nora@example.ch', name: 'Nora Neu' },
  parts: [{ kind: 'scorer', club: 'VBC Musterdorf', team: null }, { kind: 'team_manager', club: 'VBC Musterdorf', team: 'VBC Musterdorf H1' }],
  open: true,
  ...over
})

describe('NotificationsBell', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ui.errors = []
    api.list.mockResolvedValue({
      data: { notifications: [notice(), notice({ id: 'n-2', read: true, target: 'accounts/u-8', user: { id: 'u-8', email: 'old@example.ch', name: null }, parts: [], open: false })], unread: 1 },
      error: null,
      status: 200
    })
  })

  it('shows the unread count, lists the notices of its app, and opens a notice\'s page marking it read', async () => {
    const onOpen = vi.fn()
    render(<NotificationsBell app="indoor" onOpen={onOpen} />)
    expect(await screen.findByTestId('notifications-unread')).toHaveTextContent('1')
    expect(api.list).toHaveBeenCalledWith('indoor')
    fireEvent.click(screen.getByTestId('notifications-bell'))
    const list = await screen.findByTestId('notifications-list')
    const items = within(list).getAllByRole('button')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('manage.notifications.signupTitle:Nora Neu')
    expect(items[0]).toHaveTextContent('access.requests.kinds.scorer · VBC Musterdorf, access.requests.kinds.team_manager · VBC Musterdorf H1')
    expect(items[0]).toHaveTextContent('manage.notifications.stillOpen')
    // no role asked for: no open / decided state
    expect(items[1]).toHaveTextContent('manage.notifications.signupTitle:old@example.ch')
    expect(items[1]).toHaveTextContent('manage.notifications.noRole')
    expect(items[1]).not.toHaveTextContent('manage.notifications.decided')
    fireEvent.click(items[0])
    expect(onOpen).toHaveBeenCalledWith('accounts/u-9')
    expect(api.markRead).toHaveBeenCalledWith('indoor', { ids: ['n-1'] })
    await waitFor(() => expect(screen.queryByTestId('notifications-unread')).toBeNull())
  })

  // UI tour 14.11 (m12): the times read "Nov 14, 07:12 PM" (US, 12 h); the
  // app writes dd.mm.yyyy HH:mm, 24 h, Zürich time
  it('gives each notice\'s time as dd.mm.yyyy HH:mm, 24 h, Zürich time', async () => {
    api.list.mockResolvedValue({ data: { notifications: [notice({ created_at: '2026-11-14T18:12:00Z' })], unread: 1 }, error: null, status: 200 })
    render(<NotificationsBell app="indoor" />)
    fireEvent.click(await screen.findByTestId('notifications-bell'))
    const list = await screen.findByTestId('notifications-list')
    expect(list).toHaveTextContent('14.11.2026 19:12')
    expect(list).not.toHaveTextContent(/PM|AM|Nov/)
  })

  it('a team manager\'s proposal (db/036): its own title, opens My club', async () => {
    api.list.mockResolvedValue({
      data: { notifications: [notice({ kind: 'team_manager_proposal', target: 'myclub/c-1', parts: [{ kind: 'team_manager', club: 'VBC Musterdorf', team: 'VBC Musterdorf H1' }] })], unread: 1 },
      error: null,
      status: 200
    })
    const onOpen = vi.fn()
    render(<NotificationsBell app="indoor" onOpen={onOpen} />)
    fireEvent.click(await screen.findByTestId('notifications-bell'))
    const [item] = within(await screen.findByTestId('notifications-list')).getAllByRole('button')
    expect(item).toHaveTextContent('manage.notifications.proposalTitle:Nora Neu')
    expect(item).not.toHaveTextContent('signupTitle')
    fireEvent.click(item)
    expect(onOpen).toHaveBeenCalledWith('myclub/c-1')
  })

  it('a read notice opens without another read; Mark all read clears the count', async () => {
    const onOpen = vi.fn()
    render(<NotificationsBell app="beach" onOpen={onOpen} />)
    await screen.findByTestId('notifications-unread')
    fireEvent.click(screen.getByTestId('notifications-bell'))
    fireEvent.click(await screen.findByText('manage.notifications.markAllRead'))
    expect(api.markRead).toHaveBeenCalledWith('beach', { all: true })
    expect(screen.queryByTestId('notifications-unread')).toBeNull()
    fireEvent.click(within(screen.getByTestId('notifications-list')).getAllByRole('button')[1])
    expect(onOpen).toHaveBeenCalledWith('accounts/u-8')
    expect(api.markRead).toHaveBeenCalledTimes(1)
  })

  it('shows a notice as read before the server answers, and puts it back with the reason when refused', async () => {
    let answer
    api.markRead.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    render(<NotificationsBell app="indoor" onOpen={vi.fn()} />)
    expect(await screen.findByTestId('notifications-unread')).toHaveTextContent('1')
    fireEvent.click(screen.getByTestId('notifications-bell'))
    fireEvent.click(within(await screen.findByTestId('notifications-list')).getAllByRole('button')[0])
    // the server has not answered: the count is already gone
    expect(screen.queryByTestId('notifications-unread')).toBeNull()
    answer({ data: null, error: { status: 500 }, status: 500 })
    expect(await screen.findByTestId('notifications-unread')).toHaveTextContent('1')
    expect(ui.errors).toEqual(['manage.errors.generic'])
  })

  it('Mark all read: gone at once, back when refused', async () => {
    let answer
    api.markRead.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    render(<NotificationsBell app="indoor" onOpen={vi.fn()} />)
    await screen.findByTestId('notifications-unread')
    fireEvent.click(screen.getByTestId('notifications-bell'))
    fireEvent.click(await screen.findByText('manage.notifications.markAllRead'))
    expect(screen.queryByTestId('notifications-unread')).toBeNull()
    answer({ data: null, error: { network: true }, status: 0 })
    expect(await screen.findByTestId('notifications-unread')).toHaveTextContent('1')
    expect(ui.errors).toHaveLength(1)
  })

  it('no button on a server without notices (404)', async () => {
    api.list.mockResolvedValue({ data: null, error: { code: 'OV_NOT_FOUND' }, status: 404 })
    render(<NotificationsBell app="indoor" />)
    await waitFor(() => expect(screen.queryByTestId('notifications-bell')).toBeNull())
  })

  // 23.11: the list opened at z 1000, behind the console (fixed, z 1100):
  // the bell looked dead
  it('opens its list above the manager console (z 1100)', async () => {
    render(<NotificationsBell app="indoor" />)
    fireEvent.click(await screen.findByTestId('notifications-bell'))
    await screen.findByTestId('notifications-list')
    const layer = document.querySelector('[data-menu-popover]').closest('[style*="z-index"]')
    expect(Number(layer.style.zIndex)).toBeGreaterThan(1100)
  })
})
