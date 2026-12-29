// The phone's page of "Use your phone" (lib/photoDrops.js), at /photo on the
// cloud backend: take or choose a picture, look at it, send it. The link's
// fragment is <token>.<key>; the picture is encrypted with the key here on the
// phone, and the key goes nowhere. Same-origin with /api/photo/*. No app
// bundle, fonts, cookies or service worker.
const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#f5f5f4">
<title>OpenVolley</title>
<link rel="stylesheet" href="/photo/photo.css">
<script src="/photo/photo.js" defer></script>
</head>
<body data-state="loading">
<main>
<p class="brand">OpenVolley</p>
<h1 id="title"></h1>
<p id="intro"></p>
<img id="preview" alt="">
<p id="note" role="status" aria-live="polite"></p>
<button id="take" class="primary" type="button"></button>
<button id="choose" type="button"></button>
<button id="send" class="primary" type="button"></button>
<button id="again" type="button"></button>
<p id="priv"></p>
<input id="camera" type="file" accept="image/*" capture="environment" hidden>
<input id="file" type="file" accept="image/*" hidden>
</main>
</body>
</html>
`

const CSS = `* { box-sizing: border-box; }
html, body { margin: 0; background: #f5f5f4; color: #292524; }
body { font: 16px/1.4 Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; -webkit-text-size-adjust: 100%; }
main { display: flex; flex-direction: column; gap: 12px; max-width: 520px; margin: 0 auto; padding: max(20px, env(safe-area-inset-top)) 16px max(20px, env(safe-area-inset-bottom)); }
p, h1 { margin: 0; }
h1 { font-size: 26px; line-height: 1.15; letter-spacing: -0.02em; color: #1c1917; }
.brand { font-weight: 700; color: #e2001a; }
#preview { display: none; width: 100%; max-height: 55vh; object-fit: contain; border: 1px solid #d6d3d1; border-radius: 12px; background: #fff; }
#note { font-weight: 600; color: #047857; }
#note.bad { color: #be0014; }
#note:empty { display: none; }
#priv { font-size: 13px; color: #78716c; }
button { display: none; min-height: 52px; padding: 8px 16px; font: inherit; font-weight: 600; color: #292524; background: #fff; border: 1px solid #d6d3d1; border-radius: 12px; }
button.primary { color: #fff; background: #047857; border-color: #047857; }
button:focus-visible { outline: 3px solid #1c1917; outline-offset: 2px; }
[data-state="ready"] #take, [data-state="ready"] #choose, [data-state="preview"] #send, [data-state="preview"] #again { display: block; }
[data-state="preview"] #preview, [data-state="sending"] #preview { display: block; }
[data-state="done"] #intro, [data-state="gone"] #intro, [data-state="gone"] #priv { display: none; }
[data-state="done"] #note, [data-state="gone"] #note { font-size: 18px; }
`

const JS = `(function () {
  'use strict'
  var MAX_SIDE = 3200
  var STR = {"en": {"t": "Photo of the list", "i": "Take a photo of the printed list. It goes straight to the scoring device.", "take": "Take a photo", "choose": "Choose a picture", "send": "Send", "again": "Another photo", "sending": "Sending…", "done": "Sent. Go on at the scoring device.", "gone": "This code is no longer valid. Show a new one on the scoring device.", "err": "Not sent. Check the connection and try again.", "bad": "This picture could not be opened.", "priv": "Encrypted on this phone: only the scoring device can read it."}, "de": {"t": "Foto der Liste", "i": "Fotografiere die gedruckte Liste. Das Foto geht direkt auf das Schreibgerät.", "take": "Foto aufnehmen", "choose": "Bild wählen", "send": "Senden", "again": "Anderes Foto", "sending": "Wird gesendet…", "done": "Gesendet. Weiter geht es auf dem Schreibgerät.", "gone": "Dieser Code gilt nicht mehr. Zeige auf dem Schreibgerät einen neuen an.", "err": "Nicht gesendet. Prüfe die Verbindung und versuche es nochmal.", "bad": "Dieses Bild liess sich nicht öffnen.", "priv": "Auf diesem Handy verschlüsselt: Nur das Schreibgerät kann es lesen."}, "fr": {"t": "Photo de la liste", "i": "Prends en photo la liste imprimée. Elle arrive directement sur l’appareil de marque.", "take": "Prendre une photo", "choose": "Choisir une image", "send": "Envoyer", "again": "Autre photo", "sending": "Envoi…", "done": "Envoyé. La suite se passe sur l’appareil de marque.", "gone": "Ce code n’est plus valable. Affiche-en un nouveau sur l’appareil de marque.", "err": "Pas envoyé. Vérifie la connexion et réessaie.", "bad": "Impossible d’ouvrir cette image.", "priv": "Chiffrée sur ce téléphone : seul l’appareil de marque peut la lire."}, "it": {"t": "Foto della lista", "i": "Fotografa la lista stampata. La foto arriva direttamente sul dispositivo del segnapunti.", "take": "Scatta una foto", "choose": "Scegli un’immagine", "send": "Invia", "again": "Altra foto", "sending": "Invio…", "done": "Inviata. Continua sul dispositivo del segnapunti.", "gone": "Questo codice non è più valido. Mostrane uno nuovo sul dispositivo del segnapunti.", "err": "Non inviata. Controlla la connessione e riprova.", "bad": "Impossibile aprire questa immagine.", "priv": "Cifrata su questo telefono: solo il dispositivo del segnapunti può leggerla."}}
  var lang = 'en'
  var list = navigator.languages || [navigator.language || 'en']
  for (var i = 0; i < list.length; i++) { var b = String(list[i]).toLowerCase().split('-')[0]; if (b === 'gsw') b = 'de'; if (STR[b]) { lang = b; break } }
  var s = STR[lang]
  document.documentElement.lang = lang
  var $ = function (id) { return document.getElementById(id) }
  $('title').textContent = s.t; $('intro').textContent = s.i; $('priv').textContent = s.priv
  $('take').textContent = s.take; $('choose').textContent = s.choose; $('send').textContent = s.send; $('again').textContent = s.again

  // #<token>.<key>: out of the address bar at once, kept for a reload of this tab
  var link = location.hash.slice(1)
  try {
    if (link) sessionStorage.setItem('ov_photo', link)
    else link = sessionStorage.getItem('ov_photo') || ''
  } catch (e) { /* private mode: the link works without a reload */ }
  var m = /^([A-Za-z0-9_-]{43})\\.([A-Za-z0-9_-]{43})$/.exec(link)
  history.replaceState(null, '', '/photo')
  var blob = null

  function show(state, note, bad) {
    document.body.dataset.state = state
    $('note').textContent = note || ''
    $('note').className = bad ? 'bad' : ''
  }
  function over(code) { return code === 'OV_PHOTO_NOT_FOUND' || code === 'OV_PHOTO_USED' }
  function code(res) { return res.json().then(function (j) { return j && j.code }, function () { return null }) }

  function picked(e) {
    var file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    var url = URL.createObjectURL(file)
    var img = new Image()
    img.onerror = function () { URL.revokeObjectURL(url); show('ready', s.bad, true) }
    img.onload = function () {
      var k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
      var c = document.createElement('canvas')
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k)
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      // redrawn: smaller, upright, and without the place and time a phone writes into its photos
      c.toBlob(function (b) {
        if (!b) return show('ready', s.bad, true)
        blob = b
        if ($('preview').src) URL.revokeObjectURL($('preview').src)
        $('preview').src = URL.createObjectURL(b)
        show('preview')
      }, 'image/jpeg', 0.88)
    }
    img.src = url
  }

  function bytesOf(b64) {
    var bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'))
    var out = new Uint8Array(bin.length)
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  function send() {
    if (!blob) return
    show('sending', s.sending)
    var iv = crypto.getRandomValues(new Uint8Array(12))
    Promise.all([crypto.subtle.importKey('raw', bytesOf(m[2]), 'AES-GCM', false, ['encrypt']), blob.arrayBuffer()])
      .then(function (r) { return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, r[0], r[1]) })
      .then(function (sealed) {
        return fetch('/api/photo/send', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-OV-Photo': m[1] }, body: new Blob([iv, sealed]) })
      })
      .then(function (res) {
        if (res.ok) { try { sessionStorage.removeItem('ov_photo') } catch (e) { /* none */ } return show('done', s.done) }
        return code(res).then(function (c) { over(c) ? show('gone', s.gone, true) : show('preview', s.err, true) })
      })
      .catch(function () { show('preview', s.err, true) })
  }

  $('take').onclick = function () { $('camera').click() }
  $('choose').onclick = function () { $('file').click() }
  $('again').onclick = function () { show('ready') }
  $('send').onclick = send
  $('camera').onchange = picked
  $('file').onchange = picked

  if (!m) return show('gone', s.gone, true)
  fetch('/api/photo/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: m[1] }) })
    .then(function (res) { return res.ok ? show('ready') : code(res).then(function (c) { over(c) ? show('gone', s.gone, true) : show('ready', s.err, true) }) })
    .catch(function () { show('ready', s.err, true) })
})()
`

// blob: the preview of the picture
export const PHOTO_PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

const FILES = {
  '/photo': ['text/html; charset=utf-8', HTML],
  '/photo/': ['text/html; charset=utf-8', HTML],
  '/photo/photo.css': ['text/css; charset=utf-8', CSS],
  '/photo/photo.js': ['text/javascript; charset=utf-8', JS],
}

/** { type, body } of a /photo* path, or null. */
export function photoPageFile(pathname) {
  const f = Object.hasOwn(FILES, pathname) ? FILES[pathname] : null
  return f && { type: f[0], body: f[1] }
}
