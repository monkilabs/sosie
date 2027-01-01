import { mkdtempSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TLSSocket } from 'node:tls'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { endpointCertificate } from '../../../packages/sqlserver/src/certificate.js'
import { startSosie } from './sosie.js'

/**
 * The test server as another machine has it: on an address that is not this machine's loopback. 0.0.0.0 is one, and
 * connects to this machine. It takes TLS beside connections without, as a server with preferTLS; has none, and closes
 * the connection on a handshake, as mongod does; or answers one with something else.
 */
const HOST = '0.0.0.0'
const certificate = endpointCertificate(mkdtempSync(join(tmpdir(), 'sosie-mongodb-tls-')), ['elsewhere.test'])
let answer: 'TLS' | 'none' | 'broken' = 'TLS'
/** How connections with a message in them came. */
const came = new Set<'encrypted' | 'in the clear'>()

const server = createServer((socket) => {
  socket.on('error', () => {})
  const relay = (from: Socket, first: Buffer) => {
    came.add(from instanceof TLSSocket ? 'encrypted' : 'in the clear')
    const to = connect(Number(new URL(inject('mongodbUpstream')).port), '127.0.0.1')
    to.on('error', () => from.destroy())
    from.on('error', () => to.destroy())
    to.write(first)
    from.pipe(to).pipe(from)
  }
  socket.once('data', (first: Buffer) => {
    // A ClientHello starts with 0x16, a handshake's record; a message of MongoDB's with its length.
    if (first[0] !== 0x16 || first[1] !== 3) return relay(socket, first)
    if (answer === 'none') return void socket.destroy()
    if (answer === 'broken') return void socket.end('no TLS after all')
    socket.pause()
    socket.unshift(first)
    const secure = new TLSSocket(socket, { isServer: true, key: certificate.key, cert: certificate.cert })
    secure.on('error', () => {})
    secure.once('data', (message: Buffer) => relay(secure, message))
  })
})

const upstream = (query = '', host = HOST) => {
  const url = new URL(inject('mongodbUpstream'))
  url.host = `${host}:${(server.address() as { port: number }).port}`
  url.search = query
  return url.href
}

beforeAll(() => new Promise<void>((done) => void server.listen(0, HOST, done)))
afterAll(() => void server.close())

/** Sosie started on it, what it warned of the connection, and how its connections went upstream. */
const through = async (url: string) => {
  came.clear()
  const sosie = await startSosie({ upstream: url })
  try {
    const n = await (await sosie.client()).db(sosie.database).collection('users').countDocuments()
    return { n, came: [...came], warnings: sosie.warnings.filter((w) => w.includes('encrypt')) }
  } finally {
    await sosie.close()
  }
}

describe('the connection to a MongoDB server on another machine', () => {
  it('is encrypted, though the connection string does not ask for it', async () => {
    answer = 'TLS'
    expect(await through(upstream())).toEqual({ n: 40, came: ['encrypted'], warnings: [] })
  })

  it('is made without, and told, where the server has no TLS', async () => {
    answer = 'none'
    expect(await through(upstream())).toEqual({
      n: 40,
      came: ['in the clear'],
      warnings: [
        'The connection to 0.0.0.0 is not encrypted: whoever is on the network between can read the real values Sosie reads. The database has no TLS: turn it on there, or connect through a tunnel.',
      ],
    })
  })

  it.each([
    ['tls=false', 'Encryption is turned off: take tls=false out of the connection string.'],
    ['ssl=false', 'Encryption is turned off: take ssl=false out of the connection string.'],
    // Says how to check a certificate, and not to ask for one: the driver then asks for none.
    ['tlsAllowInvalidHostnames=true', 'Add tls=true to the connection string.'],
  ])('is made without, and told, where the connection string says so with %s', async (query, advice) => {
    answer = 'TLS'
    const { came, warnings } = await through(upstream(query))
    expect(came).toEqual(['in the clear'])
    expect(warnings).toEqual([expect.stringContaining(advice)])
  })

  it('is not made in the clear where the server neither takes TLS nor closes the connection', async () => {
    answer = 'broken'
    came.clear()
    await expect(startSosie({ upstream: upstream() })).rejects.toThrow(/: wrong version number, as Sosie asked for an encrypted connection\. If the server has no TLS, tls=false connects without it$/)
    expect([...came]).toEqual([])
  })

  it('checks the server’s certificate where the connection string asks for it', async () => {
    answer = 'TLS'
    const trusted = await through(upstream(`tls=true&tlsCAFile=${encodeURIComponent(certificate.caPath)}`, 'localhost'))
    expect(trusted).toEqual({ n: 40, came: ['encrypted'], warnings: [] })
  })

  it('on this machine, it is made as the connection string says, without a word', async () => {
    answer = 'TLS'
    expect(await through(upstream('', '127.0.0.1'))).toEqual({ n: 40, came: ['in the clear'], warnings: [] })
  })
})
