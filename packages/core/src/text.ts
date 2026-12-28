/** How values and transcripts are compared by `sosie scan`: case, punctuation and spacing do not matter. */

const SEPARATORS = /[^\p{L}\p{N}@._+'-]+/u
const EDGES = /^[.'_+-]+|[.'_+-]+$/g

/** The words of a text, lower-cased, without punctuation around them. */
export function tokens(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(SEPARATORS)
    .map((t) => t.replace(EDGES, ''))
    .filter(Boolean)
}

/**
 * One form for every spelling of the same value: 'Kim  NOVAK.' and 'kim novak' are both 'kim novak', and a phone
 * number is its digits, however they are grouped.
 */
export function normalize(text: string, domain?: string): string {
  return (domain === PHONES || isPhone(text) ? phoneForm(text) : undefined) ?? tokens(text).join(' ')
}

/** Where phone numbers are kept: there a plain 13800138000 is one too, which elsewhere may be an account. */
const PHONES = 'format:phone'

/**
 * The ways a value may stand in a sentence: 'kim novak', and in "Kim Novak's order" with an 's, or as a handle after
 * an @. Not taken off when a transcript is split, as a real value may end or begin that way.
 */
export function spellings(run: string): string[] {
  const bare = run.replace(/^@/, '').replace(/['’]s$/, '')
  return bare === run || bare.length < 4 ? [run] : [run, bare]
}

/** Most words a scanned value may have. A phone number may have more. */
export const MAX_WORDS = 4
/** Most groups a phone number is written in. */
export const MAX_GROUPS = 8

/** A phone number as people write them: +46 70 555 01 42, (555) 010-1234. Not a plain number, a decimal or a date. */
function isPhone(text: string): boolean {
  const value = text.normalize('NFKC').trim()
  if (!/^\+?[\d\s().\/-]+$/.test(value) || /^\d{4}-\d{2}-\d{2}/.test(value)) return false
  const digits = value.replace(/\D/g, '').length
  return digits >= 8 && digits <= 15 && (value.startsWith('+') || (value.match(/\d+/g) ?? []).length >= 3)
}

/** The digits of a run of numbers, marked so that no plain number is taken for a phone; undefined for any other text. */
export function phoneForm(text: string): string | undefined {
  if (!/^[\d\s().\/+-]+$/.test(text)) return undefined
  const digits = text.replace(/\D/g, '')
  return digits.length >= 8 && digits.length <= 15 ? `#${digits}` : undefined
}

/**
 * Whether a real value is distinctive enough to look for in transcripts: one
 * to four words of at least four characters, a phone number, and numbers of
 * six digits or more, so years, ports and line numbers do not count as findings.
 */
export function distinctive(text: string): boolean {
  if (isPhone(text)) return true
  const words = tokens(text)
  if (words.length < 1 || words.length > MAX_WORDS) return false
  const joined = words.join(' ')
  if (joined.length < 4) return false
  if (/^[\d.,: -]+$/.test(joined)) return joined.replace(/\D/g, '').length >= 6
  return true
}
