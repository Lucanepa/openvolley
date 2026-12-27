/**
 * The printed sheet's language (owner 2026-12-27). English is the official
 * sheet: what is approved, stored, mailed and rebuilt is always English. The
 * sheet's viewer has a picker for a copy in German, French or Italian.
 *
 * The words live here, not in the app's locale files: the sheet follows the
 * picker, never the app language. A word without an entry stays English.
 * The bench codes (C AC1 AC2 P M) are entries of the match and stay as they are,
 * like S / R, LFP and whatever a person typed.
 *
 * The terms follow the federations' own paper forms, shortened where a box is
 * narrow: DVV Spielberichtsbogen, FFVB feuille de match (scorer course, 2009),
 * FIPAV referto di gara (Modena / UISP scorer manuals); the remarks follow the
 * FIVB rules 2025-2028 in German and French.
 */
import { createContext, useContext } from 'react';

export const SHEET_LANGS = ['en', 'de', 'fr', 'it'] as const;
export type SheetLang = typeof SHEET_LANGS[number];
export const SHEET_LANG_NAMES: Record<SheetLang, string> = { en: 'English', de: 'Deutsch', fr: 'Français', it: 'Italiano' };

type Words = [de: string, fr: string, it: string];

// Short on purpose where the box is narrow (Start, End, Player N., Score, Total)
export const SHEET_WORDS: Record<string, Words> = {
  // header
  'Championship': ['Meisterschaft', 'Championnat', 'Campionato'],
  'Cup': ['Cup', 'Coupe', 'Coppa'],
  'Friendly': ['Freundschaftsspiel', 'Amical', 'Amichevole'],
  'Tournament': ['Turnier', 'Tournoi', 'Torneo'],
  'Regional': ['Regional', 'Régional', 'Regionale'],
  'National': ['National', 'National', 'Nazionale'],
  'International': ['International', 'International', 'Internazionale'],
  'Other:': ['Andere:', 'Autre :', 'Altro:'],
  'Men': ['Herren', 'Hommes', 'Maschile'],
  'Women': ['Damen', 'Femmes', 'Femminile'],
  'League': ['Liga', 'Ligue', 'Serie'],
  'Match No': ['Spiel-Nr.', 'N° de match', 'Gara N°'],
  'Teams': ['Teams', 'Équipes', 'Squadre'],
  'City/Country': ['Ort/Land', 'Ville/Pays', 'Luogo/Paese'],
  'Hall/Gym': ['Halle', 'Salle', 'Campo'],
  'Date': ['Datum', 'Date', 'Data'],
  'Time': ['Zeit', 'Heure', 'Ora'],
  // sets
  'SET': ['SATZ', 'SET', 'SET'],
  'Rotation': ['Aufschlagfolge', 'Ordre de service', 'Ordine di servizio'],
  'Starting line up': ['Startaufstellung', 'Formation de départ', 'Giocatori titolari'],
  'Substitutions': ['Auswechslungen', 'Remplaçants', 'Sostituzioni'],
  'Player N.': ['Sp.-Nr.', 'Joueur N°', 'Riserve'],
  'Score': ['Stand', 'Score', 'Punti'],
  'Service Rounds': ['Aufschlagrunden', 'Tours au service', 'Turno di servizio'],
  'Start:': ['Start:', 'Déb.:', 'Iniz.:'],
  'End:': ['Ende:', 'Fin :', 'Fine:'],
  'Points': ['Punkte', 'Points', 'Punti'],
  'Points at change': ['Punkte bei Seitenwechsel', 'Points au changement', 'Punti al cambio'],
  'Court Change': ['Seitenwechsel', 'Changement de côté', 'Cambio campo'],
  // sanctions, remarks, result
  'SANCTIONS': ['SANKTIONEN', 'SANCTIONS', 'SANZIONI'],
  'Improper Request': ['Unberechtigter Antrag', 'Demande non fondée', 'Richieste improprie'],
  // the column letters: W(arning) P E D, and T(ime-outs) S(ubstitutions) W(on) P(oints)
  'W P E D': ['W P E D', 'A P E D', 'A P E S'],
  'T S W P': ['T S W P', 'T R G P', 'T S V P'],
  'or': ['o.', 'ou', 'o'],
  'Set': ['Satz', 'Set', 'Set'],
  'REMARKS': ['BEMERKUNGEN', 'REMARQUES', 'OSSERVAZIONI'],
  'RESULT': ['RESULTAT', 'RÉSULTAT', 'RISULTATO'],
  '(Duration)': ['(Dauer)', '(Durée)', '(Durata)'],
  'Duration': ['Dauer', 'Durée', 'Durata'],
  'Total': ['Total', 'Total', 'Tot.'],
  'Start': ['Start', 'Début', 'Inizio'],
  'End': ['Ende', 'Fin', 'Fine'],
  'WINNER': ['SIEGER', 'VAINQUEUR', 'VINCE'],
  // approval
  'APPROVAL': ['BESTÄTIGUNG', 'APPROBATION', 'APPROVAZIONE'],
  'Official': ['Offizielle', 'Officiel', 'Ufficiale'],
  'Name': ['Name', 'Nom', 'Nome'],
  'Country': ['Land', 'Pays', 'Paese'],
  'Licence': ['Lizenz', 'Licence', 'Licenza'],
  'DoB': ['Geb.', 'Né(e) le', 'DDN'],
  'Signature': ['Unterschrift', 'Signature', 'Firma'],
  '1st Referee': ['1. Schiedsrichter', '1er arbitre', '1° arbitro'],
  '2nd Referee': ['2. Schiedsrichter', '2e arbitre', '2° arbitro'],
  'Scorer': ['Schreiber', 'Marqueur', 'Segnapunti'],
  'Assistant Scorer': ['Assist. Schreiber', 'Marqueur adjoint', 'Segnapunti ass.'],
  'Line Judges': ['Linienrichter', 'Juges de ligne', 'Giudici di linea'],
  'Captain': ['Kapitän', 'Capitaine', 'Capitano'],
  'Coach': ['Trainer', 'Entraîneur', 'Allenatore'],
  // rosters
  'No': ['Nr.', 'N°', 'N°'],
  'LIBERO': ['LIBERO', 'LIBÉRO', 'LIBERO'],
  'BENCH OFFICIALS': ['OFFIZIELLE', 'OFFICIELS', 'AMMESSI IN PANCHINA'],
  // libero control sheet
  'LIBERO CONTROL SHEET': ['LIBERO-KONTROLLBLATT', 'FEUILLE DE CONTRÔLE DU LIBÉRO', 'FOGLIO DI CONTROLLO LIBERO'],
  'continued': ['Fortsetzung', 'suite', 'continua'],
  'Lib.': ['Lib.', 'Lib.', 'Lib.'],
  'Rep.': ['Ers.', 'Rem.', 'Sost.'],
  'No:': ['Nr.:', 'N° :', 'N.:'],
  'Re-designation team': ['Neubenennung Team', 'Redésignation équipe', 'Ridesignazione squadra'],
  'No:(OUT/IN)': ['Nr.: (AUS/EIN)', 'N° : (SORT/ENTRE)', 'N.: (ESCE/ENTRA)'],
  'Set:': ['Satz:', 'Set :', 'Set:'],
  'Points:': ['Punkte:', 'Points :', 'Punti:'],
  'Remark(s):': ['Bemerkung(en):', 'Remarque(s) :', 'Osservazioni:'],
  'Name of the Assistant scorer:': ['Name Schreiberassistent:', 'Nom du marqueur adjoint :', 'Nome del segnapunti assistente:'],
  'Signature:': ['Unterschrift:', 'Signature :', 'Firma:'],
  // the PDF's further pages
  'REMARKS (continued from the scoresheet)': ['BEMERKUNGEN (Fortsetzung des Matchblatts)', 'REMARQUES (suite de la feuille de match)', 'OSSERVAZIONI (continua dal referto)'],
  'REMARKS (continued, page {n} of {total})': ['BEMERKUNGEN (Fortsetzung, Seite {n} von {total})', 'REMARQUES (suite, page {n} sur {total})', 'OSSERVAZIONI (continua, pagina {n} di {total})']
};

const pick = (lang: SheetLang, words: Words | undefined, en: string) =>
  lang === 'en' || !words ? en : words[lang === 'de' ? 0 : lang === 'fr' ? 1 : 2];

/** One of the sheet's own words, given in English. */
export const sheetWord = (lang: SheetLang, en: string): string => pick(lang, Object.hasOwn(SHEET_WORDS, en) ? SHEET_WORDS[en] : undefined, en);

/** The language of the sheet drawn below it; English without a provider. */
export const SheetLangContext = createContext<SheetLang>('en');
export function useSheetWords(): (en: string) => string {
  const lang = useContext(SheetLangContext);
  return (en) => sheetWord(lang, en);
}

const STORAGE_KEY = 'scoresheetLang';
/** The language chosen before on this device, else English. */
export function readSheetLang(): SheetLang {
  try {
    const v = localStorage.getItem(STORAGE_KEY) as SheetLang | null;
    return v && SHEET_LANGS.includes(v) ? v : 'en';
  } catch { return 'en'; }
}
export function saveSheetLang(lang: SheetLang): void {
  try { localStorage.setItem(STORAGE_KEY, lang); } catch { /* private mode: this view only */ }
}

// ---- the automatic remarks -------------------------------------------------
// They are stored / generated in English (domain/remarks, sheetRemarks,
// formatSanctionRemark). A line that is exactly one of those sentences is
// printed in the sheet's language; every other line (typed by a person, or an
// older wording) is printed as it stands.

const REASONS: Record<string, Words> = {
  'injury': ['Verletzung', 'blessure', 'infortunio'],
  'illness': ['Krankheit', 'maladie', 'malattia'],
  'expulsion': ['Hinausstellung', 'expulsion', 'espulsione'],
  'disqualification': ['Disqualifikation', 'disqualification', 'squalifica'],
  'did not show up': ['nicht erschienen', 'absente', 'non presentata'],
  'incomplete team': ['unvollständiges Team', 'équipe incomplète', 'squadra incompleta'],
  'declared in default': ['Forfait', 'déclarée forfait', 'dichiarata perdente per rinuncia'],
  'Warning': ['Verwarnung', 'Avertissement', 'Avvertimento'],
  'Penalty': ['Bestrafung', 'Pénalisation', 'Penalizzazione'],
  'Expulsion': ['Hinausstellung', 'Expulsion', 'Espulsione'],
  'Disqualification': ['Disqualifikation', 'Disqualification', 'Squalifica'],
  'Delay Warning': ['Verwarnung wegen Verzögerung', 'Avertissement pour retard', 'Avvertimento per ritardo'],
  'Delay Penalty': ['Bestrafung wegen Verzögerung', 'Pénalisation pour retard', 'Penalizzazione per ritardo']
};

type Rule = [en: RegExp, words: Words];
// $1.. as in String.replace; a captured reason, also " (reason)", is translated by REASONS
const EVENT_RULES: Rule[] = [
  [/^#(\d+) substituted, cannot continue playing$/, ['#$1 ausgewechselt, kann nicht weiterspielen', '#$1 remplacé(e), ne peut pas continuer à jouer', '#$1 sostituito/a, non può continuare a giocare']],
  [/^#(\d+) exceptionally substituted by #(\d+)((?: \((?:expulsion|disqualification)\))?)$/, ['#$1 ausnahmsweise ausgewechselt durch #$2$3', '#$1 remplacé(e) exceptionnellement par #$2$3', '#$1 sostituito/a in via eccezionale da #$2$3']],
  [/^Libero #(\d+) becomes unable to play$/, ['Libero #$1 wird spielunfähig', 'Libéro #$1 devient incapable de jouer', 'Libero #$1 diventa inabile a giocare']],
  [/^Libero #(\d+) declared unable to play$/, ['Libero #$1 für spielunfähig erklärt', 'Libéro #$1 déclaré(e) inapte au jeu', 'Libero #$1 dichiarato/a inabile a giocare']],
  [/^Libero #(\d+) able to play again$/, ['Libero #$1 wieder spielfähig', 'Libéro #$1 de nouveau apte au jeu', 'Libero #$1 di nuovo abile a giocare']],
  [/^#(\d+) re-designated as Libero \(replacing #(\d+)\)$/, ['#$1 neu als Libero benannt (ersetzt #$2)', '#$1 redésigné(e) comme libéro (remplace #$2)', '#$1 ridesignato/a come libero (sostituisce #$2)']],
  [/^#(\d+) injured \(bench\)$/, ['#$1 verletzt (Bank)', '#$1 blessé(e) (banc)', '#$1 infortunato/a (panchina)']]
];
const LINE_RULES: Rule[] = [
  [/^Remarks continue on page 2\.$/, ['Bemerkungen gehen auf Seite 2 weiter.', 'Suite des remarques à la page 2.', 'Le osservazioni continuano a pagina 2.']],
  [/^Sanctions \(overflow\):$/, ['Weitere Sanktionen:', 'Autres sanctions :', 'Altre sanzioni:']],
  [/^Team ([AB]), Set (\d+), Score (\S+), ((?:Delay )?(?:Warning|Penalty)|Expulsion|Disqualification)((?:, .+)?)$/, ['Team $1, Satz $2, Stand $3, $4$5', 'Équipe $1, set $2, score $3, $4$5', 'Squadra $1, set $2, punteggio $3, $4$5']],
  [/^Set (\d+) continued beyond 48, final (\d+:\d+)$/, ['Satz $1 über 48 hinaus gespielt, Endstand $2', 'Set $1 poursuivi au-delà de 48, score final $2', 'Set $1 proseguito oltre 48, punteggio finale $2']],
  [/^Team ([AB]), Set (\d+), Result (\d+:\d+): (incomplete team|declared in default)((?: \(.+?\))?)\. Set awarded to Team ([AB])((?:, \d+:\d+)?)\.$/, ['Team $1, Satz $2, Stand $3: $4$5. Satz zugesprochen: Team $6$7.', 'Équipe $1, set $2, score $3 : $4$5. Set attribué à l\'équipe $6$7.', 'Squadra $1, set $2, punteggio $3: $4$5. Set assegnato alla squadra $6$7.']],
  [/^Team ([AB]), Set (\d+), Result (\d+:\d+): (incomplete team|declared in default)((?: \(.+?\))?)\. Match awarded to Team ([AB]), (\d+:\d+(?: \([\d:, ]+\))?)\.$/, ['Team $1, Satz $2, Stand $3: $4$5. Spiel zugesprochen: Team $6, $7.', 'Équipe $1, set $2, score $3 : $4$5. Match attribué à l\'équipe $6, $7.', 'Squadra $1, set $2, punteggio $3: $4$5. Gara assegnata alla squadra $6, $7.']],
  [/^Team ([AB]) (declared in default)((?: \(.+?\))?), match result (\d+:\d+(?: \([\d:, ]+\))?)\.$/, ['Team $1: $2$3, Spielresultat $4.', 'Équipe $1 $2$3, résultat du match $4.', 'Squadra $1 $2$3, risultato della gara $4.']],
  [/^Actual (?:game start|start time): (\d{1,2}:\d{2})((?: \(.*\))?)$/, ['Tatsächlicher Spielbeginn: $1$2', 'Début effectif du match : $1$2', 'Inizio effettivo della gara: $1$2']]
];
const EVENT_LINE = /^Set (\d+), (\d{2}:\d{2}), ([AB] \d+:\d+), (.+)$/;

const reasonWord = (lang: SheetLang, en: string) => pick(lang, Object.hasOwn(REASONS, en) ? REASONS[en] : undefined, en);

function applyRules(lang: SheetLang, rules: Rule[], text: string): string | null {
  for (const [re, words] of rules) {
    const m = re.exec(text);
    if (m) return pick(lang, words, text).replace(/\$(\d)/g, (_, d) => {
      const said = m[Number(d)] ?? '';
      const bracket = /^ \((.+)\)$/.exec(said);
      return bracket ? ` (${reasonWord(lang, bracket[1])})` : reasonWord(lang, said);
    });
  }
  return null;
}

function remarkLine(lang: SheetLang, line: string): string {
  const event = EVENT_LINE.exec(line);
  if (event) {
    const what = applyRules(lang, EVENT_RULES, event[4]);
    return what === null ? line : `${sheetWord(lang, 'Set')} ${event[1]}, ${event[2]}, ${event[3]}, ${what}`;
  }
  return applyRules(lang, LINE_RULES, line) ?? line;
}

/** The REMARKS text in the sheet's language (typed lines as they stand). */
export const remarksIn = (lang: SheetLang, text: string): string =>
  lang === 'en' ? text : text.split('\n').map(l => remarkLine(lang, l)).join('\n');
