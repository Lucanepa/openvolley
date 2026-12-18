/**
 * The choices of a bench official's "Plays as" (domain/playerOfficials), for
 * the roster editors (Match setup, Edit home / away roster): '' automatic
 * (the player found by licence or name, none when nobody is), 'none' not a
 * player, then every player of the team by number ("#7 Fischer").
 * @param {Array} players the team's players ({ number, lastName })
 * @param {Function} t i18next
 * @returns {Array<{ key: string, value: string, label: string }>}
 */
export function playsAsOptions(players, t) {
  const sorted = [...(players || [])]
    .filter(p => p && p.number !== '' && p.number !== null && p.number !== undefined)
    .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0))
  // key: unique even while two rows share a number (A5-F7: the editor allows
  // a duplicate until Save refuses it; React warned about two keys "7")
  return [
    { key: 'auto', value: '', label: '–' },
    { key: 'none', value: 'none', label: t('matchSetup.playsAsNone', 'Not a player') },
    ...sorted.map((p, i) => ({ key: `p${i}-${p.number}`, value: String(p.number), label: `#${p.number}${p.lastName ? ` ${p.lastName}` : ''}` }))
  ]
}
