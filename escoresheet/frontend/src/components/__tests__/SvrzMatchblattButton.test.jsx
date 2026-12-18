import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PDFDocument } from 'pdf-lib'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k) => k }) }))
const shareFile = vi.fn(async () => 'downloaded')
vi.mock('../../utils/shareFile', () => ({ shareFile: (...a) => shareFile(...a) }))

import SvrzMatchblattButton from '../SvrzMatchblattButton'
import { matchblattValues } from '../../domain/svrzMatchblatt'

describe('SvrzMatchblattButton', () => {
  it('shows the known names, takes a changed one, and saves the filled PDF', async () => {
    const values = matchblattValues({ league: '3L A', date: '2027-01-16', time: '17:00', gameN: '312345', type1: 'championship', championshipType: 'regional', type2: 'women', home: 'A', away: 'B', ref1: 'Rita Referee' })
    render(<SvrzMatchblattButton values={values} />)
    fireEvent.click(screen.getByTestId('svrz-matchblatt-button'))
    expect(screen.getByTestId('svrz-matchblatt-sr1').value).toBe('Rita Referee')
    fireEvent.change(screen.getByTestId('svrz-matchblatt-captainGast'), { target: { value: 'Gina Gast' } })
    fireEvent.click(screen.getByTestId('svrz-matchblatt-download'))
    await waitFor(() => expect(shareFile).toHaveBeenCalledTimes(1))
    const [blob, filename] = shareFile.mock.calls[0]
    expect(filename).toBe('Matchblatt_E-Scoring_312345.pdf')
    const form = (await PDFDocument.load(new Uint8Array(await blob.arrayBuffer()))).getForm()
    expect(form.getTextField('captain_gast').getText()).toBe('Gina Gast')
    expect(form.getTextField('sr1').getText()).toBe('Rita Referee')
    await waitFor(() => expect(screen.queryByTestId('svrz-matchblatt-dialog')).toBeNull())
  })
})
