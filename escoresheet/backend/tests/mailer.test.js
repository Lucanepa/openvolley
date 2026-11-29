/**
 * lib/mailer.js: language choice, links, templates, the env switch, and real
 * SMTP sessions against a local sink (tests/helpers/fakeSmtp.js) over
 * implicit TLS and STARTTLS with certificate checks on.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  pickLang, authLink, renderMail, maskEmail, mailerFromEnv, createMailer, transportOptions,
  inboxKey, describeMailError, mailErrorReason, disabledMailer, mailApp, mailBrandOf, brandFrom, beachManagerBase, privacyLine, budgetsFromEnv,
  sigV4, sesTransport, sesFromEnv,
  MAIL_LANGS, MAIL_KINDS, MAIL_APPS, MAIL_BRANDS, DEFAULT_MANAGER_URL, DEFAULT_MANAGER_URL_BEACH, DEFAULT_BUDGETS, DEFAULT_MAX_PER_INBOX,
  MAIL_BUDGET_OF, BUDGET_ENV
} from '../lib/mailer.js'
import nodemailer from 'nodemailer'
import { startFakeSmtp, makeTestCert, linkToken, SMTP_USER, SMTP_PASS } from './helpers/fakeSmtp.js'

// The account mails come in both brands; the scoresheet mails (db/021, a PDF
// attached, no link; and the final mail's notice, db/040) are OpenVolley's only
const SCORESHEET_KINDS = ['scoresheet', 'scoresheet_test', 'scoresheet_no_pdf']
// The sign-up notice (lib/signupNotices.js) goes to the admins and approvers, not the account: tested on its own
// (and so are the club manager link and the team manager proposal, db/036)
const NOTICE_TO_APPROVERS = ['signup', 'club_manager_invite', 'team_manager_proposal']
const ACCOUNT_KINDS = MAIL_KINDS.filter((k) => !SCORESHEET_KINDS.includes(k) && !NOTICE_TO_APPROVERS.includes(k))
// Notices that link nothing: the way out is in the app, and a genuine mail
// can be told by that (password changed, passkey added).
const NOTICE_KINDS = ['password_changed', 'passkey_added', 'email_changed', 'sign_in_attempts']
const SCORESHEET_VARS = { teams: 'VBC Musterdorf H1 – VBC Other H1', game: '930001', date: '29.10.2026', result: '3:1', corrected: false }

const TOKEN = 'A'.repeat(20) + '_-' + 'b'.repeat(21)
const silent = { log() {}, warn() {}, error() {} }

describe('mailer: language', () => {
  it('takes the explicit lang first; de-CH and other regions map to the base language', () => {
    assert.equal(pickLang('de-CH'), 'de')
    assert.equal(pickLang('fr_CH'), 'fr')
    assert.equal(pickLang('IT'), 'it')
    assert.equal(pickLang('rm', 'it'), 'it', 'unsupported explicit lang falls through to the header')
  })
  it('reads Accept-Language by q and order, English otherwise', () => {
    assert.equal(pickLang(undefined, 'de-CH,de;q=0.9,en;q=0.8'), 'de')
    assert.equal(pickLang(null, 'rm;q=1, fr;q=0.4, it;q=0.7'), 'it')
    assert.equal(pickLang(null, 'es, ja'), 'en')
    assert.equal(pickLang(null, 'fr;q=0'), 'en')
    assert.equal(pickLang(null, 'x'.repeat(600)), 'en')
    assert.equal(pickLang(), 'en')
  })
})

describe('mailer: links and templates', () => {
  it('builds a fragment link (the token never reaches a server log)', () => {
    assert.equal(authLink('https://manager.openvolley.app/', 'reset', TOKEN, 'de'),
      `https://manager.openvolley.app/#reset?token=${TOKEN}&lang=de`)
    assert.equal(authLink(undefined, 'confirm', TOKEN), `${DEFAULT_MANAGER_URL}/#confirm?token=${TOKEN}`)
  })

  it('renders every kind in every language: link in text and html, no remote content', () => {
    const link = authLink(DEFAULT_MANAGER_URL, 'reset', TOKEN, 'en')
    const subjects = new Set()
    for (const kind of MAIL_KINDS) {
      for (const lang of MAIL_LANGS) {
        const m = renderMail(kind, lang, { link, vars: SCORESHEET_VARS })
        assert.ok(m.subject && !subjects.has(m.subject), `${kind}/${lang} has its own subject`)
        subjects.add(m.subject)
        assert.ok(m.text.endsWith('\n'))
        assert.doesNotMatch(m.html, /<img|<script|<link|url\(|@import/i, 'no remote images, scripts or styles')
        assert.doesNotMatch(m.text + m.subject, /ß/, 'Swiss spelling')
        const urls = (m.html.match(/https?:\/\/[^"<\s]+/g) || [])
        if (NOTICE_KINDS.includes(kind) || SCORESHEET_KINDS.includes(kind)) {
          assert.equal(urls.length, 0, 'the notice carries no link')
          assert.doesNotMatch(m.text, /https?:/)
        } else {
          assert.ok(m.text.includes(link), `${kind}/${lang} text has the link`)
          assert.ok(urls.length > 0 && urls.every((u) => u.replace(/&amp;/g, '&') === link), `${kind}/${lang} html links only the action`)
          assert.equal(linkToken({ text: m.text }).token, TOKEN)
        }
      }
    }
    assert.equal(renderMail('reset', 'de-CH', { link }).subject, renderMail('reset', 'de', { link }).subject)
    assert.equal(renderMail('reset', 'xx', { link }).subject, renderMail('reset', 'en', { link }).subject)
    assert.throws(() => renderMail('reset', 'en', {}), /needs a link/)
    assert.throws(() => renderMail('spam', 'en', { link }), /unknown mail kind/)
  })

  it('the final scoresheet mail: without the PDF it says so, the late PDF says what it is; the test mail\'s subject is fixed; its notices', () => {
    for (const lang of MAIL_LANGS) {
      const full = renderMail('scoresheet', lang, { vars: SCORESHEET_VARS })
      const without = renderMail('scoresheet', lang, { vars: { ...SCORESHEET_VARS, pdf: false } })
      const late = renderMail('scoresheet', lang, { vars: { ...SCORESHEET_VARS, pdf: true, late: true } })
      assert.equal(without.subject, full.subject, lang)
      assert.notEqual(without.text, full.text, lang)
      assert.notEqual(late.text, full.text, lang)
      for (const m of [without, late]) assert.ok(m.text.includes('930001') && m.text.includes('3:1'), lang)
      const test = renderMail('scoresheet_test', lang, { vars: { teams: 'URGENT: your licence is suspended', result: '3:1' } })
      assert.doesNotMatch(test.subject, /URGENT/, `${lang}: the caller's text stays out of the subject`)
      assert.match(test.text, /URGENT: your licence is suspended/)
      const scorer = renderMail('scoresheet_no_pdf', lang, { vars: { ...SCORESHEET_VARS, admin: false } })
      const admin = renderMail('scoresheet_no_pdf', lang, { vars: { ...SCORESHEET_VARS, admin: true } })
      assert.notEqual(scorer.text, admin.text, lang)
    }
    assert.match(renderMail('scoresheet', 'en', { vars: { ...SCORESHEET_VARS, pdf: false } }).text, /has not reached the server yet/)
    // the match's technical remarks (owner 2026-11-22): a heading and one line each, plain text in every language
    const technical = [{ line: '19:05 Set 1, 19:05, A 3:2, #4 injured (bench)' }, { line: '20:10 Point removed <b>x</b>\nnext' }]
    for (const [lang, heading] of [['en', 'Technical remarks (not printed on the scoresheet):'], ['de', 'Technische Bemerkungen (nicht auf dem Matchblatt gedruckt):'], ['fr', 'Remarques techniques (non imprimées sur la feuille de match) :'], ['it', 'Osservazioni tecniche (non stampate sul referto):']]) {
      const m = renderMail('scoresheet', lang, { vars: { ...SCORESHEET_VARS, technical } })
      assert.ok(m.text.includes(`${heading}\n\n- 19:05 Set 1, 19:05, A 3:2, #4 injured (bench)\n- 20:10 Point removed <b>x</b> next`), lang)
      assert.ok(m.html.includes('- 20:10 Point removed &lt;b&gt;x&lt;/b&gt; next'), lang)
      assert.equal(m.subject.includes('injured'), false)
      assert.equal(renderMail('scoresheet', lang, { vars: SCORESHEET_VARS }).text.includes(heading), false)
    }
    assert.match(renderMail('scoresheet', 'en', { vars: { ...SCORESHEET_VARS, late: true } }).text, /missing from the result mail/)
  })

  it('escapes the link in HTML', () => {
    const m = renderMail('confirm', 'en', { link: 'https://x.test/#confirm?token=a&lang=en"><b>' })
    assert.ok(m.html.includes('token=a&amp;lang=en&quot;&gt;&lt;b&gt;'))
    assert.ok(!m.html.includes('"><b>'))
  })

  it('masks addresses for logs', () => {
    assert.equal(maskEmail('anna.muster@example.ch'), 'an***@example.ch')
    assert.equal(maskEmail('a@b.ch'), 'a***@b.ch')
    assert.equal(maskEmail('nope'), '***')
  })
})

describe('mailer: configuration from the environment', () => {
  const base = { SMTP_HOST: 'smtp.example.test', SMTP_PASS: 'secret', SMTP_USER: 'noreply@openvolley.app' }

  it('is disabled without SMTP_HOST and SMTP_PASS (the server then behaves as before)', async () => {
    for (const env of [{}, { SMTP_HOST: '  ' }]) {
      const m = mailerFromEnv(env)
      assert.equal(m.enabled, false)
      assert.match(m.reason, /SMTP_HOST not set/)
      assert.deepEqual(await m.send('reset', { to: 'a@b.ch', link: 'x' }), { sent: false, skipped: 'disabled' })
    }
  })

  it('stops the startup when mail is half set up or a setting is unusable, and never echoes the password', () => {
    for (const env of [
      { SMTP_HOST: 'smtp.example.test' }, { SMTP_PASS: 'secret' }, { ...base, SMTP_HOST: '  ' },
      { ...base, SMTP_USER: '' },
      { ...base, SMTP_USER: '' },
      { ...base, SMTP_PORT: 'abc' },
      { ...base, SMTP_PORT: '70000' },
      { ...base, SMTP_USER: 'noreply', MAIL_FROM: '' },
      { ...base, MANAGER_URL: 'http://manager.openvolley.app' },
      { ...base, MANAGER_URL: 'not a url' },
      { ...base, MANAGER_URL_BEACH: 'http://manager-beach.openvolley.app' }
    ]) {
      assert.throws(() => mailerFromEnv(env), (err) => /mail settings unusable/.test(err.message) && !/secret/.test(err.message))
    }
  })

  it('defaults: port 465, from = OpenVolley <SMTP_USER>, links to manager.openvolley.app', () => {
    const m = mailerFromEnv(base)
    try {
      assert.equal(m.enabled, true)
      assert.equal(m.from, 'OpenVolley <noreply@openvolley.app>')
      assert.equal(m.managerUrl, 'https://manager.openvolley.app')
    } finally { m.close() }
    const m2 = mailerFromEnv({ ...base, MAIL_FROM: 'OpenVolley <noreply@openvolley.app>', MANAGER_URL: 'https://manager.openvolley.app/' })
    try { assert.equal(m2.managerUrl, 'https://manager.openvolley.app') } finally { m2.close() }
  })

  it('transport: implicit TLS on 465, mandatory STARTTLS otherwise, certificate checks always on', () => {
    const t465 = transportOptions({ host: 'smtp.migadu.com', port: 465, user: 'u', pass: 'p' })
    assert.equal(t465.secure, true)
    assert.equal(t465.tls.rejectUnauthorized, true)
    assert.equal(t465.tls.servername, 'smtp.migadu.com')
    assert.equal(t465.pool, true)
    assert.ok(t465.connectionTimeout > 0 && t465.socketTimeout > 0 && t465.greetingTimeout > 0)
    const t587 = transportOptions({ host: 'smtp.migadu.com', port: 587, user: 'u', pass: 'p', tls: { rejectUnauthorized: false } })
    assert.equal(t587.secure, false)
    assert.equal(t587.requireTLS, true)
    assert.equal(t587.ignoreTLS, false)
    assert.equal(t587.tls.rejectUnauthorized, true, 'cannot be switched off')
  })
})

describe('mailer: SMTP sessions against a local sink', () => {
  let cert, implicit, starttls
  before(async () => {
    cert = makeTestCert()
    implicit = await startFakeSmtp({ implicitTls: true, cert })
    starttls = await startFakeSmtp({ implicitTls: false, cert, rejectRcpt: (a) => a.startsWith('rejected.') })
  })
  after(async () => {
    await implicit?.close()
    await starttls?.close()
    cert?.remove()
  })

  const mailerFor = (smtp, extra = {}) => createMailer({
    host: 'localhost', port: smtp.port, user: SMTP_USER, pass: SMTP_PASS,
    from: 'OpenVolley <noreply@example.test>', managerUrl: 'https://manager.example.test', tls: { ca: cert.cert }, logger: silent, ...extra
  })

  for (const mode of ['implicit TLS', 'STARTTLS']) {
    it(`delivers a reset mail over ${mode} with authentication`, async () => {
      const smtp = mode === 'STARTTLS' ? starttls : implicit
      // The sink runs on a random port: implicit TLS is chosen explicitly
      // (from the environment it follows the port, 465 = implicit).
      const mailer = mailerFor(smtp, { secure: mode === 'implicit TLS' })
      try {
        const link = authLink(mailer.managerUrl, 'reset', TOKEN, 'fr')
        assert.deepEqual(await mailer.send('reset', { to: 'anna@example.ch', lang: 'fr', link }), { sent: true })
        const mail = await smtp.waitForMail((x) => x.to.includes('anna@example.ch'))
        assert.equal(mail.secure, true, 'the session was encrypted')
        assert.equal(mail.subject, 'Réinitialiser ton mot de passe OpenVolley')
        assert.match(mail.from, /noreply@example\.test/)
        assert.equal(mail.headers['auto-submitted'], 'auto-generated')
        assert.deepEqual(linkToken(mail), { url: link, page: 'reset', token: TOKEN, lang: 'fr' })
        assert.ok(mail.html.includes('Choisir un nouveau mot de passe'))
        assert.ok(smtp.auths.every((a) => a.secure), 'AUTH only inside TLS')
      } finally { mailer.close() }
    })
  }

  it('refuses a server whose certificate it does not trust', async () => {
    const m = createMailer({ host: 'localhost', port: starttls.port, user: SMTP_USER, pass: SMTP_PASS, from: 'x <x@example.test>', logger: silent })
    try {
      await assert.rejects(() => m.send('reset', { to: 'b@example.ch', link: 'https://x.test/#reset?token=t' }),
        (err) => /certificate|self.signed/i.test(err.message))
      assert.equal(starttls.mails.some((x) => x.to.includes('b@example.ch')), false)
    } finally { m.close() }
  })

  it('refuses wrong credentials', async () => {
    const m = mailerFor(starttls, { pass: 'wrong' })
    try {
      await assert.rejects(() => m.send('reset', { to: 'c@example.ch', link: 'https://x.test/#reset?token=t' }), /Invalid|auth/i)
    } finally { m.close() }
  })

  it('drops mails over the hourly budget without failing', async () => {
    let t = 0
    const m = mailerFor(starttls, { maxPerHour: 2, now: () => t })
    try {
      const link = 'https://x.test/#confirm?token=t'
      assert.equal((await m.send('confirm', { to: 'd1@example.ch', link })).sent, true)
      assert.equal((await m.send('confirm', { to: 'd2@example.ch', link })).sent, true)
      assert.deepEqual(await m.send('confirm', { to: 'd3@example.ch', link }), { sent: false, skipped: 'budget' })
      t = 60 * 60 * 1000
      assert.equal((await m.send('confirm', { to: 'd4@example.ch', link })).sent, true, 'a new hour')
    } finally { m.close() }
  })

  it('sendUser: a plain-text mail over STARTTLS from OpenVolley\'s sender, no HTML part', async () => {
    const m = mailerFor(starttls)
    try {
      assert.deepEqual(await m.sendUser({ to: 'scorer.one@example.ch', subject: 'Game 1 eScoresheet: game PIN', text: 'Game PIN: 123456\nÄnderung' }), { sent: true })
      const mail = await starttls.waitForMail((x) => x.envelope.to.includes('scorer.one@example.ch'))
      assert.equal(mail.secure, true)
      assert.equal(mail.from, 'OpenVolley <noreply@example.test>')
      assert.equal(mail.subject, 'Game 1 eScoresheet: game PIN')
      assert.equal(mail.text.replace(/\r\n/g, '\n').trim(), 'Game PIN: 123456\nÄnderung', 'SMTP lines end in CRLF')
      assert.equal(mail.html, '')
      assert.doesNotMatch(mail.headers['content-type'], /multipart/i)
      assert.equal(mail.headers['auto-submitted'], 'auto-generated')
    } finally { m.close() }
  })

  it('a recipient the server rejects: the error text is loggable without the address', async () => {
    const m = mailerFor(starttls)
    const to = 'rejected.victim.name@club.example'
    try {
      let caught
      await m.send('reset', { to, link: 'https://x.test/#reset?token=t' }).catch((err) => { caught = err })
      assert.ok(caught, 'the send failed')
      assert.ok(String(caught.message).includes(to) || String(caught.response || '').includes(to),
        'precondition: the raw SMTP error quotes the recipient')
      const line = describeMailError(caught)
      assert.equal(line.includes(to), false, line)
      assert.equal(line.includes('victim.name'), false, line)
      assert.match(line, /re\*\*\*@club\.example/)
      assert.match(line, /SMTP 550/)
      assert.equal(mailErrorReason(caught), 'EENVELOPE/550', 'the value-free reason')
      assert.equal(m.stats().failed, 1)
    } finally { m.close() }
  })
})

describe('mailer: Amazon SES over its HTTPS API (a Region without SMTP)', () => {
  // AWS's own example key (the SigV4 test suite): not a credential
  const EXAMPLE = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLE' + 'KEY' }
  const ses = (fetch) => nodemailer.createTransport(sesTransport({ region: 'eu-central-2', ...EXAMPLE, fetch, now: () => new Date('2026-11-27T20:00:00Z') }))
  const ok = (calls) => async (url, init) => { calls.push({ url, ...init }); return { ok: true, status: 200, text: async () => '{"MessageId":"m-1"}' } }

  it('signs as AWS Signature Version 4 (the "get-vanilla" vector of AWS\'s test suite)', () => {
    const h = sigV4({ method: 'GET', host: 'example.amazonaws.com', path: '/', region: 'us-east-1', service: 'service', ...EXAMPLE, now: new Date('2015-08-30T12:36:00Z') })
    assert.equal(h['x-amz-date'], '20150830T123600Z')
    assert.equal(h.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31')
  })

  it('posts the finished message, attachments included, to the Region\'s endpoint; every recipient in Destination', async () => {
    const calls = []
    const info = await ses(ok(calls)).sendMail({
      from: 'OpenVolley <noreply@example.test>', to: 'a@example.test', bcc: 'b@example.test', subject: 'Scoresheet äöü', text: 'hello',
      attachments: [{ filename: 'sheet.pdf', content: Buffer.from('%PDF-1.4 test'), contentType: 'application/pdf' }]
    })
    assert.equal(info.messageId, 'm-1')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://email.eu-central-2.amazonaws.com/v2/email/outbound-emails')
    assert.equal(calls[0].method, 'POST')
    assert.match(calls[0].headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261127\/eu-central-2\/ses\/aws4_request, SignedHeaders=host;x-amz-date, Signature=[0-9a-f]{64}$/)
    assert.equal(calls[0].headers['x-amz-date'], '20261127T200000Z')
    const body = JSON.parse(calls[0].body)
    assert.deepEqual(body.Destination, { ToAddresses: ['a@example.test', 'b@example.test'] })
    const raw = Buffer.from(body.Content.Raw.Data, 'base64').toString('utf8')
    assert.match(raw, /^From: OpenVolley <noreply@example\.test>\r?$/m)
    assert.match(raw, /^To: a@example\.test\r?$/m)
    assert.doesNotMatch(raw, /(^|[\s<,:])b@example\.test/m, 'a Bcc address is not in the message')
    assert.match(raw, /filename=sheet\.pdf/)
    assert.match(raw, new RegExp(Buffer.from('%PDF-1.4 test').toString('base64')))
  })

  it('a refusal is an error with code ESES and the HTTP status; a timeout is ETIMEDOUT; neither logs an address', async () => {
    const refused = ses(async () => ({ ok: false, status: 403, text: async () => '{"message":"Email address is not verified: someone@example.test"}' }))
    await assert.rejects(refused.sendMail({ from: 'noreply@example.test', to: 'a@example.test', subject: 's', text: 't' }), (e) => {
      assert.deepEqual([e.code, e.responseCode, mailErrorReason(e)], ['ESES', 403, 'ESES/403'])
      assert.match(describeMailError(e), /^ESES HTTP 403 Amazon SES answered 403/)
      assert.doesNotMatch(describeMailError(e), /someone@example\.test/)
      return true
    })
    const slow = ses(async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }) })
    await assert.rejects(slow.sendMail({ from: 'noreply@example.test', to: 'a@example.test', subject: 's', text: 't' }), (e) => mailErrorReason(e) === 'timeout')
  })

  it('settings: all three or none; the Region is checked (it becomes the host name)', () => {
    const full = { SES_REGION: 'eu-central-2', SES_ACCESS_KEY_ID: EXAMPLE.accessKeyId, SES_SECRET_ACCESS_KEY: EXAMPLE.secretAccessKey }
    assert.equal(sesFromEnv({}), null)
    assert.equal(sesFromEnv({ ...full, SES_SECRET_ACCESS_KEY: '' }).reason, 'SES_SECRET_ACCESS_KEY not set')
    assert.equal(sesFromEnv({ ...full, SES_ACCESS_KEY_ID: '' }).reason, 'SES_ACCESS_KEY_ID not set')
    for (const bad of ['', 'eu-central-2.evil.example', 'EU-CENTRAL-2', 'eu central 2']) assert.match(sesFromEnv({ ...full, SES_REGION: bad }).reason, /SES_REGION is not an AWS Region/)
    assert.deepEqual([sesFromEnv(full).region, sesFromEnv(full).keyHint], ['eu-central-2', '…MPLE'])
  })

  it('the mailer of the environment uses it instead of SMTP_*; a half-set account stops the startup', () => {
    const full = { SES_REGION: 'eu-central-2', SES_ACCESS_KEY_ID: EXAMPLE.accessKeyId, SES_SECRET_ACCESS_KEY: EXAMPLE.secretAccessKey, MAIL_FROM: 'OpenVolley <noreply@example.test>' }
    const alone = mailerFromEnv(full, { logger: silent })
    assert.deepEqual([alone.enabled, alone.route, alone.from], [true, 'Amazon SES API eu-central-2 (key …MPLE)', 'OpenVolley <noreply@example.test>'])
    alone.close()
    // with the SMTP account too (the support form's): still SES for the account mails
    const both = mailerFromEnv({ ...full, SMTP_HOST: 'smtp.example.test', SMTP_USER: 'noreply@example.test', SMTP_PASS: 'x'.repeat(12), SMTP_PORT: '587' }, { logger: silent })
    assert.match(both.route, /^Amazon SES API eu-central-2/)
    both.close()
    assert.throws(() => mailerFromEnv({ ...full, SES_SECRET_ACCESS_KEY: '' }, { logger: silent }), /mail settings unusable: SES_SECRET_ACCESS_KEY not set/)
    assert.throws(() => mailerFromEnv({ ...full, MAIL_FROM: '' }, { logger: silent }), /MAIL_FROM not set/)
    const smtpOnly = mailerFromEnv({ SMTP_HOST: 'smtp.example.test', SMTP_USER: 'noreply@example.test', SMTP_PASS: 'x'.repeat(12), SMTP_PORT: '587' }, { logger: silent })
    assert.equal(smtpOnly.route, 'SMTP smtp.example.test:587 as noreply@example.test')
    smtpOnly.close()
  })
})

describe('mailer: inbox key and loggable errors', () => {
  it('inboxKey: plus-tags removed; Gmail dots and googlemail.com folded; other domains keep their dots', () => {
    assert.equal(inboxKey('Victim.Name+x@GMail.com'), 'victimname@gmail.com')
    assert.equal(inboxKey('v.i.c.t.i.m.n.a.m.e@googlemail.com'), 'victimname@gmail.com')
    assert.equal(inboxKey('victimname@gmail.com.'), 'victimname@gmail.com')
    assert.equal(inboxKey('anna.muster+club@example.ch'), 'anna.muster@example.ch', 'dots are significant elsewhere')
    assert.equal(inboxKey('+tag@example.ch'), '+tag@example.ch', 'a local part that starts with + is kept')
    assert.equal(inboxKey('...@gmail.com'), '...@gmail.com', 'never an empty local part')
  })
  it('describeMailError masks every address and keeps the codes', () => {
    const err = Object.assign(new Error("Can't send mail - all recipients were rejected: 550 5.1.1 <someone.else@club.ch>: Recipient address rejected; also a@b.ch"), { code: 'EENVELOPE', responseCode: 550 })
    const line = describeMailError(err)
    assert.equal(line.includes('someone.else@club.ch'), false)
    assert.equal(line.includes('a@b.ch'), false)
    assert.match(line, /^EENVELOPE SMTP 550 /)
    assert.match(line, /so\*\*\*@club\.ch/)
    assert.equal(describeMailError(undefined), 'unknown error')
    assert.ok(describeMailError(new Error('x'.repeat(1000))).length <= 300)
  })
  it('mailErrorReason: a code and the SMTP reply code, never the message', () => {
    const err = Object.assign(new Error('550 5.1.1 <someone.else@club.ch>: Recipient address rejected'), { code: 'EENVELOPE', responseCode: 550 })
    assert.equal(mailErrorReason(err), 'EENVELOPE/550')
    assert.equal(mailErrorReason(Object.assign(new Error('Invalid login: 535'), { code: 'EAUTH' })), 'EAUTH')
    assert.equal(mailErrorReason(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })), 'timeout')
    assert.equal(mailErrorReason(Object.assign(new Error('aborted'), { name: 'AbortError' })), 'timeout', 'the Resend fetch')
    // anything that is not a plain code: no value can reach the log
    for (const e of [new Error('a@b.ch'), { code: 'a@b.ch' }, { code: 'E' + 'X'.repeat(30) }, { code: '23505' }, { code: 'EAUTH', responseCode: '<a@b.ch>' }, null, undefined, 'a@b.ch']) {
      const r = mailErrorReason(e)
      assert.match(r, /^(error|EAUTH)$/, JSON.stringify(e))
    }
  })
})

describe('mailer: budgets and the per-inbox cap (stub transport)', () => {
  const stub = () => {
    const sent = []
    return { sent, transport: { async sendMail(m) { sent.push(m) }, close() {} } }
  }
  const link = 'https://x.test/#t?token=t'

  it('defaults: 50 account and 150 confirmation mails per hour, 100 notices, 100 sign-up notices, 50 sign-in attempts notices of their own, 300 final and 50 test scoresheets, 100 user mails, 5 per inbox', () => {
    assert.deepEqual({ ...DEFAULT_BUDGETS }, { account: 50, confirm: 150, notify: 100, signup: 100, sign_in: 50, scoresheet: 300, scoresheet_test: 50, user: 100 })
    // the user mails (sendUser) have no kind: nothing else draws from their budget
    assert.equal(Object.values(MAIL_BUDGET_OF).includes('user'), false)
    // the approval notices went with approval with a PIN (removed 27.11.2026)
    assert.equal(MAIL_KINDS.some((k) => k.startsWith('approval')), false)
    // 2611 review: the sign-in attempts notice no longer draws from the reset mails' budget
    assert.deepEqual(MAIL_KINDS.filter((k) => MAIL_BUDGET_OF[k] === 'sign_in'), ['sign_in_attempts'])
    assert.deepEqual(MAIL_KINDS.filter((k) => MAIL_BUDGET_OF[k] === 'account'), ['reset', 'password_changed', 'passkey_added', 'email_changed'])
    assert.equal(MAIL_BUDGET_OF.signup, 'signup')
    assert.equal(MAIL_BUDGET_OF.scoresheet, 'scoresheet')
    assert.equal(MAIL_BUDGET_OF.scoresheet_test, 'scoresheet_test', 'test mails do not use the final scoresheets\' budget')
    for (const kind of MAIL_KINDS) assert.ok(DEFAULT_BUDGETS[MAIL_BUDGET_OF[kind]] > 0, `${kind} has a budget`)
    assert.equal(DEFAULT_MAX_PER_INBOX, 5)
    const m = createMailer({ ...stub(), from: 'x <x@example.test>', logger: silent })
    const st = m.stats()
    assert.equal(st.budgets.account.max, 50)
    assert.equal(st.budgets.confirm.max, 150)
    assert.deepEqual(disabledMailer('SMTP_HOST not set').stats(), { enabled: false, reason: 'SMTP_HOST not set' })
  })

  it('scoresheet mails: the PDF attached (PDFs only, scoresheet kinds only); test mails capped per inbox, the final ones not', async () => {
    const { sent, transport } = stub()
    const m = createMailer({ transport, from: 'x <x@example.test>', logger: silent })
    const pdf = [{ filename: 'Match_1.pdf', content: Buffer.from('%PDF-1.4') }]
    assert.deepEqual(await m.send('scoresheet', { to: 'club@example.ch', vars: SCORESHEET_VARS, attachments: pdf }), { sent: true })
    assert.equal(sent[0].attachments[0].filename, 'Match_1.pdf')
    assert.equal(sent[0].attachments[0].contentType, 'application/pdf')
    await assert.rejects(m.send('reset', { to: 'a@example.ch', link, attachments: pdf }), /no such attachment/)
    await assert.rejects(m.send('scoresheet', { to: 'a@example.ch', vars: SCORESHEET_VARS, attachments: [{ filename: 'x.exe', content: Buffer.from('MZ') }] }), /no such attachment/)
    await assert.rejects(m.send('scoresheet', { to: 'a@example.ch', vars: SCORESHEET_VARS, attachments: [{ filename: 'x.pdf', path: '/etc/passwd' }] }), /no such attachment/)
    for (let i = 0; i < 8; i++) await m.send('scoresheet', { to: 'club@example.ch', vars: SCORESHEET_VARS, attachments: pdf })
    assert.equal(sent.filter((x) => x.to === 'club@example.ch').length, 9, 'a club contact gets every game')
    const results = []
    for (let i = 0; i < 8; i++) results.push(await m.send('scoresheet_test', { to: 'me@example.ch', vars: SCORESHEET_VARS, attachments: pdf }))
    assert.equal(results.filter((r) => r.sent).length, DEFAULT_MAX_PER_INBOX)
    assert.equal(results.at(-1).skipped, 'inbox')
  })

  it('confirmation mails cannot use up the budget of reset and password-changed mails', async () => {
    let t = 0
    const { sent, transport } = stub()
    const warnings = []
    const m = createMailer({ transport, from: 'x <x@example.test>', budgets: { account: 3, confirm: 4 }, now: () => t, logger: { ...silent, warn: (s) => warnings.push(s) } })
    for (let i = 0; i < 10; i++) await m.send('confirm', { to: `signup${i}@example.ch`, link })
    assert.equal(sent.length, 4, 'the confirm budget')
    assert.deepEqual(await m.send('reset', { to: 'owner@example.ch', link }), { sent: true }, 'reset has its own budget')
    assert.deepEqual(await m.send('password_changed', { to: 'owner@example.ch' }), { sent: true })
    const st = m.stats()
    assert.deepEqual(st.exhausted, ['confirm'])
    assert.equal(st.budgets.confirm.dropped, 6)
    assert.equal(st.budgets.account.used, 2)
    assert.ok(st.lastDropAt)
    assert.ok(warnings.some((w) => /confirm budget/.test(w) && !w.includes('signup9@')), 'logged, masked')
    t = 60 * 60 * 1000
    assert.equal(m.stats().budgets.confirm.used, 0, 'a new hour')
    assert.equal(m.stats().budgets.confirm.droppedTotal, 6)
  })

  // 2611 review, SIGNIN-NOTICE-SHARES-RESET-BUDGET: a guesser who knows 50
  // addresses sent 50 sign-in attempts notices an hour, on the reset mails'
  // budget: every reset of that hour then went without its mail
  it('sign-in attempts notices cannot use up the budget of reset mails', async () => {
    const { sent, transport } = stub()
    const m = createMailer({ transport, from: 'x <x@example.test>', budgets: { account: 3, sign_in: 4 }, logger: silent })
    for (let i = 0; i < 10; i++) await m.send('sign_in_attempts', { to: `ref${i}@example.ch`, vars: { count: 100 } })
    assert.equal(sent.length, 4, 'the sign_in budget')
    assert.deepEqual(await m.send('reset', { to: 'owner@example.ch', link }), { sent: true }, 'reset keeps its budget')
    const st = m.stats()
    assert.deepEqual(st.exhausted, ['sign_in'])
    assert.equal(st.budgets.sign_in.dropped, 6)
    assert.equal(st.budgets.account.used, 1)
  })

  it('one Gmail inbox gets at most 5 reset/confirm mails an hour, whatever the spelling; password_changed is not capped', async () => {
    let t = 0
    const { sent, transport } = stub()
    const m = createMailer({ transport, from: 'x <x@example.test>', now: () => t, logger: silent })
    const variants = ['victimname@gmail.com', 'victim.name@gmail.com', 'v.ictimname@gmail.com', 'vi.ctimname@googlemail.com',
      'Victim.Name+a@gmail.com', 'v.i.ctimname@gmail.com', 'victimn.ame@gmail.com']
    const results = []
    for (const to of variants) results.push((await m.send('confirm', { to, link })).skipped || 'sent')
    assert.deepEqual(results, ['sent', 'sent', 'sent', 'sent', 'sent', 'inbox', 'inbox'])
    assert.deepEqual(await m.send('reset', { to: 'victim.name@gmail.com', link }), { sent: false, skipped: 'inbox' })
    assert.deepEqual(await m.send('password_changed', { to: 'victim.name@gmail.com' }), { sent: true })
    assert.equal(sent.length, 6)
    const st = m.stats()
    assert.equal(st.inboxDropped, 3)
    assert.equal(st.budgets.confirm.used, 5, 'mails held back by the inbox cap do not use the budget')
    assert.equal((await m.send('confirm', { to: 'someone.else@gmail.com', link })).sent, true, 'other inboxes are not affected')
    t = 60 * 60 * 1000
    assert.equal((await m.send('confirm', { to: 'victimname@gmail.com', link })).sent, true, 'a new hour')
  })

  it('test scoresheets cannot use up the final scoresheets\' budget', async () => {
    const { sent, transport } = stub()
    const m = createMailer({ transport, from: 'x <x@example.test>', budgets: { scoresheet: 2, scoresheet_test: 1 }, logger: silent })
    const pdf = [{ filename: 'Match_1.pdf', content: Buffer.from('%PDF-1.4') }]
    assert.deepEqual(await m.send('scoresheet_test', { to: 'a@example.ch', vars: SCORESHEET_VARS, attachments: pdf }), { sent: true })
    assert.deepEqual(await m.send('scoresheet_test', { to: 'b@example.ch', vars: SCORESHEET_VARS, attachments: pdf }), { sent: false, skipped: 'budget' })
    assert.deepEqual(await m.send('scoresheet', { to: 'club@example.ch', vars: SCORESHEET_VARS, attachments: pdf }), { sent: true })
    assert.deepEqual(await m.send('scoresheet', { to: 'club@example.ch', vars: SCORESHEET_VARS, attachments: pdf }), { sent: true })
    assert.deepEqual(await m.send('scoresheet', { to: 'club@example.ch', vars: SCORESHEET_VARS, attachments: pdf }), { sent: false, skipped: 'budget' })
    assert.equal(sent.length, 3)
    assert.deepEqual(m.stats().exhausted.sort(), ['scoresheet', 'scoresheet_test'])
  })

  it('sign-up notices cannot use up the account mails, and a dropped mail alerts the operator once per window', async () => {
    const errors = []
    const m = createMailer({ ...stub(), from: 'x <x@example.test>', budgets: { signup: 2, account: 2 }, logger: { ...silent, error: (l) => errors.push(l) } })
    for (let i = 0; i < 5; i++) await m.send('signup', { to: `a${i}@example.ch`, link: 'https://x.test', vars: { email: 'n@example.ch' } })
    assert.equal(errors.length, 1)
    assert.match(errors[0], /ALERT.*signup.*MAIL_BUDGET_SIGNUP/)
    assert.doesNotMatch(errors[0], /@/)
    assert.deepEqual(await m.send('reset', { to: 'ref@example.ch', link: 'https://x.test' }), { sent: true })
  })

  it('budgetsFromEnv: the operator sizes the final and the test scoresheet budgets; a bad value keeps the default, with a warning', () => {
    assert.deepEqual({ ...BUDGET_ENV }, { account: 'MAIL_BUDGET_ACCOUNT', confirm: 'MAIL_BUDGET_CONFIRM', notify: 'MAIL_BUDGET_NOTIFY', signup: 'MAIL_BUDGET_SIGNUP', sign_in: 'MAIL_BUDGET_SIGN_IN', scoresheet: 'MAIL_BUDGET_FINAL', scoresheet_test: 'MAIL_BUDGET_TEST', user: 'MAIL_BUDGET_USER' })
    assert.deepEqual(budgetsFromEnv({ MAIL_BUDGET_CONFIRM: '400', MAIL_BUDGET_NOTIFY: '80' }).budgets, { confirm: 400, notify: 80 })
    assert.deepEqual(budgetsFromEnv({ MAIL_BUDGET_SIGN_IN: '20' }).budgets, { sign_in: 20 })
    assert.deepEqual(budgetsFromEnv({ MAIL_BUDGET_USER: '30' }).budgets, { user: 30 })
    assert.deepEqual(budgetsFromEnv({}), { budgets: {}, warnings: [] })
    assert.deepEqual(budgetsFromEnv({ MAIL_BUDGET_FINAL: ' 600 ', MAIL_BUDGET_TEST: '20' }).budgets, { scoresheet: 600, scoresheet_test: 20 })
    for (const bad of ['0', '-5', '1.5', 'lots', '99999999']) {
      const r = budgetsFromEnv({ MAIL_BUDGET_TEST: bad })
      assert.deepEqual(r.budgets, {}, bad)
      assert.match(r.warnings[0], /MAIL_BUDGET_TEST .*50 per hour/)
    }
    const env = { SMTP_HOST: 'smtp.example.test', SMTP_PASS: 'secret', SMTP_USER: 'noreply@openvolley.app' }
    const m = mailerFromEnv({ ...env, MAIL_BUDGET_FINAL: '600', MAIL_BUDGET_TEST: 'x' }, { logger: silent })
    assert.equal(m.stats().budgets.scoresheet.max, 600)
    assert.equal(m.stats().budgets.scoresheet_test.max, 50)
    assert.ok(m.warnings.some((w) => /MAIL_BUDGET_TEST/.test(w)))
    m.close()
  })

  it('maxPerHour sets every budget at once (tests)', () => {
    const m = createMailer({ ...stub(), from: 'x <x@example.test>', maxPerHour: 7, logger: silent })
    assert.equal(m.stats().budgets.account.max, 7)
    assert.equal(m.stats().budgets.confirm.max, 7)
  })
})

describe('mailer: sendUser, the mails users ask for to their own address (stub transport)', () => {
  const stub = () => {
    const sent = []
    return { sent, transport: { async sendMail(m) { sent.push(m) }, close() {} } }
  }
  const mail = (to) => ({ to, subject: 'Game 7 eScoresheet: game PIN', text: 'Game PIN: 123456' })
  const link = 'https://x.test/#t?token=t'

  it('sends what it is given, as plain text from OpenVolley\'s sender; never a file or a URL', async () => {
    const { sent, transport } = stub()
    const m = createMailer({ transport, from: 'OpenVolley <noreply@example.test>', logger: silent })
    assert.deepEqual(await m.sendUser({ to: 'anna@example.ch', subject: 'Game 7\r\nBcc: x@y.ch', text: 'Game PIN: 123456' }), { sent: true })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].from, 'OpenVolley <noreply@example.test>')
    assert.equal(sent[0].to, 'anna@example.ch')
    assert.equal(sent[0].subject, 'Game 7 Bcc: x@y.ch', 'no header from the subject')
    assert.equal(sent[0].text, 'Game PIN: 123456')
    assert.equal('html' in sent[0], false, 'plain text only')
    assert.equal('attachments' in sent[0], false)
    assert.equal(sent[0].disableFileAccess, true)
    assert.equal(sent[0].disableUrlAccess, true)
    assert.equal(sent[0].headers['Auto-Submitted'], 'auto-generated')
    await assert.rejects(m.sendUser({ subject: 's', text: 't' }), /no recipient/)
    await assert.rejects(m.sendUser({ to: 'anna@example.ch', subject: '', text: 't' }), /subject and a text/)
    await assert.rejects(m.sendUser({ to: 'anna@example.ch', subject: 's', text: '' }), /subject and a text/)
    assert.deepEqual(await disabledMailer().sendUser(mail('a@example.ch')), { sent: false, skipped: 'disabled' })
  })

  it('its own budget: a flood of them leaves the account mails alone, and is told to the operator once per window', async () => {
    let t = 0
    const { sent, transport } = stub()
    const warnings = []
    const errors = []
    const m = createMailer({ transport, from: 'x <x@example.test>', budgets: { user: 2 }, now: () => t, logger: { ...silent, warn: (l) => warnings.push(l), error: (l) => errors.push(l) } })
    assert.equal((await m.sendUser(mail('u1@example.ch'))).sent, true)
    assert.equal((await m.sendUser(mail('u2@example.ch'))).sent, true)
    assert.deepEqual(await m.sendUser(mail('victim.name@example.ch')), { sent: false, skipped: 'budget' })
    assert.deepEqual(await m.sendUser(mail('u4@example.ch')), { sent: false, skipped: 'budget' })
    assert.equal(sent.length, 2)
    assert.ok(warnings.some((w) => /hourly user budget \(2\) used up; mail to vi\*\*\*@example\.ch dropped/.test(w)), warnings.join('\n'))
    assert.equal(warnings.some((w) => w.includes('victim.name')), false, 'the address is masked')
    assert.equal(errors.length, 1)
    assert.match(errors[0], /ALERT.*user.*MAIL_BUDGET_USER/)
    assert.doesNotMatch(errors[0], /@/)
    assert.deepEqual(await m.send('reset', { to: 'u1@example.ch', link }), { sent: true }, 'reset has its own budget')
    assert.deepEqual(m.stats().exhausted, ['user'])
    t = 60 * 60 * 1000
    assert.equal((await m.sendUser(mail('u5@example.ch'))).sent, true, 'a new hour')
  })

  it('5 an hour to one inbox, whatever the spelling, counted apart from the reset and confirmation mails', async () => {
    let t = 0
    const { sent, transport } = stub()
    const m = createMailer({ transport, from: 'x <x@example.test>', now: () => t, logger: silent })
    const variants = ['victimname@gmail.com', 'victim.name@gmail.com', 'Victim.Name+pin@gmail.com', 'v.ictimname@googlemail.com', 'victimn.ame@gmail.com', 'vi.ctimname@gmail.com']
    const results = []
    for (const to of variants) results.push((await m.sendUser(mail(to))).skipped || 'sent')
    assert.deepEqual(results, ['sent', 'sent', 'sent', 'sent', 'sent', 'inbox'])
    // the inbox's reset and confirmation mails still go: their own count
    assert.deepEqual(await m.send('reset', { to: 'victim.name@gmail.com', link }), { sent: true })
    assert.deepEqual(await m.send('confirm', { to: 'victimname@gmail.com', link }), { sent: true })
    // and the other way round: an inbox whose reset mails are used up still gets its PIN
    for (let i = 0; i < 6; i++) await m.send('confirm', { to: 'other.box@example.ch', link })
    assert.equal((await m.send('reset', { to: 'other.box@example.ch', link })).skipped, 'inbox')
    assert.deepEqual(await m.sendUser(mail('other.box@example.ch')), { sent: true })
    const st = m.stats()
    assert.equal(st.budgets.user.used, 6, 'a mail the inbox cap holds back does not use the budget')
    assert.ok(st.inboxDropped >= 3)
    assert.equal(sent.filter((x) => x.subject.includes('game PIN')).length, 6)
    t = 60 * 60 * 1000
    assert.equal((await m.sendUser(mail('victimname@gmail.com'))).sent, true, 'a new hour')
  })

  it('a failed send throws, is counted, and gives its budget back', async () => {
    const m = createMailer({
      transport: { async sendMail() { throw Object.assign(new Error('550 <anna@example.ch> rejected'), { code: 'EENVELOPE', responseCode: 550 }) }, close() {} },
      from: 'x <x@example.test>', budgets: { user: 1 }, logger: silent
    })
    await assert.rejects(m.sendUser(mail('anna@example.ch')), (err) => mailErrorReason(err) === 'EENVELOPE/550')
    const st = m.stats()
    assert.equal(st.failed, 1)
    assert.equal(st.budgets.user.used, 0)
    assert.ok(st.lastFailureAt)
  })
})

describe('mailer: brands (OpenVolley / OpenBeach)', () => {
  const stub = () => {
    const sent = []
    return { sent, transport: { async sendMail(m) { sent.push(m) }, close() {} } }
  }
  const link = authLink(DEFAULT_MANAGER_URL_BEACH, 'reset', TOKEN, 'en')

  it('mailApp: an allowlist; only "beach" is OpenBeach, anything else (or nothing) OpenVolley', () => {
    assert.deepEqual([...MAIL_APPS], ['indoor', 'beach'])
    assert.equal(mailApp('beach'), 'beach')
    assert.equal(mailApp(' Beach '), 'beach')
    for (const v of [undefined, null, '', 'indoor', 'snow', 'beachx', ['beach'], { app: 'beach' }, 1]) assert.equal(mailApp(v), 'indoor', String(v))
    assert.equal(MAIL_BRANDS.beach.managerUrl, 'https://manager-beach.openvolley.app')
    assert.equal(MAIL_BRANDS.indoor.managerUrl, DEFAULT_MANAGER_URL)
  })

  it('ends every mail with the privacy policy in its language, as text (no extra link)', () => {
    const link = authLink(DEFAULT_MANAGER_URL, 'reset', TOKEN, 'en')
    const expected = {
      en: 'Privacy policy: openvolley.app/en/privacy',
      de: 'Datenschutzerklärung: openvolley.app/datenschutz',
      fr: 'Protection des données : openvolley.app/fr/confidentialite',
      it: 'Protezione dei dati: openvolley.app/it/privacy'
    }
    for (const lang of MAIL_LANGS) assert.equal(privacyLine(lang), expected[lang])
    assert.equal(privacyLine('de-CH'), expected.de)
    assert.equal(privacyLine('xx'), expected.en)
    for (const kind of MAIL_KINDS) {
      for (const lang of MAIL_LANGS) {
        for (const app of ['indoor', 'beach']) {
          const m = renderMail(kind, lang, { link, app, vars: SCORESHEET_VARS })
          assert.ok(m.text.endsWith(`\n\n${expected[lang]}\n`), `${kind}/${lang}/${app} text`)
          assert.ok(m.html.includes(`>${expected[lang]}</p></div>`), `${kind}/${lang}/${app} html`)
        }
      }
    }
  })

  it('OpenVolley mails are unchanged when the app is indoor, unknown or absent', () => {
    for (const kind of MAIL_KINDS) {
      for (const lang of MAIL_LANGS) {
        const plain = renderMail(kind, lang, { link })
        for (const app of ['indoor', 'snow', undefined]) assert.deepEqual(renderMail(kind, lang, { link, app }), plain, `${kind}/${lang}/${app}`)
        assert.doesNotMatch(plain.text + plain.html + plain.subject, /OpenBeach/)
      }
    }
  })

  it('OpenBeach mails: its name everywhere, its own subjects, the shared-account note on all but confirm', () => {
    const subjects = new Set()
    for (const kind of ACCOUNT_KINDS) {
      for (const lang of MAIL_LANGS) {
        const m = renderMail(kind, lang, { link, app: 'beach' })
        const indoor = renderMail(kind, lang, { link })
        assert.ok(m.subject.includes('OpenBeach') && !subjects.has(m.subject), `${kind}/${lang} subject`)
        subjects.add(m.subject)
        assert.notEqual(m.subject, indoor.subject)
        assert.ok(m.text.includes('\n\n– OpenBeach\n\n'), `${kind}/${lang} signature`)
        assert.ok(m.html.includes('>OpenBeach</p>'), `${kind}/${lang} html footer`)
        assert.doesNotMatch(m.html, /<img|<script|<link|url\(|@import/i)
        assert.doesNotMatch(m.text + m.subject, /ß/, 'Swiss spelling')
        // OpenVolley appears only in the shared-password note
        const shared = m.text.split('\n\n').filter((p) => /OpenVolley/.test(p))
        assert.doesNotMatch(m.subject, /OpenVolley/)
        if (kind === 'confirm') {
          assert.equal(shared.length, 0, `${kind}/${lang}: no note`)
        } else {
          assert.equal(shared.length, 1, `${kind}/${lang}: one note`)
          assert.match(shared[0], /OpenVolley .* OpenBeach/)
          assert.ok(m.html.includes(shared[0]), `${kind}/${lang}: note in html`)
        }
        if (!NOTICE_KINDS.includes(kind)) assert.ok(m.text.includes(link))
      }
    }
    assert.ok(renderMail('reset', 'en', { link, app: 'beach' }).text.includes('This changes the password of your account for OpenVolley and OpenBeach.'))
  })

  it('the sign-up notice: who, what it asks for, one link, in both brands and every language', () => {
    const vars = { name: 'Nora Neu', email: 'nora@example.ch', admin: true, parts: [{ kind: 'scorer', club: 'VBC Musterdorf' }, { kind: 'team_manager', club: 'VBC Musterdorf', team: 'VBC Musterdorf H1' }, { kind: 'referee' }] }
    const page = 'https://manager.example.test/#accounts/0b6b1a52-6f1e-4a43-9d6c-1d8c0f7d2a11'
    for (const lang of MAIL_LANGS) {
      const m = renderMail('signup', lang, { link: page, vars })
      assert.match(m.subject, /OpenVolley/)
      assert.doesNotMatch(m.subject, /Nora|nora@/, 'the self-chosen name is not in the subject')
      assert.ok(m.text.includes('Nora Neu (nora@example.ch)'), lang)
      assert.ok(m.text.includes('VBC Musterdorf H1 (VBC Musterdorf)'), lang)
      assert.ok(m.text.includes(page))
      assert.doesNotMatch(m.text + m.subject, /ß/, 'Swiss spelling')
      assert.doesNotMatch(m.html, /<img|<script|<link|url\(|@import/i)
      const b = renderMail('signup', lang, { link: page, app: 'beach', vars: { ...vars, parts: [] } })
      assert.match(b.subject, /OpenBeach/)
      assert.doesNotMatch(b.text + b.subject, /OpenVolley/)
      assert.notEqual(b.text.split('\n\n')[2], m.text.split('\n\n')[2])
    }
    assert.equal(mailBrandOf('signup', 'beach'), 'beach')
    // no name: the address; no part: "asks for no role"; a club manager's own wording
    const plain = renderMail('signup', 'en', { link: page, vars: { name: '', email: 'x@example.ch', admin: false, parts: [] } })
    assert.equal(plain.subject, 'New OpenVolley sign-up')
    assert.match(plain.text, /asks for no role yet/)
    assert.match(plain.text, /you approve these requests for your club or team/)
    // a name cannot break the header or add lines
    const evil = renderMail('signup', 'en', { link: page, vars: { ...vars, name: 'A\r\nBcc: x@y.z' } })
    assert.doesNotMatch(evil.subject, /[\r\n]/)
    assert.throws(() => renderMail('signup', 'en', { vars }), /needs a link/)
  })

  it('the club manager link: the club, who invites, one link, every language', () => {
    const page = 'https://manager.example.test/#club=ABCD-EFGH-JKLM'
    for (const lang of MAIL_LANGS) {
      const m = renderMail('club_manager_invite', lang, { link: page, vars: { club: 'VBC Musterdorf', inviter: 'Ada Admin', days: '14' } })
      assert.match(m.subject, /VBC Musterdorf/)
      assert.ok(m.text.includes('Ada Admin'), lang)
      assert.ok(m.text.includes('14'), lang)
      assert.ok(m.text.includes(page))
      assert.doesNotMatch(m.text + m.subject, /ß/, 'Swiss spelling')
    }
    assert.match(renderMail('club_manager_invite', 'en', { link: page, vars: { club: 'X', inviter: '', days: '14' } }).text, /An OpenVolley admin invites you/)
    assert.equal(mailBrandOf('club_manager_invite', 'beach'), 'indoor')
  })

  it('the team manager proposal (db/036): who, the team, who proposed, one link, every language; OpenVolley only', () => {
    const page = 'https://manager.example.test/#myclub/0b6b1a52-6f1e-4a43-9d6c-1d8c0f7d2a11'
    const vars = { name: 'Nora Neu', email: 'nora@example.ch', team: 'VBC Musterdorf H1', club: 'VBC Musterdorf', proposer: 'Tom Team', admin: false }
    for (const lang of MAIL_LANGS) {
      const m = renderMail('team_manager_proposal', lang, { link: page, vars })
      assert.doesNotMatch(m.subject, /Nora Neu/)
      for (const bit of ['Nora Neu (nora@example.ch)', 'VBC Musterdorf H1 (VBC Musterdorf)', 'Tom Team', page]) assert.ok(m.text.includes(bit), `${lang}: ${bit}`)
      assert.doesNotMatch(m.text + m.subject, /ß/, 'Swiss spelling')
      assert.doesNotMatch(m.html, /<img|<script|<link|url\(|@import/i)
      assert.notEqual(renderMail('team_manager_proposal', lang, { link: page, vars: { ...vars, admin: true } }).text, m.text)
    }
    assert.match(renderMail('team_manager_proposal', 'en', { link: page, vars: { ...vars, proposer: '' } }).text, /A team manager proposes/)
    assert.equal(mailBrandOf('team_manager_proposal', 'beach'), 'indoor')
  })

  it('the account mails take the brand of their app; the scoresheet mails are OpenVolley\'s only', () => {
    for (const kind of ACCOUNT_KINDS) assert.equal(mailBrandOf(kind, 'beach'), 'beach')
    for (const kind of SCORESHEET_KINDS) assert.equal(mailBrandOf(kind, 'beach'), 'indoor')
  })

  it('send(): the OpenBeach sender for app beach, OpenVolley otherwise; links per brand', async () => {
    const s = stub()
    const m = createMailer({ ...s, from: 'OpenVolley <noreply@openvolley.app>', logger: silent })
    assert.equal(m.fromFor('beach'), 'OpenBeach <noreply@openvolley.app>')
    assert.equal(m.fromFor('indoor'), 'OpenVolley <noreply@openvolley.app>')
    assert.equal(m.managerUrlFor('beach'), DEFAULT_MANAGER_URL_BEACH)
    assert.equal(m.managerUrlFor('snow'), DEFAULT_MANAGER_URL)
    await m.send('reset', { to: 'a@example.ch', lang: 'de', link, app: 'beach' })
    await m.send('reset', { to: 'b@example.ch', lang: 'de', link })
    await m.send('confirm', { to: 'c@example.ch', lang: 'it', link, app: 'https://evil.test' })
    assert.deepEqual(s.sent.map((x) => [x.from, x.subject]), [
      ['OpenBeach <noreply@openvolley.app>', 'OpenBeach-Passwort zurücksetzen'],
      ['OpenVolley <noreply@openvolley.app>', 'OpenVolley-Passwort zurücksetzen'],
      ['OpenVolley <noreply@openvolley.app>', 'Conferma il tuo indirizzo e-mail per OpenVolley']
    ])
    m.close()
    const custom = createMailer({ ...stub(), from: 'x@example.test', fromBeach: 'Beach Team <beach@example.test>', managerUrlBeach: 'https://mb.example.test/', logger: silent })
    assert.equal(custom.fromFor('beach'), 'Beach Team <beach@example.test>')
    assert.equal(custom.managerUrlFor('beach'), 'https://mb.example.test')
    assert.equal(disabledMailer().managerUrlFor('beach'), DEFAULT_MANAGER_URL_BEACH)
  })

  it('the budgets and inbox caps are shared by both brands', async () => {
    const m = createMailer({ ...stub(), from: 'x <x@example.test>', logger: silent, maxPerInbox: 2 })
    assert.deepEqual(await m.send('reset', { to: 'same@example.ch', link, app: 'beach' }), { sent: true })
    assert.deepEqual(await m.send('reset', { to: 'same@example.ch', link }), { sent: true })
    assert.deepEqual(await m.send('confirm', { to: 'same@example.ch', link, app: 'beach' }), { sent: false, skipped: 'inbox' })
  })

  it('environment: MAIL_FROM_BEACH / MANAGER_URL_BEACH with sensible defaults; unusable values turn the mailer off', () => {
    const base = { SMTP_HOST: 'smtp.example.test', SMTP_PASS: 'secret', SMTP_USER: 'noreply@openvolley.app' }
    const d = mailerFromEnv(base)
    try {
      assert.equal(d.fromFor('beach'), 'OpenBeach <noreply@openvolley.app>')
      assert.equal(d.managerUrlFor('beach'), 'https://manager-beach.openvolley.app')
      assert.equal(d.from, 'OpenVolley <noreply@openvolley.app>', 'OpenVolley unchanged')
      assert.equal(d.managerUrl, 'https://manager.openvolley.app')
    } finally { d.close() }
    const fromMailFrom = mailerFromEnv({ ...base, SMTP_USER: 'login-name', MAIL_FROM: 'OpenVolley <noreply@openvolley.app>' })
    try { assert.equal(fromMailFrom.fromFor('beach'), 'OpenBeach <noreply@openvolley.app>', 'the address of MAIL_FROM') } finally { fromMailFrom.close() }
    const set = mailerFromEnv({ ...base, MAIL_FROM_BEACH: 'OpenBeach <beach@openvolley.app>', MANAGER_URL_BEACH: 'https://manager-beach.openvolley.app/' })
    try {
      assert.equal(set.fromFor('beach'), 'OpenBeach <beach@openvolley.app>')
      assert.equal(set.managerUrlFor('beach'), 'https://manager-beach.openvolley.app')
    } finally { set.close() }
    for (const [env, reason] of [
      [{ MANAGER_URL_BEACH: 'http://manager-beach.openvolley.app' }, /MANAGER_URL_BEACH must be an https URL/],
      [{ MANAGER_URL_BEACH: 'not a url' }, /MANAGER_URL_BEACH is not a URL/],
      [{ MAIL_FROM_BEACH: 'OpenBeach' }, /MAIL_FROM_BEACH/]
    ]) {
      assert.throws(() => mailerFromEnv({ ...base, ...env }), (err) => reason.test(err.message) && !/secret/.test(err.message))
    }
  })

  it('MANAGER_URL_BEACH unset follows MANAGER_URL: never the production OpenBeach manager from a dev / test backend (S2 review)', () => {
    const base = { SMTP_HOST: 'smtp.example.test', SMTP_PASS: 'secret', SMTP_USER: 'noreply@openvolley.app' }
    const cases = [
      // [MANAGER_URL, OpenBeach link base, a startup warning?]
      ['https://manager.openvolley.app/', 'https://manager-beach.openvolley.app', false],
      ['http://localhost:5173', 'http://localhost:5173/manager-beach.html', false],
      ['http://127.0.0.1:5173/manager.html', 'http://127.0.0.1:5173/manager-beach.html', false],
      ['https://staging.example.test/ov/manager.html', 'https://staging.example.test/ov/manager-beach.html', false],
      ['https://manager.example.test', 'https://manager.example.test', true]
    ]
    for (const [managerUrl, beach, warns] of cases) {
      const m = mailerFromEnv({ ...base, MANAGER_URL: managerUrl })
      try {
        assert.equal(m.enabled, true, managerUrl)
        assert.equal(m.managerUrlFor('beach'), beach, managerUrl)
        assert.notEqual(m.managerUrlFor('beach') === DEFAULT_MANAGER_URL_BEACH, managerUrl !== 'https://manager.openvolley.app/', managerUrl)
        assert.equal((m.warnings || []).length, warns ? 1 : 0, managerUrl)
        if (warns) assert.match(m.warnings[0], /MANAGER_URL_BEACH is not set/)
        const link = authLink(m.managerUrlFor('beach'), 'confirm', TOKEN, 'en')
        assert.ok(link.startsWith(beach + '/#confirm?token='), link)
      } finally { m.close() }
    }
    // Set explicitly: used as given, no warning, whatever MANAGER_URL is
    const set = mailerFromEnv({ ...base, MANAGER_URL: 'https://manager.example.test', MANAGER_URL_BEACH: 'https://mb.example.test' })
    try {
      assert.equal(set.managerUrlFor('beach'), 'https://mb.example.test')
      assert.equal(set.warnings, undefined)
    } finally { set.close() }
    assert.deepEqual(beachManagerBase(DEFAULT_MANAGER_URL), { url: DEFAULT_MANAGER_URL_BEACH, note: null })
  })

  it('brandFrom: the address of a sender under another name', () => {
    assert.equal(brandFrom('OpenBeach', 'OpenVolley <noreply@openvolley.app>'), 'OpenBeach <noreply@openvolley.app>')
    assert.equal(brandFrom('OpenBeach', '"Open Volley" <a@b.ch> '), 'OpenBeach <a@b.ch>')
    assert.equal(brandFrom('OpenBeach', 'a@b.ch'), 'OpenBeach <a@b.ch>')
    assert.equal(brandFrom('OpenBeach', 'OpenVolley'), '')
    assert.equal(brandFrom('OpenBeach', ''), '')
  })
})
