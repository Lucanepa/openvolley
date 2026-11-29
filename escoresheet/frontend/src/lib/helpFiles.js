/**
 * The guides and help videos on the device (owner 28./29.11.2026): "Prepare
 * for offline" also saves the guide PDFs in the app's language, as an extra
 * (never counted as missing), and, only when its switch is on (off by
 * default, remembered), the help videos with their posters and the
 * language's subtitles. They then open from the help without internet: the
 * guides in the help's "Guides" list (components/help/OfflineGuides.jsx), the
 * videos in their help section (ContextualHelpPanel), "Your first match" in
 * the list too.
 *
 * Where they come from: the website (openvolley.app, repository
 * openvolley_home), whose build lists them in /support/offline.json, each file
 * with its size and SHA-256. The app reads them from its own origin
 * (app.openvolley.app; the Android, iOS and desktop apps): the website sends
 * Access-Control-Allow-Origin: * on these public files, and they are asked for
 * without cookies (credentials 'omit'), no preflight.
 *
 * Where they go: the Cache Storage cache HELP_FILES_CACHE, each file under its
 * address on openvolley.app (also when it was fetched from elsewhere: tests),
 * with its SHA-256 in the stored answer's x-ov-sha256 header, and the list it
 * was saved from under the list's own address. Cache Storage is site data of
 * the app's origin, kept with the matches in IndexedDB: on the web next to the
 * service worker's caches, in the Android and iOS apps in their WebView's data,
 * in the desktop app in its window's (http://localhost:5173). Where it is
 * missing (an old engine, a page that is not a secure context such as a hall
 * tablet served by the desktop app over the LAN) nothing is saved: 'na'.
 *
 * Light: the list is asked for on every Prepare (17 KB); a file is downloaded
 * only when its SHA-256 differs from the saved copy's (a new release of a
 * guide, a re-recorded video), each download is checked against the list's
 * size and SHA-256 before it is kept, and what is no longer wanted (another
 * language's guides after a language change, the videos once switched off, a
 * guide the website dropped) is deleted. Before downloading, the browser's
 * storage estimate is asked: the videos are skipped when they would not fit.
 *
 * No personal data: public files of the website, the same for everyone.
 * Not removed at sign-out (nothing of the account in them); "Clear cache"
 * (Options) removes them with every other cache.
 */

import i18n from 'i18next'
import { VIDEO_BASE, VIDEO_LANGUAGES, videoLanguage } from '../components/help/helpSections.js'

export const HELP_FILES_CACHE = 'ov-help-files'
/** The website: the files' addresses (and the cache's keys). */
export const HELP_SITE = new URL(VIDEO_BASE).origin
export const OFFLINE_LIST_PATH = '/support/offline.json'
export const GUIDES_PATH = '/support/guides/'
export const VIDEOS_PATH = '/support/videos/'
/** localStorage: the videos' switch in Prepare for offline ('1' = on; off by default). */
export const HELP_VIDEOS_KEY = 'ov:offlineVideos'
/** Same-tab notice: what the device holds changed (a sync, the videos removed). */
export const HELP_FILES_CHANGED_EVENT = 'ov-help-files-changed'
/** The languages of the website's guides; de-CH reads the German ones. */
export const GUIDE_LANGUAGES = ['de', 'en', 'fr', 'it']
/** The guides in the help's list: the scorer's first. A guide the website adds later goes last. */
export const GUIDE_ORDER = ['quick', 'scorers', 'referees', 'localServer', 'clubs']
// a file the website may publish (Cloudflare Pages takes at most 25 MiB)
const MAX_FILE_BYTES = 25 * 1024 * 1024
// left free on the device after the downloads
const FREE_MARGIN_BYTES = 50 * 1024 * 1024
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const SHA_HEADER = 'x-ov-sha256'
const TYPES = { pdf: 'application/pdf', mp4: 'video/mp4', jpg: 'image/jpeg', jpeg: 'image/jpeg', vtt: 'text/vtt; charset=utf-8' }

// Where the files are downloaded from: the website, or (the end-to-end
// check of a production build) a local copy of it. The cache keys stay the
// website's addresses either way.
const FETCH_SITE = (() => {
  try { return String(import.meta.env?.VITE_HELP_SITE || '').replace(/\/+$/, '') || HELP_SITE } catch { return HELP_SITE }
})()

const aborted = (signal) => !!signal?.aborted
const globalCaches = () => (typeof caches !== 'undefined' ? caches : null)
const globalFetch = () => (typeof fetch === 'function' ? fetch : null)
const globalSubtle = () => (typeof crypto !== 'undefined' && crypto?.subtle ? crypto.subtle : null)
const globalNav = () => (typeof navigator !== 'undefined' ? navigator : undefined)
const localStore = () => { try { return window.localStorage } catch { return null } }

function notify () {
  try { window.dispatchEvent(new Event(HELP_FILES_CHANGED_EVENT)) } catch { /* no window */ }
}

/** Whether this page can keep the guides and videos at all (Cache Storage). */
export const hasHelpFilesStore = () => !!globalCaches()

/** The videos' switch (off unless switched on). */
export function wantsHelpVideos (storage = localStore()) {
  try { return storage?.getItem(HELP_VIDEOS_KEY) === '1' } catch { return false }
}

export function setWantsHelpVideos (on, storage = localStore()) {
  try {
    if (on) storage?.setItem(HELP_VIDEOS_KEY, '1')
    else storage?.removeItem(HELP_VIDEOS_KEY)
  } catch { /* storage blocked: the switch is off again next time */ }
}

/** The guides' language for the app's language: de-CH reads German, a language the website has none in English. */
export function guideLanguage (lng) {
  const base = String(lng || '').split('-')[0].toLowerCase()
  return GUIDE_LANGUAGES.includes(base) ? base : 'en'
}

const currentLanguage = () => {
  try { return i18n.resolvedLanguage || i18n.language || 'en' } catch { return 'en' }
}

/** A guide's or video's address on the website (the cache key). */
export const guideUrl = (file, site = HELP_SITE) => `${site}${GUIDES_PATH}${file}`
export const videoFileUrl = (file, site = HELP_SITE) => `${site}${VIDEOS_PATH}${file}`
export const offlineListUrl = (site = HELP_SITE) => `${site}${OFFLINE_LIST_PATH}`

function cleanFile (f) {
  if (!f || typeof f !== 'object') return null
  const { file, bytes, sha256 } = f
  if (typeof file !== 'string' || !SAFE_NAME.test(file) || file.includes('..')) return null
  if (!Number.isInteger(bytes) || bytes <= 0 || bytes > MAX_FILE_BYTES) return null
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) return null
  return { file, bytes, sha256 }
}

const cleanTitle = (title) => Object.fromEntries(Object.entries(title && typeof title === 'object' ? title : {})
  .filter(([k, v]) => /^[a-z]{2}$/.test(k) && typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim().slice(0, 200)]))

/**
 * The website's list (/support/offline.json) as { guides, videos }, with only
 * what can be used: file names without a path, sizes, SHA-256 in hex. null
 * when it is not such a list.
 */
export function parseOfflineList (json) {
  if (!json || typeof json !== 'object' || json.version !== 1) return null
  const guides = []
  for (const g of Array.isArray(json.guides) ? json.guides : []) {
    if (!g || typeof g.key !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(g.key)) continue
    const files = {}
    for (const [lang, f] of Object.entries(g.files && typeof g.files === 'object' ? g.files : {})) {
      const clean = /^[a-z]{2}$/.test(lang) ? cleanFile(f) : null
      if (clean) files[lang] = clean
    }
    if (Object.keys(files).length) guides.push({ key: g.key, title: cleanTitle(g.title), files })
  }
  const videos = []
  for (const v of Array.isArray(json.videos) ? json.videos : []) {
    if (!v || typeof v.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(v.id)) continue
    const video = cleanFile(v.video)
    if (!video) continue
    const tracks = {}
    for (const [lang, f] of Object.entries(v.tracks && typeof v.tracks === 'object' ? v.tracks : {})) {
      const clean = /^[a-z]{2}$/.test(lang) ? cleanFile(f) : null
      if (clean) tracks[lang] = clean
    }
    videos.push({
      id: v.id,
      title: cleanTitle(v.title),
      durationSec: Number.isFinite(v.durationSec) ? v.durationSec : null,
      width: Number.isInteger(v.width) ? v.width : null,
      height: Number.isInteger(v.height) ? v.height : null,
      video,
      poster: cleanFile(v.poster),
      tracks
    })
  }
  return { version: 1, guides, videos }
}

/** The file of a guide for `lang`: its own language, else English, else the first it has. */
export function guideFileFor (guide, lang) {
  const want = guideLanguage(lang)
  const order = [want, 'en', ...Object.keys(guide.files)]
  for (const l of order) if (guide.files[l]) return { lang: l, ...guide.files[l] }
  return null
}

/** A video's subtitle track for `lang` (the help's rule: de-CH reads German), else English. */
export function trackFor (video, lang) {
  const want = videoLanguage(lang)
  for (const l of [want, 'en', ...Object.keys(video.tracks)]) if (video.tracks[l]) return { lang: l, ...video.tracks[l] }
  return null
}

/**
 * What the device should hold: each guide in `lang` (else English) and, with
 * `videos`, every video with its poster and its subtitles in `lang`.
 * [{ kind: 'guide'|'video'|'poster'|'track', id, lang?, url, from, file, bytes, sha256 }]
 * (url: the cache key on the website; from: where it is downloaded).
 */
export function wantedHelpFiles (list, { lang, videos = false, site = HELP_SITE, fetchSite = FETCH_SITE } = {}) {
  const out = []
  for (const g of list?.guides || []) {
    const f = guideFileFor(g, lang)
    if (f) out.push({ kind: 'guide', id: g.key, lang: f.lang, url: guideUrl(f.file, site), from: guideUrl(f.file, fetchSite), file: f.file, bytes: f.bytes, sha256: f.sha256 })
  }
  if (videos) {
    for (const v of list?.videos || []) {
      const add = (kind, f, extra = {}) => {
        if (f) out.push({ kind, id: v.id, url: videoFileUrl(f.file, site), from: videoFileUrl(f.file, fetchSite), file: f.file, bytes: f.bytes, sha256: f.sha256, ...extra })
      }
      add('video', v.video)
      add('poster', v.poster)
      const track = trackFor(v, lang)
      if (track) add('track', track, { lang: track.lang })
    }
  }
  return out
}

/** The videos' bytes in `list` for `lang` (the switch says how much they take). */
export function videoBytesOf (list, lang) {
  return wantedHelpFiles(list, { lang, videos: true }).filter((f) => f.kind !== 'guide').reduce((n, f) => n + f.bytes, 0)
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const typeOf = (file) => TYPES[String(file).split('.').pop().toLowerCase()] || 'application/octet-stream'

async function openCache (cachesApi) {
  try { return await cachesApi.open(HELP_FILES_CACHE) } catch { return null }
}

/** The saved copies: Map(url -> { sha256, bytes }). */
async function savedEntries (cache) {
  const out = new Map()
  let keys = []
  try { keys = await cache.keys() } catch { return out }
  for (const req of keys) {
    const url = typeof req === 'string' ? req : req.url
    let res = null
    try { res = await cache.match(req) } catch { res = null }
    if (!res) continue
    out.set(url, { sha256: res.headers.get(SHA_HEADER) || '', bytes: Number(res.headers.get('content-length')) || 0 })
  }
  return out
}

async function readSavedList (cache, site = HELP_SITE) {
  try {
    const res = await cache.match(offlineListUrl(site))
    return res ? parseOfflineList(await res.json()) : null
  } catch {
    return null
  }
}

/**
 * What the device holds, in `lang`: { guides: [{ key, title, lang, url, bytes }],
 * videos: [{ id, title, durationSec, width, height, url, bytes, poster, track }],
 * bytes, at }. A guide saved in another language than `lang` (the app's
 * language changed since) is listed in the language it has. Empty without
 * Cache Storage or before the first save.
 */
export async function readSavedHelpFiles ({ lang = currentLanguage(), cachesApi = globalCaches(), site = HELP_SITE } = {}) {
  const empty = { guides: [], videos: [], bytes: 0, at: null }
  if (!cachesApi) return empty
  let cache = null
  try {
    if (typeof cachesApi.has === 'function' && !(await cachesApi.has(HELP_FILES_CACHE))) return empty
    cache = await openCache(cachesApi)
  } catch { return empty }
  if (!cache) return empty
  const list = await readSavedList(cache, site)
  if (!list) return empty
  const saved = await savedEntries(cache)
  let at = null
  try { at = (await cache.match(offlineListUrl(site)))?.headers.get('x-ov-saved-at') || null } catch { at = null }
  const sizeOf = (url, fallback) => saved.get(url)?.bytes || fallback
  const guides = []
  for (const g of list.guides) {
    const want = guideFileFor(g, lang)
    const order = [want?.lang, 'en', ...Object.keys(g.files)].filter(Boolean)
    const l = order.find((x) => g.files[x] && saved.has(guideUrl(g.files[x].file, site)))
    if (!l) continue
    const url = guideUrl(g.files[l].file, site)
    guides.push({ key: g.key, title: g.title, lang: l, url, bytes: sizeOf(url, g.files[l].bytes) })
  }
  guides.sort((a, b) => rank(a.key) - rank(b.key))
  const videos = []
  for (const v of list.videos) {
    const url = videoFileUrl(v.video.file, site)
    if (!saved.has(url)) continue
    const poster = v.poster && saved.has(videoFileUrl(v.poster.file, site)) ? videoFileUrl(v.poster.file, site) : null
    const trackEntry = [trackFor(v, lang), ...Object.entries(v.tracks).map(([l, f]) => ({ lang: l, ...f }))]
      .find((tr) => tr && saved.has(videoFileUrl(tr.file, site)))
    videos.push({
      id: v.id,
      title: v.title,
      durationSec: v.durationSec,
      width: v.width,
      height: v.height,
      url,
      bytes: sizeOf(url, v.video.bytes),
      poster,
      track: trackEntry ? { lang: trackEntry.lang, url: videoFileUrl(trackEntry.file, site) } : null
    })
  }
  let bytes = 0
  for (const [url, e] of saved) if (url !== offlineListUrl(site)) bytes += e.bytes
  return { guides, videos, bytes, at }
}

const rank = (key) => {
  const i = GUIDE_ORDER.indexOf(key)
  return i < 0 ? GUIDE_ORDER.length : i
}

const summaryOf = (saved) => ({ guides: saved.guides.length, videos: saved.videos.length, bytes: saved.bytes })

async function askPersist (nav) {
  try {
    if (await nav?.storage?.persisted?.()) return true
    return (await nav?.storage?.persist?.()) ?? null
  } catch {
    return null
  }
}

/** Free bytes in the origin's storage quota, or Infinity when the browser does not say. */
async function freeBytes (nav) {
  try {
    const est = await nav?.storage?.estimate?.()
    if (!est || !Number.isFinite(est.quota) || !Number.isFinite(est.usage)) return Infinity
    return Math.max(0, est.quota - est.usage)
  } catch {
    return Infinity
  }
}

/**
 * Bring the device's guides (and, with `videos`, the help videos) to the
 * website's list: download the changed files, check them, keep them, delete
 * what is not wanted any more. Never throws.
 * `onProgress(done, total)`: the files to download.
 * @returns {Promise<{ state: 'ok'|'failed'|'na'|'cancelled', reason?: string,
 *   guides: number, videos: number, bytes: number, videosOn: boolean,
 *   videoBytes?: number, downloaded?: number, failedFiles?: number }>}
 *   reason: 'noStore' (na), 'offline' | 'failed' (the list not read),
 *   'quota' (not enough space: the videos, or everything, skipped), 'partial'
 *   (some files not loaded: the earlier copies stay).
 */
export async function syncHelpFiles ({
  lang = currentLanguage(),
  videos = wantsHelpVideos(),
  signal,
  onProgress,
  cachesApi = globalCaches(),
  fetchFn = globalFetch(),
  subtle = globalSubtle(),
  nav = globalNav(),
  site = HELP_SITE,
  fetchSite = FETCH_SITE,
  now = () => new Date()
} = {}) {
  const videosOn = !!videos
  if (!cachesApi || !subtle || !fetchFn) return { state: 'na', reason: 'noStore', guides: 0, videos: 0, bytes: 0, videosOn }
  const cache = await openCache(cachesApi)
  if (!cache) return { state: 'na', reason: 'noStore', guides: 0, videos: 0, bytes: 0, videosOn }
  const held = async () => summaryOf(await readSavedHelpFiles({ lang, cachesApi, site }))
  const ask = { mode: 'cors', credentials: 'omit', cache: 'no-cache', ...(signal ? { signal } : {}) }

  // the website's list of files
  let list = null
  try {
    const res = await fetchFn(offlineListUrl(fetchSite), ask)
    if (!res?.ok) throw Object.assign(new Error(String(res?.status)), { server: true })
    list = parseOfflineList(await res.json())
    if (!list) throw Object.assign(new Error('not the list'), { server: true })
  } catch (e) {
    if (aborted(signal)) return { state: 'cancelled', ...(await held()), videosOn }
    // a request that did not reach the website: no connection; an answer that was not the list: the website's fault
    return { state: 'failed', reason: e?.server ? 'failed' : 'offline', ...(await held()), videosOn }
  }
  await askPersist(nav)

  const wanted = wantedHelpFiles(list, { lang, videos: videosOn, site, fetchSite })
  const videoBytes = videoBytesOf(list, lang)
  const saved = await savedEntries(cache)
  const present = new Set(saved.keys())
  let toFetch = wanted.filter((f) => saved.get(f.url)?.sha256 !== f.sha256)
  let reason = null
  const need = (files) => files.reduce((n, f) => n + f.bytes, 0)
  const free = await freeBytes(nav)
  const guidesToFetch = toFetch.filter((f) => f.kind === 'guide')
  if (need(toFetch) > 0 && free < need(toFetch) + FREE_MARGIN_BYTES) {
    // the guides alone if they fit (the videos are the big part), else nothing
    toFetch = free < need(guidesToFetch) + FREE_MARGIN_BYTES ? [] : guidesToFetch
    reason = 'quota'
  }

  // the downloads: one at a time, each checked before it is kept
  let done = 0
  let failedFiles = 0
  const total = toFetch.length
  if (total) onProgress?.(0, total)
  for (const f of toFetch) {
    if (aborted(signal)) break
    try {
      const res = await fetchFn(f.from, ask)
      if (!res?.ok) throw new Error(String(res?.status))
      const buf = await res.arrayBuffer()
      if (buf.byteLength !== f.bytes) throw new Error('size')
      if (hex(await subtle.digest('SHA-256', buf)) !== f.sha256) throw new Error('sha256')
      await cache.put(f.url, new Response(buf, {
        status: 200,
        headers: { 'content-type': typeOf(f.file), 'content-length': String(f.bytes), [SHA_HEADER]: f.sha256 }
      }))
      present.add(f.url)
    } catch (e) {
      if (aborted(signal)) break
      if (e?.name === 'QuotaExceededError') reason = 'quota'
      failedFiles++
      console.warn('[helpFiles] not saved:', f.file, e?.message || e)
    }
    done++
    onProgress?.(done, total)
  }
  if (aborted(signal)) {
    notify()
    return { state: 'cancelled', ...(await held()), videosOn, videoBytes }
  }

  // what is not wanted any more goes (another language, the videos switched
  // off, a file the website dropped); a wanted file whose new version did not
  // come stays in its earlier version, and a guide whose file in the new
  // language did not come keeps the one it had
  const keep = new Set([...wanted.map((f) => f.url), offlineListUrl(site)])
  for (const g of list.guides) {
    const f = guideFileFor(g, lang)
    if (f && !present.has(guideUrl(f.file, site))) for (const x of Object.values(g.files)) keep.add(guideUrl(x.file, site))
  }
  for (const url of saved.keys()) {
    if (!keep.has(url)) {
      try { await cache.delete(url) } catch { /* stays until the next run */ }
    }
  }
  try {
    await cache.put(offlineListUrl(site), new Response(JSON.stringify(list), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-ov-saved-at': now().toISOString() }
    }))
  } catch { /* the files stay; the help lists them after the next run */ }
  notify()

  const summary = await held()
  const result = { ...summary, videosOn, videoBytes, downloaded: done - failedFiles }
  if (failedFiles) return { state: 'failed', reason: reason || 'partial', failedFiles, ...result }
  if (reason) return { state: 'failed', reason, ...result }
  return { state: 'ok', ...result }
}

/** The videos' switch turned off: their files (videos, posters, subtitles) deleted. Resolves what stays. */
export async function removeHelpVideos ({ cachesApi = globalCaches(), lang = currentLanguage(), site = HELP_SITE } = {}) {
  if (!cachesApi) return { guides: 0, videos: 0, bytes: 0 }
  const cache = await openCache(cachesApi)
  if (cache) {
    let keys = []
    try { keys = await cache.keys() } catch { keys = [] }
    for (const req of keys) {
      const url = typeof req === 'string' ? req : req.url
      if (url.startsWith(`${site}${VIDEOS_PATH}`)) {
        try { await cache.delete(req) } catch { /* tried again by the next Prepare */ }
      }
    }
  }
  notify()
  return summaryOf(await readSavedHelpFiles({ cachesApi, lang, site }))
}

/** A saved file as a Blob, or null. */
export async function savedHelpFileBlob (url, { cachesApi = globalCaches() } = {}) {
  if (!cachesApi || !url) return null
  try {
    const cache = await openCache(cachesApi)
    const res = cache ? await cache.match(url) : null
    return res ? await res.blob() : null
  } catch {
    return null
  }
}

/**
 * A help section's video (helpSections.js sectionVideo) from the device, as
 * object URLs: { src, poster, tracks, revoke } (only the parts that are
 * saved; tracks labelled as in VIDEO_LANGUAGES), or null when the video
 * itself is not saved.
 */
export async function savedVideoSources (video, { cachesApi = globalCaches(), url = (typeof URL !== 'undefined' ? URL : null) } = {}) {
  if (!video?.src || !url?.createObjectURL) return null
  const src = await savedHelpFileBlob(video.src, { cachesApi })
  if (!src) return null
  const made = []
  const object = (blob) => {
    const u = url.createObjectURL(blob)
    made.push(u)
    return u
  }
  const poster = video.poster ? await savedHelpFileBlob(video.poster, { cachesApi }) : null
  const tracks = []
  for (const tr of video.tracks || []) {
    const blob = await savedHelpFileBlob(tr.src, { cachesApi })
    if (blob) tracks.push({ ...tr, label: tr.label || VIDEO_LANGUAGES.find((v) => v.lang === tr.lang)?.label || tr.lang, src: object(blob) })
  }
  return {
    src: object(src),
    poster: poster ? object(poster) : null,
    tracks,
    revoke: () => { for (const u of made) { try { url.revokeObjectURL(u) } catch { /* gone */ } } }
  }
}

/**
 * A size for people: "164 KB", "2.5 MB" (binary units, as the app's other
 * sizes), the number in the app's language. `t`: the size words
 * (offlinePrep.size.kb / mb; fr "Ko" / "Mo").
 */
export function formatBytes (bytes, t, lng = currentLanguage()) {
  const n = Math.max(0, Number(bytes) || 0)
  const fmt = (v, digits) => {
    try { return new Intl.NumberFormat(lng, { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(v) } catch { return String(Math.round(v)) }
  }
  if (n < 1024 * 1024) return t('offlinePrep.size.kb', { size: fmt(Math.max(1, Math.round(n / 1024)), 0) })
  const mb = n / (1024 * 1024)
  return t('offlinePrep.size.mb', { size: fmt(mb, mb < 10 ? 1 : 0) })
}
