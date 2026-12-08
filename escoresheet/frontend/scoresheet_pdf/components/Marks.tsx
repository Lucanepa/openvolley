import React from 'react';

/**
 * The marks a scorer draws by hand, one size and one pen everywhere on the sheet
 * (preview and PDF): strokes keep their width at any box size
 * (non-scaling-stroke, ~0.3 mm), so they do not fade in the PDF capture.
 */
export const MARK_STROKE = 1.2;

/**
 * Circle around the final points in a service box. The box is ~4.6 mm wide
 * inside its rules, so a ring of 4.0 mm plus its ~0.3 mm stroke keeps ~0.15 mm
 * clear of the rules; the number keeps the box's own size (SERVICE_NUMBER_PX)
 * and its ink (radius ~1.74 mm for two bold digits) stays clear of the ring.
 */
export const NUMBER_CIRCLE_MM = 4.0;

/** A number written in a service box (team score at the loss of service, final points). */
export const SERVICE_NUMBER_PX = 10.5;

/**
 * How far below the box's centre the team score at the loss of service sits
 * (owner 2026-10-24: the tick through the round number ran into the score's top
 * right). With the shorter tick (ServiceBox TICK_START) 0.7 mm lower keeps every
 * score >= 0.1 mm clear of it (measured in Chromium: 0.66 mm needed by 12, 16
 * and 22) and its ink (~1.9 mm tall) ~0.6 mm above the box's bottom rule. A
 * circled final stays centred in its ring: the ring fills the box and cannot move.
 */
export const SERVICE_NUMBER_DROP_MM = 0.7;

/**
 * The scores of a substitution and of the return ("14:17" under a position):
 * owner 2026-12-08, at 12 px two two-digit scores touched the cell's rules.
 * At 10 px "dd:dd" is ~32.6 px wide (2.86 em of tabular digits and colon, plus
 * the two 2 px gaps; measured in Chromium) in a 10 mm cell (~36.8 px inside its
 * rule): ~0.55 mm clear on each side.
 */
export const SUB_SCORE_PX = 10;

/**
 * A team name in a set header: the most it is drawn at, both names of a set at
 * the size the longer one needs (owner 2026-12-08: one size, and one smaller
 * than the 12 px before).
 */
export const SET_TEAM_NAME_PX = 11;

/**
 * Starting line-up and substitute numbers, the circled substitute included
 * (owner 2026-10-13: one size in those rows; of 9.5, 9 and 8.5 pt the owner
 * chose 8.5 pt, the size at which the ring can clear both digits and rules).
 */
export const LINEUP_NUMBER_PT = 8.5;

/**
 * Circle around a substitute who came back (owner 2026-10-13: a bigger ring,
 * not a smaller number). Two bold digits at LINEUP_NUMBER_PT have an ink radius
 * of ~1.87 mm, so the ring (inner radius ~1.99 mm) clears them by ~0.12 mm,
 * and with its stroke (~4.62 mm) it stays ~0.06 mm inside the row's rules
 * (4.74 mm apart).
 */
export const SUB_CIRCLE_MM = 4.3;

/** Ink radius of two bold digits, in em (measured in Chromium: 1.74 mm at 10.5 px, 2.08 mm at 12.67 px). */
export const TWO_DIGIT_INK_RADIUS_EM = 0.63;

/** A circle centred on its (relative) parent, `mm` wide. */
export const NumberCircle: React.FC<{ mm?: number; testId?: string }> = ({ mm = NUMBER_CIRCLE_MM, testId }) => (
    <svg
        className="absolute pointer-events-none"
        viewBox="0 0 100 100"
        style={{ width: `${mm}mm`, height: `${mm}mm`, left: '50%', top: '50%', transform: 'translate(-50%, -50%)', overflow: 'visible' }}
        aria-hidden="true"
        data-testid={testId}
    >
        <circle cx="50" cy="50" r="50" fill="none" stroke="black" strokeWidth={MARK_STROKE} vectorEffect="non-scaling-stroke" />
    </svg>
);

/** A cross over the whole (relative) parent. */
export const CrossMark: React.FC<{ inset?: number }> = ({ inset = 18 }) => (
    <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" aria-hidden="true" data-mark="X">
        <line x1={inset} y1={inset} x2={100 - inset} y2={100 - inset} stroke="black" strokeWidth={MARK_STROKE} vectorEffect="non-scaling-stroke" />
        <line x1={100 - inset} y1={inset} x2={inset} y2={100 - inset} stroke="black" strokeWidth={MARK_STROKE} vectorEffect="non-scaling-stroke" />
    </svg>
);
