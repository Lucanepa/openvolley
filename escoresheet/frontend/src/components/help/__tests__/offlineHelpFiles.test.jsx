// The help's saved copies (owner 28./29.11.2026, Prepare for offline): a
// section's video plays from the device when it is saved (offline too), the
// "Guides" list at the end of every screen's help opens the saved guides in
// the app (pdf.js), "Your first match" when the videos are saved; nothing
// saved: where they are. The device's store (lib/helpFiles.js) has its own
// tests; here it is mocked. Made-up titles.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, opts) => {
      if (typeof opts === 'string') return opts
      const args = opts && typeof opts === 'object' ? Object.entries(opts).filter(([k]) => k !== 'defaultValue').map(([k, v]) => `${k}=${v}`).join(',') : ''
      return args ? `${key}|${args}` : key
    },
    i18n: { language: 'de-CH' }
  })
}))
vi.mock('../../SupportFeedbackModal', () => ({ default: () => null }))
vi.mock('../../../utils/openAppWindow', () => ({ openAppWindow: vi.fn(() => ({ ok: true })) }))
const store = vi.hoisted(() => ({ held: null, video: null, blobs: new Map() }))
vi.mock('../../../lib/helpFiles', async (orig) => ({
  ...(await orig()),
  hasHelpFilesStore: () => true,
  readSavedHelpFiles: vi.fn(async () => store.held),
  savedVideoSources: vi.fn(async (video) => (store.video && video.src.endsWith('/home.mp4') ? { ...store.video, revoke: vi.fn() } : null)),
  savedHelpFileBlob: vi.fn(async (url) => store.blobs.get(url) || null)
}))
// pdf.js: a guide of 3 pages
const pdf = vi.hoisted(() => ({ rendered: [], destroyed: 0 }))
vi.mock('../../../utils/parseRosterPdf', () => ({
  loadPdfjsForViewing: vi.fn(async () => ({
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: 3,
        getPage: async (n) => ({
          getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
          render: () => { pdf.rendered.push(n); return { promise: Promise.resolve(), cancel () {} } }
        })
      }),
      destroy: () => { pdf.destroyed++ }
    })
  }))
}))

import ContextualHelpPanel from '../ContextualHelpPanel'
import { openAppWindow } from '../../../utils/openAppWindow'

const SITE = 'https://openvolley.app'
const HELD = {
  guides: [
    { key: 'quick', title: { de: 'Kurzanleitung', en: 'Quick guide' }, lang: 'de', url: `${SITE}/support/guides/openvolley-quick-guide-de.pdf`, bytes: 1950000 },
    { key: 'scorers', title: { de: 'Tag 1 für Schreiber:innen', en: 'Day one for scorers' }, lang: 'de', url: `${SITE}/support/guides/openvolley-scorer-day-one-de.pdf`, bytes: 125000 },
    // saved before the language changed: still opens, its language named
    { key: 'clubs', title: { en: 'Day one for clubs' }, lang: 'en', url: `${SITE}/support/guides/openvolley-club-day-one-en.pdf`, bytes: 164000 }
  ],
  videos: [
    { id: 'home', title: { de: 'Startseite' }, url: `${SITE}/support/videos/home.mp4`, bytes: 1100000, poster: null, track: null },
    { id: 'first-match', title: { de: 'Dein erstes Spiel', en: 'Your first match' }, durationSec: 372.4, url: `${SITE}/support/videos/first-match.mp4`, bytes: 10800000, poster: `${SITE}/support/videos/first-match.jpg`, track: { lang: 'de', url: `${SITE}/support/videos/first-match.de.vtt` } }
  ],
  bytes: 14139000,
  at: '2026-11-29T10:00:00.000Z'
}
const EMPTY = { guides: [], videos: [], bytes: 0, at: null }

const panel = (props = {}) => render(<ContextualHelpPanel open onClose={props.onClose || (() => {})} screen="home" {...props} />)
let onLine
const setOnline = (v) => {
  onLine?.mockRestore()
  onLine = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(v)
}

beforeEach(() => {
  store.held = EMPTY
  store.video = null
  store.blobs = new Map()
  pdf.rendered = []
  pdf.destroyed = 0
  vi.mocked(openAppWindow).mockClear()
  localStorage.removeItem('offlineMode')
  setOnline(true)
  // jsdom: object URLs and observers
  URL.createObjectURL = vi.fn(() => `blob:test/${Math.random()}`)
  URL.revokeObjectURL = vi.fn()
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({}))
})
afterEach(() => {
  cleanup()
  onLine?.mockRestore()
  onLine = null
})

describe('a section\'s video', () => {
  it('saved on the device: it plays from there, offline too (no "plays when online" line)', async () => {
    store.video = { src: 'blob:test/home-mp4', poster: 'blob:test/home-jpg', tracks: [{ lang: 'de', label: 'Deutsch', src: 'blob:test/home-vtt' }] }
    setOnline(false)
    panel()
    const video = await screen.findByTestId('help-video')
    expect(video).toHaveAttribute('data-source', 'device')
    expect(video).toHaveAttribute('src', 'blob:test/home-mp4')
    expect(video).toHaveAttribute('poster', 'blob:test/home-jpg')
    expect(video.querySelector('track')).toHaveAttribute('src', 'blob:test/home-vtt')
    expect(screen.queryByTestId('help-video-offline')).toBeNull()
  })

  it('not saved, offline: the line as before', async () => {
    setOnline(false)
    panel()
    expect(await screen.findByTestId('help-video-offline')).toBeTruthy()
    expect(screen.queryByTestId('help-video')).toBeNull()
  })

  it('not saved, online: streamed from the website as before', async () => {
    panel()
    const video = await screen.findByTestId('help-video')
    await waitFor(() => expect(video).toHaveAttribute('data-source', 'web'))
    expect(video.getAttribute('src')).toBe(`${SITE}/support/videos/home.mp4`)
  })
})

describe('the help\'s "Guides"', () => {
  it('saved: folded at the end with what the device holds; open: the guides (scorer\'s first), sizes, another language named, "Your first match"', async () => {
    store.held = HELD
    setOnline(false)
    panel()
    const box = await screen.findByTestId('help-guides')
    expect(box).toHaveAttribute('data-count', '3')
    // the guides only in the size: the videos have their own
    expect(within(box).getByText(/offlinePrep\.guides\.onDevice\|count=3,size=offlinePrep\.size\.mb\|size=2/)).toBeTruthy()
    expect(within(box).queryByTestId('help-guide-quick')).toBeNull()
    fireEvent.click(screen.getByTestId('help-guides-toggle'))
    const rows = within(box).getAllByRole('button').filter((b) => b.dataset.testid?.startsWith('help-guide-'))
    expect(rows.map((b) => b.dataset.testid)).toEqual(['help-guide-quick', 'help-guide-scorers', 'help-guide-clubs', 'help-guide-first-match'])
    expect(rows[0]).toHaveTextContent('Kurzanleitung')
    expect(rows[2]).toHaveTextContent('Day one for clubs')
    expect(rows[2]).toHaveTextContent('English')
    expect(rows[3]).toHaveTextContent('Dein erstes Spiel')
    expect(rows[3]).toHaveTextContent('6:12')
    // offline: no link to the website
    expect(within(box).queryByText('offlinePrep.guides.allOnSite')).toBeNull()
  })

  it('a guide opens in the app from the device: its pages drawn; Escape closes the guide, the help stays', async () => {
    store.held = HELD
    store.blobs.set(HELD.guides[0].url, new Blob(['%PDF-1.7'], { type: 'application/pdf' }))
    setOnline(false)
    const onClose = vi.fn()
    panel({ onClose })
    fireEvent.click(await screen.findByTestId('help-guides-toggle'))
    fireEvent.click(screen.getByTestId('help-guide-quick'))
    const viewer = await screen.findByTestId('help-file-viewer')
    expect(viewer).toHaveAttribute('data-kind', 'pdf')
    expect(viewer).toHaveAttribute('aria-modal', 'true')
    expect(within(viewer).getByText('Kurzanleitung')).toBeTruthy()
    await waitFor(() => expect(within(viewer).getByTestId('help-file-pdf')).toHaveAttribute('data-pages', '3'))
    expect(within(viewer).getAllByTestId('help-file-page')).toHaveLength(3)
    expect(within(viewer).getByText(/offlinePrep\.guides\.pages\|count=3/)).toBeTruthy()
    // Android's Back closes it with its close button
    expect(within(viewer).getByTestId('help-file-close')).toHaveAttribute('data-modal-close')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('help-file-viewer')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect(pdf.destroyed).toBe(1)
  })

  it('zoom: larger pages, back to the width', async () => {
    store.held = HELD
    store.blobs.set(HELD.guides[0].url, new Blob(['%PDF-1.7']))
    panel()
    fireEvent.click(await screen.findByTestId('help-guides-toggle'))
    fireEvent.click(screen.getByTestId('help-guide-quick'))
    const viewer = await screen.findByTestId('help-file-viewer')
    await waitFor(() => expect(within(viewer).getAllByTestId('help-file-page')).toHaveLength(3))
    const out = within(viewer).getByRole('button', { name: 'offlinePrep.guides.zoomOut' })
    const zoomIn = within(viewer).getByRole('button', { name: 'offlinePrep.guides.zoomIn' })
    expect(out).toBeDisabled()
    expect(within(viewer).getByText('100 %')).toBeTruthy()
    fireEvent.click(zoomIn)
    expect(within(viewer).getByText('150 %')).toBeTruthy()
    fireEvent.click(zoomIn)
    expect(zoomIn).toBeDisabled()
    fireEvent.click(out)
    fireEvent.click(out)
    expect(within(viewer).getByText('100 %')).toBeTruthy()
  })

  it('a file gone from the device meanwhile: said so, nothing drawn', async () => {
    store.held = HELD
    panel()
    fireEvent.click(await screen.findByTestId('help-guides-toggle'))
    fireEvent.click(screen.getByTestId('help-guide-scorers'))
    expect(await screen.findByTestId('help-file-missing')).toHaveTextContent('offlinePrep.guides.gone')
  })

  it('"Your first match" plays from the device, with its poster and subtitles', async () => {
    store.held = HELD
    const fm = HELD.videos[1]
    store.blobs.set(fm.url, new Blob(['mp4'], { type: 'video/mp4' }))
    store.blobs.set(fm.poster, new Blob(['jpg'], { type: 'image/jpeg' }))
    store.blobs.set(fm.track.url, new Blob(['WEBVTT'], { type: 'text/vtt' }))
    setOnline(false)
    panel()
    fireEvent.click(await screen.findByTestId('help-guides-toggle'))
    fireEvent.click(screen.getByTestId('help-guide-first-match'))
    const video = await screen.findByTestId('help-file-video')
    expect(video.getAttribute('src')).toMatch(/^blob:test\//)
    expect(video.getAttribute('poster')).toMatch(/^blob:test\//)
    expect(video.querySelector('track')).toHaveAttribute('srclang', 'de')
  })

  it('nothing saved: offline how to save them; online also the guides on openvolley.app', async () => {
    setOnline(false)
    const { unmount } = panel()
    fireEvent.click(await screen.findByTestId('help-guides-toggle'))
    const box = screen.getByTestId('help-guides')
    expect(box).toHaveTextContent('offlinePrep.detail.helpNone')
    expect(box).toHaveTextContent('offlinePrep.guides.howTo')
    expect(within(box).queryByText('offlinePrep.guides.allOnSite')).toBeNull()
    unmount()
    setOnline(true)
    panel()
    fireEvent.click(await screen.findByTestId('help-guides-toggle'))
    expect(screen.getByTestId('help-guides')).toHaveTextContent('offlinePrep.guides.onSite')
    fireEvent.click(screen.getByText('offlinePrep.guides.allOnSite'))
    // de-CH reads the German page
    expect(openAppWindow).toHaveBeenCalledWith('https://openvolley.app/support?lang=de#guides')
  })
})
