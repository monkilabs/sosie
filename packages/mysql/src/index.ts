import { remote, unencrypted, type Connection, type Source } from '@sosie/core'
import { startEndpoint } from './endpoint.js'
import { loadParser } from './guard.js'
import { queryTool } from './mcp.js'
import { readCatalog, type Catalog } from './schema.js'
import { first, hostOf, reason, turnedOff } from './upstream.js'

/** The MySQL source: a local MySQL endpoint in front of a real database, read-only, every value faked. */
export const mysql: Source = {
  kind: 'mysql',
  title: 'MySQL database',
  schemes: ['mysql:'],
  matches: (url) => url.protocol === 'mysql:',
  tools: [queryTool],
  async connect(upstream, options): Promise<Connection> {
    await loadParser()
    const database = decodeURIComponent(upstream.pathname.slice(1))
    const host = decodeURIComponent(upstream.hostname) || 'localhost'
    const server = hostOf(upstream)
    const label = `${host}:${upstream.port || 3306}/${database}`
    if (!database) throw new Error('Name the database in the connection string: mysql://user:password@host:3306/database.')
    let connected
    try {
      connected = await first(upstream, async (connection): Promise<{ catalog: Catalog; version: string }> => {
        const [rows] = await connection.query('SELECT VERSION() AS version')
        const version = String((rows as { version: string }[])[0]?.version ?? '')
        if (/mariadb/i.test(version)) throw new Error(`it is MariaDB ${version}; Sosie reads MySQL 8.0 and later for now`)
        if (Number(version.split('.')[0]) < 8) throw new Error(`it is MySQL ${version}; Sosie reads MySQL 8.0 and later`)
        await connection.query('SET SESSION transaction_read_only = ON')
        return { catalog: await readCatalog(async (sql) => (await connection.query(sql))[0] as never, database), version }
      })
    } catch (error) {
      throw new Error(`Cannot connect to ${label}: ${reason(error, upstream)}`)
    }
    const { result, encrypted, encrypt } = connected
    const { catalog, version } = result
    const off = turnedOff(upstream)
    const counts = [`${catalog.tables} ${catalog.tables === 1 ? 'table' : 'tables'}`]
    if (catalog.views) counts.push(`${catalog.views} ${catalog.views === 1 ? 'view' : 'views'}`)
    return {
      schema: catalog.schema,
      label,
      summary: counts.join(', '),
      warnings: [
        ...(!encrypted && remote(server)
          ? [off ? unencrypted(server, `Encryption is turned off: take ${off} out of the connection string.`) : unencrypted(server)]
          : []),
        ...(catalog.admin
          ? ['The login is an administrator, or may read files (FILE). Sosie refuses what it knows of that, but a read-only login is safer.']
          : []),
        ...(catalog.writable ? ["The login can change data. Sosie's session is read-only, but a read-only login is safer."] : []),
        ...(catalog.hiddenViews
          ? [
              `The login cannot see which tables ${catalog.hiddenViews === 1 ? '1 view reads' : `${catalog.hiddenViews} views read`} (SHOW VIEW): their columns share a table's fakes only where one table has a column of that name.`,
            ]
          : []),
      ],
      serve: (listen, faker) =>
        startEndpoint(listen, database, {
          upstream,
          catalog,
          faker,
          maxRows: options.maxRows,
          statementTimeout: options.statementTimeout,
          encrypt,
          serverVersion: version,
          log: (line) => process.stderr.write(`  ! ${line}\n`),
        }),
      async close() {},
    }
  },
}

export { analyze, loadParser, parseStatements, literalText } from './guard.js'
export { buildCatalog, enumLabels, typeOf, typeOfColumn, type Catalog } from './schema.js'
