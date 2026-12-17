import { useTranslation } from 'react-i18next'
import { Button, Modal } from '../ui'
import { deleteGuestTeam } from '../db/guestTeams'

/**
 * A guest's saved teams on this device (db/guestTeams): pick one for the
 * side, or delete it. Says plainly that they are only on this device.
 */
export default function GuestTeamsModal({ open, teams = [], onClose, onPick }) {
  const { t } = useTranslation()
  if (!open) return null
  return (
    <Modal title={t('guestTeams.title')} open={true} onClose={onClose} width={480}>
      <div className="ov-kit p-2 sm:p-4" data-testid="guest-teams-modal">
        <p className="mb-3 text-xs text-stone-500">{t('guestTeams.deviceNote')}</p>
        {teams.length === 0 && <p className="text-sm text-stone-600" data-testid="guest-teams-empty">{t('guestTeams.empty')}</p>}
        <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200/70">
          {teams.map(team => (
            <li key={team.id} className="flex items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-stone-900">{team.name}</span>
              <span className="text-xs tabular-nums text-stone-500">{team.players?.length || 0}</span>
              <Button size="sm" variant="secondary" onClick={() => onPick(team)} data-testid="guest-team-use">{t('guestTeams.use')}</Button>
              <Button size="sm" variant="ghost" onClick={() => deleteGuestTeam(team.id)} aria-label={`${t('guestTeams.delete')} ${team.name}`}>{t('guestTeams.delete')}</Button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  )
}
