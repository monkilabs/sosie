import type { Connection, Source } from '@sosie/core'
import { loadModule } from 'pgsql-parser'
import { startEndpoint } from './endpoint.js'
import { queryTool } from './mcp.js'
import { readCatalog } from './schema.js'
import { hostOf, reason, remote, Upstream } from './upstream.js'

/** The Postgres source: a local Postgres endpoint in front of a real database, read-only, every value faked. */
export const postgres: Source = {
  kind: 'postgres',
  title: 'Postgres database',
  schemes: ['postgres:', 'postgresql:'],
  matches: (url) => url.protocol === 'postgres:' || url.protocol === 'postgresql:',
  async connect(upstream, options): Promise<Connection> {
    await loadModule()
    const host = hostOf(upstream)
    const port = upstream.searchParams.get('port') ?? (upstream.port || '5432')
    const database = decodeURIComponent(upstream.pathname.slice(1)) || decodeURIComponent(upstream.username) || 'postgres'
    const label = `${host}:${port}/${database}`
    let first
    try {
      first = await Upstream.first(upstream, { statementTimeout: options.statementTimeout }, readCatalog)
    } catch (error) {
      throw new Error(`Cannot connect to ${label}: ${reason(error, upstream)}`)
    }
    const { result: catalog, encrypted, encrypt } = first
    const counts = [`${catalog.tables} ${catalog.tables === 1 ? 'table' : 'tables'}`]
    if (catalog.views) counts.push(`${catalog.views} ${catalog.views === 1 ? 'view' : 'views'}`)
    return {
      schema: catalog.schema,
      label,
      summary: counts.join(', '),
      warnings: [
        // The one thing Sosie's fakes do not cover: the way from the database to Sosie, where every value is real.
        ...(!encrypted && remote(host)
          ? [
              `The connection to ${host} is not encrypted: whoever is on the network between can read the real values Sosie reads. ${
                encrypt === false ? 'The database has no TLS: turn it on there, or connect through a tunnel.' : 'Encryption is turned off: take sslmode=disable out of the connection string, or of PGSSLMODE.'
              }`,
            ]
          : []),
        ...(catalog.admin
          ? ['The login is a superuser or can replicate. Sosie refuses the admin functions it knows, but a read-only login is safer.']
          : []),
        ...(catalog.writable
          ? [`The login can write to ${catalog.writable} ${catalog.writable === 1 ? 'table' : 'tables'}. Sosie's session is read-only, but a read-only login is safer.`]
          : []),
        // Answers with no rows, or fewer, would look like the data: said once, here.
        ...(catalog.rowSecurity.hidden.length
          ? [
              `Row security hides every row of ${tables(catalog.rowSecurity.hidden)} from the login: no policy lets it read ${catalog.rowSecurity.hidden.length === 1 ? 'it' : 'them'}. Give the login BYPASSRLS, or a policy that lets it read.`,
            ]
          : []),
        ...(catalog.rowSecurity.limited.length
          ? [`Row security shows the login only the rows its policies allow in ${tables(catalog.rowSecurity.limited)}: Sosie's answers leave the rest out.`]
          : []),
      ],
      serve: (listen, faker) =>
        startEndpoint(listen, database, {
          upstream,
          catalog,
          faker,
          maxRows: options.maxRows,
          statementTimeout: options.statementTimeout,
          ...(encrypt !== undefined && { encrypt }),
          log: (line) => process.stderr.write(`  ! ${line}\n`),
        }),
      async close() {},
    }
  },
  tools: [queryTool],
}

/** How many tables, and the first of them by name. */
function tables(names: string[]): string {
  const shown = names.slice(0, 5).join(', ')
  return `${names.length} ${names.length === 1 ? 'table' : 'tables'} (${shown}${names.length > 5 ? ', …' : ''})`
}

export { parseArray, serializeArray } from './arrays.js'
export { analyze, parseStatements } from './guard.js'
export { buildCatalog, typeByName, typeByOid, type Catalog } from './schema.js'
