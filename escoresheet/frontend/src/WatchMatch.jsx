// The "Real match" view of /dictate (watch and score, plan 18.12.2026): a
// national league match to score along with its replay. Their player is
// embedded from volleyballarena.tv (never copied); the steps come from the
// match's Swiss Volley eScoresheet read without names (public/watch/<game>.json,
// scripts/swiss-sheet.mjs) and their video times from the replay's score
// overlay (scripts/watch-times.mjs). The match file is OpenVolley's own
// translation of that sheet (domain/swissSheetMatch.js).
import { useEffect, useMemo, useState } from 'react'
import { Download, ExternalLink, Play } from 'lucide-react'
import { Card, CardHeading } from './ui/Card.jsx'
import { SegmentedControl } from './ui/SegmentedControl.jsx'
import { SectionHeader } from './ui/SectionHeader.jsx'
import { cn } from './ui/cn.js'
import { setTimeline } from './domain/swissSheet.js'
import { sheetToMatchData } from './domain/swissSheetMatch.js'

export const WATCH_GAMES = [
  { game: 401100, event: 80102 },
  { game: 401089, event: 80097 }
]

const TEXT = {
  en: {
    game: 'Match',
    lead: 'Score a real national league match along with its replay. The steps below are what the official scoresheet holds; the times say where each one is in the replay.',
    load: 'Load the video from volleyballarena.tv',
    loadNote: 'The video comes from volleyballarena.tv, Swiss Volley\'s streaming site. Nothing loads from there until you tap; then your browser connects to it.',
    open: 'Open the replay on volleyballarena.tv',
    noEmbed: 'If the player stays empty, open the replay in its own tab.',
    howTitle: 'Before you start',
    how: [
      'Start a test match in OpenVolley with these two teams and the shirt numbers below (names are not needed).',
      'The replay does not jump to a step: move its slider to the time shown.',
      'At the end, compare your scoresheet with OpenVolley\'s own translation of the official one.'
    ],
    toss: (a, first) => `Coin toss: ${a} is team A. The scoresheet does not record the toss, so take team A as its winner. ${first} serves first in set 1.`,
    rosters: 'Shirt numbers',
    captain: 'captain',
    libero: 'libero',
    download: 'Match file of the official scoresheet',
    downloadNote: 'Restore it in OpenVolley with Restore match to see the scoresheet this match gives in OpenVolley.',
    steps: 'Steps',
    set: 'Set',
    noTime: 'no video time',
    point: 'Point',
    timeout: 'Time-out',
    sub: (i, o) => `Substitution #${i} for #${o}`,
    sanction: { W: 'Warning', P: 'Penalty', E: 'Expulsion', D: 'Disqualification' },
    delay: { W: 'Delay warning', P: 'Delay penalty' },
    coach: 'Coach',
    timesNote: 'Times: a point where its rally starts, other steps where the score they follow shows up.',
    failed: 'The steps could not be loaded.'
  },
  de: {
    game: 'Spiel',
    lead: 'Schreib ein echtes Spiel der Nationalliga mit, während die Aufzeichnung läuft. Die Schritte sind das, was im offiziellen Matchblatt steht; die Zeiten sagen, wo jeder Schritt in der Aufzeichnung ist.',
    load: 'Video von volleyballarena.tv laden',
    loadNote: 'Das Video kommt von volleyballarena.tv, der Streaming-Seite von Swiss Volley. Erst wenn du tippst, lädt etwas von dort; dann verbindet sich dein Browser damit.',
    open: 'Aufzeichnung auf volleyballarena.tv öffnen',
    noEmbed: 'Bleibt der Player leer, öffne die Aufzeichnung in einem eigenen Tab.',
    howTitle: 'Bevor du startest',
    how: [
      'Starte in OpenVolley ein Testspiel mit diesen zwei Teams und den Rückennummern unten (Namen brauchst du nicht).',
      'Die Aufzeichnung springt nicht zu einem Schritt: zieh ihren Regler auf die angezeigte Zeit.',
      'Vergleiche am Ende dein Matchblatt mit OpenVolleys eigener Übersetzung des offiziellen.'
    ],
    toss: (a, first) => `Auslosung: ${a} ist Team A. Das Matchblatt hält die Auslosung nicht fest, nimm deshalb Team A als Gewinner. ${first} hat in Satz 1 den ersten Aufschlag.`,
    rosters: 'Rückennummern',
    captain: 'Captain',
    libero: 'Libero',
    download: 'Spieldatei des offiziellen Matchblatts',
    downloadNote: 'Stell sie in OpenVolley wieder her mit «Spiel wiederherstellen», dann siehst du das Matchblatt, das dieses Spiel in OpenVolley ergibt.',
    steps: 'Schritte',
    set: 'Satz',
    noTime: 'keine Videozeit',
    point: 'Punkt',
    timeout: 'Auszeit',
    sub: (i, o) => `Wechsel #${i} für #${o}`,
    sanction: { W: 'Verwarnung', P: 'Bestrafung', E: 'Hinausstellung', D: 'Disqualifikation' },
    delay: { W: 'Verwarnung Spielverzögerung', P: 'Bestrafung Spielverzögerung' },
    coach: 'Trainer',
    timesNote: 'Zeiten: ein Punkt dort, wo sein Ballwechsel beginnt, andere Schritte dort, wo der Spielstand erscheint, dem sie folgen.',
    failed: 'Die Schritte konnten nicht geladen werden.'
  },
  fr: {
    game: 'Match',
    lead: 'Note un vrai match de ligue nationale en suivant son enregistrement. Les étapes sont celles de la feuille de match officielle ; les temps disent où chacune se trouve dans l\'enregistrement.',
    load: 'Charger la vidéo de volleyballarena.tv',
    loadNote: 'La vidéo vient de volleyballarena.tv, le site de streaming de Swiss Volley. Rien ne se charge depuis ce site avant que tu touches le bouton ; ton navigateur s\'y connecte alors.',
    open: 'Ouvrir l\'enregistrement sur volleyballarena.tv',
    noEmbed: 'Si le lecteur reste vide, ouvre l\'enregistrement dans son propre onglet.',
    howTitle: 'Avant de commencer',
    how: [
      'Lance un match test dans OpenVolley avec ces deux équipes et les numéros de maillot ci-dessous (pas besoin des noms).',
      'L\'enregistrement ne saute pas à une étape : déplace son curseur au temps indiqué.',
      'À la fin, compare ta feuille de match avec la traduction de la feuille officielle faite par OpenVolley.'
    ],
    toss: (a, first) => `Tirage au sort : ${a} est l’équipe A. La feuille de match n’indique pas le tirage, prends donc l’équipe A comme gagnante. ${first} sert en premier au set 1.`,
    rosters: 'Numéros de maillot',
    captain: 'capitaine',
    libero: 'libéro',
    download: 'Fichier du match de la feuille officielle',
    downloadNote: 'Restaure-le dans OpenVolley avec « Restaurer le match » pour voir la feuille de match que ce match donne dans OpenVolley.',
    steps: 'Étapes',
    set: 'Set',
    noTime: 'pas de temps vidéo',
    point: 'Point',
    timeout: 'Temps mort',
    sub: (i, o) => `Remplacement #${i} pour #${o}`,
    sanction: { W: 'Avertissement', P: 'Pénalité', E: 'Expulsion', D: 'Disqualification' },
    delay: { W: 'Avertissement pour retard', P: 'Pénalité pour retard' },
    coach: 'Entraîneur',
    timesNote: 'Temps : un point là où son échange commence, les autres étapes là où apparaît le score qu’elles suivent.',
    failed: 'Les étapes n\'ont pas pu être chargées.'
  },
  it: {
    game: 'Partita',
    lead: 'Segna una vera partita di lega nazionale seguendo la sua registrazione. I passi sono quelli del referto ufficiale; i tempi dicono dove si trova ciascuno nella registrazione.',
    load: 'Carica il video da volleyballarena.tv',
    loadNote: 'Il video viene da volleyballarena.tv, il sito di streaming di Swiss Volley. Da lì non si carica nulla finché non tocchi; allora il tuo browser vi si collega.',
    open: 'Apri la registrazione su volleyballarena.tv',
    noEmbed: 'Se il player resta vuoto, apri la registrazione in una scheda a parte.',
    howTitle: 'Prima di iniziare',
    how: [
      'Avvia una partita di prova in OpenVolley con queste due squadre e i numeri di maglia qui sotto (i nomi non servono).',
      'La registrazione non salta a un passo: sposta il suo cursore al tempo indicato.',
      'Alla fine confronta il tuo referto con la traduzione del referto ufficiale fatta da OpenVolley.'
    ],
    toss: (a, first) => `Sorteggio: ${a} è la squadra A. Il referto non riporta il sorteggio, quindi prendi la squadra A come vincitrice. ${first} serve per prima nel set 1.`,
    rosters: 'Numeri di maglia',
    captain: 'capitano',
    libero: 'libero',
    download: 'File della partita del referto ufficiale',
    downloadNote: 'Ripristinalo in OpenVolley con «Ripristina partita» per vedere il referto che questa partita dà in OpenVolley.',
    steps: 'Passi',
    set: 'Set',
    noTime: 'nessun tempo video',
    point: 'Punto',
    timeout: 'Time-out',
    sub: (i, o) => `Sostituzione #${i} per #${o}`,
    sanction: { W: 'Ammonizione', P: 'Penalizzazione', E: 'Espulsione', D: 'Squalifica' },
    delay: { W: 'Ammonizione per ritardo', P: 'Penalizzazione per ritardo' },
    coach: 'Allenatore',
    timesNote: 'Tempi: un punto dove inizia il suo scambio, gli altri passi dove compare il punteggio che seguono.',
    failed: 'Non è stato possibile caricare i passi.'
  }
}

const clock = (t) => {
  const s = Math.max(0, Math.round(t))
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

/**
 * The steps of the whole match with their video times: a point is where its
 * rally starts (the score before it was shown), any other step where the
 * score it follows was shown.
 */
export function watchSteps (sheet) {
  const out = []
  sheet.sets.forEach((set, si) => {
    const times = sheet.video?.points?.[si] || []
    for (const st of setTimeline(sheet, set).steps) {
      // a set's first rally: its score shows up after it, the 0:0 long before
      const at = st.kind !== 'point' ? times[st.after] : st.after === 1 ? (times[1] != null ? times[1] - 20 : null) : times[st.after - 1]
      out.push({ ...st, set: set.index, time: at ?? null })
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
  const meta = WATCH_GAMES.find(g => g.game === game)

  useEffect(() => {
    let alive = true
    setSheet(null)
    setLoaded(false)
    fetch(`/watch/${game}.json`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(d => { if (alive) setSheet(d) })
      .catch(() => { if (alive) setSheet({ failed: true }) })
    return () => { alive = false }
  }, [game])

  const steps = useMemo(() => (sheet?.sets ? watchSteps(sheet) : []), [sheet])
  const teamName = (L) => (!sheet?.homeLetter ? L : L === sheet.homeLetter ? sheet.home : sheet.away)

  const download = () => {
    const data = sheetToMatchData(sheet)
    delete data.translationProblems
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `MatchData_${game}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const label = (st) => {
    if (st.kind === 'point') return T.point
    if (st.kind === 'timeout') return T.timeout
    if (st.kind === 'sub') return T.sub(st.in, st.out)
    if (st.who === 'D') return T.delay[st.type] || T.sanction[st.type]
    return `${T.sanction[st.type]} · ${st.who === 'C' ? T.coach : `#${st.who}`}`
  }

  const embed = `https://volleyballarena.tv/event/${meta.event}/embed`
  return (
    <>
      <div className="mb-4">
        <SegmentedControl
          ariaLabel={T.game}
          value={game}
          onChange={setGame}
          options={WATCH_GAMES.map(g => ({ value: g.game, label: String(g.game) }))}
        />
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
            {sheet?.sets && (
              <>
                <button
                  type="button"
                  onClick={download}
                  className="mt-4 inline-flex h-11 items-center gap-2 rounded-xl border border-stone-300 bg-white px-4 text-sm font-medium text-stone-700 transition-colors hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60"
                >
                  <Download size={16} aria-hidden="true" /> {T.download}
                </button>
                <p className="mt-2 text-xs text-stone-500">{T.downloadNote}</p>
              </>
            )}
          </Card>
        </div>

        <Card pad="flush">
          <div className="px-4 pt-4 sm:px-5">
            <SectionHeader title={T.steps} count={steps.length || undefined} />
            {sheet?.home && <p className="mt-1 text-xs font-semibold text-stone-700">{sheet.home} – {sheet.away}</p>}
            <p className="mt-1 text-xs text-stone-500">{T.timesNote}</p>
          </div>
          <div className="max-h-[55vh] overflow-y-auto overscroll-contain px-2 pb-2 sm:px-3 lg:max-h-[70vh]">
            {!sheet && <p className="p-3 text-sm text-stone-500">…</p>}
            {sheet?.failed && <p className="p-3 text-sm text-red-700">{T.failed}</p>}
            {steps.map((st, i) => {
              const own = st.score
              // as team A:B (a point's score), then home first like the title
              const [sa, sb] = st.kind === 'point' ? st.score : st.score && st.team === 'B' ? [st.score[1], st.score[0]] : st.score || []
              const [a, b] = sheet.homeLetter === 'A' ? [sa, sb] : [sb, sa]
              const first = i === 0 || steps[i - 1].set !== st.set
              return (
                <div key={i}>
                  {first && <p className="px-2 pt-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-stone-800">{T.set} {st.set}</p>}
                  <div className={cn('flex items-start gap-3 px-2 py-1.5', !first && 'border-t border-stone-100')}>
                    <span className="w-14 shrink-0 pt-0.5 text-[11px] tabular-nums text-stone-400" title={st.time == null ? T.noTime : undefined}>
                      {st.time == null ? '–' : clock(st.time)}
                    </span>
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="text-[11px] font-semibold text-stone-600">{teamName(st.team)}</span>{' '}
                      <span className={st.kind === 'point' ? 'text-stone-700' : 'font-semibold text-stone-900'}>{label(st)}</span>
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
