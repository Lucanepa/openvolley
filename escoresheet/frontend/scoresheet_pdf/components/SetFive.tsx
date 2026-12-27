import React from 'react';
import { CircleLetter } from './CircleLetter';
import { SubRecord } from '../types_scoresheet';
import { PointsColumn5, PointsColumn30 } from './PointsColumn';
import { FitText, useFitGroup } from './FitText';
import { ServiceBox, SubstitutionCells } from './ServiceBox';
import { LINEUP_NUMBER_PT, MARK_STROKE, SET_TEAM_NAME_PX } from './Marks';
import { propsEqual } from '../utils/propsEqual';
import { useSheetWords } from '../utils/sheetLang';

interface ServiceRound {
  position: number; // 0-5 for I-VI
  box: number; // 1-6 for Set 5
  ticked: boolean; // Has tick (4) when player starts serving
  points: number | null; // Points scored when service lost (null if still serving)
  circled: boolean; // Circled at end of set for last point
}

interface SetFiveProps {
    teamNameA?: string;
    teamNameB?: string;
    teamALabel?: string;
    teamBLabel?: string;
    firstServeTeamA?: boolean;
    startTime?: string;
    endTime?: string;
    setFinished?: boolean; // Set ended: void unused point numbers like sets 1-4
    /** The set never played (or awarded by default): no numbers in its points columns (owner 2026-11-15). */
    unused?: boolean;

    // Panel 1 (Left A - Before Court Change)
    lineupA?: string[];
    subsA?: SubRecord[][];
    timeoutsA?: [string, string];
    /** The left team's whole score (panels 1 and 3). */
    finalScoreA?: number;
    markedPointsA_Left?: number[];
    circledPointsA_Left?: number[];
    serviceRoundsA_Left?: ServiceRound[];

    // Panel 2 (Middle B)
    lineupB?: string[];
    subsB?: SubRecord[][];
    timeoutsB?: [string, string];
    pointsB?: number; // 1-15
    markedPointsB?: number[];
    circledPointsB?: number[];
    serviceRoundsB?: ServiceRound[];

    // Panel 3 (Right A - After Court Change)
    // Lineup A is usually same as Panel 1, but conceptually we might want to pass it if it differs visually
    subsA_Right?: SubRecord[][];
    timeoutsA_Right?: [string, string];
    markedPointsA_Right?: number[];
    circledPointsA_Right?: number[];
    serviceRoundsA_Right?: ServiceRound[];
    /** The left (panel 1/3) team's points at the change of courts; null before the change. */
    pointsAtChangeA?: number | null;
    /** Not printed (the box holds the left team's points only, field-spec 6 step 1). */
    pointsAtChangeB?: number | null;
    /** The change of courts (rules.courtSwitchPointOf: 8 of 15): panel 1 prints 1..switchAt (at least 8). */
    switchAt?: number;

}

// S/R Selector for Set 5
const SRSelector: React.FC<{ initialSelection?: 'S' | 'R' | null }> = ({ initialSelection = null }) => {
    return (
        <div className="flex flex-col gap-0.5 mx-1 justify-center">
            {['S', 'R'].map((item) => (
                <div
                    key={item}
                    className="relative w-3 h-3 rounded-full border border-black flex items-center justify-center text-[7px] font-bold bg-white select-none leading-none"
                >
                    {item}
                    {initialSelection === item && (
                        <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100">
                            <line x1="18" y1="18" x2="82" y2="82" stroke="black" strokeWidth={MARK_STROKE} vectorEffect="non-scaling-stroke" />
                            <line x1="82" y1="18" x2="18" y2="82" stroke="black" strokeWidth={MARK_STROKE} vectorEffect="non-scaling-stroke" />
                        </svg>
                    )}
                </div>
            ))}
        </div>
    );
};

// TeamServiceGrid for Set 5 - Standalone component with 6 rotation boxes
const TeamServiceGridSet5: React.FC<{
    lineup?: string[],
    subs?: SubRecord[][],
    startsReceiving?: boolean,
    serviceRounds?: ServiceRound[]
}> = ({ lineup = [], subs = [], startsReceiving = false, serviceRounds = [] }) => {
    const positions = [0, 1, 2, 3, 4, 5];

    // Set 5: 6 rotation boxes arranged in 2 columns × 3 rows
    const rotationHeight = '15mm';
    const totalHeight = '40mm'; // 5 mm numerals + 5 mm line-up + 15 mm substitutions + 15 mm service rounds

    return (
        <div className="flex flex-col shrink-0" style={{ width: '60mm', height: totalHeight }}>
            {/* Roman Numerals Header */}
            <div className="flex shrink-0" style={{ height: '5mm' }}>
                {['I', 'II', 'III', 'IV', 'V', 'VI'].map((roman, idx, arr) => {
                    const isLast = idx === arr.length - 1;
                    return (
                        <div
                            key={roman}
                            className={`flex items-center justify-center font-bold bg-gray-100 text-[10px] border-black border-b border-t ${isLast ? 'border-r-0' : 'border-r'}`}
                            style={{ width: '10mm', height: '5mm' }}
                        >
                            {roman}
                        </div>
                    );
                })}
            </div>

            {/* Starting Players Row */}
            <div className="flex shrink-0" style={{ height: '5mm' }}>
                {positions.map((i, idx, arr) => {
                    const isLast = idx === arr.length - 1;
                    return (
                        <div key={i} className={`p-0.5 flex items-center justify-center relative bg-white border-black border-b ${isLast ? 'border-r-0' : 'border-r'}`} style={{ width: '10mm', height: '5mm' }}>
                            <div className="font-bold text-center tabular-nums leading-none" style={{ fontSize: `${LINEUP_NUMBER_PT}pt` }}>{lineup[i] || ''}</div>
                        </div>
                    );
                })}
            </div>

            {/* Substitutions Area */}
            <div className="flex shrink-0" style={{ height: '15mm' }}>
                {positions.map((colIdx, colArrIdx) => (
                    <SubstitutionCells key={colIdx} subs={subs[colIdx] || []} lastCol={colArrIdx === positions.length - 1} />
                ))}
            </div>

            {/* Service Rotation Area - per position two columns of round boxes (1-3 | 4-6) */}
            <div className="flex shrink-0" style={{ height: rotationHeight }}>
                {positions.map((colIdx, colArrIdx) => {
                    const isLastPosition = colArrIdx === positions.length - 1;
                    return (
                        <div
                            key={colIdx}
                            className={`grid h-full ${isLastPosition ? '' : 'border-r border-black'}`}
                            style={{ width: '10mm', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gridTemplateRows: 'repeat(3, 5mm)', gridAutoFlow: 'column' }}
                        >
                            {[1, 2, 3, 4, 5, 6].map((num) => (
                                <div key={num} className={num <= 3 ? 'border-r ss-rule' : ''}>
                                    <ServiceBox
                                        num={num}
                                        showX={startsReceiving && colIdx === 0 && num === 1}
                                        round={serviceRounds.find(sr => sr.position === colIdx && sr.box === num)}
                                        lastRow={num % 3 === 0}
                                    />
                                </div>
                            ))}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

/**
 * Width of the court-change strip between panels 2 and 3: set 3's right border,
 * the 16px gap between the set columns and set 4's "SET" column (30px) with its
 * border, so that panel 3 starts where set 4's grid starts.
 */
export const COURT_CHANGE_W = '48px';

const SetFiveView: React.FC<SetFiveProps> = ({
    teamNameA,
    teamNameB,
    teamALabel = 'A',
    teamBLabel = 'B',
    firstServeTeamA,
    startTime,
    endTime,
    setFinished = false,
    unused = false,
    lineupA,
    subsA,
    timeoutsA,
    finalScoreA: finalScoreAProp,
    markedPointsA_Left = [],
    circledPointsA_Left = [],
    serviceRoundsA_Left = [],
    lineupB,
    subsB,
    timeoutsB,
    pointsB,
    markedPointsB = [],
    circledPointsB = [],
    serviceRoundsB = [],
    subsA_Right,
    timeoutsA_Right,
    markedPointsA_Right = [],
    circledPointsA_Right = [],
    serviceRoundsA_Right = [],
    pointsAtChangeA = null,
    switchAt = 8
}) => {
  // Left (panel 1/3) team's full score: panel 1 holds 1-switchAt, panel 3 the rest
  const finalScoreA = finalScoreAProp || 0;
  const finalScoreB = pointsB || 0;
  // Calculate max score for dynamic points column sizing (Panel 2 and 3 use PointsColumn30;
  // panel 3 numbers the left team's points from 1, so size it on the full score)
  const maxScore = Math.max(finalScoreB, finalScoreA);
  // the three team names (panel 3 repeats A's) at one size, the one the longest needs
  const names = useFitGroup(3);
  const w = useSheetWords();

  return (
    // The set-5 box sits on the set grid above (owner 2026-10-13: lines aligned up
    // and down): panels 1 and 2 under set 3 (150 mm, as sets 1-4), the court-change
    // strip over set 3's right rule, the gap and the "SET 4" column (COURT_CHANGE_W),
    // and panel 3 exactly under set 4's left team (75 mm). No right border of its
    // own: panel 3's points column draws it, on set 4's line. Panels 1-2 (and
    // their header) sit in one 150 mm box and panel 3 (and its header) in one
    // 75 mm box, as sets 3 and 4 do: each mm width is rounded to the layout grid
    // once, the same way in both rows. Laid out panel by panel the rule landed
    // 0.02px off set 4's and was drawn 1px left of it in the PDF (owner 2026-11-16).
    <div className="border border-r-0 border-black bg-white flex flex-col overflow-hidden shadow-sm shrink-0 relative" style={{ width: `calc(225mm + ${COURT_CHANGE_W} + 1px)` }} data-testid="set5-box">
       {/* Header Strip */}
       <div className="flex bg-gray-100 text-xs shrink-0" style={{ height: '0.8cm', width: `calc(225mm + ${COURT_CHANGE_W})` }}>
           <div className="flex shrink-0" style={{ width: '150mm' }}>
           {/* Start Time */}
           <div className="border-r border-black flex items-center pr-2 gap-2 bg-white shrink-0" style={{ width: '20mm', paddingLeft: '3px' }}>
                <span className="font-bold text-[9px]">{w('Start:')}</span>
                <div className="bg-transparent text-center font-mono text-xs">{startTime}</div>
           </div>

           {/* Panel 1 Header: Team A (Left) */}
           <div className="flex items-center justify-between px-2 bg-white shrink-0" style={{ width: '40mm' }}>
                <div className="flex items-center gap-1 w-full">
                    <div className="flex items-center gap-1">
                        <CircleLetter letter={teamALabel} size={24} fontPx={14} className="bg-gray-200 text-black" />
                        <SRSelector initialSelection={firstServeTeamA === true ? 'S' : firstServeTeamA === false ? 'R' : null} />
                    </div>
                    <FitText max={SET_TEAM_NAME_PX} min={5} cap={names.cap} onFit={names.fit[0]} multiline style={{ height: '0.7cm' }} className="w-full uppercase leading-none flex items-center justify-center text-center font-bold bg-white ml-1">{teamNameA || ''}</FitText>
                </div>
           </div>
           <div className="border-l border-r border-black flex items-center justify-between px-2 bg-white shrink-0 text-center text-[8px]" style={{ width: '15mm' }}>{w('Points')}</div>

           {/* Panel 2 Header: Team RIGHT */}
           <div className="border-r border-black flex items-center justify-between px-2 bg-white shrink-0" style={{ width: '40mm' }}>
                <div className="flex items-center gap-1 w-full justify-end">
                    <FitText max={SET_TEAM_NAME_PX} min={5} cap={names.cap} onFit={names.fit[1]} multiline style={{ height: '0.7cm' }} className="w-full uppercase leading-none flex items-center justify-center text-center font-bold bg-white mr-1">{teamNameB || ''}</FitText>
                    <div className="flex items-center gap-1">
                        <SRSelector initialSelection={firstServeTeamA === true ? 'R' : firstServeTeamA === false ? 'S' : null} />
                        <CircleLetter letter={teamBLabel} size={24} fontPx={14} className="bg-gray-200 text-black" />
                    </div>
                </div>
           </div>
           {/* End Time */}
           <div className="flex items-center pl-1 pr-1 gap-1 justify-start bg-white shrink-0" style={{ width: '20mm' }}>
                <span className="font-bold text-[9px]">{w('End:')}</span>
                <div className="bg-transparent text-center font-mono text-xs">{endTime}</div>
           </div>
           <div className="border-l border-black flex items-center justify-between px-2 bg-white shrink-0 text-center text-[8px]" style={{ width: '15mm' }}>{w('Points')}</div>
           </div>
           <div className="flex shrink-0" style={{ width: '75mm', marginLeft: COURT_CHANGE_W }}>
           {/* Panel 3 Header: Team LEFT (Swapped), over positions I-III */}
           <div className="border-r border-black flex items-center justify-between px-2 bg-white shrink-0" style={{ width: '30mm' }}>
                <div className="flex items-center gap-1 w-full">
                    <div className="flex items-center gap-1">
                        <CircleLetter letter={teamALabel} size={24} fontPx={14} className="bg-gray-200 text-black" />
                    </div>
                    <FitText max={SET_TEAM_NAME_PX} min={5} cap={names.cap} onFit={names.fit[2]} multiline style={{ height: '0.7cm' }} className="w-full uppercase leading-none flex items-center justify-center text-center font-bold bg-white ml-1">{teamNameA || ''}</FitText>
                </div>
           </div>

           {/* Points at Change: a box of its own inside the cell (owner 2026-10-13:
               "inside the row, not sharing a border") */}
           <div className="flex items-center px-1 gap-2 bg-white shrink-0" style={{ width: '30mm' }}>
                <div className="h-6 border border-black flex items-center justify-center bg-white font-bold text-sm relative shrink-0" style={{ width: '35px' }} data-testid="set5-points-at-change">
                    {pointsAtChangeA !== null && pointsAtChangeA !== undefined ? pointsAtChangeA : ''}
                </div>
                <span className="text-[8px] font-bold leading-none text-center">{w('Points at change')}</span>
           </div>
           <div className="border-l border-r border-black flex items-center justify-between px-2 bg-white shrink-0 text-center text-[8px]" style={{ width: '15mm' }}>{w('Points')}</div>
           </div>
       </div>

       {/* Court Change Box - spans full height of Set 5 (positioned at container level) */}
       <div className="absolute flex items-center justify-center border-l border-r border-black bg-gray-100 z-10" style={{ width: COURT_CHANGE_W, top: 0, bottom: 0, left: '150mm' }}>
            <div className="transform -rotate-90 text-[7px] font-bold uppercase tracking-wider whitespace-nowrap">
                {w('Court Change')}
            </div>
       </div>

       {/* Main Body - 3 Panels */}
       <div className="flex justify-start shrink-0" style={{ width: `calc(225mm + ${COURT_CHANGE_W})`, height: '4cm' }}>
            <div className="flex shrink-0" style={{ width: '150mm' }}>
            {/* Panel 1: Team A */}
            <div className="flex shrink-0" style={{ width: '75mm' }}>
                 <TeamServiceGridSet5 lineup={lineupA} subs={subsA} startsReceiving={firstServeTeamA === false} serviceRounds={serviceRoundsA_Left} />
                 <PointsColumn5 ruleRight rows={switchAt} timeouts={timeoutsA || ["", ""]} markedPoints={markedPointsA_Left || []} circledPoints={circledPointsA_Left || []} setFinished={setFinished} unused={unused} finalScore={finalScoreA} pointsAtChange={pointsAtChangeA} />
            </div>

            {/* Panel 2: Team B (no rule of its own on the left: panel 1's points column draws it) */}
            <div className="flex shrink-0" style={{ width: '75mm' }}>
                 <TeamServiceGridSet5 lineup={lineupB} subs={subsB} startsReceiving={firstServeTeamA === true} serviceRounds={serviceRoundsB} />
                 <PointsColumn30 timeouts={timeoutsB || ["", ""]} markedPoints={markedPointsB || []} circledPoints={circledPointsB || []} maxScore={maxScore} setFinished={setFinished} unused={unused} finalScore={finalScoreB} />
            </div>
            </div>

            {/* Panel 3: Team A (Swapped) */}
            <div className="flex shrink-0" style={{ width: '75mm', marginLeft: COURT_CHANGE_W }}>
                 <TeamServiceGridSet5 lineup={lineupA} subs={subsA_Right || subsA} startsReceiving={false} serviceRounds={serviceRoundsA_Right} />
                 <PointsColumn30 ruleRight timeouts={timeoutsA_Right || timeoutsA || ["", ""]} markedPoints={markedPointsA_Right || []} circledPoints={circledPointsA_Right || []} maxScore={maxScore} setFinished={setFinished} unused={unused} finalScore={finalScoreA} />
            </div>
       </div>
    </div>
  );
};

// Memoised (utils/propsEqual): a new sheet model with the same values for this
// section does not re-render it (review 2026-11-16, F2/F3)
export const SetFive = React.memo(SetFiveView, propsEqual);
