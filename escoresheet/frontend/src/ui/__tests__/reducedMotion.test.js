import { it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Any duration above 0 on `*` makes every style change a transition of a
// frame: sizes measured right after it are the old ones (FitText, the phone
// scoreboard's fit)
it('less motion: transitions take no time at all', () => {
  const css = readFileSync(resolve(__dirname, '../tokens.css'), 'utf8')
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
  expect(reduced.match(/transition-duration: [^;]+/g)).toEqual(['transition-duration: 0s !important'])
})
