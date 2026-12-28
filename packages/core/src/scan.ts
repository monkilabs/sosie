import { createReadStream, openSync, readSync, closeSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ScanIndex } from './store.js'
import { groupedForm, MAX_GROUPS, MAX_WORDS, spellings, tokens, URLS, urlForm } from './text.js'

export interface Finding {
  file: string
  line: number
  /** The domain of the real value found: 'users.email', 'format:email'. Never the value. */
  domain: string
}

export interface ScanResult {
  findings: Finding[]
  files: number
}

/** Folders never worth scanning. */
const SKIP = new Set(['.git', 'node_modules'])

/**
 * Search files and folders for real values that passed through Sosie. Each
 * line is split into words, and every run of one to four words is compared,
 * by keyed hash, with the real values in the stores, and every run that may be
 * a phone, a card or an IBAN by its digits and letters, as those are grouped in
 * any way. A run that is also a fake, or a part of one, is not counted: it is
 * what the agent was shown.
 */
export async function scan(paths: string[], indexes: ScanIndex[], onFile: (result: ScanResult) => void = () => {}): Promise<ScanResult> {
  const result: ScanResult = { findings: [], files: 0 }
  for (const path of paths) await visit(path, indexes, result, onFile)
  return result
}

async function visit(path: string, indexes: ScanIndex[], result: ScanResult, onFile: (result: ScanResult) => void): Promise<void> {
  const stat = statSync(path)
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && SKIP.has(entry.name)) continue
      if (entry.isDirectory() || entry.isFile()) await visit(join(path, entry.name), indexes, result, onFile)
    }
    return
  }
  if (!stat.isFile() || binary(path)) return
  result.files++
  onFile(result)
  let line = 0
  const lines = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })
  for await (const text of lines) {
    line++
    const domain = findIn(text, indexes)
    if (domain) result.findings.push({ file: path, line, domain })
  }
}

/** JSON string escapes decoded, so a value after a \n in a transcript is a word of its own. */
function unescape(text: string): string {
  return text.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, e: string) =>
    e.length === 5 ? String.fromCharCode(parseInt(e.slice(1), 16)) : ({ n: '\n', t: '\t', r: '\r', b: ' ', f: ' ' } as Record<string, string>)[e] ?? e,
  )
}

/** What a URL escapes, as it is: kim%40novak.example is an email in a log. */
function decoded(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (escaped) => {
    try {
      return decodeURIComponent(escaped)
    } catch {
      return escaped
    }
  })
}

/** What a terminal reads as colour or as a link, and shows no letter of. */
const ANSI = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?)/g
/** Most times a text is JSON inside a string of JSON: a tool's result in a transcript is, and a log in that. */
const MAX_NESTED = 4
/** Most words of a fake that is looked for as a whole: an address, a name with its title. */
const MAX_FAKE_WORDS = 8

/** The domain of the first real value in a line of text. */
export function findIn(text: string, indexes: ScanIndex[]): string | undefined {
  let plain = unescape(text)
  for (let depth = 0; depth < MAX_NESTED; depth++) {
    const domain = findInPlain(plain.replace(ANSI, ''), indexes)
    if (domain) return domain
    const next = unescape(plain)
    if (next === plain) break
    plain = next
  }
  return undefined
}

function findInPlain(plain: string, indexes: ScanIndex[]): string | undefined {
  const line = decoded(plain)
  for (const [url] of plain.matchAll(URLS)) {
    const form = urlForm(url)
    for (const index of form ? indexes : []) {
      const domain = index.find(form!)
      if (domain) return domain
    }
  }
  // 85,250.50 in a report is 85250.50 in the database.
  const words = tokens(line.replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d,])/g, (number) => number.replaceAll(',', '')))
  let ends: number[] | undefined
  /** Whether a run lies in a fake of more words: Simon is a customer's name, and no finding in the fake Simon Maggio DVM. */
  const inFake = (from: number, to: number) => {
    ends ??= fakeEnds(words, indexes)
    for (let i = Math.max(0, from - MAX_FAKE_WORDS + 1); i <= from; i++) if (ends[i]! >= to && ends[i]! - i > to - from) return true
    return false
  }
  for (let i = 0; i < words.length; i++) {
    let run = ''
    for (let n = 0; n < MAX_GROUPS && i + n < words.length; n++) {
      run = n === 0 ? words[i]! : `${run} ${words[i + n]}`
      if (run.length < 4) continue
      const code = groupedForm(run)
      // A phone's 00 is its +.
      const codes = code ? [code, ...(code.startsWith('#00') ? [`#${code.slice(3)}`] : [])] : []
      // Longer than a value may be, unless it is a number or a code in groups: aa:bb:cc:dd:ee:ff has no digit.
      if (n >= MAX_WORDS && !/\d|^[a-f]{2}( [a-f]{2})+$/.test(run)) break
      for (const index of indexes) {
        for (const form of [...(n < MAX_WORDS ? spellings(run) : []), ...codes]) {
          const domain = index.find(form)
          if (domain && !inFake(i, i + n + 1)) return domain
        }
      }
    }
  }
  return undefined
}

/** For each word, where the longest fake that starts with it ends. */
function fakeEnds(words: string[], indexes: ScanIndex[]): number[] {
  return words.map((_, i) => {
    let end = i
    let run = ''
    for (let n = 0; n < MAX_FAKE_WORDS && i + n < words.length; n++) {
      run = n === 0 ? words[i]! : `${run} ${words[i + n]}`
      if (indexes.some((index) => index.isFake(run))) end = i + n + 1
    }
    return end
  })
}

function binary(path: string): boolean {
  const fd = openSync(path, 'r')
  try {
    const head = Buffer.alloc(8192)
    const read = readSync(fd, head, 0, head.length, 0)
    return head.subarray(0, read).includes(0)
  } finally {
    closeSync(fd)
  }
}
