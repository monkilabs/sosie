import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { ConfigError, readConfig } from '@sosie/core'
import { describe, expect, it } from 'vitest'
import { init, sourceFor, sqlServerUrl, upstreamUrl } from '../src/init.js'
import { sources } from '../src/sources.js'

/** sosie init in a folder of its own, answered as a terminal would be: each answer a line. */
async function answer(lines: string[], existing?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'sosie-init-'))
  const file = join(dir, 'sosie.yml')
  if (existing !== undefined) writeFileSync(file, existing)
  const input = new PassThrough()
  const output = new PassThrough()
  let shown = ''
  output.on('data', (d) => (shown += d))
  const done = init(file, { input, output }, sources)
  // All at once, as a paste: each question reads its own line.
  input.write(lines.map((l) => `${l}\n`).join(''))
  const written = await done.catch((error: Error) => error)
  return { written, shown, file, text: existsSync(file) ? readFileSync(file, 'utf8') : undefined }
}

describe('sosie init', () => {
  it('asks for the first source, names it, and writes sosie.yml with the variable that holds it, never the string', async () => {
    const { written, shown, file, text } = await answer(['postgres://kim:s3cret@db.internal:5432/shop', '', ''])
    expect(written).toEqual({ name: 'shop', variable: 'SHOP_URL', value: 'postgres://kim:s3cret@db.internal:5432/shop' })
    expect(shown).toContain('That is a Postgres database: db.internal:5432/shop')
    expect(shown).toContain('A name for it (shop): ')
    expect(shown).toContain('The variable to keep it in (SHOP_URL): ')
    expect(shown).toContain('read -rs SHOP_URL && export SHOP_URL')
    expect(shown + text).not.toContain('s3cret')
    expect(text).toMatch(/^# Sosie: this project's sources/)
    expect(text).toContain('sources:\n  shop:\n    upstream: ${SHOP_URL}\n')
    expect(readConfig(text!, file, sources).sources).toMatchObject([{ name: 'shop', upstream: 'SHOP_URL' }])
  })

  it('takes the name and the variable given, and tells an API from a database', async () => {
    const rest = await answer(['https://billing.internal/v1', 'billing-api', 'BILLING_API_BASE'])
    expect(rest.shown).toContain('That is a REST API: billing.internal/v1')
    expect(rest.text).toContain('sources:\n  billing-api:\n    upstream: ${BILLING_API_BASE}\n')
    const graphql = await answer(['https://api.example.com/graphql', '', ''])
    expect(graphql.shown).toContain('That is a GraphQL API: api.example.com/graphql')
    expect(graphql.written).toMatchObject({ name: 'example', variable: 'EXAMPLE_URL' })
  })

  it('asks again for what it cannot read, saying why, and never quotes a string', async () => {
    const { written, shown } = await answer(['redis://kim:s3cret@cache/0', 'mysql://root@127.0.0.1:3306/crm', 'Crm!', 'crm', '1BAD', 'CRM_URL'])
    expect(written).toMatchObject({ name: 'crm', variable: 'CRM_URL' })
    expect(shown).toContain('not redis://.')
    expect(shown).toContain('A source is named in lowercase letters, digits, - and _, a letter first.')
    expect(shown).toContain('A variable is named in letters, digits and _, not a digit first.')
    expect(shown).not.toContain('s3cret')
  })

  it('gives up after three strings it cannot read, and writes nothing', async () => {
    const { written, shown, text } = await answer(['redis://kim:s3cret@cache/0', 'host=db.internal user=kim password=s3cret dbname=shop', 'ftp://files.internal/app'])
    expect((written as Error).message).toBe('Nothing written.')
    expect(shown.split("Its connection string, or the API's URL (hidden): ")).toHaveLength(4)
    expect(shown).toContain('That is not a URL. It looks like postgres://user:password@host:5432/database, or https://api.example.com/v1.')
    expect(shown).toContain('Sosie reads postgres://, postgresql://, mysql://, mongodb://, mongodb+srv://, sqlserver://, mssql://, http:// and https:// upstreams, for now; not ftp://.')
    expect(shown).not.toContain('s3cret')
    expect(text).toBeUndefined()
  })

  it('refuses a replica set’s several hosts, asking for one, and never quotes the string', async () => {
    const one = 'Give one host of the replica set, with its replicaSet option: mongodb://user:password@host:27017/database?replicaSet=rs0. The driver finds the others.'
    // With ports, no URL; without, a URL whose host is h1,h2.
    const { written, shown } = await answer(['mongodb://kim:s3cret@h1:27017,h2:27017/app?replicaSet=rs0', 'mongodb://kim:s3cret@h1,h2/app', 'mongodb://kim:s3cret@h1:27017/app?replicaSet=rs0', '', ''])
    expect(shown.split(one)).toHaveLength(3)
    expect(shown).toContain('That is a MongoDB database: h1:27017/app')
    expect(written).toEqual({ name: 'app', variable: 'APP_URL', value: 'mongodb://kim:s3cret@h1:27017/app?replicaSet=rs0' })
    expect(shown).not.toContain('s3cret')
  })

  it('suggests the kind for a name where the URL gives none: localhost, an IP, a database not named', async () => {
    for (const [url, name] of [
      ['http://localhost:3000', 'rest'],
      ['http://10.0.0.7:8080/graphql', 'graphql'],
      ['https://[fd00:ab::1]:8443/v1', 'rest'],
      ['postgres://kim@db.internal:5432', 'postgres'],
      ['mysql://root@127.0.0.1:3306/', 'mysql'],
    ] as const) {
      const { written, shown } = await answer([url, '', ''])
      expect(shown, url).toContain(`A name for it (${name}): `)
      expect(written, url).toMatchObject({ name, variable: `${name.toUpperCase()}_URL` })
    }
  })

  it('says a string with no // after its scheme is no URL, and quotes no part of it', async () => {
    // new URL() reads kim: and localhost: as schemes: the user name, or the host, would be quoted as one.
    const { written, shown } = await answer(['kim:s3cret@db.internal/shop', 'localhost:5432/shop', 'postgres://db/shop', '', ''])
    expect(written).toMatchObject({ name: 'shop' })
    expect(shown.split('That is not a URL.')).toHaveLength(3)
    expect(shown).not.toMatch(/kim|s3cret|localhost/)
  })

  it('says which characters of a password a URL cannot hold, and quotes no part of it', async () => {
    const { written, shown } = await answer(['postgres://kim:s3#cret@db/shop', 'postgres://kim:12#cret@db/shop', 'postgres://kim:s3%23cret@db/shop', '', ''])
    expect(written).toMatchObject({ name: 'shop' })
    expect(shown.split('There, write # as %23, / as %2F')).toHaveLength(3)
    expect(shown).not.toMatch(/kim|cret/)
    expect(() => upstreamUrl('postgres://kim:s/3cret@db/shop')).toThrow('write # as %23')
    expect(upstreamUrl('https://api.example.com/v1#a').host).toBe('api.example.com')
  })

  it('stops when a string is pasted where a name is asked for, as it is on the screen', async () => {
    const { written, text } = await answer(['postgres://kim@db/shop', 'postgres://kim:s3cret@db/shop'])
    expect((written as Error).message).toContain('it is on your screen now: clear it. Nothing was written.')
    expect((written as Error).message).not.toContain('s3cret')
    expect(text).toBeUndefined()
  })

  it('writes an empty sosie.yml as a new one, with its header', async () => {
    for (const existing of ['', '\n  \n']) {
      const { text } = await answer(['postgres://db/app', '', ''], existing)
      expect(text).toMatch(/^# Sosie: this project's sources/)
      expect(text).toContain('\nsources:\n  app:\n    upstream: ${APP_URL}\n')
    }
  })

  it('adds the source to a sosie.yml that names none yet, its rules kept', async () => {
    const { text, file } = await answer(['postgres://db/app', '', ''], 'pass:\n  - orders.status\n')
    expect(text).toBe('pass:\n  - orders.status\n\nsources:\n  app:\n    upstream: ${APP_URL}\n')
    expect(readConfig(text!, file, sources)).toMatchObject({ rules: { pass: ['orders.status'] }, sources: [{ name: 'app' }] })
  })

  it('ends the last line of a sosie.yml that has no newline there before adding the source', async () => {
    const { text } = await answer(['postgres://db/app', '', ''], 'pass:\n  - orders.status')
    expect(text).toBe('pass:\n  - orders.status\n\nsources:\n  app:\n    upstream: ${APP_URL}\n')
  })

  it('leaves a sosie.yml that names its sources as it is', async () => {
    const existing = 'sources:\n  shop:\n    upstream: ${SHOP_URL}\n'
    const { written, text } = await answer([], existing)
    expect((written as Error).message).toBe('sosie.yml names its sources already: shop. Add another under sources:.')
    expect(text).toBe(existing)
  })

  it('says of a sources key with none under it what starting Sosie says, and writes no second one', async () => {
    for (const existing of ['sources:\n', 'sources: {}\n']) {
      const { written, text, file } = await answer([], existing)
      expect(text).toBe(existing)
      // A problem in sosie.yml, as starting says: exit 1, not a usage error.
      expect(written).toBeInstanceOf(ConfigError)
      let started: unknown
      try {
        readConfig(existing, file, sources)
      } catch (error) {
        started = error
      }
      expect([(written as Error).message]).toEqual((started as ConfigError).problems)
    }
  })

  it('tells what else is wrong in a sosie.yml with no sources key, a misspelt one among it, and writes nothing', async () => {
    const existing = 'sourcs:\n  app:\n    upstream: ${APP_URL}\n'
    const { written, text } = await answer(['postgres://db/app', '', ''], existing)
    expect(written).toBeInstanceOf(ConfigError)
    // Not that it names no sources, or to run sosie init: that is what was run.
    expect((written as ConfigError).problems).toEqual(['sosie.yml: sourcs is not a key. Did you mean sources? Keys: sources, pass, format, references, host, max-rows, timeout.'])
    expect(text).toBe(existing)
  })
})

describe('the source for an upstream', () => {
  it('is the kind’s, which must read the URL’s scheme', () => {
    expect(sourceFor(new URL('https://shop.internal/api'), 'graphql', sources).kind).toBe('graphql')
    expect(() => sourceFor(new URL('postgres://db/app'), 'graphql', sources)).toThrow(new Error('A graphql source reads http:// or https:// upstreams, not postgres://.'))
    expect(() => sourceFor(new URL('mongodb://db/app'), 'postgres', sources)).toThrow(new Error('A postgres source reads postgres:// or postgresql:// upstreams, not mongodb://.'))
  })
})

describe('a SQL Server connection string', () => {
  it.each([
    ['ADO.NET', 'Server=tcp:db.internal,1433;Database=app;User Id=kim;Password="s3cr;t=x";Encrypt=True;TrustServerCertificate=True'],
    ['ODBC', 'Driver={ODBC Driver 18 for SQL Server};Server=db.internal,1433;Database=app;UID=kim;PWD={s3cr;t=x};TrustServerCertificate=yes;Encrypt=yes'],
    ['JDBC', 'jdbc:sqlserver://db.internal:1433;databaseName=app;user=kim;password={s3cr;t=x};encrypt=true;trustServerCertificate=true'],
    ['Prisma', 'sqlserver://db.internal:1433;database=app;user=kim;password={s3cr;t=x};encrypt=true;trustServerCertificate=true'],
  ])('reads %s’s as the URL it stands for', (_, text) => {
    const url = upstreamUrl(text)
    expect(url.protocol).toBe('sqlserver:')
    expect(url.host).toBe('db.internal:1433')
    expect(url.pathname).toBe('/app')
    expect(decodeURIComponent(url.username)).toBe('kim')
    expect(decodeURIComponent(url.password)).toBe('s3cr;t=x')
    expect(url.searchParams.get('trustServerCertificate')).toBe('true')
    expect(sourceFor(url, undefined, sources).kind).toBe('sqlserver')
  })

  it('reads a quoted value as ADO.NET does, and the default port where none is given', () => {
    const url = sqlServerUrl(`Data Source=localhost;Initial Catalog=app;User ID=sa;Password="it's ""quoted"""`)!
    expect(url.port).toBe('1433')
    expect(decodeURIComponent(url.password)).toBe(`it's "quoted"`)
  })

  it('leaves a URL as it is, and asks a named instance for its port, quoting nothing', () => {
    expect(sqlServerUrl('sqlserver://kim:secret@db:1433/app')).toBeUndefined()
    const named = 'Server=db\\SQLEXPRESS;Database=app;User Id=kim;Password=secret'
    expect(() => upstreamUrl(named)).toThrow(/^Give the named instance's port/)
    expect(() => upstreamUrl(named)).not.toThrow(/secret/)
  })
})

describe('the sample, where it can start instead', () => {
  /** What starting Sosie without a sosie.yml asks, answered with these lines. */
  async function first(lines: string[], sample: boolean) {
    const file = join(mkdtempSync(join(tmpdir(), 'sosie-init-')), 'sosie.yml')
    const input = new PassThrough()
    const output = new PassThrough()
    let shown = ''
    output.on('data', (d) => (shown += d))
    const done = init(file, { input, output }, sources, { sample })
    input.write(lines.map((l) => `${l}\n`).join(''))
    return { written: await done.catch((error: Error) => error), shown, wrote: existsSync(file) }
  }

  it('is offered, and asked for by Enter alone, which writes nothing', async () => {
    const { written, shown, wrote } = await first([''], true)
    expect(shown).toContain('Just looking? Press Enter, and Sosie starts on a sample database instead.')
    expect(written).toBeUndefined()
    expect(wrote).toBe(false)
  })

  it('does not stand in the way of a connection string', async () => {
    const { written, wrote } = await first(['postgres://kim@db.internal/shop', '', ''], true)
    expect(written).toMatchObject({ name: 'shop' })
    expect(wrote).toBe(true)
  })

  it('is not offered by sosie init, whose Enter alone is no URL', async () => {
    const { written, shown } = await first(['', '', ''], false)
    expect(shown).not.toContain('Just looking?')
    expect((written as Error).message).toBe('Nothing written.')
  })
})
