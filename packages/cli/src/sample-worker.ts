import { createServer, type Socket } from 'node:net'
import { parentPort, workerData } from 'node:worker_threads'
import { FIRST_LOOK, READER, SEED } from './sample-data.js'

/** The part of PGlite the sample uses. Not a dependency of the CLI: `sample.ts` downloads it when it is asked for. */
interface PGlite {
  exec(sql: string): Promise<unknown>
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>
  execProtocolRaw(message: Uint8Array): Promise<Uint8Array>
  dumpDataDir(compression: 'gzip'): Promise<Blob>
}

export interface SampleTask {
  /** Where PGlite's module is. */
  module: string
  /** A copy of the sample made before; without one, this worker makes it, posts it and ends. */
  copy?: Uint8Array
}

/** What the worker posts: the copy it made; or the port it serves the sample on, and the first look's real rows. */
export type SampleMessage = { copy: Uint8Array } | { port: number; rows: string[][] }

const SSL_REQUEST = 80877103
const GSS_REQUEST = 80877104
const CANCEL_REQUEST = 80877102
/** How long a client may sit in a transaction while others wait for the one database there is. */
const PATIENCE = 10_000

/**
 * The sample database, on a thread of its own: PGlite runs a statement where it is called, so a long one would hold
 * Sosie's own thread, Ctrl+C included. Ending the worker ends it.
 */
async function main({ module, copy }: SampleTask): Promise<void> {
  const { PGlite } = (await import(module)) as { PGlite: { create(options?: object): Promise<PGlite> } }
  if (!copy) {
    const db = await PGlite.create()
    await db.exec(SEED)
    const made = new Uint8Array(await (await db.dumpDataDir('gzip')).arrayBuffer())
    parentPort!.postMessage({ copy: made } satisfies SampleMessage)
    return
  }
  const db = await PGlite.create({ loadDataDir: new Blob([copy as Uint8Array<ArrayBuffer>], { type: 'application/x-gzip' }), username: READER })
  const version = await db.query('SHOW server_version')
  const rows = (await db.query(FIRST_LOOK)).rows.map((row) => Object.values(row).map(String))
  const bridge = new Bridge(db, String(version.rows[0]!.server_version))
  const server = createServer((socket) => bridge.add(socket))
  server.listen(0, '127.0.0.1', () => parentPort!.postMessage({ port: (server.address() as { port: number }).port, rows } satisfies SampleMessage))
}

/** A client of the sample: Sosie's session for one of its own clients. */
interface Client {
  id: number
  socket: Socket
  received: Buffer
  started: boolean
  /** Whole messages not run yet. */
  waiting: Buffer[]
  /** The names its prepared statements have in the database. */
  statements: Set<string>
  gone: boolean
}

/**
 * PGlite is one Postgres session. Sosie opens one per client, so theirs take turns on it: from a client's first
 * message until Postgres is ready again outside a transaction. What outlives a turn is a prepared statement, so each
 * client's have names of its own; the settings Sosie starts a session with are the same for all.
 */
class Bridge {
  readonly #db: PGlite
  readonly #version: string
  readonly #clients = new Set<Client>()
  #turn: Client | undefined
  #running = false
  #impatient: NodeJS.Timeout | undefined
  #ids = 0

  constructor(db: PGlite, version: string) {
    this.#db = db
    this.#version = version
  }

  add(socket: Socket): void {
    const client: Client = { id: ++this.#ids, socket, received: Buffer.alloc(0), started: false, waiting: [], statements: new Set(), gone: false }
    socket.on('data', (chunk: Buffer) => {
      client.received = Buffer.concat([client.received, chunk])
      this.#read(client)
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      client.gone = true
      this.#clients.add(client)
      void this.#run()
    })
  }

  /** Cut what came into messages: the start-up first, which has no type byte. */
  #read(client: Client): void {
    while (!client.started) {
      if (client.received.length < 8 || client.received.length < client.received.readInt32BE(0)) return
      const length = client.received.readInt32BE(0)
      const code = client.received.readInt32BE(4)
      client.received = client.received.subarray(length)
      if (code === SSL_REQUEST || code === GSS_REQUEST) client.socket.write('N')
      // One statement runs at a time, and holds this thread: a request to cancel it comes only once it ended.
      else if (code === CANCEL_REQUEST) return void client.socket.destroy()
      else {
        client.started = true
        client.socket.write(greeting(this.#version))
      }
    }
    while (client.received.length >= 5 && client.received.length > client.received.readInt32BE(1)) {
      const length = client.received.readInt32BE(1) + 1
      const message = client.received.subarray(0, length)
      client.received = client.received.subarray(length)
      if (message[0] === 0x58 /* X, Terminate */) return void client.socket.end()
      client.waiting.push(message)
    }
    if (client.waiting.length) {
      this.#clients.add(client)
      void this.#run()
    }
  }

  async #run(): Promise<void> {
    if (this.#running) return
    this.#running = true
    try {
      for (;;) {
        const client = this.#turn ?? this.#clients.values().next().value
        if (!client) break
        const message = client.waiting.shift()
        if (client.gone) await this.#leave(client)
        else if (message) {
          this.#turn = client
          clearTimeout(this.#impatient)
          this.#impatient = undefined
          if (await this.#send(client, message)) {
            this.#turn = undefined
            // To the back of the line, or out of it.
            this.#clients.delete(client)
            if (client.waiting.length) this.#clients.add(client)
          }
        } else {
          // In a transaction, with nothing to run: the others wait for it, but not for good.
          if (this.#clients.size > 1) this.#impatient ??= setTimeout(() => client.socket.destroy(), PATIENCE)
          break
        }
      }
    } finally {
      this.#running = false
    }
  }

  /** Run one message; true once Postgres is ready again outside a transaction. */
  async #send(client: Client, message: Buffer): Promise<boolean> {
    const named = own(message, client.id)
    if (named.parsed) {
      // An unnamed statement is replaced by the next: under a name of its own, it has to be closed first.
      if (named.unnamed && client.statements.has(named.parsed)) await this.#db.execProtocolRaw(close(named.parsed))
      client.statements.add(named.parsed)
    }
    const answer = await this.#db.execProtocolRaw(named.message)
    if (!client.gone) client.socket.write(answer)
    return readyStatus(answer) === 'I'
  }

  /** A client that left: its transaction undone, its statements closed. */
  async #leave(client: Client): Promise<void> {
    if (this.#turn === client) {
      clearTimeout(this.#impatient)
      this.#impatient = undefined
      await this.#db.execProtocolRaw(frame('S'))
      await this.#db.execProtocolRaw(frame('Q', Buffer.from('ROLLBACK\0')))
      this.#turn = undefined
    }
    for (const name of client.statements) await this.#db.execProtocolRaw(close(name))
    if (client.statements.size) await this.#db.execProtocolRaw(frame('S'))
    this.#clients.delete(client)
  }
}

function frame(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(5)
  head.write(type, 0, 'latin1')
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, body])
}

const close = (statement: string) => frame('C', Buffer.from(`S${statement}\0`))

/** The message with the prepared statement it names under a name of the client's own; and that name, if it makes one. */
export function own(message: Buffer, client: number): { message: Buffer; parsed?: string; unnamed?: boolean } {
  const type = String.fromCharCode(message[0]!)
  const body = message.subarray(5)
  // Where the statement's name starts: after the portal's in a Bind, after the kind in a Describe or a Close.
  let start: number
  if (type === 'P') start = 0
  else if (type === 'B') start = body.indexOf(0) + 1
  else if ((type === 'D' || type === 'C') && body[0] === 0x53 /* S */) start = 1
  else return { message }
  const end = body.indexOf(0, start)
  const sent = body.toString('utf8', start, end)
  const name = `${client}:${sent}`
  const renamed = frame(type, Buffer.concat([body.subarray(0, start), Buffer.from(name), body.subarray(end)]))
  return type === 'P' ? { message: renamed, parsed: name, unnamed: !sent } : { message: renamed }
}

/** The transaction status of the last ReadyForQuery in what Postgres answered: I, T or E; undefined without one. */
export function readyStatus(answer: Uint8Array): string | undefined {
  const bytes = Buffer.from(answer.buffer, answer.byteOffset, answer.byteLength)
  let status: string | undefined
  for (let at = 0; at + 5 <= bytes.length; at += bytes.readInt32BE(at + 1) + 1) {
    if (bytes[at] === 0x5a /* Z */) status = String.fromCharCode(bytes[at + 5]!)
  }
  return status
}

/** What Postgres says to a client it lets in. */
function greeting(version: string): Buffer {
  const settings = {
    server_version: version,
    server_encoding: 'UTF8',
    client_encoding: 'UTF8',
    DateStyle: 'ISO, MDY',
    IntervalStyle: 'postgres',
    TimeZone: 'UTC',
    integer_datetimes: 'on',
    standard_conforming_strings: 'on',
    default_transaction_read_only: 'on',
    in_hot_standby: 'off',
    is_superuser: 'off',
  }
  return Buffer.concat([
    frame('R', Buffer.alloc(4)),
    ...Object.entries(settings).map(([name, value]) => frame('S', Buffer.from(`${name}\0${value}\0`))),
    frame('K', Buffer.alloc(8)),
    frame('Z', Buffer.from('I')),
  ])
}

// Imported by a test, there is no task.
if ((workerData as SampleTask | null)?.module) await main(workerData as SampleTask)
