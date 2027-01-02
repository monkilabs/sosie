import { readFileSync } from 'node:fs'
import { Connection, Request, TYPES } from 'tedious'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { canariesIn } from '../canaries.js'
import { queryTool } from '../../../packages/sqlserver/src/mcp.js'
import { ask, startSosie, type Answer, type Row } from './sosie.js'
import { batch, connect } from './database.js'
import { PARAM, PROC, writeRpc, type Param } from '../../../packages/sqlserver/src/rpc.js'
import { allHeaders, Cursor, PACKET } from '../../../packages/sqlserver/src/tds.js'
import { readTokens } from '../../../packages/sqlserver/src/tokens.js'
import { readTypeInfo, textOf, TYPE } from '../../../packages/sqlserver/src/types.js'
import { Upstream } from '../../../packages/sqlserver/src/upstream.js'

const upstream = inject('sqlserverUpstream')

let sosie: Awaited<ReturnType<typeof startSosie>>
let client: Connection
let truth: Connection
/** Everything Sosie returned in this file, searched for canaries at the end. */
const seen: unknown[] = []

const rows = async (sql: string, params?: Parameters<typeof ask>[2], c: Connection = client): Promise<Row[]> => {
  const answer = await ask(c, sql, params)
  seen.push(answer)
  if (answer.error) throw new Error(`${sql}: ${answer.error.message}`)
  return answer.sets[0] ?? []
}
const failure = async (sql: string, params?: Parameters<typeof ask>[2], c: Connection = client): Promise<NonNullable<Answer['error']>> => {
  const answer = await ask(c, sql, params)
  seen.push(answer)
  if (!answer.error) throw new Error(`expected ${sql} to fail`)
  return answer.error
}
const real = async (sql: string) => (await ask(truth, sql)).sets[0] ?? []

describe.skipIf(!upstream)('SQL Server through Sosie', () => {
  beforeAll(async () => {
    sosie = await startSosie()
    client = await sosie.client()
    truth = await connect(new URL(inject('sqlserverAdmin')))
  })

  afterAll(async () => {
    truth?.close()
    await sosie?.close()
    expect(canariesIn(JSON.stringify(seen, (_, v) => (v?.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v)))).toEqual([])
  })

  describe('reading', () => {
    it('returns every row, every value faked, in its type and format', async () => {
      const got = await rows('SELECT * FROM users ORDER BY id')
      const truths = await real('SELECT * FROM users ORDER BY id')
      expect(got).toHaveLength(truths.length)
      const [first] = got as [Row]
      expect(first.email).toMatch(/@example\.(com|net|org)$/)
      expect(first.email).not.toBe(truths[0]!.email)
      expect(first.full_name).not.toBe(truths[0]!.full_name)
      expect(first.phone).toMatch(/^\+420 \d{3} \d{3} \d{3}$/)
      expect(typeof first.active).toBe('boolean')
      expect(first.created_at).toBeInstanceOf(Date)
      expect(first.score).toEqual(expect.any(Number))
      expect(first.external_id).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/)
      expect(first.avatar).toBeInstanceOf(Buffer)
      expect(first.avatar).toHaveLength(4)
      expect(first.country).toHaveLength(2)
    })

    it('fakes a value the same way everywhere: joins hold, and keys stay unique', async () => {
      const users = await rows('SELECT id, email FROM users ORDER BY id')
      const joined = await rows('SELECT u.id, u.email, o.total FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id')
      const byId = new Map(users.map((u) => [u.id, u.email]))
      for (const r of joined) expect(r.email).toBe(byId.get(r.id))
      expect(new Set(users.map((u) => u.id)).size).toBe(users.length)
      expect(new Set(users.map((u) => u.email)).size).toBe(users.length)
    })

    it('shows only the columns asked for: browse mode’s hidden keys never come back', async () => {
      const answer = await ask(client, 'SELECT email FROM users ORDER BY id; SELECT o.total FROM orders o JOIN users u ON u.id = o.user_id')
      seen.push(answer)
      expect(answer.sets).toHaveLength(2)
      expect(Object.keys(answer.sets[0]![0]!)).toEqual(['email'])
      expect(Object.keys(answer.sets[1]![0]!)).toEqual(['total'])
    })

    it('passes a count and a literal, and fakes what is computed from a row', async () => {
      const [r] = await rows("SELECT COUNT(*) AS n, COUNT_BIG(*) AS big, 'as written' AS said, MAX(total) AS highest, UPPER(MIN(email)) AS shouted FROM users u JOIN orders o ON o.user_id = u.id")
      expect(r).toMatchObject({ n: 5, big: '5', said: 'as written' })
      expect(r!.highest).not.toBe(1500)
      expect(r!.shouted).not.toMatch(/canary/i)
    })

    it('passes the catalog: sys views and INFORMATION_SCHEMA are the schema', async () => {
      const tables = await rows("SELECT name FROM sys.tables WHERE name IN ('users', 'orders') ORDER BY name")
      expect(tables).toEqual([{ name: 'orders' }, { name: 'users' }])
      const columns = await rows("SELECT COLUMN_NAME AS c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'users' AND COLUMN_NAME = 'email'")
      expect(columns).toEqual([{ c: 'email' }])
    })

    it('fakes a view’s columns as its table’s', async () => {
      // An id in a WHERE is a fake, turned back: the view's own id finds the user's row in the table.
      const [viewed] = await rows('SELECT TOP 1 id, email FROM active_users ORDER BY id')
      const [table] = await rows(`SELECT email FROM users WHERE id = ${viewed!.id}`)
      expect(viewed!.email).toBe(table!.email)
    })

    it('fakes every type in its own type, and what it cannot fake (xml, geography, sql_variant) as null', async () => {
      const [k] = await rows('SELECT * FROM kinds')
      const [t] = await real('SELECT * FROM kinds')
      for (const [column, value] of Object.entries(k!)) {
        if (['x', 'g', 'h', 'v'].includes(column)) expect(value, column).toBeNull()
        else if (column !== 'id') expect(value, column).not.toBeNull()
      }
      expect(k!.t).toBeGreaterThanOrEqual(0)
      expect(k!.t).toBeLessThanOrEqual(255)
      expect(k!.c).toHaveLength(5)
      expect(k!.bn).toHaveLength(4)
      expect(k!.d).toBeInstanceOf(Date)
      expect(k!.dto).toBeInstanceOf(Date)
      expect(typeof k!.nvc).toBe('string')
      expect(k!.nvc).not.toBe(t!.nvc)
      expect(k!.vc.length).toBeGreaterThan(1000)
    })

    it('fakes FOR JSON as JSON, its values as the columns’ fakes', async () => {
      const answer = await ask(client, 'SELECT TOP 3 id, email FROM users ORDER BY id FOR JSON PATH')
      seen.push(answer)
      const text = answer.sets[0]!.map((r) => Object.values(r)[0]).join('')
      const parsed = JSON.parse(text) as { id: number; email: string }[]
      expect(parsed).toHaveLength(3)
      const emails = await rows('SELECT TOP 3 email FROM users ORDER BY id')
      expect(parsed.map((p) => p.email)).toEqual(emails.map((e) => e.email))
    })

    it('cuts a result at max-rows, and says so', async () => {
      const small = await startSosie({ maxRows: 5 })
      try {
        const c = await small.client()
        const answer = await ask(c, 'SELECT id FROM users')
        seen.push(answer)
        expect(answer.sets[0]).toHaveLength(5)
        expect(answer.infos.join('\n')).toContain('Sosie returned the first 5 rows')
      } finally {
        await small.close()
      }
    })
  })

  describe('finding rows by a fake', () => {
    it('turns a fake back in a literal, N or not, and in an IN list', async () => {
      const [{ email, phone }] = (await rows('SELECT email, phone FROM users WHERE id = 1')) as [Row]
      expect(await rows(`SELECT id FROM users WHERE email = N'${email}'`)).toEqual([{ id: (await rows('SELECT id FROM users WHERE id = 1'))[0]!.id }])
      expect(await rows(`SELECT COUNT(*) AS n FROM users WHERE phone = '${phone}'`)).toEqual([{ n: 1 }])
      expect(await rows(`SELECT COUNT(*) AS n FROM users WHERE email IN (N'${email}', N'nobody@example.com')`)).toEqual([{ n: 1 }])
    })

    it('turns a fake back in a parameter, as sp_executesql sends it, wider where the real value is longer', async () => {
      const [{ email, id }] = (await rows('SELECT email, id FROM users WHERE id = 1')) as [Row]
      expect(await rows('SELECT full_name FROM users WHERE email = @e', [['e', TYPES.NVarChar, email]])).toHaveLength(1)
      expect(await rows('SELECT email FROM users WHERE id = @id', [['id', TYPES.Int, id]])).toEqual([{ email }])
      // SqlClient sizes a parameter to its value: nvarchar(n) for an n-letter fake whose real value may be longer. The first
      // user by the real ids' order is the one in Vantaville; a literal id in a WHERE is a fake, turned back.
      const [{ city }] = (await rows('SELECT city FROM users ORDER BY id')) as [Row]
      const sized = await rows('SELECT COUNT(*) AS n FROM users WHERE city = @c', [['c', TYPES.NVarChar, city, { length: city.length }]])
      expect(sized).toEqual([{ n: 1 }])
    })

    it('turns a fake back in a prepared statement, each time it runs', async () => {
      const [{ email }] = (await rows('SELECT email FROM users WHERE id = 2')) as [Row]
      const { Request } = await import('tedious')
      const request = new Request('SELECT COUNT(*) AS n FROM users WHERE email = @e', () => {})
      request.addParameter('e', TYPES.NVarChar)
      await new Promise<void>((resolve, reject) => {
        request.once('prepared', () => resolve())
        request.once('error', reject)
        client.prepare(request)
      })
      for (let i = 0; i < 2; i++) {
        const counted: number[] = []
        request.on('row', (columns) => counted.push(columns[0].value))
        await new Promise<void>((resolve, reject) => {
          ;(request as unknown as { callback: (e?: Error) => void }).callback = (e) => (e ? reject(e) : resolve())
          client.execute(request, { e: email })
        })
        request.removeAllListeners('row')
        expect(counted).toEqual([1])
      }
    })

    it('turns a datetime fake back, its fraction of a second on SQL Server’s 1/300 of one', async () => {
      // datetime keeps 1/300 of a second: a fake's fraction that is not one would come back rounded, and find nothing.
      const [{ dt }] = (await rows('SELECT dt FROM kinds')) as [Row]
      const [truth] = await real('SELECT dt FROM kinds')
      expect((dt as Date).getTime()).not.toBe((truth!.dt as Date).getTime())
      expect(await rows('SELECT COUNT(*) AS n FROM kinds WHERE dt = @dt', [['dt', TYPES.DateTime, dt]])).toEqual([{ n: 1 }])
    })

    it('answers a prepared statement run again as SqlClient runs it, asking for no metadata, as the first time', async () => {
      // SqlClient sends every RPC with fNoMetaData; the server's answer then has no COLINFO to drop hidden keys by.
      const tds = await Upstream.open({ host: '127.0.0.1', port: sosie.port, database: sosie.database, user: 'kim', password: 'x', encrypt: 'on', verify: false, readOnlyIntent: false })
      try {
        const nvarchar = readTypeInfo(new Cursor(Buffer.from([TYPE.NVARCHAR, 0xff, 0xff, 0x09, 0x04, 0xd0, 0x00, 0x34])))
        const int = readTypeInfo(new Cursor(Buffer.from([TYPE.INTN, 4])))
        const text = (value: string): Param => ({ name: '', status: 0, type: nvarchar, value: { bytes: Buffer.from(value, 'utf16le') } })
        const call = (proc: number, options: number, params: Param[]) => writeRpc({ headers: allHeaders(), calls: [{ proc, options, params }], separators: [] })
        const read = (payload: Buffer) => {
          const tokens = [...readTokens(payload)]
          const columns = tokens.flatMap((t) => (t.kind === 'colmetadata' && t.columns ? [t.columns] : []))[0]
          const rows = tokens.flatMap((t) => (t.kind === 'row' ? [t.values.map((v, i) => (v.bytes === null ? null : textOf(columns![i]!.type, v.bytes)))] : []))
          const handle = tokens.flatMap((t) => (t.kind === 'returnvalue' && t.value.bytes ? [t.value.bytes.readInt32LE()] : []))[0]
          return { names: columns?.map((c) => c.name), rows, handle }
        }
        const sql = "SELECT TOP 2 u.full_name, u.country, 'x' AS a FROM users u JOIN countries c ON c.code = u.country ORDER BY u.id"
        const first = read((await tds.request(PACKET.RPC, call(PROC.PREPEXEC, 0, [{ name: '', status: PARAM.BY_REF, type: int, value: { bytes: null } }, text(''), text(sql)]))).payload)
        const again = read((await tds.request(PACKET.RPC, call(PROC.EXECUTE, 0x02, [{ name: '', status: 0, type: int, value: { bytes: Buffer.from(new Int32Array([first.handle!]).buffer) } }]))).payload)
        seen.push(first.rows, again.rows)
        expect(first.names).toEqual(['full_name', 'country', 'a'])
        expect(again.names).toEqual(first.names)
        expect(again.rows).toEqual(first.rows)
      } finally {
        tds.close()
      }
    })
  })

  describe('refusing', () => {
    it.each([
      ["UPDATE users SET email = N'x'", 3906],
      ['DELETE FROM orders', 3906],
      ['INSERT INTO countries VALUES (N\'XX\', N\'x\')', 3906],
      ['SELECT email INTO #copy FROM users', 229],
      ['DROP TABLE orders', 3906],
      ['EXEC sp_who', 50000],
      ['SELECT @@SERVERNAME', 229],
      ["SELECT SERVERPROPERTY('MachineName')", 229],
      ['SELECT * FROM sys.dm_exec_sessions', 229],
      ['SELECT * FROM sys.sql_logins', 229],
      ["SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x;Trusted_Connection=yes', 'SELECT 1') AS t", 229],
      ['SELECT * FROM msdb.dbo.sysjobs', 229],
      ['SELECT id FROM users FOR XML PATH', 50000],
      ['SET NO_BROWSETABLE OFF', 229],
      ['SET ROWCOUNT 0', 229],
      ['SELECT email FROM users WITH (UPDLOCK)', 229],
      ["PRINT 'hello'", 50000],
    ])('%s', async (sql, number) => {
      const error = await failure(sql)
      expect(error.number).toBe(number)
    })

    it('changes nothing upstream', async () => {
      await failure("UPDATE users SET email = N'changed' WHERE id = 1")
      expect((await real('SELECT email FROM users WHERE id = 1'))[0]!.email).toBe('quill.vantablack@canary-mail.test')
    })

    it('shows an error about the schema, and hides one that may quote a value', async () => {
      expect((await failure('SELECT emial FROM users')).message).toBe("Invalid column name 'emial'.")
      const hidden = await failure('SELECT CAST(email AS int) FROM users')
      expect(hidden.number).toBe(245)
      expect(hidden.message).toBe('Message 245: Sosie hides the rest of this message, which may quote a value from your rows.')
    })
  })

  describe('a session', () => {
    it('runs SET statements without semicolons, as tedious and ORMs send them', async () => {
      expect(await rows('SET NOCOUNT ON SET ANSI_WARNINGS ON SELECT 1 AS one')).toEqual([{ one: 1 }])
    })

    it('keeps browse mode after a reset, as a pool resets a session', async () => {
      await new Promise<void>((resolve, reject) => client.reset((e) => (e ? reject(e) : resolve())))
      const [first] = await rows('SELECT email FROM users ORDER BY id')
      expect(Object.keys(first!)).toEqual(['email'])
    })

    it('runs transactions, as drivers begin and end them', async () => {
      await new Promise<void>((resolve, reject) => client.beginTransaction((e) => (e ? reject(e) : resolve())))
      expect(await rows('SELECT COUNT(*) AS n FROM orders')).toEqual([{ n: 5 }])
      await new Promise<void>((resolve, reject) => client.rollbackTransaction((e) => (e ? reject(e) : resolve())))
    })

    it('stops a statement at its time limit', async () => {
      const slow = await startSosie({ statementTimeout: 500 })
      try {
        const c = await slow.client()
        const error = await failure('SELECT COUNT_BIG(*) AS n FROM sys.all_columns a CROSS JOIN sys.all_columns b CROSS JOIN sys.all_columns c', undefined, c)
        expect(error.message).toContain('Sosie stopped the statement at its time limit')
        expect(await rows('SELECT 1 AS one', undefined, c)).toEqual([{ one: 1 }])
      } finally {
        await slow.close()
      }
    })

    it('stops a statement the client cancels, at its own time limit, and goes on', async () => {
      const c = await sosie.client({ requestTimeout: 500, cancelTimeout: 5000 })
      const error = await failure('SELECT COUNT_BIG(*) AS n FROM sys.all_columns a CROSS JOIN sys.all_columns b CROSS JOIN sys.all_columns c', undefined, c)
      expect(error.message).toMatch(/^Timeout: Request failed to complete in 500ms/)
      expect(await rows('SELECT 1 AS one', undefined, c)).toEqual([{ one: 1 }])
    })
  })

  describe('row-level security', () => {
    const name = `sosie_rls_${process.pid}`
    const filtered = (tables: string) =>
      `Row-level security shows Sosie's login only the rows its policies allow in ${tables}, which may be none: this answer, counts included, leaves the rest out.`
    const unseen = "Sosie's login cannot see whether row-level security hides rows from it: an answer without rows, or a count of 0, does not mean that there are none."
    const at = (login: string) => Object.assign(new URL(login), { pathname: `/${name}` }).href
    let owner: Connection

    beforeAll(async () => {
      await batch(truth, `CREATE DATABASE ${name}`)
      owner = await connect(new URL(at(inject('sqlserverAdmin'))))
      const reader = decodeURIComponent(new URL(upstream).username)
      for (const sql of [
        'CREATE SCHEMA rls',
        'CREATE SCHEMA hr',
        'CREATE TABLE documents (id INT PRIMARY KEY, tenant INT); INSERT INTO documents VALUES (1, 1), (2, 2), (3, 2)',
        'CREATE TABLE hr.pay (id INT PRIMARY KEY, tenant INT); INSERT INTO hr.pay VALUES (1, 2)',
        'CREATE TABLE countries (id INT PRIMARY KEY, tenant INT); INSERT INTO countries VALUES (1, 2)',
        'CREATE TABLE archive (id INT PRIMARY KEY, tenant INT); INSERT INTO archive VALUES (1, 2)',
        'CREATE TABLE inbox (id INT PRIMARY KEY, tenant INT); INSERT INTO inbox VALUES (1, 2)',
        'CREATE TABLE drafts (id INT)',
        'CREATE TABLE salaries (id INT, amount INT)',
        'CREATE FUNCTION rls.mine(@tenant INT) RETURNS TABLE WITH SCHEMABINDING AS RETURN SELECT 1 AS ok WHERE @tenant = 1',
        'CREATE SECURITY POLICY rls.tenants ADD FILTER PREDICATE rls.mine(tenant) ON dbo.documents, ADD FILTER PREDICATE rls.mine(tenant) ON hr.pay WITH (STATE = ON)',
        // Neither hides a row: one is off, the other stops writes.
        'CREATE SECURITY POLICY rls.later ADD FILTER PREDICATE rls.mine(tenant) ON dbo.archive WITH (STATE = OFF)',
        'CREATE SECURITY POLICY rls.writes ADD BLOCK PREDICATE rls.mine(tenant) ON dbo.inbox WITH (STATE = ON)',
        'CREATE VIEW papers AS SELECT id FROM documents',
        'CREATE VIEW sheets AS SELECT id FROM papers',
        'CREATE SYNONYM files FOR dbo.documents',
        'CREATE FUNCTION all_documents() RETURNS TABLE AS RETURN SELECT id FROM dbo.documents',
        `CREATE USER ${reader} FOR LOGIN ${reader}; ALTER ROLE db_datareader ADD MEMBER ${reader}; DENY SELECT ON drafts TO ${reader}; DENY SELECT ON salaries(amount) TO ${reader}`,
      ]) await batch(owner, sql)
    })

    afterAll(async () => {
      owner?.close()
      await batch(truth, `ALTER DATABASE ${name} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${name}`)
    })

    it('says nothing where there can be none: this login sees every function, and none could be a filter', () => {
      expect(sosie.warnings).toEqual([])
    })

    it('says that its login cannot see the policies, at start and with an answer that holds nothing', async () => {
      const blind = await startSosie({ upstream: at(upstream) })
      try {
        expect(blind.warnings).toEqual([expect.stringMatching(/^The login cannot see whether row-level security hides rows from it: .*VIEW DEFINITION/)])
        const c = await blind.client()
        for (const sql of ['SELECT * FROM documents', 'SELECT COUNT(*) AS n FROM countries', "SELECT name FROM sys.tables WHERE name = 'none'"]) {
          expect((await ask(c, sql)).infos, sql).toEqual([])
        }
        const counted = await ask(c, 'SELECT COUNT(*) AS n, MAX(id) AS last FROM hr.pay')
        expect(counted).toMatchObject({ sets: [[{ n: 0, last: null }]], infos: [unseen] })
        // Once for each client.
        expect((await ask(c, 'SELECT * FROM hr.pay')).infos).toEqual([])
        expect((await ask(await blind.client(), 'SELECT * FROM hr.pay')).infos).toEqual([unseen])
      } finally {
        await blind.close()
      }
    })

    it('names the tables it filters, where the login may see the policies: at start, in describe and with the first answer', async () => {
      await batch(owner, `GRANT VIEW DEFINITION ON SCHEMA::rls TO ${decodeURIComponent(new URL(upstream).username)}`)
      const told = await startSosie({ upstream: at(upstream) })
      try {
        expect(told.warnings).toHaveLength(1)
        expect(told.warnings[0]).toMatch(/^Row-level security shows the login only the rows its policies allow in 2 tables \((documents, hr\.pay|hr\.pay, documents)\), which may be none/)
        const note = (id: string) => told.schema.entities.find((e) => e.id === id)?.note
        expect(note('documents')).toMatch(/^Row-level security shows Sosie's login only the rows its policy allows/)
        expect(note('hr.pay')).toBe(note('documents'))
        expect(note('papers')).toMatch(/^This view reads documents, of which row-level security/)
        expect(note('sheets')).toBe(note('papers'))
        for (const id of ['countries', 'archive', 'inbox', 'salaries']) expect(note(id), id).toBeUndefined()

        const c = await told.client()
        const infos = async (sql: string, params?: Parameters<typeof ask>[2], client = c) => {
          const answer = await ask(client, sql, params)
          expect(answer.error, sql).toBeUndefined()
          return answer.infos
        }
        expect(await infos('SELECT * FROM countries')).toEqual([])
        expect(await ask(c, 'SELECT COUNT(*) AS n FROM documents')).toMatchObject({ sets: [[{ n: 1 }]], infos: [filtered('documents')] })
        expect(await infos('SELECT d.id FROM documents d JOIN hr.pay p ON p.id = d.id WHERE d.id = @id', [['id', TYPES.Int, 1]])).toEqual([filtered('hr.pay')])
        expect(await infos('SELECT * FROM documents; SELECT * FROM hr.pay')).toEqual([])
        // Through what else reads the table: a view's view, a synonym, a function.
        for (const sql of ['SELECT COUNT(*) AS n FROM sheets', 'SELECT id FROM files', 'SELECT id FROM all_documents()']) {
          expect(await infos(sql, [], await told.client()), sql).toEqual([filtered('documents')])
        }
        const answer = await queryTool.run({ sql: 'SELECT id FROM hr.pay' }, { address: told.address } as never)
        expect(answer).toEqual({ rows: [], rowCount: 0, notes: [filtered('hr.pay')] })
      } finally {
        await told.close()
      }
    })

    it('says it when a prepared statement runs, not when it is prepared', async () => {
      const told = await startSosie({ upstream: at(upstream) })
      try {
        const c = await told.client()
        const infos: string[] = []
        c.on('infoMessage', (info) => infos.push(info.message))
        const request = new Request('SELECT id FROM documents WHERE id > @id', () => {})
        request.addParameter('id', TYPES.Int)
        const ended = () => new Promise<void>((resolve, reject) => {
          request.once('requestCompleted', () => resolve())
          request.once('error', reject)
        })
        const prepared = new Promise((resolve) => request.once('prepared', resolve))
        c.prepare(request)
        await prepared
        expect(infos).toEqual([])
        for (let run = 0; run < 2; run++) {
          const done = ended()
          c.execute(request, { id: 0 })
          await done
          expect(infos).toEqual([filtered('documents')])
        }
      } finally {
        await told.close()
      }
    })

    it('filters what sa reads too, and describes a table the login may not read', async () => {
      const all = await startSosie({ upstream: at(inject('sqlserverAdmin')) })
      expect(all.warnings).toEqual([expect.stringContaining('sysadmin'), expect.stringContaining('2 tables')])
      await all.close()
      // A table the login is denied shows to one that may see the whole schema.
      await batch(owner, `GRANT VIEW DEFINITION TO ${decodeURIComponent(new URL(upstream).username)}`)
      const reading = await startSosie({ upstream: at(upstream) })
      expect(reading.schema.entities.find((e) => e.id === 'drafts')?.note).toBe("Sosie's login may not read this table: a query on it is an error.")
      expect(reading.schema.entities.find((e) => e.id === 'salaries')?.note).toBeUndefined()
      await reading.close()
    })
  })

  describe('TLS', () => {
    it('serves TDS 8 (Encrypt=strict) to a client that trusts Sosie’s CA', async () => {
      const strict = await sosie.client({ encrypt: 'strict', trustServerCertificate: false, cryptoCredentialsDetails: { ca: readFileSync(sosie.ca, 'utf8') } } as never)
      expect(await rows('SELECT COUNT(*) AS n FROM countries', undefined, strict)).toEqual([{ n: 3 }])
    })

    it('serves a client that asks for no TLS, in clear', async () => {
      const clear = await sosie.client({ encrypt: false })
      expect(await rows('SELECT COUNT(*) AS n FROM countries', undefined, clear)).toEqual([{ n: 3 }])
    })

    it('is refused by a client that checks the certificate and trusts no CA of Sosie’s', async () => {
      await expect(sosie.client({ trustServerCertificate: false })).rejects.toThrow(/certificate/)
    })
  })
})
