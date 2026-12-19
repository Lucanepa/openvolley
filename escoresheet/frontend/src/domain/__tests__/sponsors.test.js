import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  getSponsorsOption, setSponsorsOption, SPONSORS_OPTION_EVENT, SPONSORS_OPTION_KEY,
  sponsorsOf, showsSponsorBoxes, withSponsorMark, teamNameWithSponsors, sponsorsPatch,
  sponsorsToMatchInfo, sponsorsFromMatchInfo, sponsorsAskedOf, sponsorsAskedFor, keepSponsorRegions, SPONSOR_REGIONS_KEY
} from '../sponsors'

// Sponsors on clothing (owner 2026-11-15)
describe('sponsors on clothing', () => {
  beforeEach(() => localStorage.removeItem(SPONSORS_OPTION_KEY))

  it('the option: off by default, per device, the open screens are told', () => {
    expect(getSponsorsOption()).toBe(false)
    const heard = vi.fn()
    window.addEventListener(SPONSORS_OPTION_EVENT, heard)
    setSponsorsOption(true)
    expect(localStorage.getItem(SPONSORS_OPTION_KEY)).toBe('true')
    expect(getSponsorsOption()).toBe(true)
    setSponsorsOption(false)
    expect(getSponsorsOption()).toBe(false)
    expect(heard).toHaveBeenCalledTimes(2)
    window.removeEventListener(SPONSORS_OPTION_EVENT, heard)
  })

  it('the mark: (+) ticked, (-) not, nothing on an unmarked match or an empty name', () => {
    expect(withSponsorMark('VBC Nord', true, true)).toBe('VBC Nord (+)')
    expect(withSponsorMark('VBC Nord', false, true)).toBe('VBC Nord (-)')
    expect(withSponsorMark('VBC Nord', true, false)).toBe('VBC Nord')
    expect(withSponsorMark('', true, true)).toBe('')
    expect(withSponsorMark(undefined, false, true)).toBe('')
  })

  it('reads a local match and a server row (match_info) alike', () => {
    expect(sponsorsOf({ homeSponsors: true, sponsorsMarked: true })).toEqual({ marked: true, home: true, away: false })
    expect(sponsorsOf({ match_info: { sponsors_home: false, sponsors_away: true, sponsors_marked: true } }))
      .toEqual({ marked: true, home: false, away: true })
    expect(sponsorsOf(null)).toEqual({ marked: false, home: false, away: false })
    expect(teamNameWithSponsors({ awaySponsors: true, sponsorsMarked: true }, 'away', 'Süd')).toBe('Süd (+)')
    expect(teamNameWithSponsors({ awaySponsors: true, sponsorsMarked: true }, 'home', 'Nord')).toBe('Nord (-)')
  })

  it('marked while either box is on; both off: unmarked, nothing printed', () => {
    expect(sponsorsPatch({}, 'home', false)).toEqual({ homeSponsors: false, sponsorsMarked: false })
    expect(sponsorsPatch({}, 'away', true)).toEqual({ awaySponsors: true, sponsorsMarked: true })
    expect(sponsorsPatch({ sponsorsMarked: true, awaySponsors: true }, 'away', false)).toEqual({ awaySponsors: false, sponsorsMarked: false })
    expect(sponsorsPatch({ sponsorsMarked: true, homeSponsors: true, awaySponsors: true }, 'away', false)).toEqual({ awaySponsors: false, sponsorsMarked: true })
    // an older version kept the mark with both off: nothing printed now
    expect(sponsorsOf({ sponsorsMarked: true })).toEqual({ marked: false, home: false, away: false })
    expect(withSponsorMark('VBC', false, sponsorsOf({ sponsorsMarked: true }).marked)).toBe('VBC')
  })

  it('the boxes: with the option on, or on a match already marked (the match decides)', () => {
    expect(showsSponsorBoxes(false, {})).toBe(false)
    expect(showsSponsorBoxes(true, {})).toBe(true)
    expect(showsSponsorBoxes(false, { sponsorsMarked: true, homeSponsors: true })).toBe(true)
    // owner 09.12.2026: SVRI games show the boxes without the option, unticked,
    // and print nothing until a box is ticked; other regions as before
    expect(showsSponsorBoxes(false, { region: 'SVRI' })).toBe(true)
    expect(showsSponsorBoxes(false, { region: 'SVRZ' })).toBe(false)
    expect(sponsorsOf({ region: 'SVRI' })).toEqual({ marked: false, home: false, away: false })
    expect(teamNameWithSponsors({ region: 'SVRI' }, 'home', 'VBC Luzern')).toBe('VBC Luzern')
    expect(teamNameWithSponsors({ region: 'SVRI', ...sponsorsPatch({}, 'home', true) }, 'away', 'VBC Zug')).toBe('VBC Zug (-)')
  })

  it('match_info both ways: every key out, only the present keys back', () => {
    expect(sponsorsToMatchInfo({ homeSponsors: true, sponsorsMarked: true }))
      .toEqual({ sponsors_home: true, sponsors_away: false, sponsors_marked: true })
    expect(sponsorsFromMatchInfo({ sponsors_home: true, sponsors_away: false, sponsors_marked: true }))
      .toEqual({ homeSponsors: true, awaySponsors: false, sponsorsMarked: true })
    expect(sponsorsFromMatchInfo({ hall: 'H', sponsors_home: 'yes' })).toEqual({})
    expect(sponsorsFromMatchInfo(null)).toEqual({})
  })

  // db/069 (owner 2026-12-19: "Zurich games no, Innerschweiz yes")
  describe('the region\'s answer, stored on the match', () => {
    beforeEach(() => localStorage.removeItem(SPONSOR_REGIONS_KEY))

    it('the match\'s answer decides, whatever the option or the region', () => {
      expect(showsSponsorBoxes(false, { region: 'SVRZ', sponsorsAsked: true })).toBe(true)
      expect(showsSponsorBoxes(true, { region: 'SVRI', sponsorsAsked: false })).toBe(false)
      expect(showsSponsorBoxes(false, { match_info: { region: 'SVRZ', sponsors_asked: true } })).toBe(true)
      // a marked match keeps its boxes: its marks print
      expect(showsSponsorBoxes(false, { sponsorsAsked: false, homeSponsors: true, sponsorsMarked: true })).toBe(true)
    })

    it('older matches (no answer): exactly as before', () => {
      expect(sponsorsAskedOf({ region: 'SVRI' })).toBeNull()
      expect(sponsorsAskedOf({ match_info: { sponsors_asked: 'yes' } })).toBeNull()
      expect(showsSponsorBoxes(false, { region: 'SVRI' })).toBe(true)
      expect(showsSponsorBoxes(false, { region: 'SVRZ' })).toBe(false)
      expect(showsSponsorBoxes(true, { region: 'SVRZ' })).toBe(true)
      expect(showsSponsorBoxes(true, {})).toBe(true)
      expect(showsSponsorBoxes(false, null)).toBe(false)
      expect(sponsorsToMatchInfo({ region: 'SVRI' })).toEqual({ sponsors_home: false, sponsors_away: false, sponsors_marked: false })
    })

    it('travels in match_info both ways, a false too', () => {
      expect(sponsorsToMatchInfo({ sponsorsAsked: false })).toMatchObject({ sponsors_asked: false })
      expect(sponsorsToMatchInfo({ sponsorsAsked: true })).toMatchObject({ sponsors_asked: true })
      expect(sponsorsFromMatchInfo({ sponsors_asked: false })).toEqual({ sponsorsAsked: false })
      expect(sponsorsFromMatchInfo({ sponsors_asked: null })).toEqual({})
    })

    it('a schedule game\'s answer from the list kept on the device; none without a list or a region', () => {
      expect(sponsorsAskedFor('SVRZ')).toBeNull()
      keepSponsorRegions(['SVRI', 'SVRZ'])
      expect(sponsorsAskedFor('SVRZ')).toBe(true)
      expect(sponsorsAskedFor('SVRBESO')).toBe(false)
      expect(sponsorsAskedFor('')).toBeNull()
      keepSponsorRegions(undefined) // a bad answer keeps the list
      expect(sponsorsAskedFor('SVRZ')).toBe(true)
      localStorage.setItem(SPONSOR_REGIONS_KEY, '{not json')
      expect(sponsorsAskedFor('SVRZ')).toBeNull()
    })
  })
})
