// The "Real match" view of /dictate (watch and score, plan 18.12.2026): a
// national league match to score along with its replay. Their player is
// embedded from volleyballarena.tv (never copied); the steps come from the
// match's Swiss Volley eScoresheet read without names (public/watch/<game>.json,
// scripts/swiss-sheet.mjs) and their video times from the replay's score
// overlay (scripts/watch-times.mjs). The match file is OpenVolley's own
// translation of that sheet (domain/swissSheetMatch.js).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, ExternalLink, FileCheck, FileText, Play, Printer } from 'lucide-react'
import { Card, CardHeading } from './ui/Card.jsx'
import { SectionHeader } from './ui/SectionHeader.jsx'
import { cn } from './ui/cn.js'
import { setTimeline } from './domain/swissSheet.js'
import { sheetToMatchData, sheetToSetupMatch } from './domain/swissSheetMatch.js'
import { compareWithSheet, practiceRoster } from './domain/watchCheck.js'
import { isEncryptedBackup } from './utils/backupCrypto/envelope.js'
import { matchBackupFromFile } from './utils/backupManager.js'
import { openAppWindow } from './utils/openAppWindow.js'

export const WATCH_GAMES = [
  { game: 401100, event: 80102, teams: 'TSV Jona Volleyball – Colombier Volley', date: '21.11.2026' },
  { game: 401089, event: 80097, teams: 'Chênois Genève Volleyball – Axpo Volley Näfels', date: '07.11.2026' }
]

const TEXT = {
  en: {
    game: 'Match',
    lead: 'Score a real national league match along with its replay. The steps below are what the official scoresheet holds; the times say where each one is in the replay.',
    load: 'Load the video from volleyballarena.tv',
    loadNote: 'The video comes from volleyballarena.tv, Swiss Volley\'s streaming site. Nothing loads from there until you tap; then your browser connects to it.',
    open: 'Open the replay on volleyballarena.tv',
    noEmbed: 'If the player stays empty, open the replay in its own tab.',
    howTitle: 'How it works',
    how: [
      'Set the match up in OpenVolley, one of the two ways under “Set up the match”.',
      'Load the video and score along on your device. The video does not jump to a step: move its slider to the time next to the step.',
      'When you are done, compare your match as shown under “Compare at the end”.'
    ],
    toss: (a, first) => `Coin toss: ${a} is team A. The scoresheet does not record the toss, so take team A as its winner. ${first} serves first in set 1.`,
    rosters: 'Shirt numbers',
    captain: 'captain',
    libero: 'libero',
    sheet: 'OpenVolley scoresheet (PDF)',
    sheetNote: 'The scoresheet OpenVolley makes from the official one. Open yours with “Match” › “Scoresheet” and put the two side by side. Print it or save it as PDF from its page.',
    download: 'Official match file (already scored)',
    downloadNote: 'The whole match as on the official scoresheet, every point already in. Restore it in OpenVolley (Home › “Restore match”) to go through it there.',
    startTitle: 'Set up the match',
    setup: 'Match file, ready for the coin toss',
    setupNote: 'Download it. In OpenVolley, on Home tap “Restore match” and pick the file: teams, shirt numbers, bench and referees are filled in. Enter yourself as scorer, then do the coin toss.',
    practice: (team) => `Practice Einsatzliste · ${team}`,
    practiceNote: 'Or set it up like a real match: on Home start a “Test match”, and in Match setup import each team\'s Einsatzliste. Print the list (or save it as PDF), then import the PDF or a photo of it.',
    practiceTitle: 'Practice Einsatzliste',
    practiceFoot: 'Made for practice: no real names, the SV numbers and dates of birth are made up. The shirt number (left) and C / L (right) stand where a team writes them by hand: the PDF import leaves them out, a photo of the printed list takes them.',
    checkTitle: 'Compare at the end',
    checkLead: 'In OpenVolley, open “Match” › “Download game data (JSON)”, then pick that file here. You see the first step where your match differs from the official scoresheet. The file stays on this device.',
    checkPick: 'Pick your match file',
    checkOk: 'Same as the official scoresheet: every line-up, point, time-out, substitution and sanction.',
    checkLocked: 'This file is locked with a PIN. Download the match data of a test match, or of this match from Match End.',
    checkBad: 'This is not an OpenVolley match file.',
    checkAt: (step, set) => `Step ${step} (set ${set}):`,
    diff: {
      set: 'this set is missing in your match.',
      lineup: (team, exp, got) => `starting line-up of ${team}: the sheet has ${exp}, you have ${got || 'none'}.`,
      missing: (what) => `the sheet has ${what} here; your match does not.`,
      extra: (what) => `your match has ${what} here; the sheet does not.`,
      point: (exp, got) => `the point goes to ${exp}; you gave it to ${got || 'nobody'}.`
    },
    showStep: 'Show in the list',
    steps: 'Steps',
    set: 'Set',
    noTime: 'no video time',
    point: 'Point',
    timeout: 'Time-out',
    sub: (i, o) => `Substitution #${i} for #${o}`,
    sanction: { W: 'Warning', P: 'Penalty', E: 'Expulsion', D: 'Disqualification' },
    delay: { W: 'Delay warning', P: 'Delay penalty' },
    coach: 'Coach',
    timesNote: 'Times: a point at the moment it is scored, other steps where the score before them shows up in the video.',
    replayNote: 'Not on the official scoresheet: added from the video.',
    replayHow: 'In OpenVolley: during the rally, tap “Replay rally”; if the point is already given, “Decision change” › “Replay the rally”. No point: the same team serves again.',
    replay: 'Replay (referee\'s decision)',
    failed: 'The steps could not be loaded.'
  },
  de: {
    game: 'Spiel',
    lead: 'Schreib ein echtes Spiel der Nationalliga mit, während die Aufzeichnung läuft. Die Schritte sind das, was im offiziellen Matchblatt steht; die Zeiten sagen, wo jeder Schritt in der Aufzeichnung ist.',
    load: 'Video von volleyballarena.tv laden',
    loadNote: 'Das Video kommt von volleyballarena.tv, der Streaming-Seite von Swiss Volley. Erst wenn du tippst, lädt etwas von dort; dann verbindet sich dein Browser damit.',
    open: 'Aufzeichnung auf volleyballarena.tv öffnen',
    noEmbed: 'Bleibt der Player leer, öffne die Aufzeichnung in einem eigenen Tab.',
    howTitle: 'So geht\'s',
    how: [
      'Richte das Spiel in OpenVolley ein, auf einem der zwei Wege unter «Spiel einrichten».',
      'Lade das Video und schreib auf deinem Gerät mit. Das Video springt nicht zu einem Schritt: zieh seinen Regler auf die Zeit neben dem Schritt.',
      'Wenn du fertig bist, vergleiche dein Spiel wie unter «Am Schluss vergleichen» beschrieben.'
    ],
    toss: (a, first) => `Auslosung: ${a} ist Team A. Das Matchblatt hält die Auslosung nicht fest, nimm deshalb Team A als Gewinner. ${first} hat in Satz 1 den ersten Aufschlag.`,
    rosters: 'Rückennummern',
    captain: 'Captain',
    libero: 'Libero',
    sheet: 'OpenVolley-Matchblatt (PDF)',
    sheetNote: 'Das Matchblatt, das OpenVolley aus dem offiziellen macht. Öffne deins mit «Spiel» › «eScoresheet» und leg die beiden nebeneinander. Auf seiner Seite kannst du es drucken oder als PDF speichern.',
    download: 'Offizielle Spieldatei (fertig geschrieben)',
    downloadNote: 'Das ganze Spiel wie auf dem offiziellen Matchblatt, jeder Punkt schon drin. Stell sie in OpenVolley wieder her (Startseite › «Spiel wiederherstellen»), um es dort durchzugehen.',
    startTitle: 'Spiel einrichten',
    setup: 'Spieldatei, bereit für die Auslosung',
    setupNote: 'Lade sie herunter. In OpenVolley auf der Startseite «Spiel wiederherstellen» tippen und die Datei wählen: Teams, Rückennummern, Bank und Schiedsrichter sind eingetragen. Trag dich als Schreiber ein, dann mach die Auslosung.',
    practice: (team) => `Übungs-Einsatzliste · ${team}`,
    practiceNote: 'Oder wie bei einem echten Spiel: auf der Startseite ein «Testspiel» starten und in der Spielvorbereitung die Einsatzliste jedes Teams importieren. Druck die Liste (oder speichere sie als PDF), dann importiere das PDF oder ein Foto davon.',
    practiceTitle: 'Übungs-Einsatzliste',
    practiceFoot: 'Zum Üben: keine echten Namen, SV-Nummern und Geburtsdaten sind erfunden. Die Rückennummer (links) und C / L (rechts) stehen dort, wo ein Team sie von Hand einträgt: der PDF-Import lässt sie weg, ein Foto der gedruckten Liste übernimmt sie.',
    checkTitle: 'Am Schluss vergleichen',
    checkLead: 'In OpenVolley «Spiel» › «Spieldaten herunterladen (JSON)» öffnen, dann die Datei hier wählen. Du siehst den ersten Schritt, an dem dein Spiel vom offiziellen Matchblatt abweicht. Die Datei bleibt auf diesem Gerät.',
    checkPick: 'Deine Spieldatei wählen',
    checkOk: 'Gleich wie das offizielle Matchblatt: jede Aufstellung, jeder Punkt, jede Auszeit, jeder Wechsel und jede Sanktion.',
    checkLocked: 'Diese Datei ist mit einer PIN gesperrt. Lade die Spieldaten eines Testspiels herunter oder die dieses Spiels im Spielende.',
    checkBad: 'Das ist keine OpenVolley-Spieldatei.',
    checkAt: (step, set) => `Schritt ${step} (Satz ${set}):`,
    diff: {
      set: 'dieser Satz fehlt in deinem Spiel.',
      lineup: (team, exp, got) => `Startaufstellung von ${team}: das Matchblatt hat ${exp}, du hast ${got || 'keine'}.`,
      missing: (what) => `das Matchblatt hat hier ${what}, dein Spiel nicht.`,
      extra: (what) => `dein Spiel hat hier ${what}, das Matchblatt nicht.`,
      point: (exp, got) => `der Punkt geht an ${exp}; du hast ihn ${got ? `${got} gegeben` : 'niemandem gegeben'}.`
    },
    showStep: 'In der Liste zeigen',
    steps: 'Schritte',
    set: 'Satz',
    noTime: 'keine Videozeit',
    point: 'Punkt',
    timeout: 'Auszeit',
    sub: (i, o) => `Wechsel #${i} für #${o}`,
    sanction: { W: 'Verwarnung', P: 'Bestrafung', E: 'Hinausstellung', D: 'Disqualifikation' },
    delay: { W: 'Verwarnung Spielverzögerung', P: 'Bestrafung Spielverzögerung' },
    coach: 'Trainer',
    timesNote: 'Zeiten: ein Punkt im Moment, in dem er fällt, andere Schritte dort, wo der Spielstand davor im Video erscheint.',
    replayNote: 'Nicht auf dem offiziellen Matchblatt: aus dem Video ergänzt.',
    replayHow: 'In OpenVolley: während des Spielzugs «Spielzug wiederholen» tippen; ist der Punkt schon gegeben, «Entscheidungsänderung» › «Spielzug wiederholen». Kein Punkt: dasselbe Team schlägt wieder auf.',
    replay: 'Wiederholung (Entscheid des Schiedsrichters)',
    failed: 'Die Schritte konnten nicht geladen werden.'
  },
  fr: {
    game: 'Match',
    lead: 'Note un vrai match de ligue nationale en suivant son enregistrement. Les étapes sont celles de la feuille de match officielle ; les temps disent où chacune se trouve dans l\'enregistrement.',
    load: 'Charger la vidéo de volleyballarena.tv',
    loadNote: 'La vidéo vient de volleyballarena.tv, le site de streaming de Swiss Volley. Rien ne se charge depuis ce site avant que tu touches le bouton ; ton navigateur s\'y connecte alors.',
    open: 'Ouvrir l\'enregistrement sur volleyballarena.tv',
    noEmbed: 'Si le lecteur reste vide, ouvre l\'enregistrement dans son propre onglet.',
    howTitle: 'Comment ça marche',
    how: [
      'Prépare le match dans OpenVolley, d’une des deux façons sous « Préparer le match ».',
      'Charge la vidéo et note le match sur ton appareil. La vidéo ne saute pas à une étape : déplace son curseur au temps indiqué à côté de l’étape.',
      'À la fin, compare ton match comme expliqué sous « Comparer à la fin ».'
    ],
    toss: (a, first) => `Tirage au sort : ${a} est l’équipe A. La feuille de match n’indique pas le tirage, prends donc l’équipe A comme gagnante. ${first} sert en premier au set 1.`,
    rosters: 'Numéros de maillot',
    captain: 'capitaine',
    libero: 'libéro',
    sheet: 'Feuille de match OpenVolley (PDF)',
    sheetNote: 'La feuille de match qu’OpenVolley fait à partir de l’officielle. Ouvre la tienne avec « Match » › « eScoresheet » et mets les deux côte à côte. Depuis sa page, tu peux l’imprimer ou l’enregistrer en PDF.',
    download: 'Fichier officiel du match (déjà noté)',
    downloadNote: 'Tout le match comme sur la feuille officielle, chaque point déjà saisi. Restaure-le dans OpenVolley (accueil › « Restaurer le match ») pour le parcourir.',
    startTitle: 'Préparer le match',
    setup: 'Fichier du match, prêt pour le tirage au sort',
    setupNote: 'Télécharge-le. Dans OpenVolley, sur l’accueil, touche « Restaurer le match » et choisis le fichier : équipes, numéros de maillot, banc et arbitres sont remplis. Inscris-toi comme marqueur, puis fais le tirage au sort.',
    practice: (team) => `Einsatzliste d’entraînement · ${team}`,
    practiceNote: 'Ou comme pour un vrai match : sur l’accueil lance un « Match test » et, dans la préparation du match, importe la liste d’engagement de chaque équipe. Imprime la liste (ou enregistre-la en PDF), puis importe le PDF ou une photo.',
    practiceTitle: 'Einsatzliste d’entraînement',
    practiceFoot: 'Pour s’entraîner : pas de vrais noms, les numéros SV et les dates de naissance sont inventés. Le numéro de maillot (à gauche) et C / L (à droite) sont là où une équipe les écrit à la main : l’import du PDF les laisse de côté, une photo de la liste imprimée les reprend.',
    checkTitle: 'Comparer à la fin',
    checkLead: 'Dans OpenVolley, ouvre « Match » › « Télécharger les données du match (JSON) », puis choisis ce fichier ici. Tu vois la première étape où ton match diffère de la feuille officielle. Le fichier reste sur cet appareil.',
    checkPick: 'Choisir ton fichier de match',
    checkOk: 'Identique à la feuille de match officielle : chaque formation, point, temps mort, remplacement et sanction.',
    checkLocked: 'Ce fichier est verrouillé par un NIP. Télécharge les données d’un match test, ou celles de ce match depuis la fin du match.',
    checkBad: 'Ce n’est pas un fichier de match OpenVolley.',
    checkAt: (step, set) => `Étape ${step} (set ${set}) :`,
    diff: {
      set: 'ce set manque dans ton match.',
      lineup: (team, exp, got) => `formation de départ de ${team} : la feuille a ${exp}, tu as ${got || 'aucune'}.`,
      missing: (what) => `la feuille a ici ${what}, ton match non.`,
      extra: (what) => `ton match a ici ${what}, la feuille non.`,
      point: (exp, got) => `le point va à ${exp} ; tu l’as donné à ${got || 'personne'}.`
    },
    showStep: 'Montrer dans la liste',
    steps: 'Étapes',
    set: 'Set',
    noTime: 'pas de temps vidéo',
    point: 'Point',
    timeout: 'Temps mort',
    sub: (i, o) => `Remplacement #${i} pour #${o}`,
    sanction: { W: 'Avertissement', P: 'Pénalité', E: 'Expulsion', D: 'Disqualification' },
    delay: { W: 'Avertissement pour retard', P: 'Pénalité pour retard' },
    coach: 'Entraîneur',
    timesNote: 'Temps : un point au moment où il est marqué, les autres étapes là où le score qui les précède apparaît dans la vidéo.',
    replayNote: 'Pas sur la feuille officielle : ajouté d’après la vidéo.',
    replayHow: 'Dans OpenVolley : pendant l’échange, touche « Rejouer l’échange » ; si le point est déjà donné, « Changement de décision » › « Rejouer l’échange ». Pas de point : la même équipe sert à nouveau.',
    replay: 'Échange rejoué (décision de l’arbitre)',
    failed: 'Les étapes n\'ont pas pu être chargées.'
  },
  it: {
    game: 'Partita',
    lead: 'Segna una vera partita di lega nazionale seguendo la sua registrazione. I passi sono quelli del referto ufficiale; i tempi dicono dove si trova ciascuno nella registrazione.',
    load: 'Carica il video da volleyballarena.tv',
    loadNote: 'Il video viene da volleyballarena.tv, il sito di streaming di Swiss Volley. Da lì non si carica nulla finché non tocchi; allora il tuo browser vi si collega.',
    open: 'Apri la registrazione su volleyballarena.tv',
    noEmbed: 'Se il player resta vuoto, apri la registrazione in una scheda a parte.',
    howTitle: 'Come funziona',
    how: [
      'Prepara la partita in OpenVolley, in uno dei due modi sotto «Prepara la partita».',
      'Carica il video e segna la partita sul tuo dispositivo. Il video non salta a un passo: sposta il suo cursore al tempo accanto al passo.',
      'Alla fine confronta la tua partita come spiegato sotto «Confronta alla fine».'
    ],
    toss: (a, first) => `Sorteggio: ${a} è la squadra A. Il referto non riporta il sorteggio, quindi prendi la squadra A come vincitrice. ${first} serve per prima nel set 1.`,
    rosters: 'Numeri di maglia',
    captain: 'capitano',
    libero: 'libero',
    sheet: 'Referto OpenVolley (PDF)',
    sheetNote: 'Il referto che OpenVolley ricava da quello ufficiale. Apri il tuo con «Partita» › «eScoresheet» e metti i due uno accanto all’altro. Dalla sua pagina puoi stamparlo o salvarlo in PDF.',
    download: 'File ufficiale della partita (già segnato)',
    downloadNote: 'Tutta la partita come sul referto ufficiale, ogni punto già inserito. Ripristinalo in OpenVolley (pagina iniziale › «Ripristina partita») per scorrerla lì.',
    startTitle: 'Prepara la partita',
    setup: 'File della partita, pronto per il sorteggio',
    setupNote: 'Scaricalo. In OpenVolley, nella pagina iniziale, tocca «Ripristina partita» e scegli il file: squadre, numeri di maglia, panchina e arbitri sono compilati. Inserisciti come segnapunti, poi fai il sorteggio.',
    practice: (team) => `Einsatzliste di prova · ${team}`,
    practiceNote: 'Oppure come in una partita vera: nella pagina iniziale avvia una «Partita test» e nella preparazione importa la lista di formazione di ogni squadra. Stampa la lista (o salvala in PDF), poi importa il PDF o una foto.',
    practiceTitle: 'Einsatzliste di prova',
    practiceFoot: 'Per esercitarsi: nessun nome vero, i numeri SV e le date di nascita sono inventati. Il numero di maglia (a sinistra) e C / L (a destra) stanno dove una squadra li scrive a mano: l’import del PDF li tralascia, una foto della lista stampata li riprende.',
    checkTitle: 'Confronta alla fine',
    checkLead: 'In OpenVolley apri «Partita» › «Scarica i dati della partita (JSON)», poi scegli il file qui. Vedi il primo passo in cui la tua partita differisce dal referto ufficiale. Il file resta su questo dispositivo.',
    checkPick: 'Scegli il file della tua partita',
    checkOk: 'Uguale al referto ufficiale: ogni formazione, punto, time-out, sostituzione e sanzione.',
    checkLocked: 'Questo file è bloccato con un PIN. Scarica i dati di una partita di prova, o di questa partita dalla fine della partita.',
    checkBad: 'Questo non è un file di partita di OpenVolley.',
    checkAt: (step, set) => `Passo ${step} (set ${set}):`,
    diff: {
      set: 'questo set manca nella tua partita.',
      lineup: (team, exp, got) => `formazione iniziale di ${team}: il referto ha ${exp}, tu hai ${got || 'nessuna'}.`,
      missing: (what) => `qui il referto ha ${what}, la tua partita no.`,
      extra: (what) => `qui la tua partita ha ${what}, il referto no.`,
      point: (exp, got) => `il punto va a ${exp}; tu l’hai dato a ${got || 'nessuno'}.`
    },
    showStep: 'Mostra nell’elenco',
    steps: 'Passi',
    set: 'Set',
    noTime: 'nessun tempo video',
    point: 'Punto',
    timeout: 'Time-out',
    sub: (i, o) => `Sostituzione #${i} per #${o}`,
    sanction: { W: 'Ammonizione', P: 'Penalizzazione', E: 'Espulsione', D: 'Squalifica' },
    delay: { W: 'Ammonizione per ritardo', P: 'Penalizzazione per ritardo' },
    coach: 'Allenatore',
    timesNote: 'Tempi: un punto nel momento in cui è segnato, gli altri passi dove il punteggio che li precede compare nel video.',
    replayNote: 'Non è sul referto ufficiale: aggiunto dal video.',
    replayHow: 'In OpenVolley: durante lo scambio tocca «Ripeti scambio»; se il punto è già assegnato, «Cambio decisione» › «Ripeti lo scambio». Nessun punto: la stessa squadra serve di nuovo.',
    replay: 'Scambio ripetuto (decisione dell’arbitro)',
    failed: 'Non è stato possibile caricare i passi.'
  }
}

// Swiss Volley's Einsatzliste headers, as printed (docs/roster-photo-spec.md §2)
const EINSATZLISTE = {
  de: { title: 'Einsatzliste', head: ['SV-Nr.', 'Vorname', 'Nachname', 'M / F', 'Geburtsdatum', 'LK', 'LAS', 'E'] },
  fr: { title: "Liste d'engagement", head: ['N° SV', 'Prénom', 'Nom', 'M / F', 'Date de naissance', 'LK', 'LAS', 'E'] },
  it: { title: 'Lista di formazione', head: ['N. SV', 'Nome', 'Cognome', 'M / F', 'Data di nascita', 'LK', 'LAS', 'E'] }
}

const BTN_PRIMARY = 'mt-3 inline-flex h-11 items-center gap-2 rounded-xl bg-red-600 px-4 text-sm font-medium text-white transition-colors hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60 focus-visible:ring-offset-1'
const BTN_SECONDARY = 'mt-3 inline-flex h-11 items-center gap-2 rounded-xl border border-stone-300 bg-white px-4 text-sm font-medium text-stone-700 transition-colors hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60'

const clock = (t) => {
  const s = Math.max(0, Math.round(t))
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

// The overlay shows a new score about this long after the rally ended
// (401100: 0:1 scored at 0:16:04, shown at 0:16:15; 13:16 likewise).
// shortcut: one lag for every replay, measured on 401100; give a replay its own in video.lag if one runs off
const OVERLAY_LAG = 11

/**
 * The steps of the whole match with their video times: a point when it is
 * scored (its score shown, less the overlay's lag), any other step where the
 * score it follows was shown. Replays come from the video (video.replays:
 * { set, after, time }), the official sheet has none: they go after the
 * point the score stood at.
 */
export function watchSteps (sheet) {
  const out = []
  sheet.sets.forEach((set, si) => {
    const times = sheet.video?.points?.[si] || []
    const lag = sheet.video?.lag ?? OVERLAY_LAG
    const replays = (sheet.video?.replays || []).filter(r => r.set === set.index)
    for (const st of setTimeline(sheet, set).steps) {
      const at = st.kind !== 'point' ? times[st.after] : times[st.after] != null ? Math.max(0, times[st.after] - lag) : null
      out.push({ ...st, set: set.index, time: at ?? null })
      if (st.kind === 'point') for (const r of replays.filter(r => r.after === st.after)) out.push({ kind: 'replay', set: set.index, after: r.after, score: st.score, time: r.time })
    }
  })
  return out
}

export default function WatchMatch({ lang }) {
  const T = TEXT[lang] || TEXT.en
  const [game, setGame] = useState(WATCH_GAMES[0].game)
  const [sheet, setSheet] = useState(null)
  // their player loads only after a tap (privacy 1.38): nothing from their site before
  const [loaded, setLoaded] = useState(false)
  const [check, setCheck] = useState(null)
  const listRef = useRef(null)
  const meta = WATCH_GAMES.find(g => g.game === game)

  useEffect(() => {
    let alive = true
    setSheet(null)
    setLoaded(false)
    setCheck(null)
    fetch(`/watch/${game}.json`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(d => { if (alive) setSheet(d) })
      .catch(() => { if (alive) setSheet({ failed: true }) })
    return () => { alive = false }
  }, [game])

  const steps = useMemo(() => (sheet?.sets ? watchSteps(sheet) : []), [sheet])
  const teamName = (L) => (!sheet?.homeLetter ? L : L === sheet.homeLetter ? sheet.home : sheet.away)

  const save = (data, name) => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    URL.revokeObjectURL(url)
  }
  const download = () => {
    const data = sheetToMatchData(sheet)
    delete data.translationProblems
    save(data, `MatchData_${game}.json`)
  }
  // OpenVolley's own final scoresheet of it, in the scoresheet page: no match id,
  // so the page shows this copy instead of looking in the device's database
  const openSheet = () => {
    const data = sheetToMatchData(sheet)
    delete data.translationProblems
    delete data.match.id
    // scoresheet_pdf/index_scoresheet.tsx loadMatchData takes it once (a desktop or Android
    // app window does not always get this tab's sessionStorage, so not that)
    try { localStorage.setItem('ov:scoresheetHandoff', JSON.stringify(data)) } catch { /* the page then offers its import */ }
    // blocked: no page will take it, so it must not wait for the next bare /scoresheet/
    if (!openAppWindow('/scoresheet/', { features: 'width=1200,height=900', title: T.sheet }).ok) { try { localStorage.removeItem('ov:scoresheetHandoff') } catch {} }
  }
  const downloadSetup = () => save(sheetToSetupMatch(sheet), `MatchData_${game}_coin_toss.json`)

  // The practice Einsatzliste in its own page, to print or save as PDF
  const esc = (v) => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const openPractice = (L) => {
    const rows = practiceRoster(sheet, L)
    // the real list's own words: German, French or Italian (there is no English one)
    const el = EINSATZLISTE[lang] || EINSATZLISTE.de
    const league = (sheet.league || '').split(' ')[0]
    const head = ['', ...el.head, ''].map(h => `<th>${esc(h)}</th>`).join('')
    const body = rows.map(r => `<tr><td class="hand">${r.no}</td><td>${esc(r.licence)}</td><td>${esc(r.firstName)}</td><td>${esc(r.lastName)}</td><td>${r.gender}</td><td>${esc(r.dob)}</td><td>${esc(league)}</td><td>${r.lfp ? 'X' : ''}</td><td></td><td class="hand">${r.libero ? 'L' : r.captain ? 'C' : ''}</td></tr>`).join('')
    const html = `<!doctype html><html lang="${lang}"><meta charset="utf-8"><title>${esc(T.practiceTitle)}</title>` +
      '<style>body{font:13px/1.4 Arial,sans-serif;margin:24px;color:#1c1917}table{border-collapse:collapse;margin-top:12px}th,td{padding:3px 10px;text-align:left}th{font-size:12px;border-bottom:1px solid #a8a29e}p{margin:2px 0}.note{font-size:12px;color:#57534e;margin-top:12px}.hand{color:#1d4ed8;font-style:italic;font-weight:bold}</style>' +
      `<h1 style="font-size:16px">${esc(el.title)} #1 | ${esc(teamName(L))} (${esc(league)}, ${rows[0]?.gender === 'F' ? '♀' : '♂'})</h1>` +
      `<p>#${sheet.gameId} | ${esc(sheet.date.split('-').reverse().join('.'))} ${esc(sheet.time || '')} | ${esc(sheet.home)} — ${esc(sheet.away)}</p>` +
      '<p>Coach: -</p><p>1. Assistant Coach: -</p><p>2. Assistant Coach: -</p>' +
      `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table><p class="note">${esc(T.practiceFoot)}</p></html>`
    openAppWindow(URL.createObjectURL(new Blob([html], { type: 'text/html' })), { title: T.practiceTitle })
  }


  // The check: the scorer's own match file against the sheet, on this device
  const pickFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    let json
    try { json = JSON.parse(await file.text()) } catch { setCheck({ error: T.checkBad }); return }
    if (isEncryptedBackup(json)) { setCheck({ error: T.checkLocked }); return }
    const backup = matchBackupFromFile(json)
    if (!backup?.match || !Array.isArray(backup.events)) { setCheck({ error: T.checkBad }); return }
    setCheck({ result: compareWithSheet(sheet, backup) })
  }
  const showStep = (n) => {
    const el = listRef.current?.querySelector(`[data-step="${n}"]`)
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus?.() }
  }
  const what = (st) => (st ? `${label(st)} ${teamName(st.team)}` : '')
  const diffText = (r) => {
    if (r.kind === 'set') return T.diff.set
    if (r.kind === 'lineup') return T.diff.lineup(teamName(r.team), r.expected.join(' '), r.got && r.got.join(' '))
    if (r.kind === 'missing') return T.diff.missing(what(r.expected))
    if (r.kind === 'extra') return T.diff.extra(what(r.got))
    return T.diff.point(teamName(r.expected.team), r.got && teamName(r.got.team))
  }

  const label = (st) => {
    if (st.kind === 'point') return T.point
    if (st.kind === 'replay') return T.replay
    if (st.kind === 'timeout') return T.timeout
    if (st.kind === 'sub') return T.sub(st.in, st.out)
    if (st.who === 'D') return T.delay[st.type] || T.sanction[st.type]
    return `${T.sanction[st.type]} · ${st.who === 'C' ? T.coach : `#${st.who}`}`
  }

  const embed = `https://volleyballarena.tv/event/${meta.event}/embed`
  return (
    <>
      {/* the games by their teams: a name per choice, so a strip of segments would not fit a phone */}
      <div role="group" aria-label={T.game} className="mb-4 flex flex-wrap gap-2">
        {WATCH_GAMES.map(g => (
          <button
            key={g.game}
            type="button"
            aria-pressed={g.game === game}
            onClick={() => setGame(g.game)}
            className={cn(
              'flex min-h-11 flex-col items-start justify-center rounded-xl border px-3 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60 focus-visible:ring-offset-1',
              g.game === game ? 'border-slate-900 bg-slate-900 text-white' : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            )}
          >
            <span className="text-sm font-medium">{g.teams}</span>
            <span className={cn('text-xs tabular-nums', g.game === game ? 'text-stone-300' : 'text-stone-500')}>{g.date}</span>
          </button>
        ))}
      </div>
      <p className="mb-4 max-w-3xl text-sm text-stone-600">{T.lead}</p>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <div>
          <Card pad="flush" className="overflow-hidden">
            {loaded ? (
              <iframe
                key={embed}
                src={embed}
                title={sheet?.home ? `${sheet.home} – ${sheet.away}` : String(game)}
                allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                allowFullScreen
                className="block aspect-video w-full border-0 bg-stone-900"
              />
            ) : (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-stone-900 p-4 text-center">
                <button
                  type="button"
                  onClick={() => setLoaded(true)}
                  className="inline-flex h-11 items-center gap-2 rounded-xl bg-red-600 px-4 text-sm font-medium text-white transition-colors hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60 focus-visible:ring-offset-1"
                >
                  <Play size={16} aria-hidden="true" /> {T.load}
                </button>
                <p className="max-w-md text-xs text-stone-300">{T.loadNote}</p>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 border-t border-stone-100 p-3 text-xs text-stone-500">
              <a href={`https://volleyballarena.tv/event/${meta.event}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stone-200 px-2.5 text-xs text-stone-600 transition-colors hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60">
                <ExternalLink size={12} aria-hidden="true" /> {T.open}
              </a>
              <span>{T.noEmbed}</span>
            </div>
          </Card>

          <Card>
            <CardHeading title={T.howTitle} />
            <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm text-stone-700">
              {T.how.map(line => <li key={line}>{line}</li>)}
              {sheet?.sets?.[0] && <li>{T.toss(teamName('A'), teamName(sheet.sets[0].first))}</li>}
            </ol>
            {sheet?.teams && (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {[sheet.homeLetter, sheet.homeLetter === 'A' ? 'B' : 'A'].map(L => (
                  <div key={L}>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-stone-400">{T.rosters} · {teamName(L)} ({L})</p>
                    <p className="mt-1 text-sm tabular-nums text-stone-700">
                      {sheet.teams[L].players.map(p => `${p.no}${p.captain ? ` (${T.captain})` : ''}`).join(', ')}
                      {sheet.teams[L].liberos.length > 0 && ` · ${T.libero} ${sheet.teams[L].liberos.map(l => l.no).join(', ')}`}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {sheet?.sets && (
            <Card>
              <CardHeading title={T.startTitle} />
              <button type="button" onClick={downloadSetup} className={BTN_PRIMARY}>
                <Download size={16} aria-hidden="true" /> {T.setup}
              </button>
              <p className="mt-2 text-xs text-stone-500">{T.setupNote}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {[sheet.homeLetter, sheet.homeLetter === 'A' ? 'B' : 'A'].map(L => (
                  <button key={L} type="button" onClick={() => openPractice(L)} className={BTN_SECONDARY}>
                    <Printer size={16} aria-hidden="true" /> {T.practice(teamName(L))}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-stone-500">{T.practiceNote}</p>
            </Card>
          )}

          {sheet?.sets && (
            <Card>
              <CardHeading title={T.checkTitle} />
              <p className="mt-2 text-sm text-stone-600">{T.checkLead}</p>
              <label className={cn(BTN_SECONDARY, 'cursor-pointer')}>
                <FileCheck size={16} aria-hidden="true" /> {T.checkPick}
                <input type="file" accept=".json,application/json" className="sr-only" onChange={pickFile} />
              </label>
              <div aria-live="polite">
                {check?.error && <p className="mt-3 text-sm font-medium text-red-700">{check.error}</p>}
                {check && !check.error && check.result === null && <p className="mt-3 text-sm font-medium text-emerald-700">{T.checkOk}</p>}
                {check?.result && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-stone-800">
                    <span className="font-semibold">{T.checkAt(check.result.step, check.result.set)}</span> {diffText(check.result)}
                    <button type="button" onClick={() => showStep(check.result.step)} className="ml-2 underline decoration-stone-400 underline-offset-2 hover:text-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60">{T.showStep}</button>
                  </div>
                )}
              </div>
              <div className="mt-5 border-t border-stone-100 pt-2">
                <button type="button" onClick={openSheet} className={BTN_SECONDARY}>
                  <FileText size={16} aria-hidden="true" /> {T.sheet}
                </button>
                <p className="mt-2 text-xs text-stone-500">{T.sheetNote}</p>
                <button type="button" onClick={download} className={BTN_SECONDARY}>
                  <Download size={16} aria-hidden="true" /> {T.download}
                </button>
                <p className="mt-2 text-xs text-stone-500">{T.downloadNote}</p>
              </div>
            </Card>
          )}
        </div>

        <Card pad="flush">
          <div className="px-4 pt-4 sm:px-5">
            <SectionHeader title={T.steps} count={steps.length || undefined} />
            {sheet?.home && <p className="mt-1 text-xs font-semibold text-stone-700">{sheet.home} – {sheet.away}</p>}
            <p className="mt-1 text-xs text-stone-500">{T.timesNote}</p>
          </div>
          <div ref={listRef} className="max-h-[55vh] overflow-y-auto overscroll-contain px-2 pb-2 sm:px-3 lg:max-h-[70vh]">
            {!sheet && <p className="p-3 text-sm text-stone-500">…</p>}
            {sheet?.failed && <p className="p-3 text-sm text-red-700">{T.failed}</p>}
            {steps.map((st, i) => {
              const own = st.score
              // as team A:B (a point's score), then home first like the title
              const [sa, sb] = st.kind === 'point' || st.kind === 'replay' ? st.score : st.score && st.team === 'B' ? [st.score[1], st.score[0]] : st.score || []
              const [a, b] = sheet.homeLetter === 'A' ? [sa, sb] : [sb, sa]
              const first = i === 0 || steps[i - 1].set !== st.set
              return (
                <div key={i}>
                  {first && <p className="px-2 pt-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-stone-800">{T.set} {st.set}</p>}
                  <div
                    data-step={i + 1}
                    tabIndex={-1}
                    className={cn('flex items-start gap-3 px-2 py-1.5 focus:outline-none', !first && 'border-t border-stone-100', check?.result?.step === i + 1 && 'border-l-2 border-l-amber-500 bg-amber-50')}
                  >
                    <span className="w-6 shrink-0 pt-0.5 text-right text-[11px] tabular-nums text-stone-400">{i + 1}</span>
                    <span className="w-14 shrink-0 pt-0.5 text-[11px] tabular-nums text-stone-400" title={st.time == null ? T.noTime : undefined}>
                      {st.time == null ? '–' : clock(st.time)}
                    </span>
                    <span className="min-w-0 flex-1 text-sm">
                      {st.team && <><span className="text-[11px] font-semibold text-stone-600">{teamName(st.team)}</span>{' '}</>}
                      <span className={st.kind === 'point' ? 'text-stone-700' : 'font-semibold text-stone-900'}>{label(st)}</span>
                      {st.kind === 'replay' && <span className="mt-0.5 block text-xs text-stone-600">{T.replayHow} <span className="text-stone-400">{T.replayNote}</span></span>}
                    </span>
                    {own && <span className="shrink-0 pt-0.5 text-xs font-semibold tabular-nums text-stone-700">{a}:{b}</span>}
                  </div>
                </div>
              )
            })}
          </div>
        </Card>
      </div>
    </>
  )
}
