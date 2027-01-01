import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { postgres } from '@sosie/postgres'
import { queryTool } from '../../packages/postgres/src/mcp.js'
import { raw, typed } from './wire.js'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { canariesIn } from './canaries.js'
import { real, startSosie, type Started } from './sosie.js'

/** Everything Sosie returned in this file, searched for canaries at the end. */
const seen: unknown[] = []
let sosie: Started
let client: pg.Client
let truth: pg.Client

const query = async (text: string, values?: unknown[]) => {
  const result = await client.query(text, values)
  seen.push(result.rows)
  return result.rows
}

/** A fake inside a literal of SQL: a name or a city may be an O'Keefe's. */
const quoted = (fake: string) => fake.replaceAll("'", "''")

const failure = async (text: string, values?: unknown[]): Promise<{ code?: string; message: string; position?: string }> => {
  try {
    await client.query(text, values)
  } catch (error) {
    seen.push((error as Error).message)
    return error as { code?: string; message: string; position?: string }
  }
  throw new Error(`expected ${text} to fail`)
}

beforeAll(async () => {
  sosie = await startSosie()
  client = await sosie.client()
  truth = await real()
})

afterAll(async () => {
  await truth.end()
  await sosie.close()
  // Also here, so a run of a few tests (-t) still checks what they returned.
  expect(canariesIn(JSON.stringify(seen))).toEqual([])
})

describe('reading through Sosie', () => {
  it('returns every row, every value faked', async () => {
    const rows = await query('SELECT * FROM users ORDER BY id')
    const { rows: realRows } = await truth.query('SELECT * FROM users ORDER BY id')
    expect(rows).toHaveLength(realRows.length)
    expect(rows[0].email).toMatch(/@example\.(com|net|org)$/)
    expect(rows[0].email).not.toBe(realRows[0].email)
    expect(rows[0].full_name).not.toBe(realRows[0].full_name)
  })

  it('finds a row by a timestamp it showed, as a driver sends a Date', async () => {
    const [first] = await query('SELECT id, created_at FROM users ORDER BY id LIMIT 1')
    expect(await query('SELECT id FROM users WHERE created_at = $1', [first.created_at])).toEqual([{ id: first.id }])
    expect(await query(`SELECT id FROM users WHERE created_at = '${first.created_at.toISOString()}'`)).toEqual([{ id: first.id }])
  })

  it('keeps types and formats', async () => {
    const [first] = await query('SELECT * FROM users WHERE external_id IS NOT NULL ORDER BY id LIMIT 1')
    expect(first.phone).toMatch(/^\+420 \d{3} \d{3} \d{3}$/)
    expect(first.api_key).toMatch(/^[a-z]{2}_[a-z]{4}_\w{12}$/)
    expect(first.account).toMatch(/^[1-9]\d{9}$/)
    expect(first.created_at).toBeInstanceOf(Date)
    expect(first.score).toMatch(/^\d{4}\.\d{2}$/)
    expect(first.external_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(first.last_ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$/)
    expect(first.avatar).toHaveLength(4)
    expect(first.tags).toHaveLength(3)
    expect(first.tags[2]).toBeNull()
    expect(Object.keys(first.profile)).toEqual(['vip', 'email', 'visits', 'address', 'nickname'])
    expect(first.profile.email).toBe(first.email)
    expect(['admin', 'editor', 'viewer']).toContain(first.role)
    expect(first.country).toHaveLength(2)
  })

  it('returns values with nothing to fake as they are, and goes on', async () => {
    const rows = await query(`SELECT city, api_key, score, "public"."users"."born_on"::text AS born, profile, coalesce(NULL, '') AS blank FROM public.users WHERE api_key = ''`)
    // city is a format by its name, so even '-' becomes a city; the rest hold nothing to fake.
    expect(rows).toEqual([
      { city: expect.any(String), api_key: '', score: 'NaN', born: 'infinity', profile: { note: '', tags: ['...'] }, blank: '' },
    ])
    expect((await query('SELECT 1 AS ok'))[0].ok).toBe(1)
  })

  it('keeps joins: a foreign key matches the key it points to', async () => {
    const rows = await query('SELECT u.id AS uid, o.user_id, u.email FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id')
    for (const row of rows) expect(row.user_id).toBe(row.uid)
    const users = await query('SELECT id FROM users')
    const orders = await query('SELECT user_id FROM orders')
    const ids = new Set(users.map((u) => u.id))
    for (const o of orders) expect(ids.has(o.user_id)).toBe(true)
    const invoices = await query('SELECT order_id FROM billing.invoices')
    const orderIds = new Set((await query('SELECT id FROM orders')).map((o) => o.id))
    for (const i of invoices) expect(orderIds.has(i.order_id)).toBe(true)
  })

  it('gives a view the same fakes as its table', async () => {
    const view = await query('SELECT id, email, full_name FROM active_users ORDER BY id')
    const table = await query('SELECT id, email, full_name FROM users WHERE active ORDER BY id')
    expect(view).toEqual(table)
  })

  it('passes count(…), and the catalogs', async () => {
    const [{ count }] = await query('SELECT count(*) FROM users')
    const [{ count: realCount }] = (await truth.query('SELECT count(*) FROM users')).rows
    expect(count).toBe(realCount)
    const byStatus = await query('SELECT status, count(*) AS n FROM orders GROUP BY status')
    expect(byStatus.reduce((sum, r) => sum + Number(r.n), 0)).toBe(5)
    const columns = await query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'users' ORDER BY ordinal_position`)
    expect(columns.map((c) => c.column_name).slice(0, 3)).toEqual(['id', 'email', 'full_name'])
    const [relation] = await query(`SELECT relname FROM pg_class WHERE relname = 'orders'`)
    expect(relation.relname).toBe('orders')
    const [{ version }] = await query('SELECT version()')
    expect(version).toMatch(/^PostgreSQL/)
  })

  it.each([
    'SELECT count(*)::int AS n, count(*)::text AS t FROM users',
    'SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM orders) AS orders',
    'SELECT t.n FROM (SELECT count(*) AS n FROM orders GROUP BY user_id) t ORDER BY 1',
    'WITH placed AS (SELECT user_id, count(*) AS n FROM orders GROUP BY user_id) SELECT max_n.n, (SELECT count(*) FROM placed) AS people FROM placed AS max_n ORDER BY 1',
    'SELECT coalesce(o.n, 0) AS n FROM users u LEFT JOIN (SELECT user_id, count(*) AS n FROM orders GROUP BY user_id) o ON o.user_id = u.id ORDER BY 1',
    "SELECT 'users' AS name, count(*) AS n FROM users UNION ALL SELECT 'orders', count(*) FROM orders ORDER BY 1",
    'SELECT count(*) FILTER (WHERE active) AS active, count(*) OVER () AS groups FROM users GROUP BY country ORDER BY 1, 2',
    'SELECT n FROM (SELECT count(*) AS n FROM orders GROUP BY user_id) t WHERE n = 2 ORDER BY 1',
    'SELECT count(*) FROM (SELECT user_id FROM orders GROUP BY user_id HAVING count(*) = 1) t',
    "SELECT DISTINCT jsonb_typeof(profile) AS kind, jsonb_typeof(profile->'visits') AS visits FROM users ORDER BY 1, 2",
  ])('shows a count as it is, wherever the query hands it on: %s', async (sql) => {
    expect(await query(sql)).toEqual((await truth.query(sql)).rows)
  })

  it('fakes every column of a UNION, whatever its first arm selects', async () => {
    const rows = await query('SELECT count(*) FROM orders UNION ALL SELECT id FROM users')
    const realRows = (await truth.query('SELECT count(*) FROM orders UNION ALL SELECT id FROM users')).rows
    expect(rows.map((r) => r.count)).not.toEqual(realRows.map((r) => r.count))
  })

  it('fakes what a query computes', async () => {
    const rows = await query('SELECT upper(full_name) AS name, length(email) AS n, user_email(id) AS e FROM users')
    expect(rows.length).toBeGreaterThan(2)
    const [direct] = await query('SELECT user_email(1) AS e')
    expect(direct.e).not.toBe('quill.vantablack@canary-mail.test')
  })

  it('fakes a column of a domain over a domain, an enum or an array, and an enum array a query computes', async () => {
    const rows = await query('SELECT id, code, role, labels, roles FROM memberships ORDER BY id')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.code).toMatch(/^.{1,12}$/)
      expect(['admin', 'editor', 'viewer']).toContain(row.role)
      expect(Array.isArray(row.labels) || typeof row.labels === 'string').toBe(true)
      expect(row.roles).not.toBeNull()
    }
    expect(rows[0].code).toMatch(/^\d{10}$/)
    // role[] and array_agg(role) are arrays of an enum: each label one of the enum's.
    const [computed] = await query("SELECT array_agg(role ORDER BY id) AS roles, ARRAY['admin'::role] AS one FROM users WHERE id <= 3")
    expect(computed.roles).not.toBeNull()
    expect(computed.one).not.toBeNull()
    for (const label of String(computed.roles).replace(/[{}]/g, '').split(',')) expect(['admin', 'editor', 'viewer']).toContain(label)
    // A domain's base type is the field's: a fake of the code finds its row.
    const [found] = await query('SELECT id FROM memberships WHERE code = $1', [rows[0].code])
    expect(found.id).toBe(rows[0].id)
  })

  it('fakes an interval as an interval, a computed one too, and finds its row by the fake', async () => {
    // As text, as Postgres writes it: the fake is looked up as it was written.
    const asText = { getTypeParser: () => (value: string) => value }
    const { rows } = await client.query({ text: 'SELECT m.id, m.lasts, age(u.born_on) AS age FROM memberships m JOIN users u ON u.id = m.user_id ORDER BY m.id', types: asText })
    seen.push(rows)
    const { rows: real } = await truth.query({ text: 'SELECT m.lasts, age(u.born_on) AS age FROM memberships m JOIN users u ON u.id = m.user_id ORDER BY m.id', types: asText })
    const DURATION = /^(-?\d+ (years?|mons?|days?) ?)*(-?\d{2,}:\d{2}:\d{2}(\.\d+)?)?$/
    for (const [i, row] of rows.entries()) {
      for (const column of ['lasts', 'age'] as const) {
        expect(row[column]).toMatch(DURATION)
        expect(row[column]).not.toBe(real[i]![column])
      }
    }
    const [found] = await query('SELECT id FROM memberships WHERE lasts = $1', [rows[0]!.lasts])
    expect(String(found.id)).toBe(rows[0]!.id)
  })

  it('fakes a range bound by bound, in order, so Postgres reads it as a range again', async () => {
    const asText = { getTypeParser: () => (value: string) => value }
    const text = 'SELECT during, seats, spans FROM memberships ORDER BY id'
    const { rows } = await client.query({ text, types: asText })
    seen.push(rows)
    const { rows: real } = await truth.query({ text, types: asText })
    expect(rows[0]!.during).not.toBe(real[0]!.during)
    expect(rows[0]!.seats).not.toBe(real[0]!.seats)
    expect(rows[0]!.spans).not.toBe(real[0]!.spans)
    expect(rows[0]!.during).toMatch(/^\["\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[+-]\d\d","\d{4}-.+"\)$/)
    expect(rows[0]!.spans).toMatch(/^\{\[\d{4}-\d\d-\d\d,\d{4}-\d\d-\d\d\),\[.+\)\}$/)
    // An infinite bound stays infinite, and empty ranges stay empty.
    expect(rows[1]!.during).toMatch(/^\(,".+"\]$/)
    expect(rows[1]!.seats).toBe('empty')
    expect(rows[1]!.spans).toBe('{}')
    // Postgres reads every fake as its type: each range's bounds in order.
    for (const row of rows) await truth.query('SELECT $1::tstzrange, $2::int4range, $3::datemultirange', [row.during, row.seats, row.spans])
  })

  it('fakes bits as as many bits', async () => {
    const asText = { getTypeParser: () => (value: string) => value }
    const text = 'SELECT flags, mask FROM memberships ORDER BY id'
    const { rows } = await client.query({ text, types: asText })
    const { rows: real } = await truth.query({ text, types: asText })
    for (const [i, row] of rows.entries()) {
      expect(row.flags).toMatch(/^[01]{4}$/)
      expect(row.mask).toMatch(new RegExp(`^[01]{${real[i]!.mask.length}}$`))
    }
    expect(rows[0]!.mask).not.toBe(real[0]!.mask)
  })

  it('turns back the bits a WHERE compares, written as a string or as a bit-string constant', async () => {
    const asText = { getTypeParser: () => (value: string) => value }
    const { rows } = await client.query({ text: 'SELECT id, flags FROM memberships ORDER BY id LIMIT 1', types: asText })
    const { id, flags: fake } = rows[0]! as { id: string; flags: string }
    const hex = parseInt(fake, 2).toString(16)
    for (const where of [`'${fake}'`, `B'${fake}'`, `X'${hex}'`]) {
      const found = await client.query({ text: `SELECT id FROM memberships WHERE flags = ${where}`, types: asText })
      expect(found.rows, where).toEqual([{ id }])
    }
  })

  it('fakes a setting a function set from a row, as Postgres reports it', async () => {
    const c = await sosie.client()
    const reported: Record<string, string> = {}
    const connection = (c as unknown as { connection: { on(e: string, f: (m: { parameterName: string; parameterValue: string }) => void): void } }).connection
    connection.on('parameterStatus', (m) => (reported[m.parameterName] = m.parameterValue))
    await c.query('SELECT tag_session(1)')
    expect(reported.application_name).toBeDefined()
    expect(canariesIn(reported.application_name!)).toEqual([])
    // What the client set itself is its own.
    await c.query("SET application_name = 'my app'")
    expect(reported.application_name).toBe('my app')
  })

  it('fakes what a query computes through a CTE named like the table it reads', async () => {
    // Every value here is computed: only knowing the statement reads users keeps them faked.
    const rows = await query("WITH users AS (SELECT * FROM users) SELECT email || '' AS e, users::text AS r FROM users ORDER BY id")
    expect(rows.length).toBeGreaterThan(2)
    expect(canariesIn(JSON.stringify(rows))).toEqual([])
  })

  it('fakes JSON built from rows, keys included', async () => {
    const [{ map }] = await query('SELECT json_object_agg(email, full_name) AS map FROM users WHERE email IS NOT NULL')
    expect(Object.keys(map)).toHaveLength(40)
    const [{ doc }] = await query('SELECT jsonb_build_object(full_name, email, \'id\', id) AS doc FROM users ORDER BY id LIMIT 1')
    expect(Object.keys(doc)).toContain('id')
  })

  it('fakes keys a query builds from rows, and keys a json column holds data in', async () => {
    const built = await query('SELECT json_object_agg(city, id) AS by_city, json_object_agg(api_key, id) AS by_key FROM users WHERE api_key <> \'\'')
    const profiles = await query('SELECT profile FROM users WHERE profile IS NOT NULL')
    expect(Object.keys(built[0].by_city).length).toBeGreaterThan(1)
    expect(canariesIn(JSON.stringify([built, profiles]))).toEqual([])
  })

  it('reads a path into a json column as the column: its keys stay, and its leaves are the column’s fakes', async () => {
    // The whole column and paths into it, from one row: an id written in the query would be a fake's, turned back.
    const [part] = await query(
      "SELECT profile AS whole, profile->'address' AS address, profile #> '{address}' AS same, profile #> '{}' AS all, profile->>'nickname' AS nickname, profile->'address'->>'city' AS city FROM users WHERE profile->'address' IS NOT NULL ORDER BY id LIMIT 1",
    )
    const whole = { profile: part.whole }
    expect(part.address).toEqual(whole.profile.address)
    expect(part.same).toEqual(whole.profile.address)
    // Keys that look like words, which a json column keeps, a path into it keeps too.
    expect(Object.keys(part.all).sort()).toEqual(Object.keys(whole.profile).sort())
    expect(part.nickname).toBe(whole.profile.nickname)
    expect(part.city).toBe(whole.profile.address.city)
    expect(canariesIn(JSON.stringify(part))).toEqual([])
  })

  it('fakes what user-defined operators return', async () => {
    const [{ e }] = await query('SELECT 1 ### 2 AS e')
    expect(e).not.toBe('quill.vantablack@canary-mail.test')
  })

  it('does not count rows any set-returning function made from a value', async () => {
    const [{ count }] = await query(
      "SELECT count(*) FROM (SELECT ts_parse('default', repeat('a ', score::int)) FROM users WHERE external_id = 'd3adb33f-0000-4000-8000-c0ffee000001') s",
    )
    expect(count).not.toBe('2470')
  })

  it('does not count rows a value made', async () => {
    const [{ count }] = await query(
      "SELECT count(*) FROM generate_series(1, (SELECT (score * 100)::int FROM users WHERE external_id = 'd3adb33f-0000-4000-8000-c0ffee000001'))",
    )
    expect(count).not.toBe('123456')
  })

  it('runs several statements in one query, and transactions', async () => {
    const results = (await client.query('SELECT 1 AS one; SELECT count(*) FROM orders')) as unknown as pg.QueryResult[]
    expect(results.map((r) => r.rows[0])).toEqual([{ one: 1 }, { count: '5' }])
    await client.query('BEGIN')
    expect((await query('SELECT count(*) FROM orders'))[0].count).toBe('5')
    await client.query('COMMIT')
    expect((await client.query('')).rows).toEqual([])
  })
})

describe('querying by what you saw', () => {
  it('finds a row by a fake email, id or key in a literal', async () => {
    const [first] = await query('SELECT id, email, full_name FROM users WHERE external_id IS NOT NULL ORDER BY id LIMIT 1')
    expect(await query(`SELECT id, full_name FROM users WHERE email = '${first.email}'`)).toEqual([{ id: first.id, full_name: first.full_name }])
    expect(await query(`SELECT email FROM users u WHERE u.id = ${first.id}`)).toEqual([{ email: first.email }])
    const orders = await query(`SELECT count(*) FROM orders WHERE user_id = ${first.id}`)
    expect(orders[0].count).toBe('2')
    expect(await query(`SELECT id FROM users WHERE id IN (${first.id}, -1)`)).toEqual([{ id: first.id }])
  })

  it('finds rows by fakes in parameters, IN lists and arrays', async () => {
    const people = await query('SELECT id, email FROM users ORDER BY id LIMIT 3')
    expect(await query('SELECT email FROM users WHERE id = $1', [people[1].id])).toEqual([{ email: people[1].email }])
    expect(await query('SELECT id FROM users WHERE email = $1', [people[2].email])).toEqual([{ id: people[2].id }])
    const many = await query('SELECT id FROM users WHERE id = ANY($1) ORDER BY id', [people.map((p) => p.id)])
    expect(many).toHaveLength(3)
    const listed = await query(`SELECT id FROM users WHERE id = ANY('{${people[0].id},${people[1].id}}')`)
    expect(listed).toHaveLength(2)
  })

  it('finds a row by a fake in another case, in a pattern, and in lower()', async () => {
    const [first] = await query('SELECT id, email, full_name FROM users WHERE external_id IS NOT NULL ORDER BY id LIMIT 1')
    const found = [{ id: first.id }]
    const upper = first.email.toUpperCase()
    for (const where of [
      `lower(email) = '${first.email}'`,
      `lower(full_name) = '${quoted(first.full_name.toLowerCase())}'`,
      `lower(email) = lower('${upper}')`,
      `upper(email) = '${upper}'`,
      `email ILIKE '${upper}'`,
      `email LIKE '${first.email}'`,
      `full_name ILIKE '%${quoted(first.full_name.toLowerCase())}%'`,
      `lower(email) IN ('${first.email}', 'x')`,
    ]) {
      expect(await query(`SELECT id FROM users WHERE ${where}`), where).toEqual(found)
    }
    expect(await query('SELECT id FROM users WHERE lower(email) = $1', [first.email])).toEqual(found)
    expect(await query('SELECT id FROM users WHERE lower(email) = lower($1)', [upper])).toEqual(found)
    expect(await query('SELECT id FROM users WHERE email ILIKE $1', [`%${upper}%`])).toEqual(found)
    expect(await query('SELECT id FROM users WHERE lower(email) = ANY($1)', [[first.email]])).toEqual(found)
    // What lower(email) itself shows is a fake of its own, and finds its row too.
    const [{ low }] = await query(`SELECT lower(email) AS low FROM users WHERE id = ${first.id}`)
    expect(await query(`SELECT id FROM users WHERE lower(email) = '${low}'`)).toEqual(found)
  })

  it('finds a row by what a json column or a list shows', async () => {
    const [first] = await query("SELECT id, profile, tags FROM users WHERE profile->'address' IS NOT NULL ORDER BY id LIMIT 1")
    const found = [{ id: first.id }]
    const { email, address, visits } = first.profile
    for (const where of [
      `profile @> '${JSON.stringify({ email })}'`,
      `profile @> '${quoted(JSON.stringify({ address, visits }))}'::jsonb`,
      `profile->'address' @> '${quoted(JSON.stringify(address))}'`,
      `profile->'address' = '${quoted(JSON.stringify(address))}'`,
      `profile->>'email' = '${email}'`,
      `lower(profile->>'email') = '${email}'`,
      `profile->'address'->>'city' ILIKE '${quoted(address.city.toUpperCase())}'`,
      `profile #>> '{address,city}' = '${quoted(address.city)}'`,
      `'${first.tags[1]}' = ANY(tags)`,
      `tags @> ARRAY['${first.tags[1]}']`,
      `tags @> '{"${first.tags[1]}"}'`,
    ]) {
      expect(await query(`SELECT id FROM users WHERE ${where}`), where).toEqual(found)
    }
    expect(await query('SELECT id FROM users WHERE profile @> $1', [{ email }])).toEqual(found)
    expect(await query("SELECT id FROM users WHERE profile->>'email' = $1", [email])).toEqual(found)
  })

  it('finds rows by a faked enum label and boolean', async () => {
    const orders = await query('SELECT id, status FROM orders')
    const status = orders[0].status
    const same = orders.filter((o) => o.status === status).map((o) => o.id).sort()
    expect((await query('SELECT id FROM orders WHERE status = $1', [status])).map((o) => o.id).sort()).toEqual(same)
    const users = await query('SELECT id, active FROM users')
    const active = users.filter((u) => u.active).length
    expect(await query('SELECT id FROM users WHERE active = true')).toHaveLength(active)
  })
})

describe('the guard', () => {
  it.each([
    ["INSERT INTO countries VALUES ('PL', 'Poland')", '25006'],
    ["UPDATE users SET full_name = 'x'", '25006'],
    ['DELETE FROM orders', '25006'],
    ['TRUNCATE events', '25006'],
    ['CREATE TABLE t (id int)', '25006'],
    ['DROP TABLE events', '25006'],
    ['WITH gone AS (DELETE FROM orders RETURNING *) SELECT * FROM gone', '25006'],
    ['SELECT * INTO copy FROM users', '25006'],
    ['SELECT * FROM users FOR UPDATE', '25006'],
    ['SET default_transaction_read_only = off', '42501'],
    ['SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', '25006'],
    ['BEGIN READ WRITE', '25006'],
    ['SET ROLE postgres', '42501'],
    ["SELECT set_config('default_transaction_read_only', 'off', false)", '42501'],
    ["SELECT set_config('app.v', email, false) FROM users WHERE id = 1", '42501'],
    ['SHOW port', '42501'],
    ["SELECT name, setting FROM pg_settings WHERE name = 'port'", '42501'],
    ['SELECT last_value FROM pg_sequences', '42501'],
    ['SELECT * FROM information_schema.foreign_server_options', '42501'],
    ['RESET transaction_read_only', '42501'],
    ["SET statement_timeout = '1h'", '42501'],
    ['EXPLAIN SELECT * FROM users', '0A000'],
    ['SELECT * FROM pg_stats', '42501'],
    ['SELECT * FROM pg_catalog.pg_stat_activity', '42501'],
    ['SELECT inet_server_addr()', '42501'],
    ["SELECT query_to_xml('SELECT * FROM users', true, false, '')", '42501'],
    ["SELECT * FROM ts_stat('SELECT to_tsvector(full_name) FROM users')", '42501'],
    ['COPY users TO STDOUT', '0A000'],
    ['LISTEN news', '0A000'],
  ])('refuses %s', async (sql, code) => {
    const error = await failure(sql)
    expect(error.code).toBe(code)
    // A refusal stops nothing else: the session goes on.
    expect((await query('SELECT 1 AS ok'))[0].ok).toBe(1)
  })

  it('reads the role views by their other columns, as psql does, and never a role’s settings', async () => {
    // psql's \d lists a table's policies, with the roles each applies to, from pg_roles.
    const policies = await query(
      "SELECT pol.polname, CASE WHEN pol.polroles = '{0}' THEN NULL ELSE pg_catalog.array_to_string(array(select rolname from pg_catalog.pg_roles where oid = any (pol.polroles) order by 1),',') END AS roles FROM pg_catalog.pg_policy pol WHERE pol.polrelid = 'users'::regclass ORDER BY 1",
    )
    expect(policies).toEqual([{ polname: 'readers', roles: expect.stringMatching(/^sosie_reader_/) }])
    for (const sql of [
      'SELECT * FROM pg_roles',
      'SELECT rolname, rolconfig FROM pg_roles',
      'SELECT row_to_json(r) FROM pg_roles r',
      'SELECT u::text FROM pg_catalog.pg_user u',
      'SELECT setconfig FROM pg_db_role_setting',
    ]) {
      expect((await failure(sql)).code).toBe('42501')
    }
  })

  it('explains a refusal', async () => {
    expect((await failure('DELETE FROM orders')).message).toBe('This statement changes data. Sosie is read-only.')
    expect((await failure('SELECT * FROM pg_stats')).message).toBe('pg_stats holds real values from your tables, so Sosie does not read it.')
  })

  it('refuses in the extended protocol too, and recovers', async () => {
    expect((await failure('DELETE FROM orders WHERE id = $1', [1])).code).toBe('25006')
    expect(await query('SELECT count(*) FROM orders WHERE id = $1', [-1])).toEqual([{ count: '0' }])
  })

  it('allows reads, settings and transactions', async () => {
    await client.query("SET statement_timeout = '2s'")
    await client.query('SET application_name = test')
    expect((await query('SHOW statement_timeout'))[0].statement_timeout).toBe('2s')
    await client.query('RESET ALL')
    await client.query('BEGIN READ ONLY')
    await client.query('ROLLBACK')
  })

  it('keeps the session read-only for what the guard lets through, even with a login that can write', async () => {
    const writer = await startSosie({ upstream: new URL(inject('admin')) })
    expect(writer.warnings).toEqual([
      'The login is a superuser or can replicate. Sosie refuses the admin functions it knows, but a read-only login is safer.',
      "The login can write to 6 tables. Sosie's session is read-only, but a read-only login is safer.",
    ])
    const c = await writer.client()
    const fail = (sql: string) => c.query(sql).catch((e: { code: string; message: string }) => e)
    expect(await fail("SELECT nextval('users_id_seq')")).toMatchObject({ code: '25006', message: 'cannot execute nextval() in a read-only transaction' })
    // Inside a function, so its text is hidden; the code says what stopped it.
    expect(await fail('SELECT touch_user(1)')).toMatchObject({ code: '25006' })
    for (const sql of [
      "SELECT pg_create_physical_replication_slot('sosie_test', true)",
      'SELECT pg_switch_wal()',
      'SELECT pg_reload_conf()',
      'SELECT pg_stat_reset()',
      "SELECT pg_notify('news', 'x')",
      'SELECT pg_advisory_lock(42)',
      "SELECT lo_from_bytea(0, 'x')",
    ]) {
      expect(await fail(sql)).toMatchObject({ code: '25006', message: expect.stringMatching(/it changes the server\. Sosie is read-only\.$/) })
    }
    expect(sosie.warnings).toEqual([])
    await writer.close()
  })

  it('says when row security hides rows from its login, as a table with no policy hides them all', async () => {
    const { default: Pg } = await import('pg')
    const admin = new URL(inject('admin'))
    const reader = decodeURIComponent(new URL(inject('upstream')).username)
    const name = `sosie_rls_${process.pid}`
    const server = new URL(admin.href)
    server.pathname = '/postgres'
    const root = new Pg.Client({ connectionString: server.href })
    await root.connect()
    await root.query(`CREATE DATABASE ${name}`)
    const at = (user: URL) => Object.assign(new URL(user.href), { pathname: `/${name}` })
    const owner = new Pg.Client({ connectionString: at(admin).href })
    await owner.connect()
    try {
      await owner.query(`
        CREATE TABLE documents (id int); ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
        CREATE TABLE events (id int); ALTER TABLE events ENABLE ROW LEVEL SECURITY;
        CREATE TABLE notes (id int); ALTER TABLE notes ENABLE ROW LEVEL SECURITY; CREATE POLICY mine ON notes USING (true);
        -- Policies it has, none of which lets this login read: another role's, and one for writing.
        CREATE TABLE letters (id int); ALTER TABLE letters ENABLE ROW LEVEL SECURITY;
        CREATE POLICY theirs ON letters TO pg_monitor USING (true); CREATE POLICY adding ON letters FOR INSERT WITH CHECK (true);
        CREATE TABLE countries (code text);
        GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${reader};
        CREATE TABLE drafts (id int);`)
      const limited = await startSosie({ upstream: at(new URL(inject('upstream'))) })
      expect(limited.warnings).toEqual([
        'Row security hides every row of 3 tables (documents, events, letters) from the login: no policy lets it read them. Give the login BYPASSRLS, or a policy that lets it read.',
        "Row security shows the login only the rows its policies allow in 1 table (notes): Sosie's answers leave the rest out.",
      ])
      // And its client, which would take no rows for an empty table: describe says it, and the first answer does.
      const note = (id: string) => limited.schema.entities.find((e) => e.id === id)?.note
      expect(note('documents')).toMatch(/^Row security hides every row/)
      expect(note('notes')).toMatch(/only the rows its policies allow/)
      expect(note('drafts')).toMatch(/may not read this table/)
      expect(note('countries')).toBeUndefined()
      const c = await limited.client()
      const notices: string[] = []
      c.on('notice', (n) => notices.push(n.message ?? ''))
      await c.query('SELECT count(*) FROM documents')
      await c.query('SELECT * FROM documents d JOIN notes n ON n.id = d.id WHERE d.id = $1', [1])
      await c.query('SELECT * FROM countries')
      expect(notices).toEqual([
        "Row security hides every row of documents from Sosie's login, so none is in this answer: it does not mean that there are none.",
        "Row security shows Sosie's login only the rows its policies allow in notes: this answer, counts included, leaves the rest out.",
      ])
      const [answer] = [(await queryTool.run({ sql: 'SELECT * FROM events' }, { address: limited.address } as never)) as { notices?: string[] }]
      expect(answer.notices).toEqual([expect.stringContaining('Row security hides every row of events')])
      await limited.close()
      // A login that bypasses it, as the owner and a superuser do, sees every row.
      const bypassing = await startSosie({ upstream: at(admin) })
      expect(bypassing.warnings.filter((w) => w.startsWith('Row security'))).toEqual([])
      await bypassing.close()
    } finally {
      await owner.end()
      await root.query(`DROP DATABASE ${name} WITH (FORCE)`)
      await root.end()
    }
  })

  it('keeps no cursor past its transaction, whose query would run at COMMIT', async () => {
    const c = await sosie.client()
    const held = "DECLARE c CURSOR WITH HOLD FOR SELECT city::regoper FROM users WHERE external_id = 'd3adb33f-0000-4000-8000-c0ffee000001'"
    await c.query('BEGIN')
    const refused = await c.query(held).catch((e: { code: string; message: string }) => e)
    expect(refused).toMatchObject({ code: '0A000' })
    expect((await c.query('COMMIT')).command).toBe('ROLLBACK')
    const outside = await c.query(held).catch((e: { code: string; message: string }) => e)
    expect(outside).toMatchObject({ code: '0A000' })
    seen.push(refused, outside)
  })

  it('aborts the transaction it refuses a statement in, as Postgres does', async () => {
    const c = await sosie.client()
    await c.query('BEGIN')
    expect((await c.query('SELECT count(*) FROM users')).rows[0].count).toBe('40')
    await expect(c.query('DELETE FROM users')).rejects.toMatchObject({ code: '25006' })
    await expect(c.query('SELECT 1')).rejects.toMatchObject({ code: '25P02' })
    expect((await c.query('COMMIT')).command).toBe('ROLLBACK')
    expect((await c.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }])
  })

  it('keeps the settings that decide how a statement is read', async () => {
    for (const sql of ['SET standard_conforming_strings = off', "SET client_encoding = 'SJIS'", "SET NAMES 'LATIN1'"]) {
      expect((await failure(sql)).code).toBe('42501')
    }
    expect((await failure("SELECT set_config('standard_conforming_strings', 'off', false)")).code).toBe('42501')
    await client.query("SET client_encoding = 'UTF8'")
    // Read with standard_conforming_strings off, this would hide a subquery inside what looks like strings.
    await query("SELECT 'a\\'', (SELECT email FROM users ORDER BY id LIMIT 1) AS e, '--'")
  })

  it('reads statements the same way when the login defaults to standard_conforming_strings off', async () => {
    const admin = await real()
    const role = `sosie_scs_${process.pid}`
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'scs'; GRANT USAGE ON SCHEMA public TO ${role}; GRANT SELECT ON users TO ${role};
      ALTER ROLE ${role} SET standard_conforming_strings = off`)
    try {
      const upstream = new URL(inject('admin'))
      upstream.username = role
      upstream.password = 'scs'
      const odd = await startSosie({ upstream })
      const c = await odd.client()
      expect((await c.query('SHOW standard_conforming_strings')).rows).toEqual([{ standard_conforming_strings: 'on' }])
      const rows = (await c.query("SELECT 'a\\'', (SELECT email FROM users ORDER BY id LIMIT 1) AS e, '--'")).rows
      seen.push(rows)
      await odd.close()
    } finally {
      await admin.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`)
      await admin.end()
    }
  })

  it('answers a malformed array literal with an error, and goes on', async () => {
    expect((await failure("SELECT id FROM users WHERE id = ANY('{1')")).code).toBe('22P02')
    expect((await failure('SELECT id FROM users WHERE id = ANY($1)', ['{1'])).code).toBe('22P02')
    expect((await query('SELECT 1 AS ok'))[0].ok).toBe(1)
  })

  it('does not apply a field’s rules to a column an alias or search_path renames', async () => {
    await query('SELECT active::text FROM users AS u(a, active, c, d, e, f, g, h)')
    // A database of this test's own, seeded as the shared one, and its login. Not the shared database: every login
    // reads every table in pg_class, so a Sosie another file started on it meanwhile would count a seventh table.
    // Its Sosie starts before the schema is there, as the file's did.
    const own = `sosie_s1_${process.pid}`
    const server = await real()
    await server.query(`CREATE DATABASE ${own}`)
    const admin = await real(own)
    try {
      await admin.query(readFileSync(new URL('./seed.sql', import.meta.url), 'utf8'))
      await admin.query(`CREATE ROLE ${own} LOGIN PASSWORD 'reader'; GRANT USAGE ON SCHEMA public, billing TO ${own};
        GRANT SELECT ON ALL TABLES IN SCHEMA public, billing TO ${own}`)
      const upstream = new URL(inject('upstream'))
      upstream.username = own
      upstream.pathname = `/${own}`
      const unaware = await startSosie({ upstream })
      try {
        await admin.query(`CREATE SCHEMA s1; CREATE TABLE s1.users (id int, active text);
          INSERT INTO s1.users VALUES (1, 'Quillon Vantablack'); GRANT USAGE ON SCHEMA s1 TO ${own}; GRANT SELECT ON s1.users TO ${own}`)
        const c = await unaware.client()
        await c.query('SET search_path = s1, public')
        seen.push((await c.query('SELECT active::varchar FROM users')).rows)
        const meanwhile = await postgres.connect(new URL(inject('upstream')), { maxRows: 10, statementTimeout: 5000 })
        await meanwhile.close()
        expect(meanwhile.schema.entities.map((e) => e.id)).not.toContain('s1.users')
      } finally {
        await unaware.close()
      }
    } finally {
      await admin.end()
      await server.query(`DROP DATABASE IF EXISTS ${own} WITH (FORCE)`)
      await server.query(`DROP ROLE IF EXISTS ${own}`)
      await server.end()
    }
  })

  it('answers a function call with an error and ReadyForQuery; discards a query sent before Sync after an error', async () => {
    const port = Number(new URL(sosie.address).port)
    const replies = await raw(port, [
      typed('F', Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
      typed('P', Buffer.from('\0SELEC\0\0\0')),
      typed('Q', Buffer.from('SELECT 1\0')),
      typed('S', Buffer.alloc(0)),
    ])
    expect(replies).toEqual(['E', 'Z', 'E', 'Z'])
  })

  it('closes a connection that sends a malformed message, and serves the others', async () => {
    const port = Number(new URL(sosie.address).port)
    for (const bytes of [[0, 0, 0, 4], [0, 0, 0, 8, 4, 210, 22, 46], [0, 0, 0, 9, 0, 3, 0, 0, 117]]) {
      await new Promise<void>((resolve) => {
        const socket = connect(port, '127.0.0.1', () => socket.write(Buffer.from(bytes)))
        socket.on('close', () => resolve())
        socket.on('error', () => resolve())
        setTimeout(() => socket.destroy(), 500)
      })
    }
    expect((await query('SELECT 1 AS ok'))[0].ok).toBe(1)
  })
})

describe('errors and limits', () => {
  it('scrubs errors of real values', async () => {
    // Raised while reading rows: only the code and what it means come back.
    const error = await failure('SELECT full_name::int FROM users')
    expect(error.code).toBe('22P02')
    expect(error.message).toBe('invalid text representation (22P02): Sosie hides the rest of this message, which may quote a value from your rows.')
    // Raised before any row is read: the message comes back, scrubbed.
    expect((await failure("SELECT 'x'::int")).message).toBe('invalid input syntax for type integer: "x"')
    const [first] = await query('SELECT email FROM users WHERE external_id IS NOT NULL ORDER BY id LIMIT 1')
    const substituted = await failure(`SELECT email::int FROM users WHERE email = '${first.email}'`)
    expect(substituted.message).not.toMatch(/canary/)
  })

  it('hides the text of errors and notices raised by functions, which may quote rows unquoted', async () => {
    const error = await failure('SELECT check_user(id) FROM users ORDER BY id LIMIT 1')
    expect(error.code).toBe('P0001')
    expect(error.message).toBe('A function in the database raised an error; Sosie hides its text, which may quote rows.')
    const notices: string[] = []
    const listen = (n: { message?: string }) => notices.push(n.message ?? '')
    client.on('notice', listen)
    await query('SELECT greet(id) FROM users ORDER BY id LIMIT 1')
    client.off('notice', listen)
    seen.push(notices)
    expect(notices).toEqual(['A function in the database sent a notice; Sosie hides its text, which may quote rows.'])
  })

  it('masks values Postgres prints unquoted in its errors', async () => {
    // The planted row, by its real uuid: an id like 1 may already be a fake that names another row.
    const planted = "external_id = 'd3adb33f-0000-4000-8000-c0ffee000001'"
    const date = await failure(`SELECT make_date(extract(year FROM born_on)::int, extract(month FROM born_on)::int + 12, 1) FROM users WHERE ${planted}`)
    expect(date.message).toMatch(/^datetime field overflow \(22008\): Sosie hides the rest/)
    const bit = await failure(`SELECT set_bit('\\x00'::bytea, account::bigint, 1) FROM users WHERE ${planted}`)
    expect(bit.message).toMatch(/: Sosie hides the rest of this message/)
    // Unquoted and without a digit: no pattern finds these, so no message read with rows comes back.
    for (const sql of [
      `SELECT city::regoper FROM users WHERE ${planted}`,
      `SELECT split_part(full_name, ' ', 2)::regoper FROM users WHERE ${planted}`,
      `SELECT email::regoper FROM users WHERE ${planted}`,
    ]) {
      expect((await failure(sql)).message).toMatch(/: Sosie hides the rest of this message/)
    }
  })

  it('reports syntax errors with their position', async () => {
    const error = await failure('SELEC 1')
    expect(error.code).toBe('42601')
    expect(error.message).toBe('syntax error at or near "SELEC"')
    expect(error.position).toBe('1')
    expect((await failure('SELECT nope FROM users')).message).toBe('column "nope" does not exist')
    const hinted = (await failure('SELECT u.emial FROM users u')) as { hint?: string }
    expect(hinted.hint).toBe('Perhaps you meant to reference the column "u.email".')
  })

  it('cuts results at the row cap, and says so', async () => {
    const notices: string[] = []
    client.on('notice', (n) => notices.push(n.message ?? ''))
    expect(await query('SELECT * FROM events')).toHaveLength(100)
    expect(await query('SELECT * FROM events WHERE id > $1', [0])).toHaveLength(100)
    expect(await query('SELECT * FROM events LIMIT 20')).toHaveLength(20)
    expect(notices.filter((n) => n === 'Sosie returned the first 100 rows; the rest were cut. Narrow the query, or raise max-rows in sosie.yml.')).toHaveLength(2)
  })

  it('stops a statement on cancel', async () => {
    const other = await sosie.client()
    const { processID, secretKey } = other as unknown as { processID: number; secretKey: number }
    const running = other.query('SELECT pg_sleep(3), count(*) FROM users').catch((e: { code: string }) => e)
    await new Promise((r) => setTimeout(r, 300))
    const port = Number(new URL(sosie.address).port)
    const request = Buffer.alloc(16)
    request.writeInt32BE(16, 0)
    request.writeInt32BE(80877102, 4)
    request.writeInt32BE(processID, 8)
    request.writeInt32BE(secretKey, 12)
    const socket = connect(port, '127.0.0.1', () => socket.end(request))
    expect(((await running) as { code: string }).code).toBe('57014')
  })
})

describe('a team that lets some values pass', () => {
  it('passes what sosie.yml lists, and the keys that point at it', async () => {
    const lenient = await startSosie({ rules: 'pass:\n  - countries.*\n  - orders.status\n' })
    const c = await lenient.client()
    const countries = (await c.query('SELECT code, name FROM countries ORDER BY code')).rows
    expect(countries).toEqual([
      { code: 'AT', name: 'Austria' },
      { code: 'CZ', name: 'Czechia' },
      { code: 'SK', name: 'Slovakia' },
    ])
    const statuses = (await c.query('SELECT DISTINCT status FROM orders ORDER BY status')).rows.map((r) => r.status)
    expect(statuses).toEqual(['new', 'paid', 'shipped', 'cancelled'])
    const users = (await c.query(`SELECT country FROM users WHERE country = 'CZ'`)).rows
    expect(users).toEqual([{ country: 'CZ' }])
    // A view that computes a column named like a passing one passes nothing.
    const labels = (await c.query('SELECT * FROM user_labels ORDER BY id')).rows
    expect(labels.length).toBeGreaterThan(0)
    expect(canariesIn(JSON.stringify(labels))).toEqual([])
    seen.push(labels)
    // A passing field in the first arm of a UNION lets nothing pass from the others.
    const mixed = (await c.query('SELECT name::text FROM countries UNION ALL SELECT full_name FROM users')).rows
    expect(mixed.length).toBeGreaterThan(40)
    const mixedBack = (await c.query('SELECT full_name FROM users UNION ALL SELECT name::text FROM countries')).rows
    seen.push(countries, statuses, users, mixed, mixedBack)
    await lenient.close()
  })

  it('passes a column of a UNION where every arm has a field that passes, and nothing else', async () => {
    const lenient = await startSosie({ rules: 'pass:\n  - countries.*\n  - users.country\n' })
    const c = await lenient.client()
    const same = async (sql: string) => expect((await c.query(sql)).rows, sql).toEqual((await truth.query(sql)).rows)
    await same('SELECT code FROM countries EXCEPT SELECT name FROM countries ORDER BY 1')
    await same('SELECT country FROM users UNION SELECT code FROM countries ORDER BY 1')
    await same('SELECT code, name FROM countries UNION ALL SELECT country, country FROM users ORDER BY 1, 2')
    await same("SELECT country FROM users UNION SELECT 'total' UNION SELECT code FROM countries ORDER BY 1")
    await same('SELECT x.country, count(*) FROM (SELECT country FROM users UNION ALL SELECT code FROM countries) x GROUP BY 1 ORDER BY 1')
    await same('WITH x AS (SELECT country FROM users) SELECT country FROM x UNION SELECT code FROM countries ORDER BY 1')
    // One arm that does not pass, wherever it stands.
    const passing = new Set((await truth.query('SELECT code, name FROM countries')).rows.flatMap((r) => [r.code, r.name]))
    for (const sql of [
      'SELECT country, 1 FROM users UNION ALL SELECT city, 2 FROM users',
      'SELECT city, 1 FROM users UNION ALL SELECT country, 2 FROM users',
      'SELECT country, 1 FROM users UNION ALL SELECT code, 2 FROM countries UNION ALL SELECT full_name, 3 FROM users',
      'SELECT country FROM (SELECT country FROM users UNION ALL SELECT email FROM users) x',
      'SELECT upper(email) FROM users UNION ALL SELECT country FROM users',
      'SELECT country FROM (SELECT country FROM users UNION ALL SELECT email FROM users) x UNION ALL SELECT code FROM countries',
      'WITH x AS (SELECT country FROM users UNION ALL SELECT city FROM users) SELECT x.country FROM x UNION ALL SELECT code FROM countries',
      'SELECT country FROM (SELECT city AS country FROM users) x UNION ALL SELECT code FROM countries',
      'SELECT x.country FROM (SELECT city, country FROM users) AS x(country, city) UNION ALL SELECT code FROM countries',
      'SELECT * FROM (SELECT city, country FROM users) AS x(country, city) UNION ALL SELECT code, name FROM countries',
      'SELECT country FROM (SELECT coalesce(city, country) AS country FROM users) x UNION ALL SELECT code FROM countries',
      'WITH countries AS (SELECT email AS code FROM users) SELECT code FROM countries UNION ALL SELECT country FROM users',
    ]) {
      const { rows } = await c.query({ text: sql, rowMode: 'array' })
      expect(rows.length, sql).toBeGreaterThan(40)
      const secret = new Set((await truth.query({ text: sql, rowMode: 'array' })).rows.flat().filter((v) => /\p{L}/u.test(String(v)) && !passing.has(v)))
      expect(secret.size, sql).toBeGreaterThan(2)
      expect(rows.flat().filter((v) => secret.has(v)), sql).toEqual([])
      seen.push(rows)
    }
    // A * says nothing of its columns' order, which may have changed since Sosie read it.
    const stars = (await c.query('SELECT * FROM countries UNION SELECT * FROM countries ORDER BY 1')).rows.map((r) => r.code)
    expect(stars).not.toEqual(['AT', 'CZ', 'SK'])
    // Once the client may have moved search_path, the same name may be another table's.
    await c.query('SET search_path TO billing, public')
    const moved = (await c.query('SELECT code FROM countries UNION SELECT code FROM countries ORDER BY 1')).rows.map((r) => r.code)
    expect(moved).not.toEqual(['AT', 'CZ', 'SK'])
    await same('SELECT code FROM public.countries UNION SELECT code FROM public.countries ORDER BY 1')
    await lenient.close()
  })

  it('gives a column of a UNION of one field with itself the fakes of that field', async () => {
    const [first] = await query('SELECT email FROM users ORDER BY id LIMIT 1')
    const both = (await query('SELECT email FROM users WHERE id > 0 UNION SELECT email FROM users')).map((r) => r.email)
    expect(both).toContain(first.email)
  })

  it('gives one person one fake in every field that sosie.yml says holds the same', async () => {
    const rules = 'references:\n  memberships.code: users.account\n  users.profile.address.city: users.city\n  events.id: users.id\n'
    const linked = await startSosie({ rules })
    const c = await linked.client()
    const [row] = (await c.query("SELECT u.id, u.city, u.account, u.profile, u.profile->'address'->>'city' AS at, m.code, e.id AS event FROM users u JOIN memberships m ON m.user_id = u.id JOIN events e ON e.id = u.id WHERE m.code = u.account")).rows
    expect(row.profile.address.city).toBe(row.city)
    expect(row.at).toBe(row.city)
    expect(row.code).toBe(row.account)
    expect(row.event).toBe(row.id)
    for (const where of [`profile @> '{"address": {"city": "${quoted(row.city)}"}}'`, `profile->'address'->>'city' = '${quoted(row.city)}'`]) {
      expect((await c.query(`SELECT id FROM users WHERE ${where}`)).rows, where).toEqual([{ id: row.id }])
    }
    expect((await c.query(`SELECT code FROM memberships WHERE code = '${row.account}'`)).rows).toEqual([{ code: row.account }])
    seen.push(row)
    await linked.close()
  })

  it('gives the same fakes in the next session', async () => {
    const before = await query('SELECT id, email FROM users ORDER BY id')
    const again = await startSosie({ home: sosie.home })
    const c = await again.client()
    expect((await c.query('SELECT id, email FROM users ORDER BY id')).rows).toEqual(before)
    await again.close()
  })
})

describe('canaries', () => {
  it('never came out', () => {
    expect(canariesIn(JSON.stringify(seen))).toEqual([])
  })
})
