import type { Faker as FakerJs } from '@faker-js/faker'
import type { FieldType } from '../source.js'
import { generate, text, type Format } from './formats.js'
import { matchCase, shape, type Random } from './random.js'

/** Types whose fakes are drawn and stored; booleans, enums, json and arrays are handled around them. */
export type ScalarKind = 'string' | 'integer' | 'decimal' | 'uuid' | 'date' | 'datetime' | 'time' | 'interval' | 'bits' | 'ip' | 'bytes' | 'objectid'

export interface Draw {
  random: Random
  faker: FakerJs
  /** 0 on the first draw; higher when the previous fake was taken. */
  attempt: number
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/
const DATE = /^(\d{4,})-(\d{2})-(\d{2})( BC)?$/
const DATETIME = /^(\d{4,})-(\d{2})-(\d{2})([ T])(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}(?::?\d{2}){0,2})?( BC)?$/
const TIME = /^(\d{2}):(\d{2}):(\d{2})(\.\d+)?([+-]\d{2}(?::?\d{2}){0,2})?$/
/** A month, as JSON Resume and ISO 8601 write one with no day: 2019-03. */
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

/** The fake of one scalar value of a type, as text. */
export function fakeScalar(
  real: string,
  type: FieldType & { kind: ScalarKind },
  format: Format | undefined,
  draw: Draw,
): string {
  switch (type.kind) {
    case 'string': {
      const fake = format ? generate(format, real, draw.faker, draw.random) : guess(real, draw)
      return type.maxLength && fake.length > type.maxLength ? fake.slice(0, type.maxLength) : fake
    }
    case 'integer':
      return integer(real, type.bytes, draw)
    case 'decimal':
      return decimal(real, draw.random)
    case 'uuid':
      return draw.faker.string.uuid()
    case 'date':
    case 'datetime':
    case 'time':
      return shiftTime(real, draw.random)
    case 'interval':
      return interval(real, draw.random)
    case 'bits':
      // As many bits, each drawn: text of other characters is shaped.
      return /^[01]*$/.test(real) ? real.replace(/[01]/g, () => (draw.random.int(0, 1) ? '1' : '0')) : shape(real, draw.random)
    case 'ip':
      return ip(real, draw.random)
    case 'bytes':
      return bytes(real, draw.random)
    case 'objectid':
      return objectId(real, draw.random)
  }
}

/**
 * A MongoDB ObjectId: 24 hex digits, the first 8 its time in seconds. The fake's time is shifted as a date is, by 1 to
 * 365 days, so it still says roughly when; the rest is random. Text that is no ObjectId is shaped.
 */
function objectId(real: string, random: Random): string {
  if (!/^[0-9a-f]{24}$/i.test(real)) return shape(real, random)
  const seconds = Number.parseInt(real.slice(0, 8), 16)
  const shifted = Math.min(0xffffffff, Math.max(0, seconds + random.int(1, 365) * 86_400 * (random.next() < 0.5 ? -1 : 1)))
  let rest = ''
  for (let i = 0; i < 16; i++) rest += random.int(0, 15).toString(16)
  return matchCase(real, shifted.toString(16).padStart(8, '0') + rest)
}

/**
 * A duration in any form Postgres writes one (1 year 2 mons 3 days 04:05:06.5, @ 3 days 4 hours ago, P1Y2M3DT4H,
 * 1-2 3 4:05:06): each number another of as many digits, zero only for zero, minutes and seconds under 60 and the
 * months of year-month under 12, so it reads as a duration again. Its words, signs and punctuation stay.
 */
function interval(real: string, random: Random): string {
  if (/^[+-]?infinity$/.test(real)) return real
  // Anything but the words, letters and signs an interval is written in is no interval: shaped, as text.
  if (/[^\d\s:.,+\-@PYMWDTHS]/.test(real.replace(/\b(years?|mons?|days?|hours?|mins?|secs?|ago)\b/g, ''))) return shape(real, random)
  return real.replace(/\d+/g, (digits, at: number) => {
    if (/^0+$/.test(digits)) return digits
    const before = real[at - 1]
    const max = before === ':' ? 59 : before === '-' && /\d/.test(real[at - 2] ?? '') ? 11 : 10 ** digits.length - 1
    const min = digits.length > 1 && digits[0] !== '0' ? Math.min(10 ** (digits.length - 1), max) : 1
    return String(random.int(min, max)).padStart(digits.length, '0')
  })
}

/** A string with no format: shaped like the value, so dates stay dates and codes stay codes. */
function guess(real: string, draw: Draw): string {
  const { random, faker } = draw
  if (EMAIL.test(real)) return faker.internet.exampleEmail().toLowerCase()
  if (UUID.test(real)) return matchCase(real, faker.string.uuid())
  if (NUMBER.test(real)) return decimal(real, random)
  if (DATE.test(real) || DATETIME.test(real) || TIME.test(real)) return shiftTime(real, random)
  if (MONTH.test(real)) return shiftMonth(real, random)
  if (/\s/.test(real)) return text(real, faker)
  if (/^\p{L}{4,}$/u.test(real)) {
    const word = faker.word.sample({ length: { min: Math.max(1, real.length - 2), max: real.length + 2 }, strategy: 'closest' })
    return matchCase(real, real[0] === real[0]!.toUpperCase() ? word[0]!.toUpperCase() + word.slice(1) : word)
  }
  return shape(real, random)
}

const INTEGER_MAX = { 1: 127n, 2: 32767n, 4: 2147483647n, 8: 9223372036854775807n } as const

/** Same sign and number of digits; a digit more each time a key's range is crowded. */
function integer(real: string, bytes: 1 | 2 | 4 | 8 | undefined, { random, attempt }: Draw): string {
  if (!/^-?\d+$/.test(real)) return decimal(real, random)
  const negative = real.startsWith('-')
  const digits = real.replace('-', '').replace(/^0+(?=\d)/, '').length + Math.floor(attempt / 16)
  const max = INTEGER_MAX[bytes ?? 8]
  // A zero stays possible only for a zero: ids start at 1.
  const lo = digits === 1 ? (/^-?0+$/.test(real) ? 0n : 1n) : 10n ** BigInt(digits - 1)
  let hi = 10n ** BigInt(digits) - 1n
  if (hi > max) hi = max
  const n = lo > hi ? random.bigint(0n, max) : random.bigint(lo, hi)
  return negative && n !== 0n ? `-${n}` : String(n)
}

/** Digits replaced: the same sign, digits and scale. Text that is not a number, as an API may send for one, is shaped whole. */
function decimal(real: string, random: Random): string {
  if (/^[+-]?(NaN|Infinity)$/i.test(real)) return real
  const exponent = NUMBER.test(real) ? real.search(/[eE]/) : -1
  return exponent < 0 ? shape(real, random) : shape(real.slice(0, exponent), random) + real.slice(exponent)
}

/**
 * The ways a source may have written a timestamp that a client writes in its own: as it is, and with a space for the T,
 * no zeros at the end of its fraction, and each offset there is, as node-postgres sends a Date in the machine's zone
 * and the database shows it in the session's.
 */
export function timestampSpellings(text: string): string[] {
  const m = DATETIME.exec(text)
  if (!m || m[10]) return [text]
  const [, year, month, day, , hours, minutes, seconds, fraction = '', zone] = m
  const digits = fraction.replace(/\.?0+$/, '')
  const at = Date.UTC(+year!, +month! - 1, +day!, +hours!, +minutes!, +seconds!)
  if (!zone) return [...new Set([text, ...[' ', 'T'].map((between) => `${year}-${month}-${day}${between}${hours}:${minutes}:${seconds}${digits}`)])]
  const [sign, zoneHours = 0, zoneMinutes = 0] = zone === 'Z' ? [1] : [zone.startsWith('-') ? -1 : 1, +zone.slice(1, 3), +(/^.\d{2}:?(\d{2})/.exec(zone)?.[1] ?? 0)]
  const utc = at - sign * (zoneHours * 60 + zoneMinutes) * 60_000
  const out = new Set([text])
  // Every offset in use, from -12:00 to +14:00, in minutes.
  for (let offset = -12 * 60; offset <= 14 * 60; offset += 15) {
    const local = new Date(utc + offset * 60_000)
    const wall = `${formatDate(local.getTime(), year!.length)} ${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}${digits}`
    const [h, min] = [Math.floor(Math.abs(offset) / 60), Math.abs(offset) % 60]
    out.add(`${wall}${offset < 0 ? '-' : '+'}${pad(h)}${min ? `:${pad(min)}` : ''}`)
    if (offset === 0) for (const same of [wall, `${wall}Z`, `${wall.replace(' ', 'T')}Z`, `${wall.replace(' ', 'T')}.000Z`]) out.add(same)
  }
  return [...out]
}

/** Shifted by up to a year; the same shift for the same value. */
function shiftTime(real: string, random: Random): string {
  if (/^-?infinity$/.test(real)) return real
  const days = random.int(1, 365) * (random.next() < 0.5 ? -1 : 1)
  const seconds = random.int(0, 86_399)

  let m = DATE.exec(real)
  if (m) return formatDate(addDays(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!), days), m[1]!.length) + (m[4] ?? '')

  m = DATETIME.exec(real)
  if (m) {
    const at = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[5]!, +m[6]!, +m[7]!) + days * 86_400_000 + seconds * 1000
    const d = new Date(at)
    return `${formatDate(at, m[1]!.length)}${m[4]}${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${fraction(m[8], random)}${m[9] ?? ''}${m[10] ?? ''}`
  }

  m = TIME.exec(real)
  if (m) {
    const s = (+m[1]! * 3600 + +m[2]! * 60 + +m[3]! + seconds) % 86_400
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}${fraction(m[4], random)}${m[5] ?? ''}`
  }
  return shape(real, random)
}

/**
 * A fraction of a second as long as the real one, its digits drawn but the last: seven of them (SQL Server's datetime2)
 * can tell a row apart. The last is kept, so a fake reads back as it was written wherever the source rounds or writes
 * a trailing zero: SQL Server's datetime keeps 1/300 of a second, whose fractions end in 0, 3 or 7, and a fraction that
 * ends so is one. A fraction of zeros says only that the value has none, and stays.
 */
function fraction(real: string | undefined, random: Random): string {
  if (!real || /^\.0*$/.test(real)) return real ?? ''
  let digits = ''
  for (let i = 2; i < real.length; i++) digits += String(random.int(0, 9))
  return `.${digits}${real.at(-1)}`
}

/** A month shifted by 1 to 12 whole months, earlier or later, as a date is by up to a year: still a month, never the same. */
function shiftMonth(real: string, random: Random): string {
  const m = MONTH.exec(real)!
  const at = +m[1]! * 12 + (+m[2]! - 1) + random.int(1, 12) * (random.next() < 0.5 ? -1 : 1)
  return `${String(Math.floor(at / 12)).padStart(4, '0')}-${pad((at % 12) + 1)}`
}

function addDays(at: number, days: number): number {
  return at + days * 86_400_000
}

function formatDate(at: number, yearWidth: number): string {
  const d = new Date(at)
  return `${String(d.getUTCFullYear()).padStart(yearWidth, '0')}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** An address from a documentation range, with the real value's prefix length. Text that is not an address is shaped whole. */
function ip(real: string, random: Random): string {
  const m = /^([0-9.]+|[0-9a-f:.]*:[0-9a-f:.]*)(\/\d{1,3})?$/i.exec(real)
  if (!m) return shape(real, random)
  const suffix = m[2] ?? ''
  if (real.includes(':')) {
    const groups = Array.from({ length: 6 }, () => random.int(0, 0xffff).toString(16))
    return `2001:db8:${groups.join(':')}${suffix}`
  }
  const net = random.pick(['192.0.2', '198.51.100', '203.0.113'])
  return `${net}.${random.int(1, 254)}${suffix}`
}

/** Random bytes of the same length, in Postgres's hex text form. */
function bytes(real: string, random: Random): string {
  const hex = real.startsWith('\\x') ? real.length - 2 : real.length * 2
  let out = '\\x'
  for (let i = 0; i < hex; i++) out += random.int(0, 15).toString(16)
  return out
}
