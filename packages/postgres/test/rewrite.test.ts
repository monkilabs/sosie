import type { Field, RequestScope } from '@sosie/core'
import { loadModule } from 'pgsql-parser'
import { beforeAll, describe, expect, it } from 'vitest'
import { analyze, parseStatements } from '../src/guard.js'
import { print, rewriteConsts, rewriteParam } from '../src/rewrite.js'
import { catalog } from './catalog.js'

beforeAll(() => loadModule())

/** A scope that knows a few fakes, by field. */
const known: Record<string, Record<string, string>> = {
  'users.email': { 'kim@example.net': 'real@corp.test' },
  'users.id': { '42': '7' },
  'orders.user_id': { '42': '7' },
}
const scope: RequestScope = {
  lookup: (fake: string, near?: Field) => (near ? known[near.id]?.[fake] : fake === 'kim@example.net' ? 'real@corp.test' : undefined),
  lookupJson: () => undefined,
  scrub: (t: string) => t,
  turnedBack: () => false,
}

const rewrite = (sql: string) => {
  const { stmt } = parseStatements(sql)[0]!
  const analysis = analyze(stmt, catalog, { statementTimeout: 30_000 })
  return rewriteConsts(analysis, scope) ? print(stmt).replace(/\s+/g, ' ') : sql
}

/** Lookups as the core does them, kept: what is asked for, and how. */
const asked = (sql: string, reals: Record<string, string>) => {
  const { stmt } = parseStatements(sql)[0]!
  const seen: [string, string | undefined, boolean][] = []
  const spy: RequestScope = {
    ...scope,
    lookup(fake, near, how) {
      seen.push([fake, near?.id, !!how?.ignoreCase])
      const real = reals[how?.ignoreCase ? fake.toLowerCase() : fake]
      return near && real !== undefined ? (how?.as?.(real) ?? real) : undefined
    },
    lookupJson: (text, near) => (near.id === 'users.profile' ? text.replace('Kim', 'Real') : undefined),
  }
  const changed = rewriteConsts(analyze(stmt, catalog, { statementTimeout: 30_000 }), spy)
  return { sql: changed ? print(stmt).replace(/\s+/g, ' ').replace(/^.*WHERE /, '') : undefined, seen }
}

describe('rewriting fakes to real values', () => {
  it.each([
    ["lower(email) = 'kim@example.net'", "lower(email) = 'real_1@corp.test'"],
    ["lower('KIM@example.net') = lower(email)", "lower('Real_1@Corp.test') = lower(email)"],
    ["upper(email) IN ('KIM@EXAMPLE.NET', 'x')", "upper(email) IN ('REAL_1@CORP.TEST', 'x')"],
    ["email ILIKE 'Kim@example.net'", "email ILIKE E'Real\\\\_1@Corp.test'"],
    ["email LIKE '%kim@example.net%'", "email LIKE E'%Real\\\\_1@Corp.test%'"],
    ["lower(email) LIKE lower('KIM@example.net%')", "lower(email) LIKE lower(E'Real\\\\_1@Corp.test%')"],
    ["lower(email) = ANY('{kim@example.net,x}')", "lower(email) = ANY ('{real_1@corp.test,x}')"],
    [`profile @> '{"name": "Kim"}'`, `profile @> '{"name": "Real"}'`],
    ["tags @> ARRAY['kim@example.net']", "tags @> ARRAY['Real_1@Corp.test']"],
    ["'kim@example.net' = ANY(tags)", "'Real_1@Corp.test' = ANY (tags)"],
  ])('turns back a fake compared otherwise than as written: %s', (where, sent) => {
    expect(asked(`SELECT 1 FROM users WHERE ${where}`, { 'kim@example.net': 'Real_1@Corp.test' }).sql).toBe(sent)
  })

  it('leaves a pattern that is no whole fake as it is written', () => {
    for (const where of ["email ILIKE '%'", "email ILIKE '%@example.net'", "email LIKE 'KIM@example.net'"]) {
      expect(asked(`SELECT 1 FROM users WHERE ${where}`, { 'kim@example.net': 'Real_1@Corp.test' }).sql, where).toBeUndefined()
    }
    // A _ or a % that stands for itself is the fake's own, and a % after it in the pattern is not.
    expect(asked("SELECT 1 FROM users WHERE email LIKE 'a\\_b\\%%'", {}).seen).toEqual([['a_b%', 'users.email', false]])
  })

  it('replaces fakes in constants, keeping their kind', () => {
    expect(rewrite("SELECT * FROM users WHERE email = 'kim@example.net'")).toBe("SELECT * FROM users WHERE email = 'real@corp.test'")
    expect(rewrite('SELECT * FROM orders WHERE user_id IN (42, 5)')).toBe('SELECT * FROM orders WHERE user_id IN (7, 5)')
    expect(rewrite("SELECT * FROM users WHERE lower(email) = 'kim@example.net'")).toBe(
      "SELECT * FROM users WHERE lower(email) = 'real@corp.test'",
    )
  })

  it('leaves a statement with no known fakes exactly as written', () => {
    const sql = 'select *   from users where id = 1'
    expect(rewrite(sql)).toBe(sql)
  })

  it('replaces fakes in parameters and array literals', () => {
    const { stmt } = parseStatements('SELECT * FROM users WHERE id = $1 AND email = ANY($2)')[0]!
    const analysis = analyze(stmt, catalog, { statementTimeout: 30_000 })
    expect(rewriteParam('42', analysis.params.get(1), scope)).toBe('7')
    expect(rewriteParam('{kim@example.net,"x y"}', analysis.params.get(2), scope)).toBe('{real@corp.test,"x y"}')
    expect(rewriteParam('42', undefined, scope)).toBe('42')
  })
})
