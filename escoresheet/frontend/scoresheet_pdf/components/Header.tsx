import React from 'react';
import { CircleLetter } from './CircleLetter';
import { BRAND } from '../../src/brand.js';
import { formatTimeLocal } from '../../src/utils/timeUtils';
import { formatSheetDate, gameNumberOf } from '../utils/sheetFormat';
import { FitText } from './FitText';
import { propsEqual } from '../utils/propsEqual';
import { useSheetWords } from '../utils/sheetLang';

// The scoresheet window also loads the scorer app's styles.css, whose global
// (unlayered) `input { background: #0f172a; border-radius; padding; color }`
// beats the Tailwind utilities and printed the empty 'other' fields as dark
// filled boxes. Inline styles win over it: a plain white field as on the form.
export const OTHER_FIELD_STYLE: React.CSSProperties = {
  background: '#fff',
  color: '#000',
  border: 0,
  borderBottom: '1px dotted #000',
  borderRadius: 0,
  boxShadow: 'none',
  height: 'auto',
  padding: '0 2px',
  fontSize: '8px',
  lineHeight: 1.2
};

interface HeaderProps {
  match?: any;
  homeTeam?: any;
  awayTeam?: any;
  teamAName?: string;
  teamBName?: string;
  coinTossConfirmed?: boolean;
}

/** One category box: the square, an X when it applies, its label. */
const CategoryBox: React.FC<{ checked: boolean; label: React.ReactNode }> = ({ checked, label }) => (
  <div className="flex items-center gap-0.5 min-w-0">
    {/* a box a hand X fits in (audit 2026-10: 2.6 mm was too small) */}
    <div className="w-3 h-3 border border-black bg-white flex items-center justify-center relative shrink-0">
      {checked && <span className="text-[11px] font-bold leading-none">X</span>}
    </div>
    {typeof label === 'string' ? <span className="text-[8px] whitespace-nowrap">{label}</span> : label}
  </div>
);

/** The "other" box: X when the category is "other", the text on a dotted line. */
const OtherField: React.FC<{
  value: string;
  ariaLabel: string;
  onChange?: (value: string) => void;
}> = ({ value, ariaLabel, onChange }) => {
  const w = useSheetWords();
  return (
  <div className="flex items-center gap-0.5 min-w-0 flex-1">
    <span className="text-[8px] shrink-0">{w('Other:')}</span>
    <input
      type="text"
      className="text-[8px] px-0.5 py-0.5 bg-white w-full min-w-0"
      style={OTHER_FIELD_STYLE}
      value={value}
      onChange={e => onChange?.(e.target.value)}
      disabled={!onChange}
      aria-label={ariaLabel}
    />
  </div>
  );
};

/**
 * The sheet's header (field-spec 2): the OpenVolley logo at the top left (no
 * federation logo on any platform), the category boxes, the match identity
 * (league, match no.) at the top right, then the teams line and the venue.
 *
 * One fixed layout, whatever the window size: the PDF is a capture of this
 * page, so a narrow window (an Android phone, a small desktop window) must not
 * switch it to a stacked "mobile" layout that pushes the sheet off the page.
 * Long names shrink to fit their box instead of growing the header.
 */
// The header's right-hand rules sit on the set grid below (owner 2026-10-13):
// Date spans the sets' "End:" (20 mm) and "Points" (15 mm) boxes, so its left
// rule and the League box's meet the "End:" box's; Time spans the 16px gap
// (gap-4) and the 93px "OpenVolley eScoresheet" strip, so the Date|Time rule
// meets the right edge of the sets.
const HEADER_DATE_WIDTH = '35mm';
/** The age levels with their own box. */
const LEVEL_BOXES = ['U23', 'U19', 'U17'];
const HEADER_TIME_WIDTH = 'calc(16px + 93px)';

const HeaderView: React.FC<HeaderProps> = ({ match, homeTeam, awayTeam, coinTossConfirmed }) => {
  const w = useSheetWords();
  // Determine if home team is "A" based on coin toss result
  const homeIsA = (match?.coinTossTeamA || 'home') === 'home';

  // The local calendar day as DD.MM.YYYY and the local time (never the UTC day)
  const dateStr = formatSheetDate(match?.scheduledAt);
  const timeStr = match?.scheduledAt ? formatTimeLocal(match.scheduledAt) : '';

  const matchType = match?.matchType || match?.match_type_1;
  const gender = match?.gender || match?.match_type_2;
  const level = match?.level || match?.match_type_3;
  // An age without its own box (U21 from Match setup, U20 / U18 / U16 from the
  // schedule's youth leagues) is "Other" with the age written on its line
  const isOtherLevel = level === 'other' || (!!level && level !== 'senior' && !LEVEL_BOXES.includes(level));
  const otherLevelText = level === 'other' ? (match?.match_type_3_other || '') : (isOtherLevel ? String(level) : '');
  const isOtherChampionship = match?.championshipType === 'other';
  const setChampionshipOther = typeof match?.setChampionshipTypeOther === 'function' ? match.setChampionshipTypeOther : undefined;
  const setLevelOther = level === 'other' && typeof match?.setMatchType3Other === 'function' ? match.setMatchType3Other : undefined;

  return (
    <header className="border border-black bg-white">
      <div className="flex flex-row items-stretch" style={{ height: '11mm' }}>
        {/* OpenVolley logo (the one place the brand appears in the header) */}
        <div className="flex items-center justify-center shrink-0 border-r border-black px-2" style={{ width: '44mm' }}>
          <img
            src={BRAND.lockupPng}
            alt="OpenVolley"
            style={{ height: '26px', width: 'auto', maxWidth: '100%', objectFit: 'contain' }}
            data-testid="header-logo"
          />
        </div>

        <div className="flex-1 grid grid-cols-3 text-xs min-w-0">
          {/* Competition */}
          <div className="border-r border-black p-1 min-w-0 overflow-hidden">
            <div className="grid grid-cols-2 gap-x-0.5 gap-y-0.5">
              <CategoryBox checked={matchType === 'championship'} label={w('Championship')} />
              <CategoryBox checked={matchType === 'cup'} label={w('Cup')} />
              <CategoryBox checked={matchType === 'friendly'} label={w('Friendly')} />
              <CategoryBox checked={matchType === 'tournament'} label={w('Tournament')} />
            </div>
          </div>

          {/* Level */}
          <div className="border-r border-black p-1 min-w-0 overflow-hidden">
            <div className="grid grid-cols-2 gap-x-0.5 gap-y-0.5">
              <CategoryBox checked={match?.championshipType === 'regional'} label={w('Regional')} />
              <CategoryBox checked={match?.championshipType === 'national'} label={w('National')} />
              <CategoryBox checked={match?.championshipType === 'international'} label={w('International')} />
              <CategoryBox
                checked={isOtherChampionship}
                label={<OtherField value={match?.championshipTypeOther || ''} ariaLabel="Other championship type" onChange={setChampionshipOther} />}
              />
            </div>
          </div>

          {/* Gender / age */}
          <div className="border-r border-black p-1 min-w-0 overflow-hidden">
            <div className="grid grid-cols-3 gap-x-0.5 gap-y-0.5">
              <CategoryBox checked={gender === 'men' || gender === 'mixed'} label={w('Men')} />
              <CategoryBox checked={level === 'U23'} label="U23" />
              <CategoryBox checked={level === 'U17'} label="U17" />
              <CategoryBox checked={gender === 'women' || gender === 'mixed'} label={w('Women')} />
              <CategoryBox checked={level === 'U19'} label="U19" />
              <CategoryBox
                checked={isOtherLevel}
                label={<OtherField value={otherLevelText} ariaLabel="Other age category" onChange={setLevelOther} />}
              />
            </div>
          </div>
        </div>

        {/* Match identity at the top right: league and match number. Its left
            rule lines up with Date's below and with the sets' "End:" box. */}
        <div className="shrink-0 flex flex-col justify-center px-2 gap-0.5 min-w-0" style={{ width: `calc(${HEADER_DATE_WIDTH} + ${HEADER_TIME_WIDTH})` }} data-testid="header-identity">
          <div className="flex items-baseline gap-1 min-w-0">
            <span className="text-[9px] text-gray-500 shrink-0">{w('League')}</span>
            <FitText max={12} min={6} className="flex-1 font-bold uppercase text-right" title={match?.league || ''}>
              {match?.league || ''}
            </FitText>
          </div>
          <div className="flex items-baseline gap-1 min-w-0">
            <span className="text-[9px] text-gray-500 shrink-0">{w('Match No')}</span>
            <FitText max={14} min={6} className="flex-1 font-bold text-right" data-testid="header-match-no">
              {gameNumberOf(match)}
            </FitText>
          </div>
        </div>
      </div>

      {/* Teams and Location */}
      <div className="grid grid-cols-12 grid-rows-1 gap-0 border-t border-black text-xs" style={{ height: '10mm' }}>
        {/* Teams: Circle | Home Name | TEAMS/VS | Away Name | Circle (home always left) */}
        <div className="col-span-6 border-r border-black px-2 py-0.5 min-w-0 min-h-0 overflow-hidden">
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-1 h-full">
            <CircleLetter letter={coinTossConfirmed ? (homeIsA ? 'A' : 'B') : ''} size={28} fontPx={16} />
            <FitText max={18} min={7} className="font-bold uppercase text-center bg-white" title={homeTeam?.name || ''} data-testid="header-home">
              {homeTeam?.name || ''}
            </FitText>
            <div className="flex flex-col items-center px-2">
              <span className="text-[11px] leading-tight uppercase font-bold text-gray-500 tracking-wide">{w('Teams')}</span>
              <span className="text-base font-bold text-gray-500 italic leading-none">VS</span>
            </div>
            <FitText max={18} min={7} className="font-bold uppercase text-center bg-white" title={awayTeam?.name || ''} data-testid="header-away">
              {awayTeam?.name || ''}
            </FitText>
            <CircleLetter letter={coinTossConfirmed ? (homeIsA ? 'B' : 'A') : ''} size={28} fontPx={16} />
          </div>
        </div>

        {/* City, Hall, Date, Time */}
        {/* four separate fields, ruled apart as on the Matchblatt */}
        <div className="col-span-6 flex flex-col min-w-0 min-h-0 overflow-hidden">
          <div className="flex w-full min-w-0 h-full items-stretch" data-testid="header-venue">
            <div className="flex flex-col justify-center flex-[2] min-w-0 px-2">
              <span className="text-[11px] leading-tight text-gray-500">{w('City/Country')}</span>
              <FitText max={12} min={6} className="w-full bg-white pb-0.5 font-bold">{match?.city || ''}</FitText>
            </div>
            <div className="flex flex-col justify-center flex-[4] min-w-0 px-1.5 border-l border-black">
              <span className="text-[11px] leading-tight text-gray-500">{w('Hall/Gym')}</span>
              <FitText max={12} min={6} className="w-full bg-white pb-0.5 font-bold">{match?.hall || ''}</FitText>
            </div>
            {/* 1px wider than Date's column below: its left rule (border-l) then lands on
                the pixel of the League box's (a border-r) and of the "End:" box's */}
            <div className="flex flex-col justify-center shrink-0 min-w-0 px-1.5 border-l border-black" style={{ width: `calc(${HEADER_DATE_WIDTH} + 1px)` }}>
              <span className="text-[11px] leading-tight text-gray-500">{w('Date')}</span>
              <div className="w-full bg-white text-[12px] pb-0.5 font-bold whitespace-nowrap" data-testid="header-date">{dateStr}</div>
            </div>
            <div className="flex flex-col justify-center shrink-0 min-w-0 px-1.5 border-l border-black" style={{ width: HEADER_TIME_WIDTH }}>
              <span className="text-[11px] leading-tight text-gray-500">{w('Time')}</span>
              <div className="w-full bg-white text-[12px] pb-0.5 font-bold whitespace-nowrap">{timeStr}</div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
};

// Memoised (utils/propsEqual): a new sheet model with the same values for this
// section does not re-render it (review 2026-11-16, F2/F3)
export const Header = React.memo(HeaderView, propsEqual);
