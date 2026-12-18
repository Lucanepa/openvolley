import { describe, it, expect } from 'vitest'
import { scorerSignedOutNotice } from '../useScorerSyncNotice'

// A2-F3: a device signed out (localStorage cleared mid-match) with actions
// waiting must say so at once; a signed-in device, or nothing waiting, says nothing
describe('the signed-out notice of the scorer', () => {
  it('signed out with actions not sent: the count', () => {
    expect(scorerSignedOutNotice({ signedIn: false, count: 3 })).toEqual({ count: 3 })
  })

  it('signed in: nothing to say, whatever is waiting', () => {
    expect(scorerSignedOutNotice({ signedIn: true, count: 3 })).toBeNull()
  })

  it('signed out with nothing waiting: nothing to say', () => {
    expect(scorerSignedOutNotice({ signedIn: false, count: 0 })).toBeNull()
  })
})
