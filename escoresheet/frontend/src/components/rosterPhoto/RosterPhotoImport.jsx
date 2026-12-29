import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Camera, Image as ImageIcon, RotateCw, ScanText, Smartphone } from 'lucide-react'
import KitModal from '../manage/KitModal'
import { Button, Banner, ProgressBar, SegmentedControl } from '../../ui'
import { importedRosterOf } from '../../domain/importedRoster'
import { canvasBlob, guessCorners, loadPhoto, rotateCorners, scanPage } from '../../utils/rosterPhoto/scan'
import { withSavedTeamNames } from '../../utils/rosterPhoto/savedTeamNames'
import { logPhotoRead } from '../../utils/rosterPhoto/photoReadLog'
import { LIST_LANGUAGES, ocrLangsFor } from '../../utils/rosterPhoto/ocrFiles'
import PhotoCropStep from './PhotoCropStep'
import PhonePhotoPanel, { usePhonePhotoBase } from './PhonePhotoPanel'

/**
 * "Photo of the list" in Match Setup (docs/roster-photo-spec.md, plan A):
 * a photo of an Einsatzliste (taken now, or a picture on the device), its
 * corners set, the page read on this device (utils/rosterPhoto), and the
 * rows handed straight to onApply(roster, { readMs }) (MatchSetup
 * applyImportedRoster: the PDF import's own way): the scorer checks and fixes
 * them in the roster itself, where the fields the reading was unsure of are
 * marked, and an Undo is offered (owner 27.11.2026: "just already import them
 * in the official roster and fix there"; no check screen). Cancel before the
 * reading ends changes nothing. The photo stays in memory only; the dialog
 * lets go of it on close.
 *
 * Steps: source → (loading) → crop → reading, or error.
 */
/**
 * "12 s elapsed · about 8 s left": the time left is estimated from the bar (elapsed
 * time × what is left ÷ what is done), once a tenth is done; before that the elapsed
 * time alone.
 */
export function readingTime (elapsedMs, share, t) {
  const elapsed = Math.floor(Math.max(0, elapsedMs) / 1000)
  if (!(share >= 0.1) || share >= 1) return t('rosterPhoto.reading.elapsed', { elapsed })
  const left = Math.max(1, Math.round((elapsedMs * (1 - share) / share) / 1000))
  return t('rosterPhoto.reading.elapsedLeft', { elapsed, left })
}

// The list's languages by their own names (they fit four in a row on a phone), "other" in the app's
const LANGUAGE_NAMES = { de: 'Deutsch', fr: 'Français', it: 'Italiano' }

/**
 * The list's language, picked before the photo (owner 27.11.2026): nothing
 * chosen at first, never from the device's or the app's language, never
 * remembered (a conscious pick each time); the reading uses its languages
 * only (ocrFiles.js ocrLangsFor), fewer and faster. Until one is picked, the
 * hint says why the photo buttons wait.
 */
export function ListLanguageChoice ({ value, onChange, side }) {
  const { t } = useTranslation()
  const label = t('rosterPhoto.lang.label')
  return (
    <div className="flex flex-col gap-1.5" data-testid={`roster-photo-lang-${side}`}>
      <span className="text-xs font-medium text-stone-600">{label}</span>
      <SegmentedControl
        ariaLabel={label}
        className="[&_button]:px-1.5"
        value={value}
        onChange={onChange}
        options={LIST_LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] || t('rosterPhoto.lang.other'), testId: `roster-photo-lang-${side}-${l}` }))}
      />
      {!value && <p className="m-0 text-xs text-stone-500" data-testid={`roster-photo-lang-hint-${side}`}>{t('rosterPhoto.lang.hint')}</p>}
    </div>
  )
}

// The bar's top while reading: 100 % only together with the check screen (owner 27.11:
// "100 % = finished"); ocr.js reports at most OCR_LAST_SHARE (0.98) itself.
const READ_CAP = 0.98

// entry 'sources' (Match setup's Roster import › Photo): "Take a photo" and "Choose a
// picture" in place of the one button, each opening its source at once (no source step)
export default function RosterPhotoImport ({ side, teamLabel, savedTeam = null, disabled = false, onApply, entry = 'button' }) {
  const { t } = useTranslation()
  const [step, setStep] = useState(null)
  const [photo, setPhoto] = useState(null) // { canvas, url }
  const [corners, setCorners] = useState(null)
  const [progress, setProgress] = useState({ share: 0, phase: 'prepare' })
  const [error, setError] = useState(null)
  // how long the reading takes (owner 27.11, for testers' notes): its start and the
  // time shown while it runs (the total goes with the roster to the roster's banner)
  const readStartRef = useRef(0)
  const [elapsedMs, setElapsedMs] = useState(0)
  const cameraRef = useRef(null)
  const fileRef = useRef(null)
  const readingRef = useRef(null) // the AbortController of the reading under way
  // the list's language (ListLanguageChoice): none until the scorer picks one
  const [lang, setLang] = useState(null)
  // the recognition started ahead (ocr.js startOcrEngine) with the list's languages: a promise of it
  const engineRef = useRef(null)
  const engineLangRef = useRef(null)

  // The recognition starts while the scorer takes the photo and drags its
  // corners: "Read the list" then does not wait for it (seconds on a slow
  // tablet). Ended when the dialog closes or the list is read, and while the
  // page is hidden (the camera app in front: its memory back, so the phone
  // does not end the page meanwhile); started again when the photo comes.
  const startEngine = (forLang = lang) => {
    // (no language yet: nothing to start; another language: the one started goes)
    if (!forLang) return
    if (engineRef.current && engineLangRef.current === forLang) return
    endEngine()
    engineLangRef.current = forLang
    engineRef.current = import('../../utils/rosterPhoto/ocr').then(({ startOcrEngine }) => startOcrEngine({ langs: ocrLangsFor(forLang) }))
    engineRef.current.catch(() => { engineRef.current = null })
  }
  function endEngine () {
    const was = engineRef.current
    engineRef.current = null
    engineLangRef.current = null
    was?.then((engine) => engine.terminate(), () => {})
  }
  const dropPhoto = () => setPhoto((prev) => { if (prev?.url) URL.revokeObjectURL(prev.url); return null })
  const close = () => {
    readingRef.current?.abort()
    readingRef.current = null
    endEngine()
    dropPhoto()
    setError(null)
    setStep(null)
    // the next photo import starts with no language (owner: a conscious pick each time)
    setLang(null)
  }
  useEffect(() => () => { readingRef.current?.abort(); endEngine() }, [])
  useEffect(() => {
    if (step !== 'source' && step !== 'phone' && step !== 'loading' && step !== 'crop') return undefined
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') startEngine(lang)
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') endEngine()
      else startEngine(lang)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [step, lang])
  useEffect(() => () => { if (photo?.url) URL.revokeObjectURL(photo.url) }, [photo])

  const onFile = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) openPhoto(file)
  }
  const openPhoto = async (file) => {
    setStep('loading')
    try {
      const canvas = await loadPhoto(file)
      const url = URL.createObjectURL(await canvasBlob(canvas, 'image/jpeg', 0.85))
      dropPhoto()
      setPhoto({ canvas, url })
      setCorners(guessCorners(canvas))
      setStep('crop')
    } catch (err) {
      console.warn('[RosterPhoto] photo not opened:', err?.message)
      setError('photo-unreadable')
      setStep('error')
    }
  }

  const read = async () => {
    const controller = new AbortController()
    readingRef.current?.abort()
    readingRef.current = controller
    setStep('reading')
    setProgress({ share: 0, phase: 'prepare' })
    readStartRef.current = performance.now()
    setElapsedMs(0)
    // let the dialog show the reading step before the page's pixels keep the device busy
    await new Promise((resolve) => setTimeout(resolve, 40))
    // (the one started ahead, else one now; ended after the reading either way)
    startEngine()
    const enginePromise = engineRef.current
    engineRef.current = null
    let engine = null
    // what the reading notes for the activity log (counts and times only: photoReadLog)
    const stats = { workers: 0, turned: false }
    const readLang = lang
    try {
      const page = scanPage(photo.canvas, corners)
      const { readRosterPhoto } = await import('../../utils/rosterPhoto/ocr')
      engine = await enginePromise?.catch(() => null)
      const result = await readRosterPhoto(page, {
        engine,
        langs: ocrLangsFor(readLang),
        signal: controller.signal,
        stats,
        // one bar for the whole reading (shares in ocr.js): the page, then each step after it;
        // it never reaches 100 % before the list is read (owner 27.11: "100 % = finished")
        onProgress: (share, status) => {
          if (controller.signal.aborted) return
          setProgress({ share: Math.min(share, READ_CAP), phase: status === 'reading marks' ? 'marks' : 'read' })
        }
      })
      if (controller.signal.aborted) return
      const shown = withSavedTeamNames(result, savedTeam)
      setProgress({ share: 1, phase: 'marks' })
      const took = Math.round(performance.now() - readStartRef.current)
      console.info('[RosterPhoto] read in', took, 'ms')
      // the time and counts in the activity log (owner 27.11), never what was read
      logPhotoRead({ ms: took, outcome: 'ok', roster: shown, stats, lang: readLang })
      // straight into the roster: checked and fixed there (no check screen)
      const roster = importedRosterOf(shown, 'ocr')
      readingRef.current = null
      close()
      onApply?.(roster, { readMs: took })
    } catch (err) {
      if (controller.signal.aborted || err?.code === 'ocr-cancelled') return
      console.warn('[RosterPhoto] reading failed:', err?.code || err?.message)
      const code = err?.code || 'ocr-load'
      logPhotoRead({ ms: performance.now() - readStartRef.current, outcome: code, stats, lang: readLang })
      setError(code)
      setStep('error')
    } finally {
      if (readingRef.current === controller) readingRef.current = null
      // its memory back at once
      engine?.terminate()
    }
  }

  // the clock ticks while reading (4 times a second is enough for whole seconds)
  useEffect(() => {
    if (step !== 'reading') return undefined
    const id = setInterval(() => setElapsedMs(performance.now() - readStartRef.current), 250)
    return () => clearInterval(id)
  }, [step])

  const takePhoto = () => { if (lang) cameraRef.current?.click() }
  const choosePicture = () => { if (lang) fileRef.current?.click() }
  // from another device: a tablet's or laptop's camera is awkward over a sheet of paper
  const phoneBase = usePhonePhotoBase()
  const openedBaseRef = useRef(null) // kept while the code is shown, also when the network drops
  const usePhone = () => { if (lang) { openedBaseRef.current = phoneBase; setStep('phone') } }

  const footer = {
    source: <Button variant="secondary" size="lg" onClick={close}>{t('common.cancel', 'Cancel')}</Button>,
    phone: <Button variant="secondary" size="lg" onClick={close} data-testid="roster-photo-phone-cancel">{t('common.cancel', 'Cancel')}</Button>,
    loading: <Button variant="secondary" size="lg" onClick={close}>{t('common.cancel', 'Cancel')}</Button>,
    crop: (
      <>
        <Button variant="secondary" size="lg" onClick={() => setStep('source')} data-testid="roster-photo-another">{t('rosterPhoto.crop.another')}</Button>
        <Button variant="secondary" size="lg" icon={RotateCw} onClick={() => setCorners((c) => rotateCorners(c, 1))} data-testid="roster-photo-turn">{t('rosterPhoto.crop.turn')}</Button>
        <Button variant="primary" size="lg" icon={ScanText} onClick={read} data-testid="roster-photo-read">{t('rosterPhoto.crop.read')}</Button>
      </>
    ),
    reading: <Button variant="secondary" size="lg" onClick={close} data-testid="roster-photo-cancel">{t('common.cancel', 'Cancel')}</Button>,
    error: (
      <>
        <Button variant="secondary" size="lg" onClick={close}>{t('common.close', 'Close')}</Button>
        {photo && error !== 'photo-unreadable' && <Button variant="secondary" size="lg" onClick={() => setStep('crop')} data-testid="roster-photo-retry">{t('rosterPhoto.error.retry')}</Button>}
        <Button variant="primary" size="lg" onClick={() => setStep('source')}>{t('rosterPhoto.crop.another')}</Button>
      </>
    )
  }
  const description = {
    source: t('rosterPhoto.source.description'),
    crop: t('rosterPhoto.crop.description')
  }

  return (
    <>
      {/* capture: the camera at once on a phone or tablet (a file picker on a desktop) */}
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={onFile} className="hidden" data-testid={`roster-photo-camera-${side}`} />
      <input ref={fileRef} type="file" accept="image/*" onChange={onFile} className="hidden" data-testid={`roster-photo-file-${side}`} />
      {entry === 'sources' ? (
        <div className="flex flex-col gap-2" data-help-id="setup-photo-import">
          <ListLanguageChoice value={lang} onChange={setLang} side={side} />
          <div className="flex flex-wrap gap-2 [&>*]:flex-[1_1_11rem]">
            <Button variant="secondary" size="xl" icon={<Camera size={16} aria-hidden />} onClick={takePhoto} disabled={disabled || !lang} data-testid={`roster-photo-take-${side}`}>{t('rosterPhoto.source.take')}</Button>
            <Button variant="secondary" size="xl" icon={<ImageIcon size={16} aria-hidden />} onClick={choosePicture} disabled={disabled || !lang} data-testid={`roster-photo-choose-${side}`}>{t('rosterPhoto.source.choose')}</Button>
            {phoneBase && <Button variant="secondary" size="xl" icon={<Smartphone size={16} aria-hidden />} onClick={usePhone} disabled={disabled || !lang} data-testid={`roster-photo-use-phone-${side}`}>{t('rosterPhoto.phone.button')}</Button>}
          </div>
        </div>
      ) : (
        <Button
          variant="secondary"
          size="xl"
          icon={<Camera size={16} aria-hidden />}
          onClick={() => setStep('source')}
          disabled={disabled}
          className="w-full"
          data-help-id="setup-photo-import"
          data-testid={`roster-photo-${side}`}
        >
          {t('rosterPhoto.button')}
        </Button>
      )}
      <KitModal
        open={step !== null}
        onClose={close}
        decision
        dismissible={false}
        layout="sections"
        size="xl"
        className={step === 'crop' ? 'max-w-4xl' : undefined}
        title={t('rosterPhoto.title', { team: teamLabel || '' })}
        description={description[step]}
        icon={Camera}
        closeLabel={t('common.close', 'Close')}
        footer={footer[step]}
      >
        {step === 'source' && (
          <div className="space-y-3" data-testid="roster-photo-source">
            <ul className="m-0 list-disc space-y-1 pl-5 text-sm text-stone-700">
              <li>{t('rosterPhoto.source.tipFlat')}</li>
              <li>{t('rosterPhoto.source.tipLight')}</li>
              <li>{t('rosterPhoto.source.tipWhole')}</li>
            </ul>
            <ListLanguageChoice value={lang} onChange={setLang} side="dialog" />
            <div className="grid gap-2 sm:grid-cols-2">
              <Button variant="primary" size="xl" icon={Camera} onClick={takePhoto} disabled={!lang} data-testid="roster-photo-take">{t('rosterPhoto.source.take')}</Button>
              <Button variant="secondary" size="xl" icon={ImageIcon} onClick={choosePicture} disabled={!lang} data-testid="roster-photo-choose">{t('rosterPhoto.source.choose')}</Button>
              {phoneBase && <Button variant="secondary" size="xl" icon={Smartphone} onClick={usePhone} disabled={!lang} className="sm:col-span-2" data-testid="roster-photo-use-phone">{t('rosterPhoto.phone.button')}</Button>}
            </div>
          </div>
        )}
        {step === 'phone' && <PhonePhotoPanel base={openedBaseRef.current} onPhoto={openPhoto} />}
        {step === 'loading' && <p className="m-0 text-sm text-stone-600">{t('rosterPhoto.loading')}</p>}
        {step === 'crop' && photo && corners && (
          <PhotoCropStep url={photo.url} width={photo.canvas.width} height={photo.canvas.height} corners={corners} onChange={setCorners} />
        )}
        {step === 'reading' && (
          <div className="space-y-2" data-testid="roster-photo-reading">
            <p className="m-0 text-sm font-medium text-stone-800 tabular-nums" data-testid="roster-photo-progress" data-phase={progress.phase}>
              {progress.phase === 'prepare'
                ? t('rosterPhoto.reading.prepare')
                : t(progress.phase === 'marks' ? 'rosterPhoto.reading.marks' : 'rosterPhoto.reading.read', { percent: Math.round(progress.share * 100) })}
            </p>
            <ProgressBar value={progress.phase === 'prepare' ? 0 : progress.share * 100} max={100} label={t('rosterPhoto.reading.prepare')} />
            <p className="m-0 text-xs text-stone-500 tabular-nums" data-testid="roster-photo-time">
              {readingTime(elapsedMs, progress.phase === 'prepare' ? 0 : progress.share, t)}
            </p>
          </div>
        )}
        {step === 'error' && (
          <Banner tone="danger" data-testid="roster-photo-error" data-code={error}>{t(`rosterPhoto.error.${error}`, t('rosterPhoto.error.ocr-load'))}</Banner>
        )}
      </KitModal>
    </>
  )
}
