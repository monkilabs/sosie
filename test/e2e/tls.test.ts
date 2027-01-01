import { mkdtempSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TLSSocket } from 'node:tls'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { endpointCertificate } from '../../packages/sqlserver/src/certificate.js'
import { startSosie } from './sosie.js'

/** What a server answers a request for TLS with: yes, that it has none, or nothing it should. */
type Answer = 'S' | 'N' | 'E'

/**
 * The test database as another machine has it: on an address that is not this machine's loopback, behind TLS or not.
 * 0.0.0.0 is one, and connects to this machine.
 */
const HOST = '0.0.0.0'
const certificate = endpointCertificate(mkdtempSync(join(tmpdir(), 'sosie-tls-')), ['elsewhere.test'])
let answer: Answer = 'S'
/** How each connection with a start-up in it came. */
const came: ('encrypted' | 'in the clear')[] = []

const server = createServer((socket) => {
  socket.on('error', () => {})
  const relay = (from: Socket, first?: Buffer) => {
    came.push(from instanceof TLSSocket ? 'encrypted' : 'in the clear')
    const { hostname, port } = new URL(inject('upstream'))
    const to = connect(Number(port), hostname)
    to.on('error', () => from.destroy())
    from.on('error', () => to.destroy())
    if (first) to.write(first)
    from.pipe(to).pipe(from)
  }
  socket.once('data', (first: Buffer) => {
    // SSLRequest: eight bytes, the second four this number.
    if (!(first.length === 8 && first.readInt32BE(4) === 80877103)) return relay(socket, first)
    socket.write(answer)
    if (answer === 'S') relay(new TLSSocket(socket, { isServer: true, key: certificate.key, cert: certificate.cert }))
  })
})

const upstream = (settings = '', host = HOST) => {
  const url = new URL(inject('upstream'))
  url.host = `${host}:${(server.address() as { port: number }).port}`
  url.search = settings
  return url
}

beforeAll(() => new Promise<void>((done) => void server.listen(0, HOST, done)))
afterAll(() => void server.close())

/** Sosie started on it, what it warned of the connection, and how a client's own session went upstream. */
const through = async (url: URL) => {
  came.length = 0
  const sosie = await startSosie({ upstream: url })
  try {
    const client = await sosie.client()
    const { rows } = await client.query('SELECT count(*)::int AS n FROM users')
    return { rows, came: [...came], warnings: sosie.warnings.filter((w) => w.includes('encrypt')) }
  } finally {
    await sosie.close()
  }
}

describe('the connection to a database on another machine', () => {
  it('is encrypted, though the connection string does not ask for it', async () => {
    answer = 'S'
    expect(await through(upstream())).toEqual({ rows: [{ n: 40 }], came: ['encrypted', 'encrypted'], warnings: [] })
  })

  it('is made without, and told, where the database has no TLS', async () => {
    answer = 'N'
    expect(await through(upstream())).toEqual({
      rows: [{ n: 40 }],
      came: ['in the clear', 'in the clear'],
      warnings: [
        'The connection to 0.0.0.0 is not encrypted: whoever is on the network between can read the real values Sosie reads. The database has no TLS: turn it on there, or connect through a tunnel.',
      ],
    })
  })

  it('is made without, and told, where the connection string says so', async () => {
    answer = 'S'
    const { came, warnings } = await through(upstream('sslmode=disable'))
    expect(came).toEqual(['in the clear', 'in the clear'])
    expect(warnings).toEqual([expect.stringContaining('take sslmode=disable out of the connection string')])
  })

  it('stays encrypted: a server that says it has no TLS later gets no session in the clear', async () => {
    answer = 'S'
    const sosie = await startSosie({ upstream: upstream() })
    answer = 'N'
    came.length = 0
    await expect(sosie.client()).rejects.toThrow(/cannot reach its upstream database/)
    expect(came).toEqual([])
    await sosie.close()
  })

  it('is not made in the clear where the server neither takes TLS nor says that it has none', async () => {
    answer = 'E'
    came.length = 0
    await expect(startSosie({ upstream: upstream() })).rejects.toThrow(/as Sosie asked for an encrypted connection\. If the server has no TLS, sslmode=disable connects without it$/)
    expect(came).toEqual([])
  })

  it('checks the server’s certificate where the connection string asks for it, and says how to trust it', async () => {
    answer = 'S'
    await expect(startSosie({ upstream: upstream('sslmode=verify-full') })).rejects.toThrow(/does not trust it for this host\. Add sslrootcert= and the path to your provider's CA certificate/)
    const trusted = await through(upstream(`sslmode=verify-full&sslrootcert=${encodeURIComponent(certificate.caPath)}`, '127.0.0.1'))
    expect(trusted.came).toEqual(['encrypted', 'encrypted'])
  })

  it('on this machine, it is made as the connection string says, without a word', async () => {
    answer = 'S'
    expect(await through(upstream('', '127.0.0.1'))).toMatchObject({ came: ['in the clear', 'in the clear'], warnings: [] })
  })
})
