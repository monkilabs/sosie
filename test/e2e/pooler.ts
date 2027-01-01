import { createServer, type Socket } from 'node:net'
import pg from 'pg'

/**
 * A pooler in front of a database, as many hosted ones have: it answers each client's start-up itself, and drops the
 * settings asked for there. Its connections are its own. A client keeps one while it is connected (session mode), or
 * has the next of them for each transaction, and another client has it after (transaction mode).
 */
export async function startPooler(database: string, mode: 'session' | 'transaction', size = 2) {
  const pool: Pooled[] = []
  const add = async () => {
    const client = new pg.Client({ connectionString: database, ssl: false })
    client.on('error', () => {})
    await client.connect()
    const { stream } = (client as unknown as { connection: { stream: Socket } }).connection
    const pooled: Pooled = { client, stream, received: Buffer.alloc(0) }
    stream.removeAllListeners('data')
    stream.on('data', (chunk: Buffer) => {
      pooled.user?.write(chunk)
      pooled.received = frames(Buffer.concat([pooled.received, chunk]), (type, body) => {
        if (type === 'Z' && body.toString() === 'I' && mode === 'transaction') pooled.user = undefined
      })
    })
    pool.push(pooled)
    return pooled
  }
  let turn = 0
  if (mode === 'transaction') for (let i = 0; i < size; i++) await add()

  const server = createServer((socket) => {
    let received = Buffer.alloc(0)
    let started = false
    let held: Promise<Pooled> | undefined
    const take = async (): Promise<Pooled> => {
      if (mode === 'session') return (held ??= add())
      const mine = pool.find((p) => p.user === socket)
      if (mine) return mine
      for (;;) {
        const next = pool[turn++ % pool.length]!
        if (!next.user) return next
        await new Promise((done) => setTimeout(done, 1))
      }
    }
    let queue = Promise.resolve()
    socket.on('error', () => {})
    socket.on('data', (chunk: Buffer) => {
      received = Buffer.concat([received, chunk])
      if (!started) {
        if (received.length < 8 || received.length < received.readInt32BE(0)) return
        const code = received.readInt32BE(4)
        received = received.subarray(received.readInt32BE(0))
        // Asked for TLS: it has none here.
        if (code === 80877103) return void socket.write('N')
        started = true
        socket.write(Buffer.concat([frame('R', Buffer.alloc(4)), frame('S', Buffer.from('server_version\x0016.0\0')), frame('K', Buffer.alloc(8)), frame('Z', Buffer.from('I'))]))
      }
      received = frames(received, (type, body) => {
        if (type === 'X') return void socket.end()
        queue = queue.then(async () => {
          const pooled = await take()
          pooled.user = socket
          pooled.stream.write(frame(type, body))
        })
      })
    })
  })
  await new Promise<void>((done) => void server.listen(0, '127.0.0.1', done))
  const url = new URL(database)
  url.host = `127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url,
    /** What a program that comes after on the same connections finds a setting at, on each of them. */
    async left(setting: string): Promise<string[]> {
      const values: string[] = []
      for (const { stream } of pool) {
        values.push(
          await new Promise<string>((done) => {
            let answer = Buffer.alloc(0)
            const read = (chunk: Buffer) => {
              answer = frames(Buffer.concat([answer, chunk]), (type, body) => {
                // One column: how many there are, its length, its text.
                if (type === 'D') done(body.toString('utf8', 6))
                if (type === 'Z') stream.off('data', read)
              })
            }
            stream.on('data', read)
            stream.write(frame('Q', Buffer.from(`SHOW ${setting}\0`)))
          }),
        )
      }
      return values
    },
    async close() {
      await new Promise((done) => server.close(done))
      for (const { stream } of pool) stream.destroy()
    },
  }
}

interface Pooled {
  client: pg.Client
  stream: Socket
  received: Buffer
  /** Whose it is now. */
  user?: Socket | undefined
}

function frame(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5)
  head.write(type, 0, 'latin1')
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, body])
}

/** Each whole message of what came; what is left of it. */
function frames(bytes: Buffer, each: (type: string, body: Buffer) => void): Buffer<ArrayBuffer> {
  let at = 0
  while (bytes.length - at >= 5 && bytes.length - at > bytes.readInt32BE(at + 1)) {
    const end = at + bytes.readInt32BE(at + 1) + 1
    each(String.fromCharCode(bytes[at]!), bytes.subarray(at + 5, end))
    at = end
  }
  return Buffer.from(bytes.subarray(at))
}
