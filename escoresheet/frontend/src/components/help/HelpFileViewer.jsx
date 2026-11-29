import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { FileWarning, Loader2, Minus, Plus, X } from 'lucide-react'
import { IconButton } from '../../ui/IconButton.jsx'
import { savedHelpFileBlob } from '../../lib/helpFiles'
import { loadPdfjsForViewing } from '../../utils/parseRosterPdf'

// Above the help panel (3100) and its support form (3200)
const VIEWER_Z = 3300
// Fit to width, then larger (the pages scroll sideways)
const ZOOMS = [1, 1.5, 2]
// A page canvas holds at most this many pixels (Safari refuses larger
// canvases; memory on a small tablet): the sharpness gives way first
const MAX_CANVAS_PIXELS = 12 * 1000 * 1000
const MAX_PAGE_WIDTH = 960

/**
 * One page of the guide, drawn while it is near the view and released when
 * it is far (a 7-page guide at full sharpness would hold ~100 MB of canvas
 * on a tablet).
 */
function PdfPage({ pdf, number, width, label, scrollRoot }) {
  const boxRef = useRef(null)
  const canvasRef = useRef(null)
  const [ratio, setRatio] = useState(Math.SQRT2) // A4 until the page says
  const [near, setNear] = useState(number <= 2)

  useEffect(() => {
    let live = true
    pdf.getPage(number).then((page) => {
      if (!live) return
      const v = page.getViewport({ scale: 1 })
      if (v.width > 0) setRatio(v.height / v.width)
    }).catch(() => {})
    return () => { live = false }
  }, [pdf, number])

  useEffect(() => {
    const el = boxRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return undefined
    }
    const io = new IntersectionObserver(([entry]) => setNear(!!entry?.isIntersecting), { root: scrollRoot?.current || null, rootMargin: '150% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [scrollRoot])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !width) return undefined
    if (!near) {
      canvas.width = 0
      canvas.height = 0
      return undefined
    }
    let live = true
    let task = null
    ;(async () => {
      const page = await pdf.getPage(number)
      if (!live) return
      const base = page.getViewport({ scale: 1 })
      const cssW = width
      const cssH = width * (base.height / base.width)
      const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2, Math.sqrt(MAX_CANVAS_PIXELS / (cssW * cssH)))
      const viewport = page.getViewport({ scale: (cssW / base.width) * dpr })
      canvas.width = Math.floor(viewport.width)
      canvas.height = Math.floor(viewport.height)
      task = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport })
      await task.promise
      if (live) canvas.dataset.rendered = 'true'
    })().catch(() => { /* cancelled, or a page pdf.js could not draw: it stays white */ })
    return () => {
      live = false
      try { task?.cancel() } catch { /* done already */ }
      delete canvas.dataset.rendered
    }
  }, [pdf, number, width, near])

  return (
    <div
      ref={boxRef}
      className="shrink-0 bg-white shadow-sm ring-1 ring-stone-200"
      style={{ width, height: Math.round(width * ratio) }}
      data-testid="help-file-page"
    >
      <canvas ref={canvasRef} role="img" aria-label={label} className="block h-full w-full" />
    </div>
  )
}

/** The saved guide (a PDF from the device), drawn with pdf.js: the same build the PDF import uses. */
function PdfView({ blob, zoom, onPages, onFailed }) {
  const { t } = useTranslation()
  const scrollRef = useRef(null)
  const [pdf, setPdf] = useState(null)
  const [fit, setFit] = useState(0)

  useEffect(() => {
    let live = true
    let task = null
    let doc = null
    ;(async () => {
      const pdfjs = await loadPdfjsForViewing()
      const data = new Uint8Array(await blob.arrayBuffer())
      task = pdfjs.getDocument({ data, isEvalSupported: false })
      doc = await task.promise
      if (!live) return
      setPdf(doc)
      onPages?.(doc.numPages)
    })().catch((e) => {
      console.warn('[help] guide not shown:', e?.message || e)
      if (live) onFailed?.()
    })
    return () => {
      live = false
      try { task?.destroy() } catch { /* gone */ }
    }
    // the blob of this opening only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return undefined
    const measure = () => setFit(Math.max(200, Math.min(MAX_PAGE_WIDTH, el.clientWidth - 24)))
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const width = Math.round(fit * zoom)
  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-3 py-3" data-testid="help-file-pdf" data-pages={pdf?.numPages || 0}>
      {!pdf ? (
        <div className="flex h-full items-center justify-center text-sm text-stone-500">
          <Loader2 size={18} aria-hidden className="mr-2 animate-spin text-stone-400" />
          {t('offlinePrep.guides.opening')}
        </div>
      ) : (
        <div className="flex w-max min-w-full flex-col items-center gap-3">
          {Array.from({ length: pdf.numPages }, (_, i) => (
            <PdfPage
              key={i + 1}
              pdf={pdf}
              number={i + 1}
              width={width}
              scrollRoot={scrollRef}
              label={t('offlinePrep.guides.page', { page: i + 1, count: pdf.numPages })}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/** "Your first match" (or any saved help video) from the device. */
function VideoView({ file, blob }) {
  const { t } = useTranslation()
  const [urls, setUrls] = useState(null)
  useEffect(() => {
    let live = true
    const made = []
    const object = (b) => {
      const u = URL.createObjectURL(b)
      made.push(u)
      return u
    }
    ;(async () => {
      const poster = file.poster ? await savedHelpFileBlob(file.poster) : null
      const track = file.track?.url ? await savedHelpFileBlob(file.track.url) : null
      if (!live) return
      setUrls({ src: object(blob), poster: poster ? object(poster) : undefined, track: track ? object(track) : null })
    })().catch(() => { if (live) setUrls({ src: object(blob) }) })
    return () => {
      live = false
      for (const u of made) { try { URL.revokeObjectURL(u) } catch { /* gone */ } }
    }
  }, [file, blob])
  if (!urls) return null
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-stone-900 p-2">
      <video
        data-testid="help-file-video"
        className="max-h-full max-w-full rounded-lg"
        controls
        playsInline
        preload="metadata"
        src={urls.src}
        poster={urls.poster}
        aria-label={t('contextHelp.videoLabel', { section: file.title })}
      >
        {urls.track && <track kind="subtitles" srcLang={file.track.lang} label={file.track.label || file.track.lang} src={urls.track} default />}
      </video>
    </div>
  )
}

/**
 * A guide or video saved on this device (lib/helpFiles.js), full screen over
 * the help, read from the device only (works offline). Escape, the × and
 * Android's Back (data-modal-close) close it and leave the help open.
 * `file`: { kind: 'pdf'|'video', url, title, poster?, track? }.
 */
export default function HelpFileViewer({ file, onClose }) {
  const { t } = useTranslation()
  const titleId = useId()
  const rootRef = useRef(null)
  const [blob, setBlob] = useState(undefined) // undefined: reading, null: not on the device
  const [failed, setFailed] = useState(false)
  const [pages, setPages] = useState(0)
  const [zoomIndex, setZoomIndex] = useState(0)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    let live = true
    savedHelpFileBlob(file.url).then((b) => { if (live) setBlob(b) }).catch(() => { if (live) setBlob(null) })
    return () => { live = false }
  }, [file.url])

  // Escape closes the viewer only (the help panel under it listens on the document)
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onCloseRef.current?.()
    }
    window.addEventListener('keydown', onKey, true)
    const before = typeof document !== 'undefined' ? document.activeElement : null
    rootRef.current?.focus?.()
    return () => {
      window.removeEventListener('keydown', onKey, true)
      try { before?.focus?.() } catch { /* gone */ }
    }
  }, [])

  const isPdf = file.kind === 'pdf'
  const zoom = ZOOMS[zoomIndex]
  const node = (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="help-file-viewer"
      data-kind={file.kind}
      className="ov-kit fixed inset-0 flex flex-col bg-stone-100 text-stone-800 outline-none"
      style={{ zIndex: VIEWER_Z }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-stone-200 bg-white px-3 py-2">
        <div className="min-w-0 flex-1">
          <div id={titleId} className="truncate text-sm font-bold text-stone-900">{file.title}</div>
          <div className="text-[11px] font-medium text-stone-500 tabular-nums">
            {isPdf
              ? (pages ? t('offlinePrep.guides.pages', { count: pages }) : ' ')
              : t('offlinePrep.guides.video')}
            {' · '}{t('offlinePrep.guides.fromDevice')}
          </div>
        </div>
        {isPdf && (
          <div className="flex shrink-0 items-center gap-1" role="group" aria-label={t('offlinePrep.guides.zoom')}>
            <IconButton icon={Minus} label={t('offlinePrep.guides.zoomOut')} onClick={() => setZoomIndex((i) => Math.max(0, i - 1))} disabled={zoomIndex === 0} />
            <span className="w-11 text-center text-xs tabular-nums text-stone-600" aria-live="polite">{`${Math.round(zoom * 100)} %`}</span>
            <IconButton icon={Plus} label={t('offlinePrep.guides.zoomIn')} onClick={() => setZoomIndex((i) => Math.min(ZOOMS.length - 1, i + 1))} disabled={zoomIndex === ZOOMS.length - 1} />
          </div>
        )}
        {/* data-modal-close: Android's Back closes the viewer with it (appLifecycle.js) */}
        <IconButton variant="close" label={t('modal.close', 'Close')} icon={X} onClick={() => onCloseRef.current?.()} data-modal-close="" data-testid="help-file-close" />
      </div>
      {blob === undefined ? (
        <div className="flex flex-1 items-center justify-center"><Loader2 size={20} aria-hidden className="animate-spin text-stone-400" /></div>
      ) : !blob || failed ? (
        <div className="flex flex-1 items-center justify-center p-6" data-testid="help-file-missing">
          <p className="m-0 flex max-w-sm items-start gap-2 text-sm text-stone-600">
            <FileWarning size={18} aria-hidden className="mt-0.5 shrink-0 text-stone-400" />
            {t(blob ? 'offlinePrep.guides.notShown' : 'offlinePrep.guides.gone')}
          </p>
        </div>
      ) : isPdf ? (
        <PdfView blob={blob} zoom={zoom} onPages={setPages} onFailed={() => setFailed(true)} />
      ) : (
        <VideoView file={file} blob={blob} />
      )}
    </div>
  )
  return typeof document !== 'undefined' ? createPortal(node, document.body) : node
}

