import { gamesTemplate, rosterTemplate } from '../domain/globalImport'
import { shareFile } from './shareFile'

/**
 * The games or the rosters template, an .xlsx made on the device. Through
 * shareFile: a hidden download does nothing in the iPhone / iPad app, there
 * the share sheet ("Save to Files") takes it, as the match-end files.
 */
export async function downloadGlobalTemplate(kind, idMode = 'dob') {
  const codec = await import('../lib/xlsxCodec')
  const bytes = codec.writeWorkbook([kind === 'games' ? gamesTemplate() : rosterTemplate(idMode)])
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  return shareFile(new Blob([bytes], { type: mime }), kind === 'games' ? 'openvolley-games.xlsx' : 'openvolley-rosters.xlsx', { mime })
}
