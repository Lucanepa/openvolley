// The guides and help videos on the device (owner 28./29.11.2026): Prepare
// for offline saves the website's guide PDFs in the app's language, and the
// help videos only when their switch is on; only changed files are
// downloaded, each checked against the website's list (size, SHA-256); what is
// no longer wanted goes. Against an in-memory Cache Storage and a fake website.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHash } from 'node:crypto'
import {
  GUIDE_ORDER, HELP_FILES_CACHE, HELP_FILES_CHANGED_EVENT, HELP_VIDEOS_KEY, formatBytes, guideFileFor, guideLanguage,
  parseOfflineList, readSavedHelpFiles, removeHelpVideos, savedHelpFileBlob, savedVideoSources, setWantsHelpVideos,
  syncHelpFiles, trackFor, videoBytesOf, wantedHelpFiles, wantsHelpVideos
} from '../helpFiles'

const SITE = 'https://openvolley.app'
const sha = (buf) => createHash('sha256').update(Buffer.from(buf)).digest('hex')
const bytesOf = (text) => new TextEncoder().encode(text)

// The website: its files (name -> content) and the list built from them, as support/build.mjs writes it
function makeSite() {
  const files = new Map()
  const put = (dir, name, text) => { files.set(`${dir}/${name}`, bytesOf(text)) }
  for (const [key, langs] of [['clubs', ['en', 'de']], ['scorers', ['en', 'de']], ['quick', ['en', 'de', 'fr', 'it']]]) {
    for (const l of langs) put('guides', `openvolley-${key}-${l}.pdf`, `%PDF ${key} ${l}`)
  }
  for (const id of ['home', 'first-match']) {
    put('videos', `${id}.mp4`, `mp4 ${id} `.repeat(20))
    put('videos', `${id}.jpg`, `jpg ${id}`)
    for (const l of ['en', 'de', 'fr', 'it']) put('videos', `${id}.${l}.vtt`, `WEBVTT ${id} ${l}`)
  }
  const entry = (dir, name) => ({ file: name, bytes: files.get(`${dir}/${name}`).length, sha256: sha(files.get(`${dir}/${name}`)) })
  const list = () => ({
    version: 1,
    guides: [
      { key: 'clubs', title: { en: 'Day one for clubs', de: 'Tag 1 für Vereine' }, files: { en: entry('guides', 'openvolley-clubs-en.pdf'), de: entry('guides', 'openvolley-clubs-de.pdf') } },
      { key: 'scorers', title: { en: 'Day one for scorers', de: 'Tag 1 für Schreiber:innen' }, files: { en: entry('guides', 'openvolley-scorers-en.pdf'), de: entry('guides', 'openvolley-scorers-de.pdf') } },
      { key: 'quick', title: { en: 'Quick guide', de: 'Kurzanleitung', fr: 'Guide rapide', it: 'Guida rapida' }, files: Object.fromEntries(['en', 'de', 'fr', 'it'].map((l) => [l, entry('guides', `openvolley-quick-${l}.pdf`)])) }
    ],
    videos: ['home', 'first-match'].map((id) => ({
      id,
      title: { en: id === 'home' ? 'Home' : 'Your first match', de: id === 'home' ? 'Startseite' : 'Dein erstes Spiel' },
      durationSec: 59.8,
      width: 1280,
      height: 872,
      video: entry('videos', `${id}.mp4`),
      poster: entry('videos', `${id}.jpg`),
      tracks: Object.fromEntries(['en', 'de', 'fr', 'it'].map((l) => [l, entry('videos', `${id}.${l}.vtt`)]))
    }))
  })
  const asked = []
  let down = false
  let listOverride = null
  const fetchFn = vi.fn(async (url, opts) => {
    asked.push(url)
    if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
    if (down) throw new TypeError('Failed to fetch')
    expect(opts).toMatchObject({ mode: 'cors', credentials: 'omit', cache: 'no-cache' })
    const path = new URL(url).pathname
    if (path === '/support/offline.json') return new Response(JSON.stringify(listOverride || list()), { status: 200, headers: { 'content-type': 'application/json' } })
    const m = /^\/support\/(guides|videos)\/(.+)$/.exec(path)
    const body = m && files.get(`${m[1]}/${m[2]}`)
    return body ? new Response(body, { status: 200 }) : new Response('not found', { status: 404 })
  })
  return {
    files, list, asked, fetchFn,
    setDown: (v) => { down = v },
    setList: (l) => { listOverride = l },
    change: (dir, name, text) => put(dir, name, text)
  }
}

// Cache Storage in memory (what the app uses of it)
function makeCaches() {
  const stores = new Map()
  const keyOf = (req) => (typeof req === 'string' ? req : req.url)
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map())
    const store = stores.get(name)
    return {
      put: async (req, res) => { store.set(keyOf(req), { body: new Uint8Array(await res.arrayBuffer()), headers: [...res.headers.entries()] }) },
      match: async (req) => {
        const e = store.get(keyOf(req))
        return e ? new Response(e.body.slice(), { status: 200, headers: e.headers }) : undefined
      },
      keys: async () => [...store.keys()].map((url) => ({ url })),
      delete: async (req) => store.delete(keyOf(req))
    }
  }
  return { open, has: async (name) => stores.has(name), delete: async (name) => stores.delete(name), stores, urls: (name = HELP_FILES_CACHE) => [...(stores.get(name)?.keys() || [])].sort() }
}

const navOnline = (estimate = { quota: 10 * 1024 ** 3, usage: 0 }) => ({ onLine: true, storage: { estimate: vi.fn(async () => estimate), persisted: vi.fn(async () => false), persist: vi.fn(async () => true) } })
const subtle = globalThis.crypto.subtle

let site, cachesApi, nav
beforeEach(() => {
  localStorage.clear()
  site = makeSite()
  cachesApi = makeCaches()
  nav = navOnline()
})
const sync = (opts = {}) => syncHelpFiles({ cachesApi, fetchFn: site.fetchFn, subtle, nav, fetchSite: SITE, lang: 'de', videos: false, ...opts })
const guideUrls = (names) => names.map((n) => `${SITE}/support/guides/${n}`)

describe('which files', () => {
  it('the guides in the app\'s language: de-CH reads German, a language the website lacks English', () => {
    expect(guideLanguage('de-CH')).toBe('de')
    expect(guideLanguage('fr')).toBe('fr')
    expect(guideLanguage('it-CH')).toBe('it')
    expect(guideLanguage('rm')).toBe('en')
    expect(guideLanguage(undefined)).toBe('en')
    const list = parseOfflineList(site.list())
    // a guide without the language: its English file (the day-one guides are de and en only)
    expect(guideFileFor(list.guides[0], 'fr')).toMatchObject({ lang: 'en', file: 'openvolley-clubs-en.pdf' })
    expect(guideFileFor(list.guides[2], 'fr')).toMatchObject({ lang: 'fr', file: 'openvolley-quick-fr.pdf' })
    expect(trackFor(list.videos[0], 'de-CH')).toMatchObject({ lang: 'de', file: 'home.de.vtt' })
  })

  it('without the switch: the guides only; with it: every video, its poster and the language\'s subtitles', () => {
    const list = parseOfflineList(site.list())
    const off = wantedHelpFiles(list, { lang: 'fr', videos: false })
    expect(off.map((f) => f.file)).toEqual(['openvolley-clubs-en.pdf', 'openvolley-scorers-en.pdf', 'openvolley-quick-fr.pdf'])
    expect(off.every((f) => f.url.startsWith(`${SITE}/support/guides/`))).toBe(true)
    const on = wantedHelpFiles(list, { lang: 'fr', videos: true })
    expect(on.filter((f) => f.kind !== 'guide').map((f) => f.file)).toEqual(['home.mp4', 'home.jpg', 'home.fr.vtt', 'first-match.mp4', 'first-match.jpg', 'first-match.fr.vtt'])
    expect(videoBytesOf(list, 'fr')).toBe(on.filter((f) => f.kind !== 'guide').reduce((n, f) => n + f.bytes, 0))
    // fetched from a copy of the website (the end-to-end check), kept under the website's address
    const copy = wantedHelpFiles(list, { lang: 'de', fetchSite: 'http://openvolley.app:48581' })
    expect(copy[0]).toMatchObject({ url: `${SITE}/support/guides/openvolley-clubs-de.pdf`, from: 'http://openvolley.app:48581/support/guides/openvolley-clubs-de.pdf' })
  })

  it('the list: only plain file names, real sizes and SHA-256s are used', () => {
    const list = site.list()
    list.guides[0].files.en.file = '../../evil.pdf'
    list.guides[0].files.de.sha256 = 'nope'
    list.guides[1].files.en.bytes = 30 * 1024 * 1024
    list.videos[0].video.file = 'https://elsewhere.example/x.mp4'
    const clean = parseOfflineList(list)
    expect(clean.guides.map((g) => g.key)).toEqual(['scorers', 'quick'])
    expect(Object.keys(clean.guides[0].files)).toEqual(['de'])
    expect(clean.videos.map((v) => v.id)).toEqual(['first-match'])
    expect(parseOfflineList({ version: 2, guides: [] })).toBeNull()
    expect(parseOfflineList(null)).toBeNull()
  })

  it('the switch is off by default and remembered', () => {
    expect(wantsHelpVideos()).toBe(false)
    setWantsHelpVideos(true)
    expect(localStorage.getItem(HELP_VIDEOS_KEY)).toBe('1')
    expect(wantsHelpVideos()).toBe(true)
    setWantsHelpVideos(false)
    expect(wantsHelpVideos()).toBe(false)
  })
})

describe('syncHelpFiles', () => {
  it('first run: the guides in German, checked and kept with their SHA-256; the list kept for the help; persistent storage asked', async () => {
    const changed = vi.fn()
    window.addEventListener(HELP_FILES_CHANGED_EVENT, changed)
    const progress = []
    const r = await sync({ onProgress: (d, n) => progress.push([d, n]) })
    window.removeEventListener(HELP_FILES_CHANGED_EVENT, changed)
    expect(r).toMatchObject({ state: 'ok', guides: 3, videos: 0, videosOn: false, downloaded: 3 })
    expect(r.bytes).toBe([...site.files].filter(([k]) => /-de\.pdf$/.test(k)).reduce((n, [, b]) => n + b.length, 0))
    expect(cachesApi.urls()).toEqual([...guideUrls(['openvolley-clubs-de.pdf', 'openvolley-quick-de.pdf', 'openvolley-scorers-de.pdf']), `${SITE}/support/offline.json`].sort())
    expect(progress).toEqual([[0, 3], [1, 3], [2, 3], [3, 3]])
    expect(nav.storage.persist).toHaveBeenCalled()
    expect(changed).toHaveBeenCalled()
    const saved = await readSavedHelpFiles({ cachesApi, lang: 'de' })
    // the scorer's guide first (GUIDE_ORDER), German titles kept for the help
    expect(saved.guides.map((g) => g.key)).toEqual(['quick', 'scorers', 'clubs'])
    expect(GUIDE_ORDER.slice(0, 2)).toEqual(['quick', 'scorers'])
    expect(saved.guides[0]).toMatchObject({ lang: 'de', title: { de: 'Kurzanleitung' }, url: `${SITE}/support/guides/openvolley-quick-de.pdf` })
    const blob = await savedHelpFileBlob(saved.guides[0].url, { cachesApi })
    expect(await blob.text()).toBe('%PDF quick de')
    expect(blob.type).toBe('application/pdf')
  })

  it('again: nothing downloaded when nothing changed; a new release of one guide: that file only', async () => {
    await sync()
    site.asked.length = 0
    expect(await sync()).toMatchObject({ state: 'ok', guides: 3, downloaded: 0 })
    expect(site.asked).toEqual([`${SITE}/support/offline.json`])
    // the German guides it had stay until the English ones come
    expect((await readSavedHelpFiles({ cachesApi, lang: 'en' })).guides.map((g) => g.lang)).toEqual(['de', 'de', 'de'])
    site.change('guides', 'openvolley-quick-de.pdf', '%PDF quick de, 26.11.10')
    site.asked.length = 0
    expect(await sync()).toMatchObject({ state: 'ok', downloaded: 1 })
    expect(site.asked).toEqual([`${SITE}/support/offline.json`, `${SITE}/support/guides/openvolley-quick-de.pdf`])
    expect(await (await savedHelpFileBlob(`${SITE}/support/guides/openvolley-quick-de.pdf`, { cachesApi })).text()).toBe('%PDF quick de, 26.11.10')
  })

  it('another language: its guides come, the German ones go', async () => {
    await sync()
    const r = await sync({ lang: 'fr' })
    expect(r).toMatchObject({ state: 'ok', guides: 3 })
    expect(cachesApi.urls()).toEqual([...guideUrls(['openvolley-clubs-en.pdf', 'openvolley-quick-fr.pdf', 'openvolley-scorers-en.pdf']), `${SITE}/support/offline.json`].sort())
  })

  it('videos on: each video, poster and the language\'s subtitles; off: they are deleted, the guides stay', async () => {
    const on = await sync({ videos: true, lang: 'de-CH' })
    expect(on).toMatchObject({ state: 'ok', guides: 3, videos: 2, videosOn: true })
    expect(on.videoBytes).toBeGreaterThan(0)
    expect(cachesApi.urls().filter((u) => u.includes('/videos/'))).toEqual(['first-match.de.vtt', 'first-match.jpg', 'first-match.mp4', 'home.de.vtt', 'home.jpg', 'home.mp4'].map((f) => `${SITE}/support/videos/${f}`))
    const saved = await readSavedHelpFiles({ cachesApi, lang: 'de-CH' })
    expect(saved.videos.find((v) => v.id === 'first-match')).toMatchObject({ poster: `${SITE}/support/videos/first-match.jpg`, track: { lang: 'de', url: `${SITE}/support/videos/first-match.de.vtt` } })
    // the switch off, then a run without it
    const left = await removeHelpVideos({ cachesApi, lang: 'de' })
    expect(left).toMatchObject({ guides: 3, videos: 0 })
    expect(cachesApi.urls().some((u) => u.includes('/videos/'))).toBe(false)
    await sync({ videos: true })
    expect((await sync({ videos: false })).videos).toBe(0)
    expect(cachesApi.urls().some((u) => u.includes('/videos/'))).toBe(false)
  })

  it('a download that is not the listed file (size or SHA-256): not kept, the earlier copy stays', async () => {
    await sync()
    const list = site.list()
    // the list announces a new version, the file served is still the old one
    list.guides[2].files.de = { ...list.guides[2].files.de, sha256: 'f'.repeat(64) }
    site.setList(list)
    const r = await sync()
    expect(r).toMatchObject({ state: 'failed', reason: 'partial', failedFiles: 1, guides: 3 })
    expect(await (await savedHelpFileBlob(`${SITE}/support/guides/openvolley-quick-de.pdf`, { cachesApi })).text()).toBe('%PDF quick de')
  })

  it('no connection: not updated, what the device holds is said', async () => {
    await sync()
    site.setDown(true)
    expect(await sync()).toMatchObject({ state: 'failed', reason: 'offline', guides: 3, videos: 0 })
    // the website answers, but not with the list
    site.setDown(false)
    site.setList({ version: 99 })
    expect(await sync()).toMatchObject({ state: 'failed', reason: 'failed', guides: 3 })
  })

  it('not enough space: the videos are skipped, the guides still come', async () => {
    // 50 MB stay free after the downloads: room for the (tiny) guides of the fake site, not for its videos
    const MARGIN = 50 * 1024 * 1024
    nav = navOnline({ quota: MARGIN + 100, usage: 0 })
    const r = await sync({ videos: true })
    expect(r).toMatchObject({ state: 'failed', reason: 'quota', guides: 3, videos: 0 })
    expect(cachesApi.urls().some((u) => u.includes('/videos/'))).toBe(false)
    // not even the guides: nothing is downloaded
    nav = navOnline({ quota: MARGIN, usage: 0 })
    site.asked.length = 0
    expect(await sync({ videos: true, lang: 'en' })).toMatchObject({ state: 'failed', reason: 'quota' })
    expect(site.asked).toEqual([`${SITE}/support/offline.json`])
  })

  it('no Cache Storage (an old engine, a page on the hall\'s LAN): nothing saved, said so', async () => {
    expect(await syncHelpFiles({ cachesApi: null, fetchFn: site.fetchFn, subtle, nav })).toMatchObject({ state: 'na', reason: 'noStore', guides: 0 })
    expect(site.fetchFn).not.toHaveBeenCalled()
    expect(await readSavedHelpFiles({ cachesApi: null })).toEqual({ guides: [], videos: [], bytes: 0, at: null })
  })

  it('Cancel: stops between the files; what came before stays', async () => {
    const controller = new AbortController()
    let n = 0
    const r = await sync({ signal: controller.signal, onProgress: (done) => { n = done; if (done === 1) controller.abort() } })
    expect(r.state).toBe('cancelled')
    expect(n).toBe(1)
    expect(cachesApi.urls().filter((u) => u.endsWith('.pdf'))).toHaveLength(1)
  })
})

describe('the saved copies in the help', () => {
  it('a section\'s video as object URLs (only the parts saved); null without the video', async () => {
    await sync({ videos: true, lang: 'de' })
    let n = 0
    const url = { createObjectURL: vi.fn(() => `blob:test/${++n}`), revokeObjectURL: vi.fn() }
    const video = {
      src: `${SITE}/support/videos/home.mp4`,
      poster: `${SITE}/support/videos/home.jpg`,
      tracks: ['en', 'de', 'fr', 'it'].map((lang) => ({ lang, label: lang, src: `${SITE}/support/videos/home.${lang}.vtt` }))
    }
    const s = await savedVideoSources(video, { cachesApi, url })
    expect(s.src).toMatch(/^blob:test\//)
    expect(s.poster).toMatch(/^blob:test\//)
    // the German subtitles only (one language is saved)
    expect(s.tracks.map((tr) => tr.lang)).toEqual(['de'])
    s.revoke()
    expect(url.revokeObjectURL).toHaveBeenCalledTimes(3)
    expect(await savedVideoSources({ ...video, src: `${SITE}/support/videos/nope.mp4` }, { cachesApi, url })).toBeNull()
  })

  it('a language changed since: a guide is listed in the language it was saved in', async () => {
    await sync({ lang: 'de' })
    const saved = await readSavedHelpFiles({ cachesApi, lang: 'it' })
    expect(saved.guides.map((g) => [g.key, g.lang])).toEqual([['quick', 'de'], ['scorers', 'de'], ['clubs', 'de']])
  })

  it('sizes for people, in the app\'s units', () => {
    const t = (key, { size }) => `${size} ${key.endsWith('kb') ? 'KB' : 'MB'}`
    expect(formatBytes(164 * 1024, t, 'de')).toBe('164 KB')
    expect(formatBytes(2.5 * 1024 * 1024, t, 'de')).toBe('2,5 MB')
    expect(formatBytes(36.6e6, t, 'en')).toBe('35 MB')
    expect(formatBytes(0, t, 'en')).toBe('1 KB')
  })
})
