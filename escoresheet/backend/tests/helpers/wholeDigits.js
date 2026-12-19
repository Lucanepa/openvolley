/** True when `n` (a PIN or number) occurs in `text` as its own digit run, not inside a timestamp, counter or hex id. */
export const hasWholeDigits = (text, n) => new RegExp(`(?<![0-9a-fA-F])${String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9a-fA-F])`).test(text)
