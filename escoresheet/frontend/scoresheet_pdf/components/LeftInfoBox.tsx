import React from 'react';
import { SubRecord } from '../types_scoresheet';
import { propsEqual } from '../utils/propsEqual';
import { useSheetWords } from '../utils/sheetLang';

interface ServiceRound {
  position: number;
  box: number;
  ticked: boolean;
  points: number | null;
  circled: boolean;
}

interface LeftInfoBoxProps {
  lineup?: string[];
  subs?: SubRecord[][];
  serviceRounds?: ServiceRound[];
  isSet5?: boolean;
}

/**
 * The legend column's width in every set row. The rows of sets 1-4 fill the sheet
 * exactly with it (39.5 mm + 8px + 2 x (30px + 150 mm + 2px) + 2 x 16px + 93px =
 * 391.6 mm of 391.65 mm), so nothing is squeezed and the set-5 row, which has the
 * same legend, label and box edges, lines up with them (owner 2026-10-13).
 */
export const LEGEND_WIDTH = '39.5mm';

const LeftInfoBoxView: React.FC<LeftInfoBoxProps> = ({
  lineup = [],
  subs = [],
  serviceRounds = [],
  isSet5 = false
}) => {
  const w = useSheetWords();
  return (
    <div
      className="border border-black bg-white flex flex-col mr-2 shrink-0"
      // exactly as tall as the set box beside it (its 0.8 cm header + body + its two
      // 1px borders), so every legend line meets its grid line (audit 2026-10); one
      // fixed width in every row (LEGEND_WIDTH), so set 5 lines up with sets 1-4
      style={{ width: LEGEND_WIDTH, height: isSet5 ? 'calc(4.8cm + 2px)' : 'calc(5.3cm + 2px)' }}
      data-testid="legend-box"
    >
        <div className="flex flex-col items-center justify-center min-w-[30px] border-b border-black p-1 shrink-0" style={{height:'0.8cm'}}>

        </div>
      {/* Rotation Header */}
      <div className="border-b border-black text-right pr-1 font-bold text-[10px] py-0.5 shrink-0" style={{height:'0.5cm'}}>
        {w('Rotation')}
      </div>

      {/* Starting line up Header */}
      <div className="border-b border-black text-right pr-1 font-bold text-[10px] py-0.5 shrink-0" style={{height:'0.5cm'}}>
        {w('Starting line up')}
      </div>

      {/* Substitutions and Player Number Table */}
      <div className="flex border-b border-black shrink-0" style={{height:'1.5cm'}}>
        {/* Substitutions Column */}
        <div className="border-r border-black flex flex-col" style={{ width: '25mm' }}>
          <div className="border-b border-black p-1 font-bold text-[9px] py-0.5 shrink-0" style={{height:'1.5cm'}}>
            {w('Substitutions')}
          </div>
        </div>

        {/* N.of the player Column */}
        <div className="flex flex-col flex-1">
          <div className="border-b border-black p-1 font-bold text-[9px] py-0.5 shrink-0" style={{height:'0.5cm'}}>
            {w('Player N.')}
          </div>
          {/* Score sub-header */}
          <div className="border-b border-black p-1 font-bold text-[9px] py-0.5 shrink-0" style={{height:'1cm'}}>
            {w('Score')}
          </div>
        </div>
      </div>
      <div className="flex shrink-0" style={{height: isSet5 ? '1.5cm' : '2cm'}}>
        {/* Service Rounds Header - 2cm tall */}
        <div className="border-r border-black text-center font-bold text-[10px] py-0.5 shrink-0 flex items-center justify-center" style={{width: '25mm', height: isSet5 ? '1.5cm' : '2cm'}}>
          {w('Service Rounds')}
        </div>

        {/* Service Rounds Grid - Split into 2 columns */}
        <div className="flex-1 flex border-b-0" style={{height: isSet5 ? '1.5cm' : '2cm'}}>
          {/* First Column: for set5 show 1-3, else 1-4 */}
          <div className="border-r border-black flex flex-col flex-1">
            {(isSet5 ? [1, 2, 3] : [1, 2, 3, 4]).map((num) => (
              <div key={num} className="flex-1 border-b border-black last:border-b-0 flex items-center justify-center">
                <div className="text-[9px] font-bold">{num}</div>
              </div>
            ))}
          </div>

          {/* Second Column: 5, 6, 7, 8 */}
          <div className="flex flex-col flex-1">
            {(isSet5 ? [4, 5, 6] : [5, 6, 7, 8]).map((num) => (
              <div key={num} className="flex-1 border-b border-black last:border-b-0 flex items-center justify-center">
                <div className="text-[9px] font-bold">{num}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

// Memoised (utils/propsEqual): a new sheet model with the same values for this
// section does not re-render it (review 2026-11-16, F2/F3)
export const LeftInfoBox = React.memo(LeftInfoBoxView, propsEqual);
