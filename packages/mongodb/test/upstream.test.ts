import { MongoNetworkError, MongoServerError } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { connect, inTheClear, reason } from '../src/upstream.js'

const url = (string: string) => new URL(string)

describe('encryption', () => {
  it('is as the connection string says, where it says', async () => {
    const way = async (string: string) => {
      const { client, ...rest } = await connect(url(string))
      await client.close()
      return rest
    }
    expect(await way('mongodb://db.internal/app?tls=true')).toEqual({ encrypted: true, asked: false })
    expect(await way('mongodb://db.internal/app?SSL=true')).toEqual({ encrypted: true, asked: false })
    expect(await way('mongodb://db.internal/app?tls=false')).toEqual({ encrypted: false, asked: false })
    expect(await way('mongodb+srv://cluster.example.net/app')).toEqual({ encrypted: true, asked: false })
    expect(await way('mongodb+srv://cluster.example.net/app?tls=false')).toEqual({ encrypted: false, asked: false })
    // Nobody is between Sosie and this machine, and a proxy's server is not Sosie's to ask.
    for (const host of ['localhost', '127.0.0.1:27018', '[::1]', '%2Ftmp%2Fmongodb-27017.sock']) expect(await way(`mongodb://${host}/app`)).toEqual({ encrypted: false, asked: false })
    expect(await way('mongodb://db.internal/app?proxyHost=proxy.internal')).toEqual({ encrypted: false, asked: false })
  })

  it('says what in the connection string leaves it off', () => {
    expect(inTheClear(url('mongodb://db.internal/app?TLS=false'))).toBe('Encryption is turned off: take TLS=false out of the connection string.')
    expect(inTheClear(url('mongodb://db.internal/app?tlsCAFile=ca.pem'))).toBe('Add tls=true to the connection string.')
  })

  it('says what to change where the encryption Sosie asked for fails, and leaves any other error as it is', () => {
    const lost = new MongoNetworkError('read ECONNRESET')
    expect(reason(lost, true)).toMatch(/^read ECONNRESET, as Sosie asked for an encrypted connection\. .*tlsCertificateKeyFile=.*tls=false/)
    expect(reason(lost, false)).toBe('read ECONNRESET')
    expect(reason(new MongoNetworkError('getaddrinfo ENOTFOUND db-1.internal'), true)).toBe('getaddrinfo ENOTFOUND db-1.internal')
    expect(reason(new MongoServerError({ message: 'Authentication failed.' }), true)).toBe('Authentication failed.')
  })
})
