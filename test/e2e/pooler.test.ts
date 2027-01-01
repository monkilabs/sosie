import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { startPooler } from './pooler.js'
import { real, startSosie, type Started } from './sosie.js'

/*
 * Behind a pooler that drops the settings Sosie starts a session with. A SELECT that calls a function of the
 * database's own is the one statement that could write there, so it is what these tests run: as a login that may, in a
 * database of their own, as the other tests count the tables of theirs.
 */
const name = `sosie_pooler_${process.pid}_${Date.now() % 100000}`
let root: pg.Client
let truth: pg.Client
const written = async () => (await truth.query('SELECT count(*)::int AS n FROM pooler_log')).rows[0].n

beforeAll(async () => {
  root = await real()
  await root.query(`CREATE DATABASE ${name}`)
  truth = await real(name)
  await truth.query(`
    CREATE TABLE users (id int PRIMARY KEY, email text NOT NULL);
    INSERT INTO users VALUES (1, 'kim@novak.example'), (2, 'ana@silva.example'), (3, 'joe@byrne.example');
    CREATE TABLE pooler_log (n int);
    CREATE FUNCTION pooler_write() RETURNS int LANGUAGE sql VOLATILE AS 'INSERT INTO pooler_log VALUES (1) RETURNING n';
    CREATE FUNCTION pooler_unlock() RETURNS text LANGUAGE sql VOLATILE AS $$ SELECT set_config('transaction_read_only', 'off', false) $$;
  `)
})

afterAll(async () => {
  await truth.end()
  await root.query(`DROP DATABASE ${name} WITH (FORCE)`)
  await root.end()
})

describe.each(['session', 'transaction'] as const)('behind a pooler in %s mode that drops start-up settings', (mode) => {
  let pooler: Awaited<ReturnType<typeof startPooler>>
  let sosie: Started
  let client: pg.Client
  const code = (sql: string, values?: unknown[]) => client.query(sql, values).then(() => 'ran', (error: { code: string }) => error.code)
  const shown = async (setting: string) => (await client.query(`SHOW ${setting}`)).rows[0][setting]

  beforeAll(async () => {
    const database = new URL(inject('admin'))
    database.pathname = `/${name}`
    pooler = await startPooler(database.href, mode)
    sosie = await startSosie({ upstream: pooler.url })
    client = await sosie.client()
  })
  afterAll(async () => {
    await sosie.close()
    await pooler.close()
  })

  it('reads, and finds a row by its fake', async () => {
    const { rows } = await client.query('SELECT id, email FROM users ORDER BY id LIMIT 3')
    expect(rows).toHaveLength(3)
    expect((await client.query('SELECT id FROM users WHERE email = $1', [rows[1].email])).rows).toEqual([{ id: rows[1].id }])
  })

  it('lets nothing write, in any way a statement can come', async () => {
    expect(await code('SELECT pooler_write()')).toBe('25006')
    expect(await code('SELECT pooler_write() WHERE $1::int = 1', [1])).toBe('25006')
    expect(await code('SELECT 1; SELECT pooler_write()')).toBe('25006')
    expect(await code('SELECT pooler_unlock()')).toBe('25001')
    for (const begin of ['BEGIN', 'BEGIN ISOLATION LEVEL SERIALIZABLE', 'START TRANSACTION READ ONLY']) {
      expect(await code(begin)).toBe('ran')
      await client.query('SAVEPOINT a')
      expect(await code('SELECT pooler_write()')).toBe('25006')
      await client.query('ROLLBACK TO a')
      expect(await code('SELECT pooler_write()')).toBe('25006')
      await client.query('ROLLBACK')
    }
    expect(await written()).toBe(0)
  })

  it('lets nothing write after a transaction that ended in the same message', async () => {
    for (const before of ['BEGIN; COMMIT', 'BEGIN; ROLLBACK', 'BEGIN; COMMIT AND CHAIN', 'COMMIT', 'BEGIN; SELECT 1; END']) {
      expect(await code(`${before}; SELECT pooler_write()`), before).toBe('25006')
      await client.query('ROLLBACK')
    }
    // A chain that Sosie's own refusal breaks, and what comes after it.
    expect(await code('BEGIN; COMMIT AND CHAIN; DELETE FROM users')).toBe('25006')
    await client.query('ROLLBACK')
    expect(await code('SELECT pooler_write()')).toBe('25006')
    expect(await written()).toBe(0)
  })

  it('lets nothing write after a client resets its settings', async () => {
    for (const reset of ['RESET ALL', 'DISCARD ALL', 'SET statement_timeout TO DEFAULT', 'SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL SERIALIZABLE']) {
      expect(await code(reset), reset).toBe('ran')
      expect(await code('SELECT pooler_write()'), reset).toBe('25006')
    }
    expect(await written()).toBe(0)
  })

  it('ends a statement at the limit it was started with, or at a lower one the client set', async () => {
    expect(await shown('statement_timeout')).toBe('5s')
    expect(await shown('idle_in_transaction_session_timeout')).toBe('5min')
    await client.query('SET statement_timeout = 200')
    expect(await shown('statement_timeout')).toBe('200ms')
    expect(await code('SELECT pg_sleep(2)')).toBe('57014')
    expect(await code('SET statement_timeout = 0')).toBe('42501')
    expect(await shown('statement_timeout')).toBe('200ms')
    await client.query('RESET statement_timeout')
    expect(await shown('statement_timeout')).toBe('5s')
  })

  it('leaves a client its own unnamed statement and its notices', async () => {
    const notices: string[] = []
    const heard = (notice: { message?: string }) => void notices.push(notice.message ?? '')
    client.on('notice', heard)
    await client.query('BEGIN')
    expect((await client.query('SELECT $1::int AS n', [7])).rows).toEqual([{ n: 7 }])
    await client.query('COMMIT')
    client.off('notice', heard)
    expect(notices).toEqual([])
  })

  it('leaves the connection as it was for whoever has it next', async () => {
    expect(new Set(await pooler.left('default_transaction_read_only'))).toEqual(new Set(['off']))
    expect(new Set(await pooler.left('transaction_read_only'))).toEqual(new Set(['off']))
    expect(new Set(await pooler.left('idle_in_transaction_session_timeout'))).toEqual(new Set(['0']))
  })
})

it('sets nothing in a transaction where the session started with its settings', async () => {
  const sosie = await startSosie()
  try {
    const client = await sosie.client()
    expect((await client.query('SHOW default_transaction_read_only')).rows).toEqual([{ default_transaction_read_only: 'on' }])
    await client.query('SET statement_timeout = 200')
    await client.query('RESET ALL')
    expect((await client.query('SHOW statement_timeout')).rows).toEqual([{ statement_timeout: '5s' }])
  } finally {
    await sosie.close()
  }
})
