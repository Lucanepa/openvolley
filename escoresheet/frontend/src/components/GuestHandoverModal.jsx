import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { exportMatchData } from '../utils/backupManager'
import { backupEveryActionFor, uploadBackupToCloud } from '../utils/logger'
import Modal from './Modal'
import { Button } from '../ui'

/**
 * "Continue on another device" for a guest or Global match: the backup code
 * the other device restores the match with (Home, Restore match), and the
 * steps. This device keeps scoring until that device has the match; then this
 * copy locks (utils/guestHandover) and the take-back there is the way back.
 * Shown: the backup goes up now and after every action for a while
 * (utils/logger backupEveryActionFor), so that device restores the newest score.
 * @param {{ code: string, matchId?: number|null, onClose: () => void }} props
 */
export default function GuestHandoverModal({ code, matchId = null, onClose }) {
  const { t } = useTranslation()
  useEffect(() => {
    if (matchId == null) return
    backupEveryActionFor(matchId)
    exportMatchData(matchId).then((data) => uploadBackupToCloud(matchId, data)).catch(() => {})
  }, [matchId])
  return (
    <Modal title={t('guestHandover.title')} open onClose={onClose} width={440}>
      <div className="ov-kit space-y-4 p-2 sm:p-4">
        <ol className="list-decimal space-y-2 pl-5 text-sm text-stone-700">
          <li>{t('guestHandover.step1')}</li>
          <li>{t('guestHandover.step2')}</li>
          <li>{t('guestHandover.step3')}</li>
        </ol>
        <p className="select-all break-all rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 font-mono text-base tracking-wide text-stone-900">
          {code}
        </p>
        <div className="flex justify-end">
          <Button variant="dark" onClick={onClose}>{t('common.close')}</Button>
        </div>
      </div>
    </Modal>
  )
}
