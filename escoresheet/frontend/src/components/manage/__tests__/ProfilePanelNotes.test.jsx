import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, opts) => (opts && typeof opts === 'object' && opts.email ? `${key} ${opts.email}` : key) })
}))
vi.mock('../../auth/ProfileContent', () => ({ default: () => <div>profile</div> }))
vi.mock('../../auth/RequestAccessForm', () => ({ default: () => null, OpenRequestsNote: () => null }))
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ access: {} }) }))

import ProfilePanel from '../ProfilePanel'

describe('the profile after a sign-up made in this session', () => {
  it('says the account was created and where the link went', () => {
    render(<ProfilePanel signUpNotes={{ justSignedUp: true, linkSentTo: 'ada@club.ch', linkQueued: false }} />)
    expect(screen.getByText('managerSite.accountCreated')).toBeInTheDocument()
    expect(screen.getByTestId('signup-link-sent')).toHaveTextContent('authEmail.signUpLinkSent ada@club.ch')
  })

  it('a queued link has its own wording', () => {
    render(<ProfilePanel signUpNotes={{ justSignedUp: true, linkSentTo: 'ada@club.ch', linkQueued: true }} />)
    expect(screen.getByTestId('signup-link-sent')).toHaveTextContent('authEmail.signUpLinkQueued')
  })

  it('no notes without a sign-up of this session', () => {
    render(<ProfilePanel />)
    expect(screen.queryByText('managerSite.accountCreated')).toBeNull()
    expect(screen.queryByTestId('signup-link-sent')).toBeNull()
  })
})
