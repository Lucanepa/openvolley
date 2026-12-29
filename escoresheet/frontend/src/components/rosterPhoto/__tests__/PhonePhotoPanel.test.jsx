// The photo from a phone: what the QR code holds, and the picture coming back
// through a server that only ever sees sealed bytes
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { webcrypto } from 'node:crypto'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }))
vi.mock('qrcode.react', () => ({ QRCodeSVG: ({ value }) => <span data-testid="qr">{value}</span> }))
import PhonePhotoPanel from '../PhonePhotoPanel'

const TOKEN = 'T'.repeat(43)
const json = (status, body) => new Response(JSON.stringify(body), { status })
let calls, answers
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  calls = []
  answers = { start: () => json(201, { ok: true, token: TOKEN, watch: 'W'.repeat(43), ttlSeconds: 600 }), wait: () => new Promise(() => {}), close: () => json(200, { ok: true }) }
  vi.stubGlobal('fetch', vi.fn(async (url, init) => { const path = url.split('/').pop(); calls.push([path, init.body]); return answers[path]() }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('PhonePhotoPanel', () => {
  it('shows the link with a key the server never gets, and hands over the opened picture', async () => {
    let sent
    answers.wait = () => new Promise((resolve) => { sent = () => resolve(json(200, { ok: true, state: 'sent' })) })
    const onPhoto = vi.fn()
    render(<PhonePhotoPanel base="https://b.test" onPhoto={onPhoto} />)
    const link = (await screen.findByTestId('qr')).textContent
    const [, token, key] = /^https:\/\/b\.test\/photo#(\S{43})\.(\S{43})$/.exec(link)
    expect(token).toBe(TOKEN)
    // the phone's side
    const iv = webcrypto.getRandomValues(new Uint8Array(12))
    const k = await webcrypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), 'AES-GCM', false, ['encrypt'])
    const sealed = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode('a picture'))
    answers.take = () => new Response(Buffer.concat([iv, Buffer.from(sealed)]))
    sent()
    await waitFor(() => expect(onPhoto).toHaveBeenCalledTimes(1))
    expect(onPhoto.mock.calls[0][0].size).toBe('a picture'.length)
    expect(JSON.stringify(calls)).not.toContain(key)
  })

  it('closing ends the link; an ended one offers a new code', async () => {
    const first = render(<PhonePhotoPanel base="https://b.test" onPhoto={() => {}} />)
    await screen.findByTestId('qr')
    first.unmount()
    await waitFor(() => expect(calls.some(([p]) => p === 'close')).toBe(true))
    answers.wait = () => json(404, { ok: false, code: 'OV_PHOTO_NOT_FOUND' })
    render(<PhonePhotoPanel base="https://b.test" onPhoto={() => {}} />)
    await screen.findByText('rosterPhoto.phone.ended')
    answers.wait = () => new Promise(() => {})
    fireEvent.click(screen.getByTestId('roster-photo-phone-again'))
    await screen.findByTestId('qr')
  })
})
