import { connect, createServer, type Socket } from 'node:net'
import mysql from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { startSosie } from './sosie.js'

/**
 * The test server as another machine has it: on an address that is not this machine's loopback. 0.0.0.0 is one, and
 * connects to this machine. Its greeting says that it has TLS, as the server's own does, or that it has none; or it
 * says so and then answers the handshake with something else.
 */
const HOST = '0.0.0.0'
let answer: 'TLS' | 'none' | 'broken' = 'TLS'
/** How each login came: after a request for TLS, a packet of 32 bytes, or at once. */
const came: ('encrypted' | 'in the clear')[] = []

const server = createServer((socket) => {
  const { hostname, port } = new URL(inject('mysqlUpstream'))
  const to = connect(Number(port), hostname)
  const over = (one: Socket, other: Socket) => one.on('error', () => other.destroy()).on('close', () => other.destroy())
  over(socket, to)
  over(to, socket)
  to.once('data', (greeting: Buffer) => {
    if (answer === 'none') {
      // The low capabilities follow the version's text, the thread's id, and eight bytes and a filler: CLIENT_SSL is 0x800.
      const at = greeting.indexOf(0, 5) + 1 + 4 + 8 + 1 + 1
      greeting[at] = greeting[at]! & ~0x08
    }
    socket.write(greeting)
    to.pipe(socket)
  })
  socket.once('data', (first: Buffer) => {
    const asks = first.readUIntLE(0, 3) === 32
    came.push(asks ? 'encrypted' : 'in the clear')
    if (asks && answer === 'broken') return void socket.end('no TLS after all')
    to.write(first)
    socket.pipe(to)
  })
})

const upstream = (query = '', host = HOST) => {
  const url = new URL(inject('mysqlUpstream'))
  url.host = `${host}:${(server.address() as { port: number }).port}`
  url.search = query
  return url.href
}

beforeAll(async () => {
  await new Promise<void>((done) => void server.listen(0, HOST, done))
  // The server remembers a login it has taken once, and then takes it without TLS and without its key.
  const url = new URL(inject('mysqlUpstream'))
  const once = await mysql.createConnection({ uri: url.href, allowPublicKeyRetrieval: true } as mysql.ConnectionOptions)
  await once.end()
})
afterAll(() => void server.close())

/** Sosie started on it, what it warned of the connection, and how each login went upstream. */
const through = async (url: string) => {
  came.length = 0
  const sosie = await startSosie({ upstream: url })
  try {
    const [rows] = await (await sosie.client()).query('SELECT COUNT(*) AS n FROM users')
    return { rows, came: [...came], warnings: sosie.warnings.filter((w) => w.includes('encrypt')) }
  } finally {
    await sosie.close()
  }
}

describe('the connection to a MySQL server on another machine', () => {
  it.each(['', 'ssl-mode=PREFERRED', 'ssl-mode=REQUIRED'])('is encrypted with "%s" in the connection string', async (query) => {
    answer = 'TLS'
    expect(await through(upstream(query))).toEqual({ rows: [{ n: 40 }], came: ['encrypted', 'encrypted'], warnings: [] })
  })

  it.each(['', 'ssl-mode=PREFERRED'])('is made without, and told, where the server has no TLS, with "%s"', async (query) => {
    answer = 'none'
    expect(await through(upstream(query))).toEqual({
      rows: [{ n: 40 }],
      came: ['in the clear', 'in the clear'],
      warnings: [
        'The connection to 0.0.0.0 is not encrypted: whoever is on the network between can read the real values Sosie reads. The database has no TLS: turn it on there, or connect through a tunnel.',
      ],
    })
  })

  it('is made without, and told, where the connection string says so', async () => {
    answer = 'TLS'
    const { came, warnings } = await through(upstream('ssl-mode=DISABLED'))
    expect(came).toEqual(['in the clear', 'in the clear'])
    expect(warnings).toEqual([expect.stringContaining('Encryption is turned off: take ssl-mode=DISABLED out of the connection string.')])
  })

  it('stays encrypted: a server that says it has no TLS later gets no session in the clear', async () => {
    answer = 'TLS'
    const sosie = await startSosie({ upstream: upstream() })
    answer = 'none'
    came.length = 0
    await expect(sosie.client().then((client) => client.query('SELECT 1'))).rejects.toThrow(/cannot reach its upstream database/)
    expect(came).toEqual([])
    await sosie.close()
  })

  it('is not made in the clear where the server says that it has TLS and then has not', async () => {
    answer = 'broken'
    came.length = 0
    await expect(startSosie({ upstream: upstream() })).rejects.toThrow(/: wrong version number, as Sosie asked for an encrypted connection\. \?ssl-mode=DISABLED connects without it$/)
    expect(came).toEqual(['encrypted'])
  })

  it('on this machine, it is made as the connection string says, without a word', async () => {
    answer = 'TLS'
    expect(await through(upstream('', '127.0.0.1'))).toMatchObject({ came: ['in the clear', 'in the clear'], warnings: [] })
    expect(await through(upstream('ssl-mode=PREFERRED', '127.0.0.1'))).toMatchObject({ came: ['encrypted', 'encrypted'], warnings: [] })
  })
})
