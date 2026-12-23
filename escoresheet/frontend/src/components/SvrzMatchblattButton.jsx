import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileDown } from 'lucide-react'
import { Button, Field, Input, Modal, RowTool, toast } from '../ui'
import { MATCHBLATT_NAME_FIELDS, fillSvrzMatchblatt, matchblattFilename } from '../domain/svrzMatchblatt'
import { shareFile } from '../utils/shareFile'

const LABEL_KEYS = {
  schreiber: 'svrzMatchblatt.scorer',
  captainHeim: 'svrzMatchblatt.captainHome',
  captainGast: 'svrzMatchblatt.captainAway',
  sr1: 'svrzMatchblatt.referee1',
  sr2: 'svrzMatchblatt.referee2'
}

/**
 * SVRZ's paper «Matchblatt E-Scoring» (domain/svrzMatchblatt.js): the button
 * opens the names (known ones filled in, all changeable), then saves / shares
 * the filled PDF. Works offline. Only for games hasSvrzMatchblatt() accepts.
 * `row`: drawn as a list row's tool (<Row tools>).
 */
export default function SvrzMatchblattButton({ values, size = 'md', className, row = false }) {
  const { t } = useTranslation()
  const [names, setNames] = useState(null)
  const [busy, setBusy] = useState(false)

  const openDialog = () => setNames(Object.fromEntries(MATCHBLATT_NAME_FIELDS.map((k) => [k, values[k] || ''])))
  const make = async () => {
    setBusy(true)
    try {
      const filled = { ...values, ...names }
      const bytes = await fillSvrzMatchblatt(filled)
      const blob = new Blob([bytes], { type: 'application/pdf' })
      const res = await shareFile(blob, matchblattFilename(filled), { mime: 'application/pdf' })
      if (res !== 'cancelled') setNames(null)
    } catch (e) {
      toast.error(t('svrzMatchblatt.failed', { error: e?.message || String(e) }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {row ? (
        <RowTool className={className} onClick={openDialog} data-testid="svrz-matchblatt-button">
          <FileDown size={14} aria-hidden />{t('svrzMatchblatt.button')}
        </RowTool>
      ) : (
        <Button variant="secondary" size={size} icon={FileDown} className={className} onClick={openDialog} data-testid="svrz-matchblatt-button">
          {t('svrzMatchblatt.button')}
        </Button>
      )}
      <Modal
        open={!!names}
        onClose={() => !busy && setNames(null)}
        title={t('svrzMatchblatt.title')}
        description={t('svrzMatchblatt.description')}
        closeLabel={t('common.close', 'Close')}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setNames(null)} disabled={busy}>{t('common.cancel', 'Cancel')}</Button>
            <Button variant="primary" icon={FileDown} loading={busy} onClick={make} data-testid="svrz-matchblatt-download">{t('svrzMatchblatt.download')}</Button>
          </>
        )}
      >
        {names && (
          <div className="space-y-3" data-testid="svrz-matchblatt-dialog">
            {MATCHBLATT_NAME_FIELDS.map((k) => (
              <Field key={k} label={t(LABEL_KEYS[k])}>
                <Input value={names[k]} onChange={(e) => setNames({ ...names, [k]: e.target.value })} autoComplete="off" data-testid={`svrz-matchblatt-${k}`} />
              </Field>
            ))}
          </div>
        )}
      </Modal>
    </>
  )
}
