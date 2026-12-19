import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { createFaker, loadRules, Store, storeDir, type Running } from '@sosie/core'
import { graphql, readSchema } from '@sosie/graphql'
import { buildSchema, getIntrospectionQuery, introspectionFromSchema } from 'graphql'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Checker } from '../../packages/graphql/src/check.js'
import { startEndpoint } from '../../packages/graphql/src/endpoint.js'
import { GraphqlUpstream } from '../../packages/graphql/src/upstream.js'
import { startRecorder, TOKEN } from './api.js'
import { canariesIn } from './canaries.js'
import { SDL, startGraphql, type FakeGraphql } from './graphql-api.js'
import { startSosie } from './sosie.js'

/* eslint-disable @typescript-eslint/no-explicit-any -- GraphQL responses. */
type Json = any

/** Everything Sosie returned in this file, searched for canaries at the end. */
const seen: unknown[] = []

async function startGraphqlSosie(
  api: { url: string },
  {
    home = mkdtempSync(join(tmpdir(), 'sosie-gql-')),
    headers = { Authorization: `Bearer ${TOKEN}` } as Record<string, string>,
    schema = undefined as string | undefined,
    rules = '',
    maxRows = 1000,
    unauthorized = undefined as (() => void) | undefined,
  } = {},
) {
  const connection = await graphql.connect(new URL(api.url), {
    maxRows,
    statementTimeout: 5000,
    headers,
    ...(schema && { schema }),
    ...(unauthorized && { unauthorized }),
  })
  const store = Store.open(storeDir(home))
  const faker = createFaker({ schema: connection.schema, rules: loadRules(rules, connection.schema), store })
  const endpoint = await connection.serve({ host: '127.0.0.1', port: 0 }, faker)
  const ask = async (query: string | { query: string; operationName: string }, variables?: Record<string, unknown>): Promise<{ status: number; body: Json }> => {
    const response = await fetch(endpoint.address, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(typeof query === 'string' ? { query } : query), ...(variables && { variables }) }),
    })
    const body = await response.json()
    seen.push(body)
    return { status: response.status, body }
  }
  return {
    address: endpoint.address,
    connection,
    ask,
    async close() {
      await endpoint.close()
      store.close()
    },
  }
}

/** What `work` gives, and the longest Sosie's event loop, in this process, stood still meanwhile: every other client waits that long. */
/**
 * The longest the event loop was held while `work` ran, and how long it ran. Paced, no one hold is more than a small
 * part of the whole; one held for all of it answered no one else meanwhile. A loaded machine stretches both alike, so
 * they are compared with each other, never with a number of milliseconds.
 */
async function stillest<T>(work: Promise<T>): Promise<{ result: T; ms: number; total: number }> {
  const loop = monitorEventLoopDelay({ resolution: 10 })
  const started = performance.now()
  loop.enable()
  try {
    const result = await work
    return { result, ms: loop.max / 1e6, total: performance.now() - started }
  } finally {
    loop.disable()
  }
}

let api: FakeGraphql
let sosie: Awaited<ReturnType<typeof startGraphqlSosie>>

beforeAll(async () => {
  api = await startGraphql()
  sosie = await startGraphqlSosie(api)
})

afterAll(async () => {
  await sosie.close()
  await api.close()
  expect(canariesIn(JSON.stringify(seen))).toEqual([])
})

describe('a GraphQL API', () => {
  it('is the source for a path with graphql in it; any other path is kind: graphql in sosie.yml', () => {
    for (const path of ['/graphql', '/api/graphql/', '/v1/graphql', '/graphql/v1', '/admin/api/2025-07/graphql.json'])
      expect(graphql.matches(new URL(`https://api.internal${path}`)), path).toBe(true)
    for (const path of ['/v1/users', '/graphqlish', '/query']) expect(graphql.matches(new URL(`https://api.internal${path}`)), path).toBe(false)
  })

  it('is read by introspection, and its types become entities', () => {
    expect(sosie.connection.summary).toBe('10 types, 19 queries')
    const user = sosie.connection.schema.entities.find((e) => e.id === 'User')!
    expect(user.fields.find((f) => f.name === 'email')).toMatchObject({ format: 'email' })
    expect(sosie.connection.schema.entities.find((e) => e.id === 'Order')!.fields.find((f) => f.name === 'userId')!.references).toBe('User.id')
  })

  it('fakes every value of the data', async () => {
    const { body } = await sosie.ask('{ users { id email name role address { city } apiKey } }')
    expect(body.data.users).toHaveLength(3)
    expect(body.data.users[0].email).toMatch(/@example\.(com|net|org)$/)
    for (const u of body.data.users) expect(['admin', 'editor', 'viewer']).toContain(u.role)
    expect(body.data.users[0].id).not.toBe('1')
  })

  it('finds a record by a fake in an argument or a variable', async () => {
    const [first, second] = (await sosie.ask('{ users { id email } }')).body.data.users
    expect((await sosie.ask(`{ user(id: "${first.id}") { id email } }`)).body.data.user).toEqual(first)
    expect((await sosie.ask('query ($id: ID!) { user(id: $id) { id email } }', { id: first.id })).body.data.user).toEqual(first)
    expect((await sosie.ask(`{ users(email: "${second.email}") { id } }`)).body.data.users).toEqual([{ id: second.id }])
  })

  it('keeps ids consistent through relations, ids by name, aliases and fragments', async () => {
    const { body } = await sosie.ask(`{
      people: users { ...person orders { userId user { id } } }
    }
    fragment person on User { __typename id }`)
    const quill = body.data.people[0]
    expect(quill.__typename).toBe('User')
    expect(quill.orders).toHaveLength(2)
    for (const o of quill.orders) {
      expect(o.userId).toBe(quill.id)
      expect(o.user.id).toBe(quill.id)
    }
    const byArgument = (await sosie.ask(`{ orders(userId: "${quill.id}") { userId } }`)).body.data.orders
    expect(byArgument).toEqual([{ userId: quill.id }, { userId: quill.id }])
  })

  it('answers introspection from the schema, without the API', async () => {
    const before = api.received.length
    expect((await sosie.ask('{ __schema { queryType { name } } }')).body.data).toEqual({ __schema: { queryType: { name: 'Query' } } })
    expect((await sosie.ask('query ($n: String!) { __type(name: $n) { name } }', { n: 'User' })).body.data).toEqual({ __type: { name: 'User' } })
    expect(api.received.length).toBe(before)
  })

  it('never turns a fake back into its real value for introspection, nor for a variable of the wrong type', async () => {
    const [quill] = (await sosie.ask('{ users { email apiKey } }')).body.data.users
    const before = api.received.length
    for (const n of [[quill.email], { a: quill.apiKey }]) {
      const { status, body } = await sosie.ask('query ($n: String!) { __type(name: $n) { name } }', { n })
      expect(status).toBe(400)
      expect(body.errors[0].message).toMatch(/^Variable "\$n" has invalid value/)
    }
    const typed = await sosie.ask('query ($e: String) { users(email: $e) { id } }', { e: [quill.email] })
    expect(typed.status).toBe(400)
    const mixed = await sosie.ask(`{ __type(name: "User") { name } users(email: "${quill.email}") { id } }`)
    expect(mixed.body.errors[0].message).toBe('Ask for __schema and __type at the root of a query of their own: Sosie answers them from the schema, without the API.')
    expect(api.received.length).toBe(before)
  })

  it('fakes a JSON key that echoes a value it turned back, and reads any scalar that holds an object', async () => {
    const [quill] = (await sosie.ask('{ users { handle settings } }')).body.data.users
    expect(Object.keys(quill.settings)).toEqual(['theme', 'home'])
    const { body } = await sosie.ask('query ($h: [String!]!) { usersByHandles(handles: $h) }', { h: [quill.handle] })
    expect(api.received.at(-1)!.variables).toEqual({ h: ['quillon'] })
    expect(Object.keys(body.data.usersByHandles)).toHaveLength(1)
    expect(Object.keys(body.data.usersByHandles)[0]).not.toBe('quillon')
  })

  it('sends the API only the operation to run, and the fragments it uses', async () => {
    const { body } = await sosie.ask(
      { query: 'query Q { users { ...F } } mutation M { deleteUser(id: "1") } fragment F on User { id }', operationName: 'Q' },
    )
    expect(body.data.users).toHaveLength(3)
    expect(api.received.at(-1)!.query).toMatch(/fragment F on User/)
    expect(api.received.at(-1)!.query).not.toMatch(/mutation|deleteUser/)
  })

  it('says an operationName names no operation, apart from a document of several that names none', async () => {
    const before = api.received.length
    const unknown = await sosie.ask({ query: 'query Q { users { id } }', operationName: 'Nope' })
    expect(unknown).toMatchObject({ status: 400, body: { errors: [{ message: 'Unknown operation named "Nope".' }] } })
    const several = await sosie.ask('query A { users { id } } query B { users { id } }')
    expect(several).toMatchObject({ status: 400, body: { errors: [{ message: 'Name the operation to run: the document has several.' }] } })
    expect(api.received.length).toBe(before)
  })

  it('turns back a fake in a variable’s default, and in an operator’s object', async () => {
    const [quill] = (await sosie.ask('{ users { id email } }')).body.data.users
    const byDefault = await sosie.ask(`query ($id: ID! = "${quill.id}") { user(id: $id) { id email } }`)
    expect(byDefault.body.data.user).toEqual(quill)
    expect(api.received.at(-1)!.variables).toEqual({ id: '1' })
    const filtered = await sosie.ask(`{ filtered(where: { id: { _eq: "${quill.id}" } }) { id } }`)
    expect(filtered.body.data.filtered).toEqual([{ id: quill.id }])
  })

  it('refuses a query too large to read without keeping others waiting', async () => {
    const { status, body } = await sosie.ask(`{ ${Array.from({ length: 3000 }, (_, i) => `a${i}: users { id }`).join(' ')} }`)
    expect(status).toBe(400)
    expect(body.errors[0].message).toMatch(/more than 10000 tokens/)
  })

  it('refuses a query too costly to check or to answer, and answers other clients meanwhile', async () => {
    // The same field a thousand times: graphql-js compares each pair. Introspection that multiplies its answer by aliases.
    const costly = `{ ${Array(1100).fill('user(id: 1) { id }').join(' ')} }`
    const w = Array.from({ length: 20 }, (_, i) => i)
    const fan =
      `{ __schema { ${w.map((i) => `t${i}: types { ...A }`).join(' ')} } } fragment A on __Type { ${w.map((i) => `a${i}: fields { ...B }`).join(' ')} } ` +
      `fragment B on __Field { ${w.map((i) => `b${i}: type { ...C }`).join(' ')} } fragment C on __Type { ${w.map((i) => `c${i}: name`).join(' ')} }`
    for (const query of [costly, fan]) {
      const meanwhile: number[] = []
      const heavy = sosie.ask(query)
      const others = (async () => {
        for (let i = 0; i < 5; i++) meanwhile.push((await sosie.ask('{ motd }')).status)
      })()
      const { result, ms, total } = await stillest(heavy)
      await others
      expect(result).toMatchObject({ status: 400, body: { errors: [{ extensions: { code: 'SOSIE_TOO_COSTLY' } }] } })
      expect(meanwhile).toEqual([200, 200, 200, 200, 200])
      expect(ms).toBeLessThan(total / 3)
    }
    // A thread that was stopped is replaced: introspection is answered again.
    expect((await sosie.ask('{ __schema { queryType { name } } }')).body).toEqual({ data: { __schema: { queryType: { name: 'Query' } } } })
  })

  it('answers a batch’s introspection no larger, together, than one answer may be', async () => {
    const t = Array.from({ length: 6 }, (_, i) => `t${i}: types { ...A }`).join(' ')
    const f = Array.from({ length: 4 }, (_, i) => `f${i}: fields { name type { name } }`).join(' ')
    const fan = { query: `{ __schema { ${t} } } fragment A on __Type { name ${f} }` }
    // Against 20 MB, three answers of 9 MB each: on a busy machine, one could take longer to build than a thread may.
    // The same sum, made small: answers of about 100 KB, and a cap two of them fit in and three do not.
    const schema = buildSchema(SDL)
    const neutral = readSchema(schema)
    const store = Store.open(storeDir(mkdtempSync(join(tmpdir(), 'sosie-gql-cap-'))))
    const serve = (maxAnswer?: number) =>
      startEndpoint(
        { host: '127.0.0.1', port: 0 },
        {
          upstream: new GraphqlUpstream(new URL(api.url), { Authorization: `Bearer ${TOKEN}` }, 5000),
          schema,
          fields: new Map(neutral.entities.flatMap((e) => e.fields.map((field) => [field.id, field] as const))),
          faker: createFaker({ schema: neutral, rules: loadRules('', neutral), store }),
          maxItems: 1000,
          secrets: [TOKEN],
          log: () => {},
          ...(maxAnswer && { maxAnswer }),
        },
      )
    const post = (address: string, body: unknown) => fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const measure = await serve()
    const one = await (await post(measure.address, fan)).text()
    await measure.close()
    const capped = await serve(Math.floor(one.length * 2.5))
    try {
      const response = await post(capped.address, [fan, fan, fan])
      expect(response.status).toBe(200)
      const body = (await response.json()) as Json[]
      expect(body[0]).toEqual(JSON.parse(one))
      expect(body[1]).toEqual(JSON.parse(one))
      expect(body[2]).toMatchObject({ errors: [{ extensions: { code: 'SOSIE_TOO_COSTLY' } }] })
      expect(body[2].errors[0].message).toMatch(/^A batch's introspection answers, together, are larger than Sosie sends at once \(/)
    } finally {
      await capped.close()
      store.close()
    }
  })

  it('answers a query it is checking when it stops, instead of leaving it waiting', async () => {
    const s = await startGraphqlSosie(api)
    const asked = s.ask(`{ ${Array(1100).fill('user(id: 1) { id }').join(' ')} }`)
    await new Promise((resolve) => setTimeout(resolve, 200))
    await s.close()
    // Not the client's query that asked too much: Sosie's own state, said as such.
    expect(await asked).toMatchObject({ status: 503, body: { errors: [{ message: 'Sosie is stopping.', extensions: { code: 'SOSIE_STOPPING' } }] } })
  })

  it('answers a query its checking threads refused by why: one that asks too much, Sosie stopping, or graphql-js failing', async () => {
    const before = api.received.length
    const refusals = [
      [{ refused: 'Too much.', reason: 'costly' }, 400, 'Too much.', 'SOSIE_TOO_COSTLY'],
      [{ refused: 'Sosie is stopping.', reason: 'stopping' }, 503, 'Sosie is stopping.', 'SOSIE_STOPPING'],
      [{ refused: 'Maximum call stack size exceeded', reason: 'failed' }, 500, 'Sosie could not check the query: Maximum call stack size exceeded', 'INTERNAL_SERVER_ERROR'],
    ] as const
    for (const [method, query] of [['validate', '{ motd }'], ['introspect', '{ __typename }']] as const) {
      for (const [answer, status, message, code] of refusals) {
        const refuse = vi.spyOn(Checker.prototype, method).mockResolvedValueOnce({ id: 1, ...answer })
        try {
          expect(await sosie.ask(query), `${method} ${answer.reason}`).toEqual({ status, body: { errors: [{ message, extensions: { code } }] } })
        } finally {
          refuse.mockRestore()
        }
      }
    }
    expect(api.received.length).toBe(before)
  })

  it('refuses a job graphql-js throws on as failed, with graphql-js’s message', async () => {
    const checker = new Checker(buildSchema(SDL), 10_000)
    try {
      expect(await checker.validate('{ motd')).toEqual({ id: 1, refused: 'Syntax Error: Expected Name, found <EOF>.', reason: 'failed' })
      expect(await checker.introspect('{ __typename', undefined, {})).toEqual({ id: 2, refused: 'Syntax Error: Expected Name, found <EOF>.', reason: 'failed' })
    } finally {
      await checker.close()
    }
  })

  it('fakes a large JSON value a slice at a time, and answers other clients meanwhile', async () => {
    // 5000 values take hundreds of 20 ms slices, plenty to show the pacing. 20000 took 6–17 s on CI and passed 30 s
    // on a runner busy with its database containers (18 Dec), failing a run with nothing wrong in it.
    const { result, ms, total } = await stillest(sosie.ask('{ big(n: 5000) }'))
    expect(Object.keys(result.body.data.big)).toHaveLength(5000)
    expect(ms).toBeLessThan(total / 3)
  })

  it('sends a value compared with a field that passes as written, so no other field’s real value comes back in it', async () => {
    const lenient = await startGraphqlSosie(api, { rules: 'pass:\n  - Report.country\n  - Report.note\n' })
    const [quill] = (await lenient.ask('{ users { name email } }')).body.data.users
    const { body } = await lenient.ask(`{ report(country: ${JSON.stringify(quill.name)}) { country } }`)
    expect(api.received.at(-1)!.query).toContain(JSON.stringify(quill.name))
    expect(body.data.report.country).toBe(quill.name)
    // Text that names no field is looked up anywhere; a field that passes and echoes it shows the fake the client sent.
    const echo = (await lenient.ask(`{ report(q: ${JSON.stringify(quill.email)}) { note } }`)).body
    expect(api.received.at(-1)!.query).toContain('"quill.vantablack@canary-mail.test"')
    expect(echo.data.report.note).toBe(`Results for ${quill.email}`)
    await lenient.close()
  })

  it('sends a variable as written for every use when one compares it with a field that passes', async () => {
    const lenient = await startGraphqlSosie(api, { rules: 'pass:\n  - Report.country\n' })
    const [quill] = (await lenient.ask('{ users { email } }')).body.data.users
    // One value goes for every use: compared first with a field that passes, it stays the fake, whatever comes after.
    await lenient.ask('query ($v: String) { report(country: $v) { country } users(email: $v) { id } }', { v: quill.email })
    expect(api.received.at(-1)!.variables).toEqual({ v: quill.email })
    await lenient.ask('query ($v: String) { users(email: $v) { id } report(country: $v) { country } }', { v: quill.email })
    expect(api.received.at(-1)!.variables).toEqual({ v: quill.email })
    // Used only where no field passes, it is the real value.
    await lenient.ask('query ($v: String) { a: users(email: $v) { id } b: users(email: $v) { id } }', { v: quill.email })
    expect(api.received.at(-1)!.variables).toEqual({ v: 'quill.vantablack@canary-mail.test' })
    await lenient.close()
  })

  it('stops its checking threads when its port is taken', async () => {
    const taken = createServer()
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve))
    const { port } = taken.address() as { port: number }
    const connection = await graphql.connect(new URL(api.url), { maxRows: 10, statementTimeout: 5000, headers: { Authorization: `Bearer ${TOKEN}` } })
    const store = Store.open(storeDir(mkdtempSync(join(tmpdir(), 'sosie-gql-'))))
    const close = vi.spyOn(Checker.prototype, 'close')
    try {
      const faker = createFaker({ schema: connection.schema, rules: loadRules('', connection.schema), store })
      await expect(connection.serve({ host: '127.0.0.1', port }, faker)).rejects.toThrow(/EADDRINUSE|in use/)
      expect(close).toHaveBeenCalledTimes(1)
    } finally {
      close.mockRestore()
      store.close()
      await connection.close()
      await new Promise((resolve) => taken.close(resolve))
    }
  })

  it('shows the fake the client sent where a field that passes echoes a label or a boolean Sosie turned back', async () => {
    const lenient = await startGraphqlSosie(api, { rules: 'pass:\n  - User.matchedBy\n' })
    // Every label and boolean the client saw turns back into a real one; the API echoes that one as it filtered by it.
    for (const role of ['admin', 'editor', 'viewer']) {
      const { users } = (await lenient.ask(`{ users(role: ${role}) { matchedBy } }`)).body.data
      expect(users.length, role).toBeGreaterThan(0)
      for (const u of users) expect(u.matchedBy, role).toEqual({ role })
    }
    for (const active of [true, false]) {
      const { users } = (await lenient.ask(`{ users(active: ${active}) { matchedBy } }`)).body.data
      for (const u of users) expect(u.matchedBy).toEqual({ active })
    }
    await lenient.close()
  })

  it('fakes a JSON key that holds its own credentials, even one that looks like a word', async () => {
    // A Rails-style header writes its token in quotes.
    const s = await startGraphqlSosie(api, { headers: { Authorization: `Bearer ${TOKEN}`, 'X-Api-Key': 'Token token="sesamesecretword"' } })
    const { body } = await s.ask('{ debug }')
    expect(Object.keys(body.data.debug)).toHaveLength(2)
    expect(body.data.debug.theme).toBeDefined()
    expect(JSON.stringify(body)).not.toMatch(/sesamesecretword/)
    await s.close()
  })

  it('keeps an id beyond 2^53 exact, so its fake leads back to its record', async () => {
    const text = async (query: string) =>
      (await fetch(sosie.address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) })).text()
    const first = await text('{ account { id } }')
    const id = /"id":(\d+)/.exec(first)![1]!
    expect(id).not.toBe('1234567890123456789')
    const again = await text(`{ account(id: "${id}") { id } }`)
    expect(api.received.at(-1)!.query).toContain('"1234567890123456789"')
    expect(again).toContain(`"id":${id}`)
    // As a variable's default, written in the query, it goes as a variable, with its digits as written.
    await text(`query ($id: Long = ${id}) { account(id: $id) { id } }`)
    expect(api.received.at(-1)!.body).toContain('"variables":{"id":1234567890123456789}')
    // So does the MCP tool's answer.
    const running: Running = { name: 'api', kind: 'graphql', address: sosie.address, schema: { entities: [] }, passing: [] }
    expect(JSON.stringify(await graphql.tools![0]!.run({ query: '{ account { id } }' }, running))).toContain(`"id":${id}`)
  })

  it('answers no introspection the API would see, at any depth', async () => {
    const before = api.received.length
    for (const query of ['{ query { __schema { queryType { name } } } }', '{ query { ...F } } fragment F on Query { __type(name: "User") { name } }']) {
      const { status, body } = await sosie.ask(query)
      expect(status, query).toBe(400)
      expect(body.errors[0].message).toMatch(/at the root of a query of their own/)
    }
    expect(api.received.length).toBe(before)
  })

  it('looks up and sends the variables of the operation it runs only', async () => {
    const lenient = await startGraphqlSosie(api, { rules: 'pass:\n  - Report.country\n' })
    const [quill] = (await lenient.ask('{ users { email } }')).body.data.users
    // Another operation uses $v with a field that passes: it is not sent, so it says nothing of $v.
    const query = 'query A($v: String) { users(email: $v) { id } } query B($v: String) { report(country: $v) { country } }'
    await lenient.ask({ query, operationName: 'A' }, { v: quill.email, extra: 'quill.vantablack@canary-mail.test' })
    expect(api.received.at(-1)!.variables).toEqual({ v: 'quill.vantablack@canary-mail.test' })
    await lenient.close()
  })

  it('sends a page’s number as written, even where the answer says which page it is', async () => {
    const shown = (await sosie.ask('{ pagedUsers(page: 1) { page users { email } } }')).body.data.pagedUsers.page as number
    await sosie.ask(`{ pagedUsers(page: ${shown}) { page } }`)
    expect(api.received.at(-1)!.query).toContain(`pagedUsers(page: ${shown})`)
    await sosie.ask('query P($p: Int) { pagedUsers(page: $p) { page } }', { p: shown })
    expect(api.received.at(-1)!.variables).toEqual({ p: shown })
  })

  it('sends no field of the mutation type, under a query field either, nor through an interface it implements', async () => {
    const before = api.operations.length
    for (const query of [
      '{ admin { deleteUser(id: "1") } }',
      '{ operator { deleteUser(id: "1") } }',
      'query { operator { ...O } } fragment O on Operator { deleteUser(id: "1") }',
    ]) {
      const { status, body } = await sosie.ask(query)
      expect(status).toBe(400)
      expect(body.errors[0].extensions.code).toBe('SOSIE_READ_ONLY')
    }
    expect(api.operations.slice(before)).toEqual([])
  })

  it('sends a variable named __proto__ as the client’s value, not as an object’s prototype', async () => {
    const [quill] = (await sosie.ask('{ users { email } }')).body.data.users
    const { body } = await sosie.ask('query Q($__proto__: String) { users(email: $__proto__) { email } }', JSON.parse(`{"__proto__": ${JSON.stringify(quill.email)}}`))
    expect(body.data.users.map((u: { email: string }) => u.email)).toEqual([quill.email])
  })

  it('keeps an alias that names an object’s own machinery, and adds none the API left out', async () => {
    const { body } = await sosie.ask('{ __proto__: motd constructor: motd @skip(if: true) toString: motd }')
    expect(Object.keys(body.data)).toEqual(['__proto__', 'toString'])
  })

  it('refuses variables nested deeper than it reads, as the request’s own fault', async () => {
    let deep: unknown = 'x'
    for (let i = 0; i < 2000; i++) deep = [deep]
    const { status, body } = await sosie.ask('{ motd }', { v: deep })
    expect(status).toBe(400)
    expect(body.errors[0].message).toBe('The variables nest deeper than Sosie reads (100 levels).')
  })

  it('lets sosie.yml name a scalar of the query type', async () => {
    expect((await sosie.ask('{ motd }')).body.data.motd).not.toBe('Hello')
    const lenient = await startGraphqlSosie(api, { rules: 'pass:\n  - Query.motd\n' })
    expect((await lenient.ask('{ motd }')).body.data.motd).toBe('Hello')
    await lenient.close()
  })

  it('merges a field asked for twice, by fragments or aliases', async () => {
    const whole = (await sosie.ask('{ users { id email address { city } } }')).body.data.users
    const split = await sosie.ask(`{ users { ...A ...B } }
      fragment A on User { id address { city } }
      fragment B on User { email address { __typename } }`)
    expect(split.body.data.users.map((u: Json) => ({ id: u.id, email: u.email, address: { city: u.address.city } }))).toEqual(whole)
    expect(split.body.data.users[0].address.__typename).toBe('Address')
    const twice = (await sosie.ask(`{ user(id: "${whole[0].id}") { id } user(id: "${whole[0].id}") { email } }`)).body.data.user
    expect(twice).toEqual({ id: whole[0].id, email: whole[0].email })
  })

  it('fakes a member of an interface or a union by its own type, whatever the query asks', async () => {
    const strict = await startGraphqlSosie(api, { rules: 'pass:\n  - Product.*\n' })
    const [quill] = (await strict.ask('{ users { id name email } }')).body.data.users
    for (const query of [
      '{ search { ... on User { name } ... on Product { name } } }',
      '{ search { ... on Product { name } ... on User { name } } }',
      '{ search { ... on User { x: name } ... on Product { x: sku } } }',
    ]) {
      const [user, product] = (await strict.ask(query)).body.data.search
      expect(Object.values(user)).toEqual([quill.name])
      expect(Object.values(product)).toEqual([query.includes('x: sku') ? 'W-1' : 'Plain Widget'])
    }
    // Ids under an interface are the type's own, so a fake id finds its record through node(id:).
    const node = (await strict.ask(`{ node(id: "${quill.id}") { __typename id ... on User { email } } }`)).body.data.node
    expect(node).toEqual({ __typename: 'User', id: quill.id, email: quill.email })
    await strict.close()
  })

  it('finds records by a boolean or an enum label it showed', async () => {
    // A field's booleans flip, and its labels move, by the store's key: find a store where both do for the first user.
    for (let tries = 0; tries < 30; tries++) {
      const s = await startGraphqlSosie(api)
      const [quill] = (await s.ask('{ users { id role active } }')).body.data.users
      if (quill.role === 'admin' || quill.active === true) {
        await s.close()
        continue
      }
      expect((await s.ask(`{ users(role: ${quill.role}) { id } }`)).body.data.users).toEqual([{ id: quill.id }])
      expect(api.received.at(-1)!.query).toMatch(/users\(role: admin\)/)
      expect((await s.ask('query ($a: Boolean) { users(active: $a) { id } }', { a: false })).body.data.users).toContainEqual({ id: quill.id })
      expect(api.received.at(-1)!.variables).toEqual({ a: true })
      await s.close()
      return
    }
    throw new Error('No store moved both role and active in 30 tries.')
  })

  it('answers GET and batches', async () => {
    const get = (await (await fetch(`${sosie.address}?query=${encodeURIComponent('{ users { id } }')}`)).json()) as Json
    expect(get.data.users).toHaveLength(3)
    const batch = (await (
      await fetch(sosie.address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([{ query: '{ users { id } }' }, { query: '{ orders { id } }' }]) })
    ).json()) as Json
    expect(batch.map((b: Json) => Object.keys(b.data))).toEqual([['users'], ['orders']])
    // A batch may hold introspection, answered by another thread, as JSON written there.
    const mixed = (await (
      await fetch(sosie.address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([{ query: '{ __typename }' }, { query: '{ motd }' }]) })
    ).json()) as Json
    expect(mixed[0]).toEqual({ data: { __typename: 'Query' } })
    expect(Object.keys(mixed[1].data)).toEqual(['motd'])
    seen.push(get, batch, mixed)
  })
})

describe('the guard', () => {
  it('sends no mutation to the API', async () => {
    const before = api.operations.length
    const { status, body } = await sosie.ask('mutation { deleteUser(id: "1") }')
    expect(status).toBe(400)
    expect(body.errors[0]).toEqual({
      message: 'Sosie is read-only: only queries reach the API, not mutations or subscriptions.',
      extensions: { code: 'SOSIE_READ_ONLY' },
    })
    expect(api.operations.slice(before)).toEqual([])
  })

  it('hides every message the API sends, with data or without, and keeps only a path and a code it can trust', async () => {
    const { body } = await sosie.ask('{ refused }')
    expect(body).toEqual({
      errors: [
        { message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.', extensions: { code: 'FORBIDDEN' } },
        { message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.' },
        { message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.' },
        { message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.' },
        { message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.', extensions: { code: 'ACCESS_DENIED' } },
        { message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.', extensions: { code: 'ORDER_NOT_FOUND' } },
        { message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.', extensions: { code: 'QUERY_TOO_COMPLEX' } },
        ...Array(4).fill({ message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.' }),
      ],
    })
    // Nor what the API says its answer is.
    expect(await sosie.ask('{ weird: motd }')).toEqual({ status: 502, body: { errors: [{ message: 'The API did not answer with JSON; Sosie fakes JSON only.' }] } })
  })

  it('never follows a redirect: the query and the credentials stay with the API', async () => {
    const recorder = await startRecorder()
    const redirecting = await startGraphql({ elsewhere: recorder.url })
    const s = await startGraphqlSosie(redirecting)
    expect((await s.ask('{ moved }')).status).toBe(502)
    expect(recorder.requests).toEqual([])
    await s.close()
    await redirecting.close()
    await recorder.close()
  })

  it('answers localhost only, takes a POST as JSON or GraphQL only, and refuses a request it cannot read', async () => {
    const { port } = new URL(sosie.address)
    const status = (host: string) =>
      new Promise<number>((resolve, reject) => {
        httpRequest({ host: '127.0.0.1', port, path: `/api/graphql?query=${encodeURIComponent('{ users { id } }')}`, headers: { host } }, (res) => {
          res.resume()
          resolve(res.statusCode!)
        })
          .on('error', reject)
          .end()
      })
    expect(await status('attacker.example')).toBe(403)
    expect(await status(`localhost:${port}`)).toBe(200)
    const post = (body: string, type: string) => fetch(sosie.address, { method: 'POST', headers: { 'content-type': type }, body })
    expect((await post(JSON.stringify({ query: '{ users { id } }' }), 'text/plain')).status).toBe(415)
    expect((await post('{ users { id } }', 'application/graphql')).status).toBe(200)
    expect((await post('null', 'application/json')).status).toBe(400)
    expect(await (await post('[null]', 'application/json')).json()).toEqual([{ errors: [{ message: 'A request is a JSON object with a query.' }] }])
    expect((await fetch(`${sosie.address}?query=${encodeURIComponent('{ users { id } }')}&variables=notjson`)).status).toBe(400)
    // Too large to read, or a batch of too many: refused, saying so.
    const large = await post(JSON.stringify({ query: '{ motd }', variables: { pad: 'x'.repeat(1024 * 1024) } }), 'application/json')
    expect(large.status).toBe(413)
    expect(await large.json()).toEqual({ errors: [{ message: 'Sosie takes a request of up to 1 MB.' }] })
    const many = await post(JSON.stringify(Array(51).fill({ query: '{ motd }' })), 'application/json')
    expect(many.status).toBe(400)
    expect(await many.json()).toEqual({ errors: [{ message: 'A batch has at most 50 operations.' }] })
  })

  it('answers no page of another site, so a web page cannot make it send a query', async () => {
    const { port } = new URL(sosie.address)
    const status = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const path = `/api/graphql?query=${encodeURIComponent('{ users { id } }')}`
        httpRequest({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
          res.resume()
          resolve(res.statusCode!)
        })
          .on('error', reject)
          .end()
      })
    const before = api.received.length
    expect(await status({ origin: 'https://attacker.example' })).toBe(403)
    expect(await status({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' })).toBe(403)
    expect(api.received.length).toBe(before)
    expect(await status({ origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'cross-site' })).toBe(200)
  })

  it('cuts a list at max-rows, and says so', async () => {
    const small = await startGraphqlSosie(api, { maxRows: 2 })
    const { body } = await small.ask('{ users { id } }')
    expect(body.data.users).toHaveLength(2)
    expect(body.extensions).toEqual({
      sosie: 'Sosie returned the first 2 items of a list; the rest were cut. Narrow the query, or raise max-rows in sosie.yml.',
    })
    await small.close()
  })

  it('hides a resolver’s message, and keeps a check of the query against the schema', async () => {
    const broken = (await sosie.ask('{ broken }')).body
    expect(broken.errors[0]).toEqual({ message: 'A resolver failed; Sosie hides its message, which may quote a value from your data.', path: ['broken'] })
    const invalid = await sosie.ask('{ users { nope } }')
    expect(invalid.status).toBe(400)
    expect(invalid.body.errors[0].message).toMatch(/^Cannot query field "nope" on type "User"\./)
  })
})

describe('a schema that is not valid GraphQL', () => {
  it('stops Sosie at start, saying why, instead of failing every query', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sosie-sdl-')), 'schema.graphql')
    writeFileSync(file, 'type Query { a: Empty }\ntype Empty\n')
    await expect(startGraphqlSosie(api, { schema: file })).rejects.toThrow(/is not valid GraphQL: Type Empty must define one or more fields/)
  })
})

describe('without introspection', () => {
  it('says to name a schema file, and reads one', async () => {
    const closed = await startGraphql({ introspection: false })
    await expect(startGraphqlSosie(closed)).rejects.toThrow(/by introspection \(GraphQL introspection is not allowed\)\. Give the source a schema/)
    const file = join(mkdtempSync(join(tmpdir(), 'sosie-sdl-')), 'schema.graphql')
    writeFileSync(file, SDL)
    const s = await startGraphqlSosie(closed, { schema: file })
    expect((await s.ask('{ users { email } }')).body.data.users).toHaveLength(3)
    // Clients introspect Sosie, which answers from the file.
    expect((await s.ask('{ __type(name: "User") { name } }')).body.data).toEqual({ __type: { name: 'User' } })
    await s.close()
    await closed.close()
  })

  it('reads a schema file of introspection JSON, as a result or bare', async () => {
    const closed = await startGraphql({ introspection: false })
    const open = await startGraphql()
    const introspected: Json = await (await fetch(open.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query: getIntrospectionQuery() }) })).json()
    const dir = mkdtempSync(join(tmpdir(), 'sosie-introspection-'))
    for (const [name, json] of [['result.json', introspected], ['bare.json', introspected.data]] as const) {
      writeFileSync(join(dir, name), JSON.stringify(json))
      const s = await startGraphqlSosie(closed, { schema: join(dir, name) })
      expect((await s.ask('{ users { email } }')).body.data.users, name).toHaveLength(3)
      await s.close()
    }
    await expect(startGraphqlSosie(closed, { schema: join(dir, 'none.graphql') })).rejects.toThrow(/^Cannot read its schema: ENOENT/)
    await open.close()
    await closed.close()
  })

  it('reads a schema at a URL: with the API’s credentials at its own origin, with none elsewhere', async () => {
    const closed = await startGraphql({ introspection: false })
    const origin = new URL(closed.url).origin
    const own = await startGraphqlSosie(closed, { schema: `${origin}/api/schema.graphql` })
    expect((await own.ask('{ users { email } }')).body.data.users).toHaveLength(3)
    await own.close()
    await expect(startGraphqlSosie(closed, { schema: `${origin}/api/nothing.graphql` })).rejects.toThrow(`Cannot read its schema: ${new URL(origin).host}/api/nothing.graphql answered 404.`)

    const asked: (string | undefined)[] = []
    const cdn = createServer((req, res) => {
      asked.push(req.headers.authorization)
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(SDL)
    })
    await new Promise<void>((resolve) => cdn.listen(0, '127.0.0.1', resolve))
    const port = (cdn.address() as { port: number }).port
    const elsewhere = await startGraphqlSosie(closed, { schema: `http://localhost:${port}/storefront.graphql` })
    expect((await elsewhere.ask('{ users { email } }')).body.data.users).toHaveLength(3)
    expect(asked).toEqual([undefined])
    await elsewhere.close()
    await new Promise<void>((resolve) => cdn.close(() => resolve()))
    await closed.close()
  })
})

describe('reaching the API', () => {
  /** A server on a port of its own, answering each request with `answer`'s status and body. */
  async function startServer(answer: (body: string, authorization: string | undefined) => [number, string]) {
    const server = createServer((req, res) => {
      let text = ''
      req.on('data', (c) => (text += c))
      req.on('end', () => {
        const [status, body] = answer(text, req.headers.authorization)
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(body)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { port: (server.address() as { port: number }).port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
  }

  it('sends the URL’s user and password as Basic auth, unless the headers give an Authorization, and names neither', async () => {
    const authorizations: (string | undefined)[] = []
    const introspection = JSON.stringify({ data: introspectionFromSchema(buildSchema(SDL)) })
    const server = await startServer((body, authorization) => {
      authorizations.push(authorization)
      return [200, /__schema/.test(body) ? introspection : '{"data":{"motd":"Hello"}}']
    })
    // Percent-encoded, as a password with : or @ in it is written in a URL.
    const url = `http://robot:sun%3Ashine%4099@127.0.0.1:${server.port}/graphql`
    const s = await startGraphqlSosie({ url }, { headers: {} })
    expect(s.connection.label).toBe(`127.0.0.1:${server.port}/graphql`)
    expect((await s.ask('{ motd }')).status).toBe(200)
    await s.close()
    const basic = `Basic ${Buffer.from('robot:sun:shine@99').toString('base64')}`
    expect(authorizations).toEqual([basic, basic])
    const given = await startGraphqlSosie({ url })
    await given.close()
    expect(authorizations.slice(2)).toEqual([`Bearer ${TOKEN}`])
    await server.close()
  })

  it('says it cannot reach an API that does not answer', async () => {
    const server = await startServer(() => [200, '{}'])
    await server.close()
    await expect(startGraphqlSosie({ url: `http://127.0.0.1:${server.port}/graphql` })).rejects.toHaveProperty(
      'message',
      `Cannot reach 127.0.0.1:${server.port}/graphql: fetch failed: connect ECONNREFUSED 127.0.0.1:${server.port}`,
    )
  })

  it('tells of a 401 once, until the headers are renewed, and sends renewed headers from then on', async () => {
    let told = 0
    const s = await startGraphqlSosie(api, { unauthorized: () => told++ })
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      s.connection.renew!({ Authorization: 'Bearer expired-token-1' })
      for (let i = 0; i < 2; i++) expect((await s.ask('{ motd }')).status).toBe(401)
      expect(told).toBe(1)
      s.connection.renew!({ Authorization: `Bearer ${TOKEN}` })
      const before = api.received.length
      expect((await s.ask('{ motd }')).status).toBe(200)
      expect(api.received.length).toBe(before + 1)
    } finally {
      write.mockRestore()
      await s.close()
    }
  })

  it('says in the terminal to check the source’s headers when the API answers 401 or 403', async () => {
    const statuses = [401, 403, 500]
    const server = await startServer(() => [statuses.shift()!, '{"errors":[{"message":"no access for quill.vantablack@canary-mail.test"}]}'])
    const file = join(mkdtempSync(join(tmpdir(), 'sosie-sdl-')), 'schema.graphql')
    writeFileSync(file, SDL)
    const s = await startGraphqlSosie({ url: `http://127.0.0.1:${server.port}/api/graphql` }, { headers: { Authorization: 'Bearer expired' }, schema: file })
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      for (const status of [401, 403, 500]) {
        expect(await s.ask('{ motd }')).toEqual({ status, body: { errors: [{ message: 'The API refused the query; Sosie hides its message, which may quote a value from your data.' }] } })
      }
      expect(write.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('  ! '))).toEqual([
        "  ! The API answered 401: check the source's headers.\n",
        "  ! The API answered 403: check the source's headers.\n",
      ])
    } finally {
      write.mockRestore()
      await s.close()
      await server.close()
    }
  })
})

describe('one store for every source', () => {
  it('gives a person the same fake email in the database and the GraphQL API', async () => {
    const home = mkdtempSync(join(tmpdir(), 'sosie-both-'))
    const db = await startSosie({ home })
    const c = await db.client()
    const { rows } = await c.query("SELECT email FROM users WHERE external_id = 'd3adb33f-0000-4000-8000-c0ffee000001'")
    const fromApi = await startGraphqlSosie(api, { home })
    const quill = (await fromApi.ask('{ user(id: "1") { email } }')).body.data
    // id "1" is a real id here, not one Sosie showed: it reads the real record, as the LLD says of values never shown.
    expect(quill.user.email).toBe(rows[0].email)
    seen.push(rows)
    await fromApi.close()
    await db.close()
  })
})

describe('the MCP tool', () => {
  it('runs a query through the running endpoint', async () => {
    const running: Running = { name: 'api', kind: 'graphql', address: sosie.address, schema: { entities: [] }, passing: [] }
    const result = (await graphql.tools![0]!.run({ query: 'query ($e: String) { users(email: $e) { id } }', variables: '{"e": null}' }, running)) as Json
    expect(result.data.users).toHaveLength(3)
    seen.push(result)
    await expect(graphql.tools![0]!.run({ query: '{ users { id } }', variables: 'notjson' }, running)).rejects.toThrow(
      'The variables are not JSON: write them as {"id": "87"}.',
    )
  })
})
