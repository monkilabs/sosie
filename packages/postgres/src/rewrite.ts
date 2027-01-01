import type { Lookup, RequestScope } from '@sosie/core'
import { deparseSync } from 'pgsql-parser'
import { parseArray, serializeArray } from './arrays.js'
import { constValue, type Analysis, type How, type Near, type ParamRef } from './guard.js'

/* eslint-disable @typescript-eslint/no-explicit-any -- the parse tree is Postgres's own, untyped here. */
type Node = Record<string, any>

/**
 * Turn each fake a statement compares with a column back into its real value,
 * in place. Returns whether anything changed, so an unchanged statement goes
 * upstream exactly as the client wrote it.
 */
export function rewriteConsts(analysis: Analysis, scope: RequestScope): boolean {
  let changed = false
  for (const { node, ...ref } of analysis.consts) {
    const { near } = ref
    const value = node.bsval ? bitsOf(node.bsval.bsval) : constValue(node)
    if (value === undefined || (ref.array && typeof value !== 'string')) continue
    if (typeof value === 'boolean' && (!near || near === 'catalog' || near.type.kind !== 'boolean')) continue
    const real = turn(String(value), ref, scope)
    if (real !== undefined && real !== String(value)) {
      replace(node, real, typeof value)
      changed = true
    }
  }
  return changed
}

/** The text a Bind parameter carries, with a fake turned back into its real value. */
export function rewriteParam(text: string, ref: ParamRef | undefined, scope: RequestScope): string {
  return (ref && turn(text, ref, scope)) ?? text
}

/** The statement as SQL again. */
export function print(stmt: Node): string {
  return deparseSync(stmt)
}

/** What to send in place of a constant or a parameter, by how it is compared; undefined when it holds no fake. */
function turn(text: string, { near, array, how }: ParamRef, scope: RequestScope): string | undefined {
  if (near === 'catalog') return undefined
  if (how?.json) return near && scope.lookupJson(text, near)
  if (array) return lookupArray(text, near, scope, how)
  if (how?.like) return lookupLike(text, near, scope, how)
  return lookup(text, near, scope, how)
}

/** A value's real one, as the query compares it: in lower case beside lower(email), unless the query folds it itself. */
function lookup(text: string, near: Near, scope: RequestScope, how: How | undefined, more: Lookup = {}): string | undefined {
  if (near === 'catalog') return undefined
  const { fold, folded } = how ?? {}
  if (!fold && !how?.like) return scope.lookup(text, near)
  const cased = (real: string) => (folded || !fold ? real : fold === 'lower' ? real.toLowerCase() : real.toUpperCase())
  const as = (real: string) => (more.as ?? String)(cased(real))
  const real = scope.lookup(text, near, { as, ignoreCase: !!fold || !!more.ignoreCase })
  // SELECT lower(email) shows a fake of its own, which is none of the column's: the one value it stands for.
  return real ?? (fold ? scope.lookup(text, undefined, { as }) : undefined)
}

/** A LIKE pattern that is a whole fake, with a % before it, after it, both or neither: the same around its real value. */
function lookupLike(text: string, near: Near, scope: RequestScope, how: How): string | undefined {
  const [, before, body, after] = /^(%*)(.*?)((?<!\\)%*)$/s.exec(text)!
  if (!body) return undefined
  // A _ typed as it is in the fake matches itself; one escaped stands for itself.
  const fake = body.replace(/\\(.)/gs, '$1')
  const real = lookup(fake, near, scope, how, { as: (value) => value.replace(/[\\%_]/g, '\\$&'), ignoreCase: how.like === 'nocase' })
  return real === undefined ? undefined : `${before}${real}${after}`
}

function lookupArray(text: string, near: Near, scope: RequestScope, how: How | undefined): string | undefined {
  let parsed
  try {
    parsed = parseArray(text)
  } catch {
    return undefined
  }
  let changed = false
  const element = near && near !== 'catalog' && near.type.kind === 'array' ? { ...near, type: near.type.of } : near
  const items = parsed.items.map((item) => {
    if (typeof item !== 'string') return item
    const real = lookup(item, element, scope, how)
    if (real === undefined) return item
    changed = true
    return real
  })
  return changed ? serializeArray(items, parsed.bounds) : undefined
}

/** A bit-string constant's bits: B'0101' is 0101, X'1F' 00011111. Postgres hands either over with its letter. */
function bitsOf(text: string | undefined): string | undefined {
  const m = /^([bx])(.*)$/i.exec(text ?? '')
  if (!m) return undefined
  if (m[1]!.toLowerCase() === 'b') return /^[01]*$/.test(m[2]!) ? m[2] : undefined
  return /^[0-9a-f]*$/i.test(m[2]!) ? [...m[2]!].map((d) => parseInt(d, 16).toString(2).padStart(4, '0')).join('') : undefined
}

function replace(node: Node, real: string, kind: string): void {
  const location = node.location
  for (const key of ['sval', 'ival', 'fval', 'boolval', 'bsval']) delete node[key]
  if (kind === 'boolean') node.boolval = { boolval: /^(t|true|y|yes|on|1)$/i.test(real) }
  else if (kind === 'number' && /^-?\d+$/.test(real) && Math.abs(Number(real)) <= 2147483647) node.ival = { ival: Number(real) }
  else if (kind !== 'string' && /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(real)) node.fval = { fval: real }
  else node.sval = { sval: real }
  if (location !== undefined) node.location = location
}
