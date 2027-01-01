import { randomInt } from 'node:crypto'
import type { Socket } from 'node:net'
import type { Faker, RequestScope } from '@sosie/core'
import { codecFor, type Codec } from './binary.js'
import { analyze, parseStatements, type Analysis, type Parsed } from './guard.js'
import { backend, Reader, type ColumnDescription, type FrontendMessage, type Report } from './protocol.js'
import { fakeRow, planColumns, type ColumnPlan } from './results.js'
import { print, rewriteConsts, rewriteParam } from './rewrite.js'
import type { Catalog } from './schema.js'
import type { Change } from './settings.js'
import { Upstream, type UpstreamMessage } from './upstream.js'

export interface SessionContext {
  upstream: URL
  catalog: Catalog
  faker: Faker
  maxRows: number
  statementTimeout: number
  /** Whether each session encrypts, as the first connection settled it. */
  encrypt?: boolean
  /** A line for the terminal running Sosie, which may name the real host. */
  log: (line: string) => void
  /** A client asks to cancel the statement of the session with this key. */
  cancel: (pid: number, secret: number) => void
}

interface Prepared {
  /** As the client sent it. */
  sent: string
  /** As it went upstream. */
  text: string
  analysis: Analysis
  scope: RequestScope
  /** Each parameter's type, as Parse declared it or Describe told; 0 or missing until known. */
  paramTypes: number[]
  /** What it does to a setting that Sosie sets in each transaction. */
  change?: Change
}

interface Portal {
  prepared: Prepared
  scope: RequestScope
  columns?: ColumnDescription[]
  plans?: ColumnPlan[]
  /** Rows returned so far, against the cap. */
  returned: number
  capped: boolean
  /** The result formats Bind asked for: none (all text), one for every column, or one per column. */
  formats: number[]
  /** Per column, the codec of one asked for in binary: its faked text is written as Postgres sends that type. */
  binary?: (Codec | undefined)[]
}

/** Stops a request: Sosie's own refusal, or an upstream error already relayed. */
class Stop extends Error {}

/** The statement and the portal that set Sosie's settings in a transaction: the client's unnamed ones are its own. */
const SETTINGS = 'sosie_settings'

const EMPTY: Analysis = { catalogOnly: true, command: 'SELECT', consts: [], params: new Map() }
const FATAL_UNREACHABLE = 'Sosie cannot reach its upstream database. The terminal running Sosie says why.'

/**
 * Settings Postgres reports whose values it checks: an encoding, a date style, a time zone, a version, a flag. They
 * hold no value a row could have put there, and are relayed as they are. Any other it reports (application_name,
 * search_path) a function may set from a row: shown when the client wrote that value itself, faked otherwise.
 */
const REPORTED = new Set([
  'client_encoding', 'DateStyle', 'default_transaction_read_only', 'in_hot_standby', 'integer_datetimes', 'IntervalStyle',
  'is_superuser', 'scram_iterations', 'server_encoding', 'server_version', 'standard_conforming_strings', 'TimeZone',
])

/**
 * One client connection. Sosie answers the start-up itself, then relays each
 * message to a read-only session upstream: statements are checked and their
 * fakes turned back into real values on the way in, and every value is faked
 * on the way out.
 */
export class Session {
  readonly pid = randomInt(1, 2 ** 31 - 1)
  readonly secret = randomInt(1, 2 ** 31 - 1)
  readonly #socket: Socket
  readonly #reader: Reader
  readonly #ctx: SessionContext
  #up: Upstream | undefined
  /** The client's own application_name, from its startup: what Postgres reports of it is the client's. */
  #appName = ''
  /** The text of the statement the client sent last: a setting Postgres reports with a value written there is the client's. */
  #lastSent = ''
  readonly #statements = new Map<string, Prepared>()
  readonly #portals = new Map<string, Portal>()
  /** Tables whose hidden rows this client has been told of: once each. */
  readonly #told = new Set<string>()
  /** The client may have changed search_path: a table's name alone no longer says which table it is. */
  #pathMoved = false
  #skipping = false
  /** The transaction there is has Sosie's settings, or none is needed: see #settle. */
  #settled = false
  /** Since the last Sync: Sosie refused something, or upstream reported an error. */
  #refused = false
  #failed = false

  constructor(socket: Socket, ctx: SessionContext) {
    this.#socket = socket
    this.#ctx = ctx
    this.#reader = new Reader(socket)
  }

  /** Ask upstream to cancel the statement this session is running. */
  cancel(): void {
    this.#up?.cancel()
  }

  async run(): Promise<void> {
    try {
      if (!(await this.#startup())) return
      for (;;) {
        const message = await this.#reader.next()
        if (!message || message.type === 'terminate') break
        await this.#handle(message)
      }
    } catch (error) {
      if (!(error instanceof Stop)) {
        this.#write(backend.error({ severity: 'FATAL', code: '08006', message: 'The upstream session ended.' }))
        this.#ctx.log(`Upstream session ended: ${(error as Error).message}`)
      }
    } finally {
      await this.#up?.end()
      this.#socket.end()
    }
  }

  async #startup(): Promise<boolean> {
    let startup: Extract<FrontendMessage, { type: 'startup' }> | undefined
    while (!startup) {
      const message = await this.#reader.next()
      if (!message) return false
      if (message.type === 'ssl' || message.type === 'gss') this.#socket.write('N')
      else if (message.type === 'startup') startup = message
      else {
        if (message.type === 'cancel') this.#ctx.cancel(message.pid, message.secret)
        return false
      }
    }
    try {
      const { upstream, statementTimeout, encrypt } = this.#ctx
      this.#up = await Upstream.open(upstream, { statementTimeout, ...(encrypt !== undefined && { encrypt }) })
    } catch (error) {
      this.#ctx.log(`Cannot open an upstream session: ${(error as Error).message}`)
      this.#write(backend.error({ severity: 'FATAL', code: '08006', message: FATAL_UNREACHABLE }))
      return false
    }
    const unrecognized = Object.keys(startup.params).filter((k) => k.startsWith('_pq_.'))
    if (startup.minor > 0 || unrecognized.length) this.#write(backend.negotiateProtocolVersion(0, unrecognized))
    this.#write(backend.authenticationOk())
    const { local } = this.#up
    const parameters = new Map([...this.#up.parameters].filter(([name]) => REPORTED.has(name)).map(([name, value]) => [name, local?.reported(name, value) ?? value]))
    parameters.set('session_authorization', startup.params.user ?? 'sosie')
    this.#appName = startup.params.application_name ?? ''
    parameters.set('application_name', this.#appName)
    for (const [name, value] of parameters) this.#write(backend.parameterStatus(name, value))
    this.#write(backend.backendKeyData(this.pid, this.secret))
    this.#write(backend.readyForQuery('I'))
    return true
  }

  async #handle(message: FrontendMessage): Promise<void> {
    if (message.type === 'sync') return this.#sync()
    // After an error, Postgres discards everything up to the next Sync, a simple Query too.
    if (this.#skipping || message.type === 'flush') return
    if (message.type === 'query') return this.#simple(message.text)
    if (message.type === 'unsupported' && message.code === 'F') {
      // A function call is answered like a query: an error, then ReadyForQuery.
      this.#write(backend.error({ severity: 'ERROR', code: '0A000', message: 'Sosie does not support function calls: only queries.' }))
      this.#refused = true
      return this.#sync()
    }
    try {
      switch (message.type) {
        case 'parse':
          return await this.#parse(message.name, message.text, message.types)
        case 'bind':
          return await this.#bind(message)
        case 'describe':
          return await this.#describe(message.kind, message.name)
        case 'execute':
          return await this.#execute(message.portal, message.maxRows)
        case 'close':
          return await this.#close(message.kind, message.name)
        default:
          return this.#refuse({
            code: '0A000',
            message: `Sosie does not support this message (${message.type === 'unsupported' ? message.code : message.type}): only queries.`,
          })
      }
    } catch (error) {
      if (!(error instanceof Stop)) throw error
      this.#skipping = true
    }
  }

  /* The simple query protocol: run upstream as the extended protocol, so the row cap holds. */

  async #simple(text: string): Promise<void> {
    const up = this.#up!
    this.#statements.delete('')
    this.#portals.delete('')
    let statements: Parsed[]
    try {
      statements = parseStatements(text)
    } catch (error) {
      this.#write(backend.error(syntax(error)))
      return this.#sync()
    }
    if (!statements.length) {
      this.#write(backend.emptyQuery())
      return this.#sync()
    }
    try {
      for (const { stmt, text: sent } of statements) {
        const prepared = this.#prepare(stmt, sent)
        await this.#settle(prepared)
        up.parse('', prepared.text, [])
        up.bind('', '', [])
        up.describe('P', '')
        up.flush()
        await this.#expect('parseComplete', prepared.scope, prepared)
        await this.#expect('bindComplete', prepared.scope, prepared)
        const portal: Portal = { prepared, scope: prepared.scope, returned: 0, capped: false, formats: [] }
        const description = await this.#expect(['rowDescription', 'noData'], prepared.scope, prepared)
        if (description.name === 'rowDescription') {
          this.#describePortal(portal, description)
          this.#write(backend.rowDescription(portal.columns!))
        }
        await this.#run(portal, '', 0, true)
      }
    } catch (error) {
      if (!(error instanceof Stop)) throw error
    }
    return this.#sync()
  }

  /* The extended query protocol, message by message. */

  async #parse(name: string, text: string, types: number[]): Promise<void> {
    let statements: Parsed[]
    try {
      statements = parseStatements(text)
    } catch (error) {
      return this.#refuse(syntax(error))
    }
    if (statements.length > 1) return this.#refuse({ code: '42601', message: 'cannot insert multiple commands into a prepared statement' })
    const prepared = statements[0]
      ? this.#prepare(statements[0].stmt, text)
      : { sent: text, text, analysis: EMPTY, scope: this.#ctx.faker.request(text), paramTypes: [] }
    prepared.paramTypes = [...types]
    await this.#settle(prepared)
    this.#up!.parse(name, prepared.text, types)
    this.#up!.flush()
    await this.#expect('parseComplete', prepared.scope, prepared)
    this.#statements.set(name, prepared)
    this.#write(backend.parseComplete())
  }

  async #bind(message: Extract<FrontendMessage, { type: 'bind' }>): Promise<void> {
    const prepared = this.#statements.get(message.statement)
    if (!prepared) return this.#refuse({ code: '26000', message: `prepared statement "${message.statement}" does not exist` })
    const bad = [...message.formats, ...message.results].find((f) => f !== 0 && f !== 1)
    if (bad !== undefined) return this.#refuse({ code: '22023', message: `unsupported format code: ${bad}` })
    await this.#settle(prepared)
    const format = (i: number) => (message.formats.length === 1 ? message.formats[0] : (message.formats[i] ?? 0))
    // A parameter sent in binary is read back to text by its type, so a fake in it turns back like one sent as text.
    if (message.params.some((p, i) => p !== null && format(i) === 1 && !prepared.paramTypes[i])) await this.#describeParams(message.statement, prepared)
    const texts = message.params.map((p, i) => {
      if (p === null) return null
      if (format(i) === 0) return p.toString('utf8')
      try {
        return codecFor(prepared.paramTypes[i] ?? 0, this.#ctx.catalog.sends)?.decode(p) ?? null
      } catch {
        return null
      }
    })
    const scope = this.#ctx.faker.request([prepared.sent, ...texts.filter((t) => t !== null)].join('\n'), prepared.scope)
    const values = message.params.map((p, i) => {
      const text = texts[i]
      if (p === null || text === null || text === undefined) return p
      const binary = format(i) === 1
      if (prepared.analysis.catalogOnly) return binary ? p : text
      const real = rewriteParam(text, prepared.analysis.params.get(i + 1), scope)
      // Unchanged, a binary parameter goes upstream as the client sent it; turned back, as text, which Postgres reads by the same type.
      return binary && real === text ? p : real
    })
    this.#up!.bind(message.portal, message.statement, values)
    this.#up!.flush()
    await this.#expect('bindComplete', scope, prepared)
    this.#portals.set(message.portal, { prepared, scope, returned: 0, capped: false, formats: message.results })
    this.#write(backend.bindComplete())
  }

  /** The types of a statement's parameters, from upstream: for those sent in binary that Parse did not declare. */
  async #describeParams(statement: string, prepared: Prepared): Promise<void> {
    this.#up!.describe('S', statement)
    this.#up!.flush()
    const parameters = await this.#expect('parameterDescription', prepared.scope, prepared)
    await this.#expect(['rowDescription', 'noData'], prepared.scope, prepared)
    prepared.paramTypes = parameters.dataTypeIDs as number[]
  }

  async #describe(kind: 'S' | 'P', name: string): Promise<void> {
    if (kind === 'S') {
      const prepared = this.#statements.get(name)
      if (!prepared) return this.#refuse({ code: '26000', message: `prepared statement "${name}" does not exist` })
      this.#up!.describe('S', name)
      this.#up!.flush()
      const parameters = await this.#expect('parameterDescription', prepared.scope, prepared)
      prepared.paramTypes = parameters.dataTypeIDs as number[]
      this.#write(backend.parameterDescription(parameters.dataTypeIDs as number[]))
      const rows = await this.#expect(['rowDescription', 'noData'], prepared.scope, prepared)
      this.#write(rows.name === 'noData' ? backend.noData() : backend.rowDescription(columns(rows)))
      return
    }
    const portal = this.#portals.get(name)
    if (!portal) return this.#refuse({ code: '34000', message: `portal "${name}" does not exist` })
    this.#up!.describe('P', name)
    this.#up!.flush()
    const rows = await this.#expect(['rowDescription', 'noData'], portal.scope, portal.prepared)
    if (rows.name === 'noData') {
      portal.columns = []
      return this.#write(backend.noData())
    }
    this.#describePortal(portal, rows)
    this.#write(backend.rowDescription(portal.columns!, portal.binary?.map((codec) => (codec ? 1 : 0))))
  }

  async #execute(name: string, maxRows: number): Promise<void> {
    const portal = this.#portals.get(name)
    if (!portal) return this.#refuse({ code: '34000', message: `portal "${name}" does not exist` })
    await this.#settle(portal.prepared)
    if (!portal.columns) {
      // The client did not ask for the columns; Sosie needs them to fake the rows.
      this.#up!.describe('P', name)
      this.#up!.flush()
      const rows = await this.#expect(['rowDescription', 'noData'], portal.scope, portal.prepared)
      if (rows.name === 'rowDescription') this.#describePortal(portal, rows)
      else portal.columns = []
    }
    await this.#run(portal, name, maxRows, false)
  }

  async #close(kind: 'S' | 'P', name: string): Promise<void> {
    this.#up!.close(kind, name)
    this.#up!.flush()
    await this.#expect('closeComplete', this.#ctx.faker.request(), undefined)
    if (kind === 'S') this.#statements.delete(name)
    else this.#portals.delete(name)
    this.#write(backend.closeComplete())
  }

  async #sync(): Promise<void> {
    this.#skipping = false
    if (this.#refused && !this.#failed) {
      // Postgres aborts a transaction at an error; Sosie's refusal must too, or a COMMIT would keep what came before it.
      // A named statement that fails at Parse does it, and leaves nothing behind: not even the client's unnamed one is touched.
      this.#up!.parse('sosie_refused', 'SELECT pg_catalog.sosie_refused_a_statement()', [])
      this.#up!.flush()
      while ((await this.#up!.next()).name !== 'error');
    }
    this.#refused = this.#failed = false
    this.#up!.sync()
    // Work deferred to the end of a transaction may read rows: its errors are treated as those of a read.
    const ready = await this.#expect('readyForQuery', this.#ctx.faker.request(), undefined, true)
    // Nothing runs in a failed transaction until it ends; outside one, the next statement starts another.
    if (ready.status !== 'T') this.#settled = ready.status === 'E'
    this.#write(backend.readyForQuery(ready.status as string))
  }

  /* Shared steps. */

  /**
   * Before anything else of a transaction goes upstream, where the session did not start with Sosie's settings: set
   * them for that transaction. Postgres takes what comes up to a Sync as one, and a BEGIN in it goes on with the same,
   * so they hold in both, and end with it. A transaction that cannot be made read-only ends the session.
   */
  async #settle({ analysis }: Prepared): Promise<void> {
    const up = this.#up!
    // DISCARD ALL has to be alone in its transaction. It reads nothing, and runs nobody's code.
    if (!up.local || this.#settled || analysis.command === 'DISCARD') return
    const statements = up.local.statements()
    for (const sql of statements) {
      up.parse(SETTINGS, sql, [])
      up.bind(SETTINGS, SETTINGS, [])
      up.execute(SETTINGS, 0)
      up.close('P', SETTINGS)
      up.close('S', SETTINGS)
    }
    up.flush()
    for (let left = statements.length * 2; left; ) {
      const message = await up.next()
      if (message.name === 'closeComplete') left--
      // Not relayed: what the client is told of these settings is what they are now, and Postgres warns that SET LOCAL
      // outside a BEGIN does nothing, though it does up to the Sync.
      else if (message.name === 'error') throw new Error(`Sosie could not make a transaction read-only: ${String(message.message)}`)
    }
    this.#settled = true
  }

  /** A statement went through: what it did to the transaction, and to a setting of the session. */
  #done({ analysis, change }: Prepared): void {
    if (analysis.ends) this.#settled = false
    if (change) this.#up!.local?.changed(change)
  }

  /** Check a statement and turn the fakes in it back into real values. */
  #prepare(stmt: Parsed['stmt'], sent: string): Prepared {
    this.#lastSent = sent
    const { catalog, faker, statementTimeout } = this.#ctx
    const analysis = analyze(stmt, catalog, { statementTimeout, passes: (field) => faker.passes(field), ...(!this.#pathMoved && { path: catalog.path }) })
    if (analysis.refusal) this.#refuse(analysis.refusal)
    if (analysis.movesPath) {
      this.#pathMoved = true
      // Postgres reads a statement prepared before, and this one when it runs again, by the new path: a field Sosie took
      // a column for may be another table's, so none of them passes on its name.
      for (const kept of [analysis, ...[...this.#statements.values()].map((s) => s.analysis)]) {
        kept.targets = kept.targets?.map((t) => (typeof t === 'object' && faker.passes(t) ? 'other' : t))
      }
    }
    const scope = faker.request(sent)
    if (analysis.own) scope.own = analysis.own
    const changed = !analysis.catalogOnly && rewriteConsts(analysis, scope)
    const { sets } = analysis
    return {
      sent,
      text: changed ? print(stmt) : sent,
      analysis,
      scope,
      paramTypes: [],
      ...(sets && {
        change: {
          ...(sets.name !== undefined && { name: sets.name }),
          ...(sets.value && { sql: print({ VariableSetStmt: { ...stmt.VariableSetStmt, is_local: true } }) }),
        },
      }),
    }
  }

  /** The portal's columns, how each is faked, and the codec of each the client asked for in binary. */
  #describePortal(portal: Portal, message: UpstreamMessage): void {
    portal.columns = columns(message)
    portal.plans = planColumns(portal.columns, portal.prepared.analysis, this.#ctx.catalog)
    const { formats, columns: described } = portal
    if (formats.length > 1 && formats.length !== described.length) {
      this.#refuse({ code: '08P01', message: `bind message has ${formats.length} result formats but query has ${described.length} columns` })
    }
    if (!formats.includes(1)) return
    // Sosie reads upstream as text, which is what it fakes, and writes each such column as Postgres would send it.
    portal.binary = described.map((column, i) => {
      if ((formats.length === 1 ? formats[0] : formats[i]) !== 1) return undefined
      const codec = codecFor(column.dataTypeID, this.#ctx.catalog.sends)
      if (codec) return codec
      const type = this.#ctx.catalog.sends.get(column.dataTypeID)?.name ?? `type ${column.dataTypeID}`
      return this.#refuse({
        code: '0A000',
        message: `Sosie cannot send column "${column.name}" (${type}) in binary. Ask for it in text format, or cast it to text.`,
      })
    })
  }

  /** Row security leaves rows out without a word, and no rows would look like the data: said once for each table. */
  #tellHidden({ hidden }: Analysis): void {
    const fresh = (names: string[] = []) => names.filter((name) => !this.#told.has(name))
    const tell = (names: string[], message: (tables: string) => string) => {
      if (!names.length) return
      for (const name of names) this.#told.add(name)
      this.#write(backend.notice({ severity: 'NOTICE', code: '01000', message: message(names.join(', ')) }))
    }
    tell(fresh(hidden?.all), (tables) => `Row security hides every row of ${tables} from Sosie's login, so none is in this answer: it does not mean that there are none.`)
    tell(fresh(hidden?.some), (tables) => `Row security shows Sosie's login only the rows its policies allow in ${tables}: this answer, counts included, leaves the rest out.`)
  }

  /** Execute a portal upstream and relay its rows, faked, up to the row cap. */
  async #run(portal: Portal, name: string, maxRows: number, simple: boolean): Promise<void> {
    const command = portal.prepared.analysis.command
    this.#tellHidden(portal.prepared.analysis)
    if (portal.capped) return this.#write(backend.commandComplete(`${command} 0`))
    const allowed = this.#ctx.maxRows - portal.returned
    const want = maxRows > 0 && maxRows <= allowed ? maxRows : allowed + 1
    this.#up!.execute(name, want)
    this.#up!.flush()
    let count = 0
    // A value Sosie cannot write in binary: the rest are read and dropped, so upstream ends where Postgres would.
    let unwritable: string | undefined
    for (;;) {
      const message = await this.#expect(
        ['dataRow', 'commandComplete', 'portalSuspended', 'emptyQuery'],
        portal.scope,
        portal.prepared,
        !portal.prepared.analysis.catalogOnly,
      )
      if (message.name === 'dataRow') {
        if (count++ >= allowed || unwritable) continue
        const row = fakeRow(message.fields as (string | null)[], portal.plans ?? [], this.#ctx.faker, portal.prepared.sent, portal.scope)
        const binary = portal.binary
        if (!binary) {
          this.#write(backend.dataRow(row))
          continue
        }
        let i = 0
        try {
          const encoded = row.map((value, at) => ((i = at), value === null || !binary[at] ? value : binary[at]!.encode(value)))
          this.#write(backend.dataRow(encoded))
        } catch {
          unwritable = portal.columns![i]!.name
        }
        continue
      }
      if (unwritable) {
        this.#refuse({ code: '22P03', message: `Sosie could not write a value of column "${unwritable}" in binary. Ask for it in text format.` })
      }
      portal.returned += Math.min(count, allowed)
      if (count > allowed) {
        portal.capped = true
        this.#write(
          backend.notice({
            severity: 'NOTICE',
            code: '01000',
            message: `Sosie returned the first ${this.#ctx.maxRows} rows; the rest were cut. Narrow the query, or raise max-rows in sosie.yml.`,
          }),
        )
        return this.#write(backend.commandComplete(`${command} ${allowed}`))
      }
      if (message.name === 'commandComplete') {
        this.#done(portal.prepared)
        return this.#write(backend.commandComplete(message.text as string))
      }
      if (message.name === 'emptyQuery') return this.#write(backend.emptyQuery())
      return this.#write(simple ? backend.commandComplete(`${command} ${count}`) : backend.portalSuspended())
    }
  }

  /**
   * The next message upstream sends, which must be one of `names`. Notices and
   * setting changes are relayed on the way; an error is scrubbed, relayed,
   * and stops the request. `reading`: a statement that reads rows is running.
   */
  async #expect(
    names: string | string[],
    scope: RequestScope,
    prepared: Prepared | undefined,
    reading = false,
  ): Promise<UpstreamMessage> {
    const wanted = typeof names === 'string' ? [names] : names
    for (;;) {
      const message = await this.#up!.next()
      if (wanted.includes(message.name)) return message
      switch (message.name) {
        case 'notice':
          this.#write(backend.notice(this.#scrubbed(message, scope, prepared, reading)))
          continue
        case 'parameterStatus':
          if (message.parameterName !== 'session_authorization') {
            const name = message.parameterName as string
            const value = String(message.parameterValue ?? '')
            this.#write(backend.parameterStatus(name, this.#reported(name, this.#up!.local?.reported(name, value) ?? value, scope, prepared)))
          }
          continue
        case 'notification':
          continue
        case 'error':
          this.#failed = true
          this.#write(backend.error(this.#scrubbed(message, scope, prepared, reading)))
          if (message.severity === 'FATAL' || message.severity === 'PANIC') throw new Error(String(message.message))
          throw new Stop()
        default:
          throw new Error(`Unexpected ${message.name} from upstream while waiting for ${wanted.join(' or ')}`)
      }
    }
  }

  /**
   * An upstream error or notice for the client, its detail dropped. While
   * Postgres prepares a statement it has read no row, so its message holds
   * only what the client wrote and the schema, and is scrubbed of what Sosie
   * substituted. While a statement that reads rows runs, a message can quote
   * a row value in any form ('operator does not exist: Vantaville'), so only
   * its code and what the code means come back. So it is with a function's
   * message (RAISE in PL/pgSQL, anything with a context).
   */
  /** A setting Postgres reports, as the client may see it: see REPORTED. */
  #reported(name: string, value: string, scope: RequestScope, prepared: Prepared | undefined): string {
    if (REPORTED.has(name) || value === '' || value === this.#appName || this.#lastSent.includes(value)) return value
    return String(this.#ctx.faker.computed(value, { kind: 'string' }, prepared?.sent ?? this.#lastSent, scope))
  }

  #scrubbed(message: UpstreamMessage, scope: RequestScope, prepared: Prepared | undefined, reading = false): Report {
    const severity = String(message.severity ?? 'ERROR')
    const code = String(message.code ?? 'XX000')
    if (message.where || code.startsWith('P0')) {
      const what = message.name === 'notice' ? 'sent a notice' : 'raised an error'
      return { severity, code, message: `A function in the database ${what}; Sosie hides its text, which may quote rows.` }
    }
    if (reading && !VALUELESS.has(code)) {
      return { severity, code, message: `${condition(code)}: Sosie hides the rest of this message, which may quote a value from your rows.` }
    }
    const unchanged = !prepared || prepared.text === prepared.sent
    return {
      severity,
      code,
      message: scope.scrub(String(message.message ?? '')),
      hint: message.hint ? scope.scrub(String(message.hint)) : undefined,
      position: unchanged && message.position ? String(message.position) : undefined,
    }
  }

  /** Sosie's own error: relayed, and the request stops until Sync. */
  #refuse(report: Pick<Report, 'code' | 'message'>): never {
    this.#refused = true
    this.#write(backend.error({ severity: 'ERROR', ...report }))
    throw new Stop()
  }

  #write(buffer: Buffer): void {
    this.#socket.write(buffer)
  }
}

/** Errors whose messages never quote a value: their text comes back while rows are read. */
const VALUELESS = new Set(['57014', '57P01', '57P02', '57P03', '25001', '25006', '25P01', '25P02', '22012', '53100', '53200', '53300', '54001', '40001', '40P01'])

/** What an SQLSTATE means, from Postgres's table of error codes. */
const CONDITIONS: Record<string, string> = {
  '22000': 'data exception',
  '22001': 'string data right truncation',
  '22003': 'numeric value out of range',
  '22004': 'null value not allowed',
  '22007': 'invalid datetime format',
  '22008': 'datetime field overflow',
  '22021': 'character not in repertoire',
  '22023': 'invalid parameter value',
  '22025': 'invalid escape sequence',
  '2201B': 'invalid regular expression',
  '2202E': 'array subscript error',
  '22P02': 'invalid text representation',
  '22P05': 'untranslatable character',
  '22032': 'invalid json text',
  '0A000': 'feature not supported',
  '42804': 'datatype mismatch',
  '42846': 'cannot coerce',
  '42883': 'undefined function',
  '42704': 'undefined object',
  '42P01': 'undefined table',
}
const CLASSES: Record<string, string> = {
  '22': 'data exception',
  '42': 'syntax error or access rule violation',
  '0A': 'feature not supported',
  '23': 'integrity constraint violation',
  '54': 'program limit exceeded',
  XX: 'internal error',
}

function condition(code: string): string {
  return `${CONDITIONS[code] ?? CLASSES[code.slice(0, 2)] ?? 'error'} (${code})`
}

function columns(message: UpstreamMessage): ColumnDescription[] {
  return (message.fields as ColumnDescription[]).map((f) => ({
    name: f.name,
    tableID: f.tableID,
    columnID: f.columnID,
    dataTypeID: f.dataTypeID,
    dataTypeSize: f.dataTypeSize,
    dataTypeModifier: f.dataTypeModifier,
  }))
}

function syntax(error: unknown): Report {
  const details = (error as { sqlDetails?: { cursorPosition?: number } }).sqlDetails
  return {
    severity: 'ERROR',
    code: '42601',
    message: (error as Error).message,
    position: details?.cursorPosition !== undefined ? String(details.cursorPosition + 1) : undefined,
  }
}
