import { isIP } from 'node:net'
import { remote } from '@sosie/core'
import mysql from 'mysql2'
import { createConnection, type Connection as Promised } from 'mysql2/promise'
import type { Column } from './protocol.js'

export interface UpstreamOptions {
  statementTimeout: number
  maxRows: number
  /** Whether to encrypt, where the connection string leaves it open: see first. */
  encrypt?: boolean
}

/** Modes that change how MySQL reads a statement's text: Sosie's parser reads it as MySQL does without them. */
const LEXICAL_MODES = new Set(['ANSI_QUOTES', 'NO_BACKSLASH_ESCAPES', 'PIPES_AS_CONCAT', 'ANSI', 'IGNORE_SPACE', 'HIGH_NOT_PRECEDENCE'])

/** MySQL's own values of ssl-mode. */
const MODES = ['DISABLED', 'PREFERRED', 'REQUIRED', 'VERIFY_CA', 'VERIFY_IDENTITY']

/** The server a connection string names. An IPv6 address stands in brackets in a URL, and nowhere else. */
export const hostOf = (upstream: URL): string => decodeURIComponent(upstream.hostname).replace(/^\[(.*)\]$/, '$1') || 'localhost'

/** Whether a connection string leaves it to Sosie to encrypt: it says nothing, or MySQL's word for "where you can". */
const left = (mode: string) => mode === '' || mode === 'PREFERRED'

/** What the connection string says of encryption: a mode of MySQL's, and nothing where it says nothing. */
function modeOf(upstream: URL): string {
  const mode = (upstream.searchParams.get('ssl-mode') ?? upstream.searchParams.get('sslmode') ?? '').toUpperCase()
  // One mistyped would otherwise check less than its writer meant it to, and say nothing.
  if (mode && !MODES.includes(mode)) throw new Error(`ssl-mode is one of ${MODES.join(', ')}`)
  const ssl = upstream.searchParams.get('ssl')
  if (ssl === 'true' && (left(mode) || mode === 'DISABLED')) return 'VERIFY_CA'
  return mode || (ssl === 'false' ? 'DISABLED' : '')
}

/**
 * mysql2's options from the connection string, never a password in an argument. With TLS where the string asks for it,
 * or `encrypt` does where the string leaves it open.
 *
 * Without TLS, MySQL's usual login may need the server's public key, to encrypt the password with. Somebody between
 * Sosie and the server could send a key of their own and read the password, so mysql2 (3.26 and later) asks for the
 * key only when told to. Nobody is between Sosie and a server on this machine; for any other, the connection string
 * says it, in the word MySQL's own connectors use.
 */
export function config(upstream: URL, encrypt = false): mysql.ConnectionOptions {
  const mode = modeOf(upstream)
  const host = hostOf(upstream)
  // mysql2 would compare the certificate with "localhost" instead of the address, and fail with that name.
  if (mode === 'VERIFY_IDENTITY' && isIP(host)) {
    throw new Error("ssl-mode=VERIFY_IDENTITY compares the certificate with the server's name: give its name, not its address, or use VERIFY_CA, which takes any certificate this machine trusts")
  }
  return {
    host,
    port: Number(upstream.port || 3306),
    user: decodeURIComponent(upstream.username),
    password: decodeURIComponent(upstream.password),
    database: decodeURIComponent(upstream.pathname.slice(1)) || undefined,
    charset: 'utf8mb4',
    connectTimeout: 10_000,
    multipleStatements: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    allowPublicKeyRetrieval: !remote(host) || upstream.searchParams.get('allowPublicKeyRetrieval') === 'true',
    ...((left(mode) ? encrypt : mode !== 'DISABLED') && {
      // rejectUnauthorized takes any trusted certificate, whoever's it is: verifyIdentity compares the name on it.
      ssl: { rejectUnauthorized: mode === 'VERIFY_CA' || mode === 'VERIFY_IDENTITY', verifyIdentity: mode === 'VERIFY_IDENTITY' },
    }),
  }
}

/** mysql2's code for a server that says, as it greets, that it has no TLS: the one reason to go on without. */
const NO_TLS = 'HANDSHAKE_NO_SSL_SUPPORT'

/**
 * The first connection: it runs `work`, and settles how the later ones encrypt. mysql2 sends everything in the clear
 * unless it is asked for TLS, so to another machine Sosie asks, as the mysql client does, and goes on without only where
 * the server says that it has none. It does not check the certificate: MySQL makes its own when it is set up, which no
 * machine trusts, and ssl-mode=VERIFY_IDENTITY asks for the check. Sessions then do as this one did, so nobody between
 * can have a later one sent in the clear.
 */
export async function first<T>(upstream: URL, work: (connection: Promised) => Promise<T>): Promise<{ result: T; encrypted: boolean; encrypt: boolean }> {
  const attempt = async (encrypt: boolean) => {
    const connection = await createConnection(config(upstream, encrypt))
    try {
      const { stream } = (connection as unknown as { connection: { stream: { encrypted?: boolean } } }).connection
      return { encrypted: !!stream.encrypted, encrypt, result: await work(connection) }
    } finally {
      await connection.end().catch(() => {})
    }
  }
  const mode = modeOf(upstream)
  if (!(mode === 'PREFERRED' || (mode === '' && remote(hostOf(upstream))))) return attempt(false)
  try {
    return await attempt(true)
  } catch (error) {
    if ((error as { code?: string }).code !== NO_TLS) throw error
    return attempt(false)
  }
}

/** What in a connection string turns encryption off, as it is written there. */
export const turnedOff = (upstream: URL): string | undefined =>
  modeOf(upstream) === 'DISABLED' ? (upstream.searchParams.get('ssl') === 'false' ? 'ssl=false' : 'ssl-mode=DISABLED') : undefined

/** Why a connection failed, in words for whoever wrote the connection string: mysql2's name its own options, and OpenSSL's its source. */
export function reason(error: unknown, upstream: URL): string {
  const { code = '', message, reason: why } = error as { code?: string; message: string; reason?: string }
  if (code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED') {
    const off = turnedOff(upstream)
    return (
      `this login needs TLS, which ${off ? `the connection string turns off: take ${off} out of it` : 'the server does not have: turn it on there'}. ` +
      'On a network you trust, ?allowPublicKeyRetrieval=true logs in without TLS'
    )
  }
  if (code === NO_TLS) {
    return left(modeOf(upstream))
      ? 'the server says that it has no TLS, though it had when Sosie started. Start Sosie again if that is right'
      : 'the server has no TLS, which the connection string asks for. ?ssl-mode=DISABLED connects without it, unencrypted'
  }
  // Sosie's own try, of a server that says it has TLS and then fails at it: going on without would be for anyone between to choose.
  if (code === 'HANDSHAKE_SSL_ERROR' && left(modeOf(upstream))) {
    return `${why ?? message}, as Sosie asked for an encrypted connection. ?ssl-mode=DISABLED connects without it`
  }
  return message
}

/** What a statement returned: its columns and rows, each value as the server's text bytes; or an OK. */
export interface Result {
  columns?: Column[]
  rows?: (Buffer | null)[][]
  /** Rows past the cap were read and dropped. */
  capped?: boolean
  affected?: number
  warnings: number
  info?: string
  /** The server's status flags, from an OK: whether it commits each statement, and is in a transaction. */
  status?: number
}

export interface UpstreamError {
  code: number
  sqlState: string
  message: string
  /** The server had started on the rows when it failed: its message may quote a value. */
  reading: boolean
}

/** What MySQL says of a statement stopped at its time limit; Sosie says the same of one it stops. */
export const TIMED_OUT = { code: 3024, sqlState: 'HY000', message: 'Query execution was interrupted, maximum statement execution time exceeded' }

/** How long past the time limit Sosie waits for MySQL's own (max_execution_time, for SELECT) before it stops a statement. */
const GRACE = 1000

/** One read-only session upstream, per client. */
export class Upstream {
  version = ''
  /** A KILL QUERY on its way: the next statement waits for it, so it cannot stop that one instead. */
  #killing: Promise<void> | undefined

  private constructor(
    private readonly connection: mysql.Connection,
    private readonly upstream: URL,
    private readonly options: UpstreamOptions,
  ) {}

  static async open(upstream: URL, options: UpstreamOptions): Promise<Upstream> {
    const connection = mysql.createConnection(config(upstream, options.encrypt))
    connection.on('error', () => {})
    await new Promise<void>((resolve, reject) => connection.connect((error) => (error ? reject(error) : resolve())))
    const session = new Upstream(connection, upstream, options)
    const [row] = (await session.plain('SELECT VERSION() AS v, @@SESSION.sql_mode AS mode')) as { v: string; mode: string }[]
    const modes = String(row?.mode ?? '')
      .split(',')
      .filter((m) => m && !LEXICAL_MODES.has(m.toUpperCase()))
    for (const statement of [
      `SET SESSION sql_mode = ${connection.escape(modes.join(','))}`,
      'SET SESSION transaction_read_only = ON',
      `SET SESSION max_execution_time = ${Math.floor(options.statementTimeout)}`,
      // A SELECT without a LIMIT stops one row past the cap; with one, Sosie reads and drops the rest.
      `SET SESSION sql_select_limit = ${options.maxRows + 1}`,
    ]) {
      await session.plain(statement)
    }
    session.version = String(row?.v ?? '')
    return session
  }

  /** A query with mysql2's own values: only for Sosie's own statements. */
  plain(sql: string): Promise<unknown[]> {
    return new Promise((resolve, reject) => this.connection.query(sql, (error, rows) => (error ? reject(error) : resolve(rows as unknown[]))))
  }

  /**
   * Run a statement the guard allowed, its rows as text bytes, at most the cap of them. MySQL's max_execution_time
   * stops only a SELECT; anything else (a SET with a subquery, a SHOW) Sosie stops itself, with KILL QUERY.
   */
  async run(sql: string): Promise<Result> {
    await this.#killing
    return new Promise((resolve, reject) => {
      const result: Result = { warnings: 0 }
      let failed = false
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        this.#killing = this.#kill()
      }, this.options.statementTimeout + GRACE)
      timer.unref()
      const stopped = () => reject({ ...TIMED_OUT, reading: result.columns !== undefined } satisfies UpstreamError)
      this.connection
        .query({ sql, rowsAsArray: true, typeCast: false })
        .on('fields', (fields: mysql.FieldPacket[] | undefined) => {
          // mysql2 says fields for a statement that has none too, as undefined: an OK follows.
          if (!fields) return
          result.columns = fields.map(column)
          result.rows = []
        })
        .on('result', (row: unknown) => {
          if (Array.isArray(row)) {
            if (result.rows!.length < this.options.maxRows) result.rows!.push(row as (Buffer | null)[])
            else result.capped = true
          } else {
            const header = row as mysql.ResultSetHeader
            result.affected = header.affectedRows
            result.warnings = header.warningStatus ?? 0
            result.info = header.info
            result.status = header.serverStatus
          }
        })
        .on('error', (error: mysql.QueryError & { sqlState?: string; errno?: number; fatal?: boolean }) => {
          failed = true
          clearTimeout(timer)
          if (error.fatal) return reject(error)
          if (timedOut) return stopped()
          reject({
            code: error.errno ?? 1105,
            sqlState: error.sqlState ?? 'HY000',
            message: error.message,
            reading: result.columns !== undefined,
          } satisfies UpstreamError)
        })
        .on('end', () => {
          clearTimeout(timer)
          if (failed) return
          // A statement stopped part way (SLEEP returns early) may end without an error: it is stopped all the same.
          if (timedOut) stopped()
          else resolve(result)
        })
    })
  }

  /**
   * What MySQL makes of a statement it is asked to prepare, without running it: its result columns and its
   * parameters. Sosie keeps nothing prepared upstream: it runs each execution as text.
   */
  async prepare(sql: string): Promise<{ columns: Column[]; params: Column[] }> {
    await this.#killing
    return new Promise((resolve, reject) => {
      this.connection.prepare(sql, (error, statement) => {
        if (error) {
          const e = error as mysql.QueryError & { sqlState?: string; errno?: number; fatal?: boolean }
          if (e.fatal) return reject(error)
          return reject({ code: e.errno ?? 1105, sqlState: e.sqlState ?? 'HY000', message: e.message, reading: false } satisfies UpstreamError)
        }
        const info = statement as unknown as { columns?: mysql.FieldPacket[]; parameters?: mysql.FieldPacket[] }
        const described = { columns: (info.columns ?? []).map(column), params: (info.parameters ?? []).map(column) }
        // Closed upstream, or it counts towards the whole server's cap for as long as this session lasts. mysql2 keeps
        // what prepare() made in no cache of its own since 3.25, so unprepare() would find nothing to close.
        statement.close()
        resolve(described)
      })
    })
  }

  /** Stop the statement running on this session, from a connection of its own; if that fails, end the session. */
  async #kill(): Promise<void> {
    const killer = mysql.createConnection(config(this.upstream, this.options.encrypt))
    killer.on('error', () => {})
    try {
      await new Promise<void>((resolve, reject) =>
        killer.query(`KILL QUERY ${Number(this.connection.threadId)}`, (error) => (error ? reject(error) : resolve())),
      )
    } catch {
      this.connection.destroy()
    } finally {
      killer.destroy()
    }
  }

  async end(): Promise<void> {
    await new Promise<void>((resolve) => this.connection.end(() => resolve()))
  }
}

function column(f: mysql.FieldPacket): Column {
  const field = f as mysql.FieldPacket & { columnLength?: number; characterSet?: number; orgName?: string; orgTable?: string }
  return {
    schema: field.schema ?? '',
    table: field.table ?? '',
    orgTable: field.orgTable ?? '',
    name: field.name,
    orgName: field.orgName ?? '',
    characterSet: field.characterSet ?? 33,
    length: field.columnLength ?? field.length ?? 0,
    type: field.columnType ?? field.type ?? 253,
    flags: Number(field.flags ?? 0),
    decimals: field.decimals ?? 0,
  }
}
