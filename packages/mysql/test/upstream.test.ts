import { createServer, type AddressInfo, type Server } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { mysql } from '../src/index.js'
import { config } from '../src/upstream.js'

describe('the login without TLS', () => {
  const allowed = (url: string) => config(new URL(url)).allowPublicKeyRetrieval

  it.each(['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '[::1]'])('asks a server on this machine, %s, for its key', (host) => {
    expect(allowed(`mysql://reader:secret@${host}:3306/app`)).toBe(true)
  })

  it.each(['db.internal', '10.0.0.5', '127.0.0.1.example.com', 'localhost.example.com', '127.999.0.1', '[::2]'])(
    'does not ask %s for it, across a network',
    (host) => {
      expect(allowed(`mysql://reader:secret@${host}:3306/app`)).toBe(false)
      expect(allowed(`mysql://reader:secret@${host}:3306/app?allowPublicKeyRetrieval=false`)).toBe(false)
    },
  )

  it('asks any server for it when the connection string says so', () => {
    expect(allowed('mysql://reader:secret@db.internal:3306/app?allowPublicKeyRetrieval=true')).toBe(true)
  })
})

describe('ssl-mode', () => {
  const ssl = (query: string, host = 'db.internal') => config(new URL(`mysql://reader:secret@${host}:3306/app${query}`)).ssl

  it.each([
    ['REQUIRED', { rejectUnauthorized: false, verifyIdentity: false }],
    ['VERIFY_CA', { rejectUnauthorized: true, verifyIdentity: false }],
    ['VERIFY_IDENTITY', { rejectUnauthorized: true, verifyIdentity: true }],
    ['verify_identity', { rejectUnauthorized: true, verifyIdentity: true }],
  ])('%s checks what it says of the certificate', (mode, expected) => {
    expect(ssl(`?ssl-mode=${mode}`)).toEqual(expected)
  })

  it('is no TLS when absent, DISABLED or PREFERRED', () => {
    for (const query of ['', '?ssl-mode=DISABLED', '?ssl-mode=PREFERRED']) expect(ssl(query)).toBeUndefined()
  })

  it.each(['VERIFY-IDENTITY', 'verify-full', 'require'])('refuses %s, which is no mode of MySQL, and names those that are', (mode) => {
    expect(() => ssl(`?ssl-mode=${mode}`)).toThrow('ssl-mode is one of DISABLED, PREFERRED, REQUIRED, VERIFY_CA, VERIFY_IDENTITY')
  })

  it.each(['10.0.0.5', '127.0.0.1', '[::1]'])('refuses VERIFY_IDENTITY to an address, %s, which no name can be compared with', (host) => {
    expect(() => ssl('?ssl-mode=VERIFY_IDENTITY', host)).toThrow("give its name, not its address, or use VERIFY_CA")
    expect(ssl('?ssl-mode=VERIFY_CA', host)).toBeDefined()
  })
})

it('gives the driver an IPv6 address without its brackets', () => {
  expect(config(new URL('mysql://reader:secret@[::1]:3306/app')).host).toBe('::1')
})

describe('a server that wants the whole login', () => {
  let server: Server | undefined
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())))

  /** MySQL 8 to a login it does not remember: it greets, then answers the password's hash with "send all of it". */
  async function start(): Promise<{ port: number; asked: () => boolean }> {
    let asked = false
    const packet = (sequence: number, body: Buffer) => Buffer.concat([Buffer.from([body.length, body.length >> 8, 0, sequence]), body])
    const plugin = 'caching_sha2_password\0'
    const greeting = Buffer.concat([
      Buffer.from([10]), Buffer.from('8.4.0\0'), Buffer.from([1, 0, 0, 0]), Buffer.from('12345678\0'),
      Buffer.from([0xff, 0xf7, 45, 2, 0, 0xff, 0xdf, 21]), Buffer.alloc(10), Buffer.from('123456789012\0'), Buffer.from(plugin),
    ])
    server = createServer((socket) => {
      socket.on('error', () => {})
      let step = 0
      socket.on('data', () => {
        if (step++ === 0) socket.write(packet(2, Buffer.from([1, 4])))
        else {
          asked = true
          socket.destroy()
        }
      })
      socket.write(packet(0, greeting))
    })
    await new Promise<void>((resolve) => server!.listen(0, '0.0.0.0', resolve))
    return { port: (server.address() as AddressInfo).port, asked: () => asked }
  }
  const failure = (url: string) =>
    mysql.connect(new URL(url), { maxRows: 10, statementTimeout: 1000 } as never).then(
      () => 'connected',
      (error: Error) => error.message,
    )

  // 0.0.0.0 reaches this machine too, and is none of the names Sosie knows as its own: it stands for a server elsewhere.
  it('gets no request for its key across a network, and Sosie says how to connect', async () => {
    const { port, asked } = await start()
    const message = await failure(`mysql://reader:secret@0.0.0.0:${port}/app`)
    expect(message).toContain(`Cannot connect to 0.0.0.0:${port}/app: this login needs TLS.`)
    expect(message).toContain('?ssl-mode=VERIFY_IDENTITY')
    expect(message).toContain('?allowPublicKeyRetrieval=true')
    expect(message).not.toContain('secret')
    expect(asked()).toBe(false)
  })

  it.each(['127.0.0.1:PORT/app', '0.0.0.0:PORT/app?allowPublicKeyRetrieval=true'])('is asked for its key at %s', async (at) => {
    const { port, asked } = await start()
    expect(await failure(`mysql://reader:secret@${at.replace('PORT', String(port))}`)).not.toContain('needs TLS')
    expect(asked()).toBe(true)
  })
})
