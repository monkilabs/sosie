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
 * One form for every spelling of the same value: 'Kim  NOVAK.' and 'kim novak' are both 'kim novak'. A phone number, a
 * card or an IBAN is its digits and letters, however they are grouped, and a long URL is itself.
 */
export function normalize(text: string, domain?: string): string {
  return (domain === PHONES || isGrouped(text) ? groupedForm(text) : undefined) ?? (tokens(text).length > MAX_WORDS ? urlForm(text) : undefined) ?? tokens(text).join(' ')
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

/** Most words a scanned value may have. A number or a code may be in more groups. */
export const MAX_WORDS = 4
/** Most groups a number or a code is written in: an IBAN of 34 characters, in fours. */
export const MAX_GROUPS = 9

const DAY = /^\d{4}-\d{2}-\d{2}/
const IBAN = /^[a-z]{2}\d{2}[a-z0-9]{11,30}$/
const compact = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s:().\/+-]/g, '')

/**
 * Whether a value is a number or a code that people group as they like: a phone (+46 70 555 01 42, (555) 010-1234), a
 * card, an IBAN, a MAC address, a UUID. Not a plain number of under 13 digits, a decimal or a date.
 */
function isGrouped(text: string): boolean {
  const value = text.normalize('NFKC').trim()
  if (/^\+?[\d\s().\/-]+$/.test(value)) {
    if (DAY.test(value) || /^\d+\.\d+$/.test(value)) return false
    const digits = compact(value).length
    if (digits >= 13 && digits <= 19) return true
    return digits >= 8 && digits <= 15 && (value.startsWith('+') || (value.match(/\d+/g) ?? []).length >= 3)
  }
  if (/^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i.test(value) || /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return true
  return /^[a-z0-9]+([ -][a-z0-9]+)*$/i.test(value) && IBAN.test(compact(value)) && /\d{6}/.test(compact(value))
}

/**
 * A run of words as one code, marked so that no plain word or number is taken for it; undefined when it cannot be one.
 * A phone's 00 for its + is left out by the caller.
 */
export function groupedForm(text: string): string | undefined {
  if (!/^[\p{L}\p{N}\s:().\/+-]+$/u.test(text)) return undefined
  const code = compact(text)
  if (/^\d+$/.test(code) ? code.length >= 8 && code.length <= 19 : IBAN.test(code) || /^([0-9a-f]{12}|[0-9a-f]{32})$/.test(code)) return `#${code}`
  return undefined
}

/** A URL, marked as one: its path may have any number of words. */
export function urlForm(text: string): string | undefined {
  const url = /^https?:\/\/[^\s"'<>]+$/i.exec(text.trim())?.[0]
  return url && `@${url.toLowerCase().replace(/[.,;:!?)\]}/]+$/, '')}`
}
export const URLS = /https?:\/\/[^\s"'<>\\]+/gi

/**
 * Whether a real value is distinctive enough to look for in transcripts: one
 * to four words of at least four characters, a number or code that people
 * group, a URL, and numbers of six digits or more, so years, ports and line
 * numbers do not count as findings.
 */
export function distinctive(text: string): boolean {
  if (isGrouped(text) || urlForm(text)) return true
  const words = tokens(text)
  if (words.length < 1 || words.length > MAX_WORDS) return false
  const joined = words.join(' ')
  if (joined.length < 4) return false
  if (/^[\d.,: -]+$/.test(joined)) return joined.replace(/\D/g, '').length >= 6
  return true
}
