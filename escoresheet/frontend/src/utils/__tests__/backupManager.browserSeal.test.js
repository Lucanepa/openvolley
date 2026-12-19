import { describe, it, expect } from 'vitest'
import { backupFileText } from '../backupManager'
import { isEncryptedBackup, openEnvelope } from '../backupCrypto/envelope'

const data = (match) => ({ match, homeTeam: { name: 'A' }, awayTeam: { name: 'B' }, homePlayers: [{ name: 'Secret Player' }], sets: [], events: [] })

describe('browser backup files (folder, download)', () => {
  it('a match with PINs is encrypted: no PIN or player in the clear, the game PIN and the referee PIN open it', async () => {
    const text = await backupFileText(11, data({ gameN: 3, seed_key: 's', gamePin: '123456', refereePin: '654321' }))
    expect(text).not.toContain('123456')
    expect(text).not.toContain('Secret Player')
    const env = JSON.parse(text)
    expect(isEncryptedBackup(env)).toBe(true)
    expect(env.readable).toMatchObject({ gameN: 3, homeTeam: 'A', awayTeam: 'B' })
    const byGame = await openEnvelope(env, '123456')
    expect(byGame.data.homePlayers[0].name).toBe('Secret Player')
    expect(byGame.data.secretsRemoved).toBe(true)
    expect(byGame.data.match.gamePin).toBeUndefined()
    expect((await openEnvelope(env, '654321')).unlockedWith.field).toBe('refereePin')
  }, 60000)

  it('a test match has no PIN to open it with: plain', async () => {
    const text = await backupFileText(12, data({ gameN: 1, test: true }))
    expect(isEncryptedBackup(JSON.parse(text))).toBe(false)
  })
})

// Security audit 18.12.2026 (M1): a file that leaves the app shows no game,
// teams or scores before the PIN; the PIN still opens all of it
describe('backup files that leave the app: hidden header', () => {
  it('hideReadable keeps only the time in the clear', async () => {
    const text = await backupFileText(13, data({ gameN: 3, seed_key: 's', gamePin: '123456' }), new Date('2026-12-18T10:00:00Z'), { hideReadable: true })
    const env = JSON.parse(text)
    expect(env.readable).toEqual({ gameN: null, homeTeam: null, awayTeam: null, scheduledAt: null, sets: [], lastUpdated: '2026-12-18T10:00:00.000Z' })
    expect(text).not.toMatch(/"homeTeam":"A"/)
    const opened = await openEnvelope(env, '123456')
    expect(opened.data.homeTeam.name).toBe('A')
  }, 60000)

  it('the set-end download, the folder backup, the download and the approval ZIP ask for it', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = (f) => readFileSync(resolve(__dirname, f), 'utf8')
    expect(src('../backupManager.js').match(/backupFileText\(matchId, data, new Date\(\), \{ hideReadable: true \}\)/g)).toHaveLength(2)
    expect(src('../../components/Scoreboard.jsx')).toContain('backupFileText(matchId, await exportMatchData(matchId), new Date(), { hideReadable: true })')
    const me = src('../../components/MatchEnd.jsx')
    expect(me.match(/hideReadable: true \}\)/g)).toHaveLength(2)
    // the cloud upload of the logger and the stick / Documents copies (engine.sealedForExport)
    expect(src('../logger.js')).toContain('keepConnectionPins: true, hideReadable: true')
    // L4: a seal that fails leaves the data out of the ZIP, never in the clear
    expect(me).not.toContain('dataStr = JSON.stringify(exportData')
    expect(me).toContain("if (dataStr !== null) zip.file(jsonFilename, dataStr)")
  })
})
