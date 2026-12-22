/**
 * lib/matchInfoMail.js: the match information mail (POST /api/match/send-info;
 * the route itself: matchSendPin.e2e.test.js).
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { matchInfoMail } from '../lib/matchInfoMail.js'

const match = { game_n: 991501, home_team: { name: 'OV Testteam A', short_name: 'TA' }, away_team: { name: 'OV Testteam B' }, hall: 'Sporthalle Musterdorf', city: 'Musterdorf', league: '3. Liga' }
const when = { date: '21.11.2026', time: '19:00' }
const PIN = '654321' // the checked game PIN (the route checks it first)
const info = (m, w, lang, al) => matchInfoMail(m, w, lang, al, PIN)

describe('matchInfoMail', () => {
  it('has every field in both parts, teams first, then when and where', () => {
    const { subject, text, html } = info(match, when, 'en')
    assert.equal(subject, 'Game 991501 eScoresheet')
    for (const v of ['991501', 'OV Testteam A', 'OV Testteam B', '21.11.2026', '19:00', 'Sporthalle Musterdorf', 'Musterdorf', '3. Liga']) {
      assert.ok(text.includes(v), `text: ${v}`)
      assert.ok(html.includes(v), `html: ${v}`)
    }
    assert.match(text, /^Home: OV Testteam A$/m)
    assert.match(text, /^Venue: Sporthalle Musterdorf$/m)
    assert.ok(text.indexOf('Home:') < text.indexOf('Date:') && text.indexOf('Date:') < text.indexOf('League:'))
    assert.ok(!/TA\b/.test(text), 'no short name')
    assert.ok(html.startsWith('<!doctype html>') && /<table/.test(html))
    assert.ok(!/<img|<link|<script|https?:|@import|url\(/i.test(html), 'no image, link, script or font')
    assert.equal(text.includes('<'), false, 'no markup in the text part')
  })

  it('writes each language with its own words, and falls back to English', () => {
    const words = { de: ['Spielinformationen', 'Heim', 'Halle', 'Spiel 991501 eScoresheet'], fr: ['Informations du match', 'Domicile', 'Salle', 'Match 991501 eScoresheet'], it: ['Informazioni sulla partita', 'Casa', 'Palestra', 'Partita 991501 eScoresheet'] }
    for (const [lang, ws] of Object.entries(words)) {
      const { subject, text, html } = info(match, when, lang)
      assert.ok(html.includes(`<html lang="${lang}"`))
      assert.ok(text.includes(ws[0]) && text.includes(ws[1] + ':') && text.includes(ws[2] + ':'), lang)
      assert.equal(subject, ws[3])
      assert.ok(!/VolleyManager/i.test(text + html))
    }
    assert.ok(info(match, when, 'de-CH').text.includes('Spielinformationen'))
    assert.ok(info(match, when, undefined, 'fr-CH,fr;q=0.9').text.includes('Domicile'), 'Accept-Language')
    assert.ok(info(match, when, 'xx', 'zz').text.includes('Match information'))
  })

  it('shows a missing value and an unknown time in words', () => {
    const { text, html } = info({ game_n: 7 }, { date: 'TBD', time: 'TBD' }, 'en')
    assert.match(text, /^Home: N\/A$/m)
    assert.match(text, /^Date: TBD$/m)
    assert.match(text, /^League: N\/A$/m)
    assert.ok(html.includes('TBD') && html.includes('N/A'))
    assert.equal(info({}, when, 'en').subject, 'Game N/A eScoresheet')
    assert.equal(info({ game_n: '12 <b>' }, when, 'en').subject, 'Game N/A eScoresheet')
  })

  it('escapes hostile names in the HTML and keeps one line each', () => {
    const evil = '<img src=x onerror=1>'
    const { text, html } = info({ game_n: 1, home_team: { name: evil }, away_team: { name: '"><script>alert(1)</script>' }, hall: `${evil}\r\nBcc: x@example.ch`, city: "' onmouseover='x", league: '&amp;' }, when, 'en')
    assert.ok(!html.includes('<img') && !html.includes('<script') && !/onerror=1>/.test(html.replace(/&lt;img src=x onerror=1&gt;/g, '')))
    assert.ok(html.includes('&lt;img src=x onerror=1&gt;') && html.includes('&lt;script&gt;') && html.includes('&amp;amp;'))
    assert.ok(!html.includes("' onmouseover"), 'quotes escaped')
    assert.match(text, /^Venue: <img src=x onerror=1> Bcc: x@example\.ch$/m, 'a line break cannot forge a line')
    assert.equal(text.split('\n').filter((l) => l.startsWith('Bcc:')).length, 0)
  })

  it('cuts a very long name and wraps it', () => {
    const name = 'Langername'.repeat(100)
    const { text, html } = info({ game_n: 1, home_team: { name }, away_team: { name: 'B' } }, when, 'en')
    assert.equal(text.match(/^Home: (.*)$/m)[1].length, 120)
    assert.ok(!html.includes(name.slice(0, 121)))
    assert.ok(/break-word/.test(html))
  })
  it('states the game PIN in both parts, in every language', () => {
    for (const lang of ['en', 'de', 'de-CH', 'fr', 'it']) {
      const { text, html } = info(match, when, lang)
      assert.ok(new RegExp(`^(Game PIN|Spiel-PIN|PIN du match|PIN della partita): 654321$`, 'm').test(text), `text ${lang}`)
      assert.ok(html.includes('654321'), `html ${lang}`)
    }
    assert.match(info(match, when, 'de').text, /^Spiel-PIN: 654321$/m)
    assert.match(info(match, when, 'de').text, /Bewahre die PIN gut auf/)
    assert.match(info(match, when, 'fr').text, /Garde le PIN/)
    assert.match(info(match, when, 'it').text, /Conserva il PIN/)
  })

  it('without a PIN (apps up to 26.12.11): the mail as before, no PIN line', () => {
    const m = matchInfoMail(match, when, 'en', undefined)
    assert.ok(!/PIN/.test(m.text) && !/PIN/.test(m.html))
    assert.match(m.text, /^Game number: /m)
  })

  it('refuses a malformed PIN', () => {
    for (const bad of ['', '12', 'abc', '12345678901234567']) {
      assert.throws(() => matchInfoMail(match, when, 'en', undefined, bad), /checked game PIN/, String(bad))
    }
  })
})
