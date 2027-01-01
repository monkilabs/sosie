import { connect, isIPv4 } from 'node:net'
import pg from 'pg'
import { LocalSettings, settings } from './settings.js'

/** A message from the upstream server, as pg's protocol parser reads it. */
export interface UpstreamMessage {
  name: string
  [key: string]: unknown
}

/** pg's internal connection: the protocol writer this file drives. */
interface PgConnection {
  parse(query: { name: string; text: string; types: number[] }): void
  bind(config: { portal: string; statement: string; values: (string | Buffer | null)[]; binary: boolean }): void
  describe(message: { type: 'S' | 'P'; name: string }): void
  execute(config: { portal: string; rows: number }): void
  close(message: { type: 'S' | 'P'; name: string }): void
  sync(): void
  flush(): void
  on(event: string, listener: (...args: never[]) => void): void
  removeAllListeners(event: string): void
}

/** Messages pg's Client handles itself; the relay takes them over once connected. */
const CLIENT_EVENTS = [
  'rowDescription',
  'dataRow',
  'portalSuspended',
  'emptyQuery',
  'commandComplete',
  'parseComplete',
  'copyInResponse',
  'copyData',
  'notification',
  'readyForQuery',
  'errorMessage',
  'notice',
]

export interface UpstreamOptions {
  statementTimeout: number
  /** Whether to encrypt, where neither the connection string nor the environment says: see Upstream.first. */
  encrypt?: boolean
}

/** Connection-string parameters pg sends as start-up settings, which Postgres applies after `options`. */
const STARTUP_SETTINGS = ['statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout', 'client_encoding', 'replication']

/**
 * A read-only session: set at start-up, where a statement cannot undo it
 * without the guard seeing. Settings in the connection string's own
 * `options` are kept, before Sosie's, so Sosie's win; start-up settings in
 * the connection string, which Postgres would apply after Sosie's, are dropped.
 * Where the server does not take them so, each transaction sets them: see LocalSettings.
 */
export function config(upstream: URL, { statementTimeout, encrypt }: UpstreamOptions): pg.ClientConfig {
  const url = new URL(upstream.href)
  const own = url.searchParams.get('options') ?? ''
  for (const name of ['options', ...STARTUP_SETTINGS]) url.searchParams.delete(name)
  const options = [own, ...[...settings(statementTimeout)].map(([name, value]) => `-c ${name}=${value.replaceAll(' ', '')}`)]
  return {
    connectionString: url.href,
    options: options.join(' ').trim(),
    application_name: 'sosie',
    connectionTimeoutMillis: 10_000,
    ...(encrypt !== undefined && { ssl: encrypt ? { rejectUnauthorized: false } : false }),
  }
}

/** The host a connection string names, as pg reads it: a name, an address, or a folder with a socket in it. */
export function hostOf(upstream: URL): string {
  const named = upstream.searchParams.get('host') || decodeURIComponent(upstream.hostname)
  return named.replace(/^\[(.*)\]$/, '$1') || process.env.PGHOST || 'localhost'
}

/** Whether a host is another machine: what goes to this one, or through a socket, crosses no network. */
export const remote = (host: string) => !(host.startsWith('/') || host.toLowerCase() === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.')))

/** What in a connection string says how pg encrypts. */
const TLS_SETTINGS = ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'sslnegotiation']
const saysTls = (upstream: URL) => TLS_SETTINGS.some((name) => upstream.searchParams.has(name)) || !!process.env.PGSSLMODE

/** What pg says when the server answers that it has no TLS: the one reason to go on without it. */
const NO_TLS = 'The server does not support SSL connections'

/** What Node and OpenSSL say of a certificate they do not take. */
const CERTIFICATE = /^(SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_\w+|CERT_\w+|ERR_TLS_CERT_ALTNAME_INVALID|HOSTNAME_MISMATCH|INVALID_CA)$/

/** Why a connection failed, with what to change in the connection string where it is about encryption. */
export function reason(error: unknown, upstream: URL): string {
  const { code = '', message } = error as { code?: string; message: string }
  if (message === NO_TLS) return 'the server has no TLS, which the connection string asks for. sslmode=disable connects without it, unencrypted'
  if (CERTIFICATE.test(code)) {
    return (
      `${message}. The connection string asks Sosie to check the server's certificate, and this machine does not trust it for this host. ` +
      "Add sslrootcert= and the path to your provider's CA certificate. sslmode=no-verify encrypts without checking who answers"
    )
  }
  // Sosie's own try, of a server that neither takes TLS nor says so: going on without would be for anyone between to choose.
  if (remote(hostOf(upstream)) && !saysTls(upstream) && (/^(EPROTO|ERR_SSL_\w+)$/.test(code) || /establishing an SSL connection|terminated unexpectedly/.test(message))) {
    return `${message}, as Sosie asked for an encrypted connection. If the server has no TLS, sslmode=disable connects without it`
  }
  return message
}

/** Whether a session runs with Sosie's settings because it started with them: no reset undoes those. */
async function started(client: pg.Client, statementTimeout: number): Promise<boolean> {
  const wanted = settings(statementTimeout)
  const { rows } = await client.query<{ name: string; setting: string }>(
    "SELECT name, setting FROM pg_catalog.pg_settings WHERE source OPERATOR(pg_catalog.=) 'client'",
  )
  const taken = new Map(rows.map(({ name, setting }) => [name, setting]))
  return [...wanted].every(([name, value]) => taken.get(name) === value)
}

/**
 * One read-only session upstream, per client. pg's Client connects it (TLS,
 * passwords, SCRAM); after that, Sosie speaks the protocol on it message by
 * message, so it can relay the extended protocol as the client drives it.
 */
export class Upstream {
  readonly #client: pg.Client
  readonly #con: PgConnection
  readonly #queue: UpstreamMessage[] = []
  #waiting: { resolve: (m: UpstreamMessage) => void; reject: (e: Error) => void } | undefined
  #failure: Error | undefined

  private constructor(
    client: pg.Client,
    readonly parameters: Map<string, string>,
    /** What each transaction has to set, in a session that did not start with Sosie's settings. */
    readonly local: LocalSettings | undefined,
  ) {
    this.#client = client
    this.#con = (client as unknown as { connection: PgConnection }).connection
    for (const event of CLIENT_EVENTS) this.#con.removeAllListeners(event)
    this.#con.on('message', (message: UpstreamMessage) => this.#push(message))
    client.on('error', (error) => this.#fail(error))
    client.on('end', () => this.#fail(new Error('The upstream database closed the connection.')))
  }

  static async open(upstream: URL, options: UpstreamOptions): Promise<Upstream> {
    const client = new pg.Client(config(upstream, options))
    const parameters = new Map<string, string>()
    ;(client as unknown as { connection: PgConnection }).connection.on(
      'parameterStatus',
      (m: { parameterName: string; parameterValue: string }) => parameters.set(m.parameterName, m.parameterValue),
    )
    client.on('error', () => {})
    await client.connect()
    try {
      return new Upstream(client, parameters, (await started(client, options.statementTimeout)) ? undefined : new LocalSettings(options.statementTimeout))
    } catch (error) {
      await client.end().catch(() => {})
      throw error
    }
  }

  /**
   * The first connection: it runs `work`, and settles how the later ones encrypt. A connection string that says nothing
   * of TLS would make pg send everything in the clear, so to another machine Sosie asks for TLS, and goes on without it
   * only where the server answers that it has none. It does not check the certificate: many providers sign their own,
   * and the string asks for the check (sslmode=verify-full). Sessions then do as this one did, so nobody between can
   * have a later one sent in the clear.
   */
  static async first<T>(upstream: URL, options: UpstreamOptions, work: (client: pg.Client) => Promise<T>): Promise<{ result: T; encrypted: boolean; encrypt?: boolean }> {
    const attempt = async (encrypt?: boolean) => {
      let encrypted = false
      const result = await Upstream.query(upstream, { ...options, ...(encrypt !== undefined && { encrypt }) }, (client) => {
        encrypted = !!(client as unknown as { connection: { stream: { encrypted?: boolean } } }).connection.stream.encrypted
        return work(client)
      })
      return { result, encrypted, ...(encrypt !== undefined && { encrypt }) }
    }
    if (!remote(hostOf(upstream)) || saysTls(upstream)) return attempt()
    try {
      return await attempt(true)
    } catch (error) {
      if ((error as Error).message !== NO_TLS) throw error
      return attempt(false)
    }
  }

  /** Run a plain query with pg's own machinery: only before the relay starts, for schema reading. */
  static async query<T>(upstream: URL, options: UpstreamOptions, work: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client(config(upstream, options))
    client.on('error', () => {})
    await client.connect()
    try {
      return await work(client)
    } finally {
      await client.end().catch(() => {})
    }
  }

  get processID(): number {
    return (this.#client as unknown as { processID: number }).processID
  }

  get secretKey(): number {
    return (this.#client as unknown as { secretKey: number }).secretKey
  }

  parse(name: string, text: string, types: number[]): void {
    this.#con.parse({ name, text, types })
  }

  bind(portal: string, statement: string, values: (string | Buffer | null)[]): void {
    this.#con.bind({ portal, statement, values, binary: false })
  }

  describe(type: 'S' | 'P', name: string): void {
    this.#con.describe({ type, name })
  }

  execute(portal: string, rows: number): void {
    this.#con.execute({ portal, rows })
  }

  close(type: 'S' | 'P', name: string): void {
    this.#con.close({ type, name })
  }

  sync(): void {
    this.#con.sync()
  }

  flush(): void {
    this.#con.flush()
  }

  /** The next message from upstream. */
  next(): Promise<UpstreamMessage> {
    const message = this.#queue.shift()
    if (message) return Promise.resolve(message)
    if (this.#failure) return Promise.reject(this.#failure)
    return new Promise((resolve, reject) => (this.#waiting = { resolve, reject }))
  }

  /** Ask the server to cancel the running statement, on a connection of its own. */
  cancel(): void {
    const { host, port } = this.#client as unknown as { host: string; port: number }
    const request = Buffer.alloc(16)
    request.writeInt32BE(16, 0)
    request.writeInt32BE(80877102, 4)
    request.writeInt32BE(this.processID, 8)
    request.writeInt32BE(this.secretKey, 12)
    const socket = host.startsWith('/') ? connect(`${host}/.s.PGSQL.${port}`) : connect(port, host)
    socket.on('connect', () => socket.end(request))
    socket.on('error', () => {})
  }

  async end(): Promise<void> {
    await this.#client.end().catch(() => {})
  }

  #push(message: UpstreamMessage): void {
    const waiting = this.#waiting
    if (waiting) {
      this.#waiting = undefined
      waiting.resolve(message)
    } else this.#queue.push(message)
  }

  #fail(error: Error): void {
    this.#failure ??= error
    const waiting = this.#waiting
    this.#waiting = undefined
    waiting?.reject(this.#failure)
  }
}
