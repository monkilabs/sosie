# Sosie: low-level design

How Sosie is built. The [high-level design](hld.md) says why.

## Stack

Current versions as of October 2026.

| Need | Choice |
| --- | --- |
| Runtime | Node 26, the LTS line from 28 October 2026 (supported until April 2029). `engines` also allows Node 24, supported until April 2028, so `npx @sosie/cli` runs on machines that have not moved yet. Node 22 is out: its support ends in April 2027 |
| Language and tests | TypeScript 7, Vitest 5 |
| Mapping store | `node:sqlite`, built into Node: no native build |
| Fake values | [`@faker-js/faker`](https://github.com/faker-js/faker) 10, seeded per value |
| MCP | [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) 1.32, with [`zod`](https://zod.dev) 4.6 for the tools' inputs |
| Config | [`yaml`](https://github.com/eemeli/yaml) 2.9 |
| Postgres source: wire protocol | Sosie's own, in `protocol.ts` and `session.ts`: the server side of protocol 3.0, about 800 lines |
| Postgres source: upstream | [`pg`](https://github.com/brianc/node-postgres) 8.23 connects (TLS, passwords, SCRAM); Sosie then drives its connection message by message |
| Postgres source: SQL | [`pgsql-parser`](https://github.com/constructive-io/pgsql-parser) 18: Postgres's own parser compiled to WebAssembly, parse and print |
| GraphQL source | [`graphql`](https://github.com/graphql/graphql-js) 17: parsing, validation and introspection, as the API's own server does them |
| MySQL source: upstream | [`mysql2`](https://github.com/sidorares/node-mysql2) 3.27, each value read as the server's text bytes |
| MongoDB source: upstream | [`mongodb`](https://github.com/mongodb/node-mongodb-native) 7.10, the official driver; [`bson`](https://github.com/mongodb/js-bson) 7.4, each value read in its own BSON type |
| SQL Server source: TDS | Sosie's own, both sides: the server side for clients and the client side upstream, with TDS's TLS (TLS 1.2 inside PRELOGIN packets, or TDS 8's TLS first), about 2,600 lines. The endpoint's certificate is DER that `certificate.ts` writes and `node:crypto` signs |
| SQL Server source: SQL | The same sqlparser, its T-SQL dialect |
| MySQL source: SQL | [`@guanmingchiu/sqlparser-ts`](https://github.com/guan404ming/sqlparser-ts) 0.63, pinned: the MySQL dialect of [sqlparser](https://github.com/apache/datafusion-sqlparser-rs) compiled to WebAssembly, which reads executable comments and joins adjacent strings as MySQL does |
| The plugin | The [Agent Plugins](https://agent-plugins.org) 1.0 format, checked and compiled for each assistant by [OpenCastle](https://github.com/monkilabs/opencastle) 1.12 |
| Upstream databases | PostgreSQL 15 to 18, each tested in CI. 19 when it is released (release candidate 1 on 15 October 2026) and the parser supports it. 14 is out: its support ends on 12 November 2026 |

**Why our own endpoint.** The design planned on `pg-gateway`, kept behind one
file. Relaying the extended protocol as the client drives it, statement by
statement and portal by portal, needs every message in hand: Sosie must see a
Bind to rewrite its parameters and a RowDescription to fake the rows that
follow. A small server of our own does that directly; a gateway would have
been wrapped around the same code.

## Packages

One repository, npm workspaces, eight packages:

| Package | Published as | Holds |
| --- | --- | --- |
| `packages/cli` | `@sosie/cli` | The CLI, run with `npx @sosie/cli` or installed as the `sosie` command, and the official sources it bundles |
| `packages/core` | `@sosie/core` | Everything that does not depend on a source: the source interface, the neutral schema, rules, faking, the store, `scan`, the MCP server |
| `packages/postgres` | `@sosie/postgres` | The Postgres source: endpoint, guard, rewriting, schema reading |
| `packages/mysql` | `@sosie/mysql` | The MySQL source: endpoint, guard, rewriting, schema reading |
| `packages/mongodb` | `@sosie/mongodb` | The MongoDB source: endpoint, guard, shapes, rewriting, faking documents |
| `packages/sqlserver` | `@sosie/sqlserver` | The SQL Server source: TDS on both sides, its TLS, guard, rewriting, faking by browse mode |
| `packages/rest` | `@sosie/rest` | The REST source: an HTTP endpoint for the team's own API, OpenAPI reading, JSON faking |
| `packages/graphql` | `@sosie/graphql` | The GraphQL source: a GraphQL endpoint for the team's own API, schema by introspection, query checking and faking |

Later sources are packages of their own in the same scope. The `@sosie` scope is an npm organisation,
registered on 25 October 2026, so nobody else can take a name in it. Its team
`developers` publishes.

**A release** is a pull request: it moves the eight packages to one version, each depending on the others at exactly
that version, never a range, moves [the plugin](#the-plugin) with them, and dates the CHANGELOG's Unreleased section.
So `@sosie/cli` at a version, which the plugin runs, installs Sosie's own code at that version only. Its merge publishes
it. CI's `release` job runs on each push to `main`, once every other job passed on that commit:
`scripts/release-plan.mjs` finds the packages' version, and when the push moved it and no tag names it, the job
publishes each package with provenance, the core first and the CLI last, once npm serves all the others
(`scripts/release.mjs --checked`), then tags the commit `v<version>` and makes its GitHub Release, "Sosie <version>":
the CHANGELOG's section, then how to install it. Any other push releases nothing, a change to the docs, a README or the code alike: the plan compares the version
with the commit before the push, even while a version is not released yet. It publishes with npm's trusted
publishing: each `@sosie` package trusts this repository's `ci.yml`, and the run's own OIDC token is the credential,
so no npm token is stored. It checks first that GitHub hands the run that token, and that its npm can use it. It
stops with nothing published when the tags or the commit before the push cannot be read, at a version below the
latest tag or a prerelease (npm would serve either as the latest), and when the CHANGELOG has no section for the
version; `test/release.test.ts` fails the pull request before that, at a package left at another version or a section
not dated. npm serves a package once it lists the version and its archive downloads. It takes minutes to list a version
it took, and the archive can come minutes later still; until then `npm install` fails with a 404. So the CLI, whose
publish makes the version the one `npx @sosie/cli` takes, waits for the packages it needs, for up to 10 minutes of
asking; when one does not come, the CLI stays at the version before. Publishing ends only once npm serves the CLI too,
after up to 10 minutes more: until then npm answers that it has no such version, to the MCP Registry, which the job
lists the version in next, and to a re-run, which would publish it again. The registry reads npm itself, and may be
told so a while longer: its listing (`scripts/mcp-registry.mjs`) is tried again, for up to 10 minutes, while the
registry's refusal says it is worth retrying. A job that stops partway is re-run: it passes over the packages on npm
already, and one npm took but does not serve yet, which npm refuses to take again (a 409), then waits for it; a
version the registry lists already is passed over too; the tag comes last, in one call with the GitHub Release. A
release whose job was passed over, as when a test failed on its commit, is
released by running CI on `main` by hand (Actions → CI → Run workflow): run so, there is no commit before, and a
version no tag names is released once every job passes. `npm run release` publishes by hand, from a checkout of the
release's commit, after every check.

Beside the packages, `plugins/sosie` is the [plugin](#the-plugin): files only, not on npm. What it runs is
`@sosie/cli`.

**Dependency rule:** `core` depends on no source. A source depends on `core`
only, never on another source. `cli` depends on `core` and the official
sources. A test (`test/dependencies.test.ts`) enforces it, on imports and on
`package.json`.

The CLI is not plain `sosie` because npm refuses that name as too similar to
the popular `jose` package.

```
packages/
  core/src/
    index.ts         what the core exports to sources and the CLI
    source.ts        the Source interface, the neutral schema, the Faker
    config.ts        sosie.yml: its sources and settings, every problem at once, the variables they name
    rules.ts         sosie.yml's rules, each source's checked against its schema
    domains.ts       which domain a field's values fake in
    naming.ts        which field shares another's values, by name, for sources without foreign keys
    fake/
      index.ts       the Faker: values, computed values, lookups, scrubbing
      types.ts       one faker per neutral type
      formats.ts     field names to realistic formats
      random.ts      the seeded generator, and shapes
    store.ts         mapping store, keys, sealing
    text.ts          how scan compares text
    scan.ts          sosie scan
    mcp.ts           the MCP server: describe, and each source's tools
    running.ts       which Sosies run, for sosie mcp
    http.ts          what the HTTP sources share: capped reads, local clients only, faking a large body in slices, credentials renewed
    json.ts          JSON with integers beyond 2^53 kept as written
  postgres/src/
    index.ts         the Source: matches postgres:// and postgresql://, connects, serves
    endpoint.ts      the TCP server
    protocol.ts      frontend messages in, backend messages out
    session.ts       one client: start-up, then the relay
    upstream.ts      one read-only session upstream per client
    settings.ts      what each session runs with, at its start-up or in each transaction
    guard.ts         allow reads; refuse writes and some catalogs; find what a fake is compared with
    rewrite.ts       fakes in constants and parameters, back to real values
    schema.ts        pg_catalog to the neutral schema
    results.ts       which field each result column came from
    arrays.ts        Postgres array text
    ranges.ts        range and multirange text: read, written, bounds in order
    binary.ts        Postgres's binary format, for the types Sosie writes from their text
    mcp.ts           the query tool
  mysql/src/
    index.ts         the Source: matches mysql://, refuses MariaDB and MySQL before 8.0, reads the catalog
    endpoint.ts      the TCP server
    protocol.ts      packets, the handshake, the text protocol's results
    binary.ts        the binary protocol: an execution's parameters, as literals; result rows
    session.ts       one client: the handshake, then each command
    split.ts         a query of several statements, split where MySQL ends each
    functions.ts     MySQL's native functions: a call to any other may read rows
    upstream.ts      one read-only session upstream per client, rows as text bytes
    guard.ts         sqlparser's MySQL dialect: allow reads; refuse writes and some tables; find what a literal is compared with
    rewrite.ts       fakes in literals and parameters' values, written in where they are in the text
    schema.ts        information_schema to the neutral schema
    results.ts       which field each result column came from
    errors.ts        what an error, a warning or a column's name may show
    mcp.ts           the query tool
  mongodb/src/
    index.ts         the Source: matches mongodb:// and mongodb+srv://, refuses MongoDB before 6.0, reads the collections
    endpoint.ts      the TCP server
    protocol.ts      OP_MSG, and OP_QUERY for the first hello
    session.ts       one client: the handshake, then each command
    upstream.ts      the driver, a session per client, the cursors open upstream
    guard.ts         commands and stages allowed by name; JavaScript and MongoDB's own databases refused
    shape.ts         where each value of a result comes from: the find, or the pipeline stage by stage
    rewrite.ts       fakes compared by equality in a filter, back to real values
    fake.ts          a document, each value faked in its own BSON type
    schema.ts        collections, views and validators to the neutral schema; fields learned as documents come
    errors.ts        what an error may show
    mcp.ts           the find and aggregate tools
  rest/src/
    index.ts         the Source: matches http:// and https://, finds the OpenAPI document
    endpoint.ts      the HTTP server: the guard, paths and queries back to real values
    upstream.ts      the API: Sosie's credentials, same-origin redirects, a timeout, the paths it refuses
    refuse.ts        which paths sosie.yml's refuse lists, as the API would read them
    openapi.ts       an OpenAPI document to the neutral schema and its GET operations
    paths.ts         what a path names: an entity, and the field of each value in it
    fake.ts          a JSON body, every value faked by its field
    mcp.ts           the request tool
  graphql/src/
    index.ts         the Source: matches a graphql segment in the path, or kind: graphql; reads the schema
    endpoint.ts      the HTTP server: parse, queries only, variables, errors by phase
    check.ts         the two threads that validate queries and answer introspection, within time and memory
    check-worker.ts  one such thread
    upstream.ts      the API: Sosie's credentials, no redirects, a timeout
    schema.ts        a GraphQL schema to the neutral schema
    rewrite.ts       fakes in arguments and variables, back to real values
    fake.ts          the data, every leaf faked by its schema field
    mcp.ts           the graphql tool
  cli/src/
    bin.ts           what sosie runs: it loads cli.ts, or says which Node Sosie needs on one too old to load it
    cli.ts           sosie, sosie init, sosie mcp, sosie scan
    init.ts          sosie init: the first source, asked for at a hidden prompt, and the sosie.yml that names it
    sources.ts       the sources this CLI knows
    prompt.ts        the prompts, hidden or not
    print.ts         the ✓, ! and ✗ lines, and the two columns of addresses
    serve.ts         each source on its port: the one given, or the next free from 7674 that no source was given
    allowed.ts       what each project's sources may send of the terminal's variables, as the developer allowed it
    listen.ts        whether an address is this machine's only, for the warning on host
    sample.ts        the sample: PGlite fetched with npm, and the worker that runs it
    sample-worker.ts the sample's thread: PGlite, and the bridge that lets Sosie's sessions take turns on it
    sample-data.ts   the shop: its tables, its made-up people, and the first look's query
  */test/            each package's unit tests
plugins/sosie/       the plugin: the MCP server, the skill, the hooks for Claude Code, Copilot CLI and VS Code
test/
  memory-source/     a source that serves rows from memory, for core tests
  e2e/               Postgres seeded with canary values, MySQL (mysql/) and MongoDB (mongodb/) with the same, and fake
                     REST and GraphQL APIs serving the same people
  dependencies.test.ts  the dependency rule
  plugin.test.ts     the plugin's version, the CLI it runs, and its hooks
```

## The source interface

A source is everything that knows one kind of upstream. The core gives it a
`Faker`; it gives the core a schema and an endpoint.

```ts
export interface Source {
  /** 'postgres', 'mysql', 'mongodb', 'rest', 'graphql'. */
  readonly kind: string
  /** What it reads, for the terminal: 'Postgres database', 'REST API'. */
  readonly title: string
  /** The URL schemes it reads: 'postgres:'. A `kind` given for another is an error. */
  readonly schemes: readonly string[]
  /** Whether this source reads this upstream, when sosie.yml gives it no kind; or serves this endpoint address. */
  matches(url: URL): boolean
  /** The keys of a source in sosie.yml it takes beyond every source's: 'headers', 'schema'. Any other is an error. */
  readonly settings?: readonly ('headers' | 'schema')[]
  /** Connect read-only and describe the upstream in neutral terms. */
  connect(upstream: URL, options: SourceOptions): Promise<Connection>
  /** MCP tools beside the core's describe: Postgres adds query. They talk to the running endpoint, never to the upstream. */
  readonly tools?: McpTool[]
}

export interface SourceOptions {
  maxRows: number
  statementTimeout: number
  /** sosie.yml's `headers` for an HTTP upstream, each ${VAR} read: credentials, sent upstream and never shown. */
  headers?: Record<string, string>
  /** sosie.yml's `schema`: a file, by an absolute path, or a URL. */
  schema?: string
}

export interface Connection {
  readonly schema: Schema
  /** Where the upstream is, without credentials: 'db.internal:5432/app'. Shown in the terminal. */
  readonly label: string
  /** What was found, for the terminal: '42 tables, 3 views'. */
  readonly summary: string
  /** Things the developer should know: 'The login can write to 12 tables.' */
  readonly warnings: string[]
  /** The schema grows as values come (an API without a document, MongoDB): sosie.yml may name fields not met yet. */
  readonly learns?: boolean
  /** Start the endpoint clients use. Every value it returns goes through the Faker. One that `learns` tells `learned` its schema as it grows. */
  serve(listen: { host: string; port: number }, faker: Faker, learned?: (schema: Schema) => void): Promise<Endpoint>
  close(): Promise<void>
}

export interface Endpoint {
  /** What clients use: postgres://localhost:7674/app. */
  readonly address: string
  close(): Promise<void>
}
```

The core's half. A source hands over values as text, null, or lists of them
(`Value = string | null | Value[]`): Postgres splits its arrays before faking
and joins them after.

```ts
export interface Faker {
  /** The fake of a value read from a field. Null stays null; a field that passes returns the value unchanged, unless it echoes what the request turned back. */
  value(value: Value, field: Field, scope?: RequestScope): Value
  /** The fake of a value no field holds (length(email), upper(name)). `sent` is what the client sent: a JSON key it wrote is structure. */
  computed(value: Value, type: FieldType, sent?: string, scope?: RequestScope): Value
  /** The same two, with a large JSON value faked a slice at a time: `pace` lets other clients in between. */
  valuePaced(value: Value, field: Field, scope: RequestScope | undefined, pace: Pace): Promise<Value>
  computedPaced(value: Value, type: FieldType, sent: string, scope: RequestScope | undefined, pace: Pace): Promise<Value>
  passes(field: Field): boolean
  /**
   * A scope per request. `from` carries a prepared statement's substitutions over to each execution;
   * `secrets` are Sosie's own credentials for the upstream: a key, or a value that passes, that holds one is faked.
   */
  request(sent?: string, from?: RequestScope, secrets?: readonly string[]): RequestScope
}

export interface RequestScope {
  /** The real value behind a fake, in the domain of the field it is compared with, or unique overall. */
  lookup(fake: string, near?: Field, how?: Lookup): string | undefined
  /** A JSON document compared with a json field, or with a path of one: each fake in it turned back where it stands. */
  lookupJson(text: string, near: Field): string | undefined
  /** Text of the query's own, compared with nothing (a CASE's label): a computed value equal to one is not looked for by scan. */
  own?: ReadonlySet<string>
  /** Whether this request turned a fake into this real value: an answer that holds it is echoing it. */
  turnedBack(real: string): boolean
  /** Substituted real values back to their fakes; quoted text, and words with a digit, the client did not send masked. */
  scrub(text: string): string
}

export interface Lookup {
  ignoreCase?: boolean            // the query ignores case: the fake is tried as written, then however it is cased
  as?: (real: string) => string   // the real value as the query needs it: lower-cased, or escaped for LIKE
}
```

**The neutral schema** is what every source maps its upstream to, and the only
thing rules, domains and fakers see:

```ts
export interface Schema { entities: Entity[] }
export interface Entity { id: string; name: string; fields: Field[]; note?: string }  // note: what describe says of it
export interface Field {
  id: string                  // 'users.email': the name rules use
  name: string                // 'email': picks a realistic format
  type: FieldType
  key?: 'primary' | 'unique'
  references?: string         // the field whose values it shares: a foreign key's target, a view column's source
  guessed?: boolean           // the reference was guessed from the name (userId to User.id): shares fakes, never passes
  format?: string             // a format the upstream's own schema gives (OpenAPI's format: email)
  words?: boolean             // the upstream's own words (a path's, a query's names): faked, but not looked for by scan
}
export type FieldType =
  | { kind: 'string'; maxLength?: number }
  | { kind: 'integer'; bytes?: 1 | 2 | 4 | 8 }
  | { kind: 'decimal' }
  | { kind: 'boolean' }
  | { kind: 'enum'; labels: string[] }
  | { kind: 'date' | 'datetime' | 'time' }
  | { kind: 'interval' }                             // a duration: Postgres's interval
  | { kind: 'bits'; length?: number }               // 0s and 1s: Postgres's bit and varbit, MySQL's BIT; length, where the type fixes it
  | { kind: 'uuid' | 'bytes' | 'ip' | 'objectid' }  // objectid: MongoDB's, as 24 hex digits
  | { kind: 'json' }
  | { kind: 'array'; of: FieldType }
  | { kind: 'range'; of: FieldType }                 // its bounds of that type: Postgres's ranges and multiranges
  | { kind: 'unknown' }
```

**Choosing a source:** a source in `sosie.yml` with a `kind` is that kind's; without one, the CLI asks each source it
knows whether it `matches` the upstream URL, in order: Postgres for `postgres://` and `postgresql://`, MySQL for
`mysql://`, MongoDB for `mongodb://` and `mongodb+srv://`, then GraphQL for an http(s) URL with a `graphql` or
`graphql.json` segment in its path (`/graphql`, `/graphql/v1`; not `/mygraphql`), then REST for any other. A `kind`
whose source does not read the URL's scheme (`kind: postgres` for `https://`) is an error. Sources from other packages, listed in `sosie.yml`, are not supported yet: they come when the interface is
settled; until 1.0 it may change between minor versions.

## CLI

| Command | What it does |
| --- | --- |
| `sosie` | Start every source `./sosie.yml` names. Without one, in a terminal, `sosie init` first |
| `sosie init` | Write `./sosie.yml` with the first source, asked for at a hidden prompt |
| `sosie mcp` | MCP server over stdio, for every running `sosie` |
| `sosie scan <path>…` | Search files and folders for real values; exit 1 if one is found |

`--help` (`-h`) and `--version` (`-v`) are the only flags: everything else is in `sosie.yml`. Exit codes: 0; 1 for a
failure (a problem in `sosie.yml`, a source that cannot connect, a port in use, a real value found, a no to what a
source would send); 2 for a usage
error (an unknown command or flag; a flag an earlier version took, which says where in `sosie.yml` it went; no
`sosie.yml` and no terminal to write one in; a variable `sosie.yml` names, not set, and no terminal to type it;
`sosie init` where `sosie.yml` names its sources already; a source to send a variable not allowed yet, and no terminal
to ask in; a prompt cancelled or ended; a `scan` with nothing to scan
or no store to compare with), and on a Node too old to load Sosie, which gets one line naming the Node it needs. The
command is the first word that is no flag.

The connection strings are never arguments, which show in shell history and in the process list, where an agent can
read them; nor written in `sosie.yml`, which is committed. `sosie.yml` names the variables that hold them, and Sosie
reads them from the terminal it starts in, or asks for each at a hidden prompt. Sosie reads no variable of its own but
`SOSIE_HOME`, where the store is, which is the machine's and not the project's. `SOSIE_UPSTREAM`,
`SOSIE_UPSTREAM_HEADERS`, `SOSIE_OPENAPI` and `SOSIE_GRAPHQL_SCHEMA`, which earlier versions read, are not: one left
set that `sosie.yml` does not name gets a line saying what in `sosie.yml` replaces it.

```
  ✓ shop     db.internal:5432/shop, read-only: 42 tables, 3 views
  ✓ billing  billing.internal/v1, read-only: OpenAPI 3.1, 40 schemas, 25 GET paths
  ✓ Every value is faked. Booleans and enum labels are only shuffled, so one may come back as it is
  ✓ 3 fields pass unchanged: orders.status, countries.code, countries.name
  ! shop: The login can write to 12 tables. Sosie's session is read-only, but a read-only login is safer.

  shop:                      postgres://localhost:7674/shop
  billing:                   http://localhost:7675/v1
  Claude Code:               claude plugin marketplace add monkilabs/sosie
                             claude plugin install sosie@sosie
  Any MCP client:            npx @sosie/cli mcp
```

A `host` other than this machine is allowed, for running Sosie on a host of its own, with a warning: the endpoints
have no password, so anyone who can reach one can query the fakes.

A command ends by setting its exit code and letting Node's event loop run dry, never by `process.exit()`: that joins
V8's own threads while one may be waiting on the main thread, and can hang for good (nodejs/node#54918). A command
that left a handle open is ended by `process.exit()` a second later all the same, on a timer that keeps nothing
waiting.

**`sosie init`** asks for the first source's connection string at a hidden prompt, says what it found there (`A
Postgres database: db.internal:5432/shop`), and asks for a name for the source (the database's name, or the API's
host, by default) and for the variable to keep the string in (the name in capitals, with `_URL`: `SHOP_URL`). It
writes `sosie.yml` with that source, `upstream: ${SHOP_URL}`, and never the string. A `sosie.yml` that names no
sources yet (rules only, as earlier versions wrote) gets the source added and its rules kept; one that names its
sources already is left as it is. `sosie` without a `sosie.yml` runs it, then starts with the string typed, for this
run only: the next start reads `SHOP_URL`, or asks again.

Each `sosie` writes `$SOSIE_HOME/running/<pid>.json` (default `~/.sosie`) for `sosie mcp` and the plugin's hooks, at
start-up, and again, at most every 200 ms, as a source that learns its fields meets them: its pid, when it started,
and each source's name, kind, local address, neutral schema and the fields that pass. An entry written again keeps
when its Sosie started. Each is written to a draft and renamed into place, so it is read whole. Nothing real: no
upstream, no credentials, no values. The folder is 0700 and the file 0600. It is removed on Ctrl+C, a kill, or the
terminal closing, and `sosie mcp` skips, and removes, the entry of a process that is gone. A Sosie stopped by
`kill -9` leaves its entry, and if another process takes its pid before `sosie mcp` looks, the entry stays until that
process ends: the tools could then send an agent's request to whatever listens on that address. Start a Sosie again,
or delete the file.

### The sample

Without a `sosie.yml`, Enter alone at the first prompt starts Sosie on a sample shop: nobody has to hand a connection
string to a tool they have just met. It is an ordinary Postgres source, read with a login that can only select, so what
it shows is what Sosie does. The rules are in the code (`orders.status` passes), and no file is read or written in the
project.

- **The database is [PGlite](https://github.com/electric-sql/pglite) 0.5.4**, PostgreSQL 18.3 compiled to WebAssembly:
  one download for every platform, no container, and it runs as root, which `initdb` refuses. It would add a third to
  every install, so it is no dependency. `sample.ts` asks, then writes a `package.json` and a lock file with the
  version's hash to `SOSIE_HOME/sample`, and runs `npm ci --ignore-scripts` there. npm knows the machine's registry and
  proxy, and refuses a package whose hash differs.
- **It runs on a worker thread.** PGlite runs a statement on the thread that calls it, so a long one would hold Sosie's,
  Ctrl+C included. Ending the worker ends the statement.
- **Making the shop takes 3 s, starting a copy of it 0.3 s.** So one worker makes it, posts a compressed copy (4.5 MB,
  kept beside PGlite) and ends; every start loads the copy, in memory. PGlite is not small once it runs: Sosie with the
  sample takes about 700 MB, against 150 MB in front of a database of its own.
- **PGlite is one session; Sosie opens one per client.** The bridge in `sample-worker.ts` has them take turns, from a
  client's first message until Postgres is ready outside a transaction. Prepared statements outlive a turn, so each
  client's get names of its own. A client idle in a transaction for 10 s while others wait is disconnected. PGlite's own
  socket server mixes the messages of parallel clients, and lost their portals in trials.
- **Its store is its own** (`SOSIE_HOME/sample/store`), so `sosie scan` does not look for the shop's people.

## `sosie.yml`

The only configuration: in the folder Sosie starts in, committed with the code. It names the project's sources and
how their values are faked; settings at the top hold for every source, and a source may set its own.

```yaml
# For every source.
max-rows: 1000
timeout: 30
pass:
  - orders.status
  - countries.*
format:
  users.handle: username
references:
  sessions.account: users.id

sources:
  shop:
    upstream: ${SHOP_DATABASE_URL}
  crm:
    upstream: ${CRM_DATABASE_URL}
    port: 7700
    pass: [contacts.region]
  billing:
    upstream: ${BILLING_API_URL}
    headers:
      Authorization: Bearer ${BILLING_TOKEN}
      X-Tenant: production
    schema: ./openapi/billing.yaml
    refuse: [/oauth/*, /billing/portal]
  storefront:
    upstream: ${STOREFRONT_URL}
    kind: graphql
    schema: ./storefront.graphql
```

| Key | Where | Default | What it is |
| --- | --- | --- | --- |
| `sources` | the top | none: at least one | Each source by its name: lowercase letters, digits, `-` and `_`, a letter first |
| `upstream` | a source | none: required | `${NAME}`: the variable that holds the connection string or base URL, whole |
| `kind` | a source | from the URL | `postgres`, `mysql`, `mongodb`, `rest`, `graphql`: for a URL that does not say, such as GraphQL at `/query` |
| `schema` | a source that takes one | REST: the API's document, if it serves one; GraphQL: introspection | A file, its path from `sosie.yml`'s folder, or a URL: an OpenAPI document, or GraphQL SDL or an introspection result as JSON. A URL at the upstream's origin is read with its `headers`; one elsewhere without them |
| `headers` | a source that takes them | none | Headers Sosie sends the upstream, each `Name: value`; a value may hold `${NAME}`s among its text |
| `refuse` | a REST source | none | Paths Sosie never sends a request to, each with every path under it: `[/oauth/*, /billing/portal]` |
| `port` | a source | the next free from 7674, in the order listed | 0 to 65535; 0 lets the system pick |
| `host` | the top, or a source | `127.0.0.1` | Where the endpoints listen |
| `max-rows` | the top, or a source | 1000 | Rows a query returns, items of each list in an API's answer; at least 1 |
| `timeout` | the top, or a source | 30 | Seconds a statement, a command or a request may run upstream, from 1 to 3600. `request` and `graphql` wait 50 s at most either way, less than MCP clients wait for a tool; `query`, `find` and `aggregate` wait the source's `timeout` |
| `pass` | the top, or a source | none | Fields whose values pass unchanged |
| `format` | the top, or a source | none | Formats for fields Sosie cannot tell from their names |
| `references` | the top, or a source | none | Fields that hold another field's values, where the source does not say so: `sessions.account: users.id` |

**Variables.** `${NAME}` (letters, digits and `_`) is read from the environment of the terminal Sosie starts in; one
not set, or empty, is asked for at a hidden prompt, by its name, or without a terminal named in an error, every one
at once. Only `upstream` and the values of `headers` read variables; a `${` anywhere else is an error, and `$$`
writes a `$`. `upstream` is one whole variable, never a URL written out, not even in part: an agent can edit the file,
and a host written there beside a password from the environment would send the password to a host it chose.
`headers` go only to their source's own upstream, so text around a variable (`Bearer ${TOKEN}`) is safe. A value read
is never printed; one that is not a URL is said to be none, without it.

**What a source sends.** An edit could still have a header carry another of the terminal's variables, or have a source
send one to a host another variable holds, as an HTTP source does when it connects. So what each source sends of the
terminal's variables, the variable its upstream is read from and each header's, is kept, once the developer allows
it, in `$SOSIE_HOME/allowed.json`, for each project (`sosie.yml`'s real path): the names only, never a value, in a
file only the user reads (0600). A source whose sends are not there is asked about before any source connects:

```
  ! sosie.yml has a source send a variable it has not sent to its upstream before:
    billing sends BILLING_TOKEN, in Authorization, to billing.internal/v1 (BILLING_URL).
  Send it? (y/N)
```

A yes keeps it, beside what was allowed before, so a branch that says otherwise is asked about once; a no stops
Sosie with nothing sent (exit 1); without a terminal, Sosie stops and says to start it in one (exit 2). The text
around a variable, a header that names none, and a variable's value are never asked about: a source whose headers
name no variable sends none.

**A token that expires.** A REST or GraphQL source's API that answers a client `401`, as it does when a short-lived
token in a header has expired, has the variables that source's headers read asked for again, in the terminal Sosie
runs in, at a hidden prompt, each kept with Enter:

```
  ! billing: the API answered 401: a value its headers send may have expired.
  BILLING_TOKEN, a new value (hidden), or Enter to keep it:
```

Every source whose headers read a variable typed sends the new value from then on, and Sosie keeps running, with
the words it has learned and its store; the `401` itself passes to the client as it came. A value that is no valid
header renews nothing, and is said to be none, never quoted. The old value stays among Sosie's own credentials, so
an answer that still quotes it is faked. A source is asked once, until its API answers `2xx` or its headers are
renewed, so a `401` the API gives for a reason of its own asks no more after Enter; and one prompt is open at a
time. Ctrl+C at the prompt stops Sosie, as anywhere. Without a terminal, nothing is asked: the terminal is told to
check the source's `headers`, and a new value needs a restart. Only the headers' variables are asked for, never the
`upstream`'s.

**Sources.** A name is at most 40 characters, and two sources may not share a `port`. A key a source does not take
is an error that says why: `sosie.yml: sources.shop.headers: shop is a postgres source, which takes no headers.` A
source declares the keys it takes beyond every source's (REST and GraphQL
take `headers` and `schema`), so a new kind of source needs no change here.

**Rules.** A source's rules are the top's and its own; its own `format` for a field wins over the top's. Its own are
checked against its schema, the top's against every source's schema: they hold where the table or collection exists,
and only a rule that matches no source's is an error. A source that learns its fields keeps a top rule it cannot
place, as it may name a field not met yet; one that no source knows is said at start, with a warning, as it may be a
typo: `sosie.yml: user.emial is not known yet: it applies once Sosie meets it.` A table that exists without the field is an error there,
since the rule is then a typo or belongs under one source: `sosie.yml: users.nickname is not a field of shop's
users. Did you mean users.nick_name? A rule for one source goes under it.`

Formats: `email`, `phone`, `first_name`, `last_name`, `full_name`, `street`,
`city`, `postal_code`, `country`, `company`, `username`, `url`, `iban`,
`text`, `shape`.

An unknown key, source, entity, field or format is an error at start-up that names it, so a typo never passes data
silently. Every problem is listed at once, each where it is: `sosie.yml: sources.shop: users.emial is not a field. Did
you mean users.email?` A sosie.yml that names no sources, and has nothing else wrong, is written by `sosie init`;
one with anything else wrong, a misspelt `sources` among it, is told instead.

A field that shares another's values cannot pass alone, told where its rule is, at the top or under its source:
`sosie.yml: orders.user_id passes but users.id, whose values it shares, does not. List both or neither.`

Nor can what names no entity, as an API's error body (`*.error`), or Sosie's own
words for an API's (`$path`, `$query.value`): a source that learns its fields
keeps a rule it has not met yet, but never one of these.

`references` says what a foreign key would: the field on the left holds the values of the one on the right, and fakes in
its domain. It wins over a reference guessed from a name, and one that contradicts the source's own is an error. So is
one to the field itself or in a circle, one between kinds that share no fakes (a boolean, an enum and bytes are not
drawn and kept; a number column cannot hold a text's fakes), one beside a `format`, and one where only one of the two
passes: a reference never lets a value pass. `describe` shows it as it shows the source's.

`format` and the left of `references` also take a path into a json column, the keys after its id
(`users.profile.work.name`, a list adding nothing): they hold for the leaves there, in the whole document and in a path
into it alike. A path may reference a column or another path, and both paths then fake in the domain of the second's id;
a column references no path. What is inside a json column cannot pass alone. A view's column is its table's, so a rule on
either holds for both.

Field ids carry no source's name: two sources with a `users` table share its domains, so a person is one fake in
both, and a source added to `sosie.yml` never changes another's fakes. A rule at the top holds for both.

## Start-up

1. Read `./sosie.yml`, or write it with `sosie init`; check every setting, and list every problem at once.
2. Read each `${NAME}`: from the environment, or at a hidden prompt.
3. Pick each source's kind, by its `kind` or its URL, and check the keys it takes: every problem, of every source, at
   once.
4. Ask about each source that is to send a variable not allowed yet (see What a source sends), before any connects.
5. `connect` each, in the order listed: it reads its catalog on a read-only connection and returns the neutral
   schema. One that cannot connect closes those that did, and stops Sosie, named:
   `✗ crm: Cannot connect to crm.internal:3306/crm: …`.
6. Check the rules against each schema, every problem at once, a top rule no source holds among them. For a source
   that learns its fields, a field not met yet is kept, with a warning, and `entity.*` holds for every field of the
   entity as it is met.
7. Open the store, creating its key on first use: one store, one Faker per source over it.
8. `serve` each, in the order listed, on its port, or on the next free from 7674 that no source was given; 100 are
   tried before Sosie gives up. Write the entry under `running/`; print the addresses.

## Core: domains

A domain is the set of real values that share fakes. For a field:

1. Listed under `pass`: no domain, the value passes.
2. An `objectid`: the domain `objectid`, shared by every field that holds one,
   so a reference to a document (`orders.userId`) is the fake of its `_id`.
3. It shares another field's values (`references`, the source's or `sosie.yml`'s): that field's domain, so
   `orders.user_id` fakes like `users.id`, and a view's `email` like its
   table's. Its fakes are drawn for the key's type, so a key of two characters
   stays two characters wherever it appears. A source that learns its fields may
   not have met that field yet: its domain is then worked out from its id, by
   these same rules, so the two fake alike whichever is met first. Of two such
   fields, either may hold as text what the other holds as an ObjectId: 24 hex
   digits there fake in `objectid`.
4. Its format is personal (email, phone, first name, last name, full name,
   street, city, postal code): the format's domain, so one person's email is
   the same fake in every field, and in every source.
5. Otherwise: the field's own id.

Values a query computes fake in `computed:<type>`.

## Core: fakes by type

| Neutral type | Fake |
| --- | --- |
| `string` | The field's format when known. Otherwise shaped like the value: an email stays an email, a date a date, a month (`2019-03`, as JSON Resume writes a job's start) a month 1 to 12 months off, a number a number, a code like `AB-1234` keeps its letters, digits and punctuation, a word becomes a word of about the same length, and text becomes words of about the same length. Within `maxLength` |
| `integer` | A number with the same sign and number of digits; never zero for a value that is not zero; within the column's size. A key whose digit range is crowded gets a digit more (see the store), and past the column's size, any number within it |
| `decimal` | Digits replaced: the same sign, digits and scale. `NaN` and `Infinity` stay; other text is shaped |
| `uuid` | A random UUID |
| `objectid` | 24 hex digits: the first 8, its time in seconds, shifted by 1 to 365 days earlier or later; the rest random. Every field that holds one shares one domain, `objectid`, so a reference to a document is the fake of its `_id` |
| `boolean` | Flipped or not, decided once per domain by its key |
| `enum` | A label of the same enum, by a fixed shuffle per domain; the shuffle may leave a label in place |
| `date`, `datetime` | Shifted by 1 to 365 days, earlier or later, a datetime by a time of day too; the same shift for the same value, in the same format. A fraction of a second keeps its length, its digits drawn but the last (seven of them can tell a row apart), which stays so the fake reads back as written where a source rounds it: SQL Server's `datetime` keeps 1/300 of a second, whose fractions end in 0, 3 or 7. A fraction of zeros stays, and so does a time zone's offset. `infinity` stays |
| `time` | Shifted by up to a day, wrapping at midnight; its fraction of a second as a datetime's |
| `bits` | As many bits, each drawn; a single bit is a flag, flipped or not once per domain, as a boolean is |
| `interval` | Another duration in the same form: each number another of as many digits, zero only for zero, minutes and seconds under 60 and the months of a year-month under 12; its words and signs kept, so every `IntervalStyle` reads it. `infinity` stays |
| A value its type's faker cannot change (`''` or `-` in a field without a format, `NaN` and `Infinity` in a number, `infinity` in a date) | Itself: there is nothing in it to fake. A field with a format draws its fake whatever the value, so even `-` in a `city` becomes a city |
| `json` | Same structure; each leaf faked by its JSON type, in the domain `field.$path`, or the format its key names (an `email` leaf shares `format:email`), or as `sosie.yml` says of its path: a format, or the domain of the field it references. Keys: in a json column, a key that looks like a word (`city`, `createdAt`, `address_line1`) stays, and any other (a name, an email, a code) is faked. A path into a json column (Postgres's `->`, `#>`, and the text of `->>` and `#>>`, each with constants; MySQL's `->` and `JSON_EXTRACT` with a path from `$` and no wildcard, and the text of `->>` and `JSON_UNQUOTE`) is the column's JSON from there: the field, with `at`, the path, so its keys follow the column's rule and its leaves get the domains they have in the whole document. In JSON a query builds (`json_object_agg`, `jsonb_build_object`, `row_to_json`), a key stays only when it names a column or the client wrote it in the query; keys made from values are faked. Anywhere, a key that holds a value the request turned back from a fake (`quillon`, `quillon_profile`, `QuillonSettings`) is faked, however it looks: an answer that holds it is echoing what the client sent |
| `array` | Each element faked in the field's domain |
| `range` | Each bound faked as its type, in the field's domain, then put in order; brackets, infinite bounds and `empty` kept, so the database reads it as a range again |
| `ip` | An address from a documentation range |
| `bytes` | Random bytes of the same length; derived, not stored |
| `unknown` | `null` |

Fakes are deterministic: the faker is seeded from the value's keyed hash, so the
same real value gives the same fake in every session.

A field that passes still never shows a value the request turned back from a
fake: an answer that holds it, whole or within text and whatever its case, is
echoing what the client sent, and shows the fake the client sent instead. One
that holds it in another form, escaped as a URL or a form escapes it (`%40`,
`+`) or with other separators (`quillon-vantablack`), is faked whole, as a
computed value is. An enum label or a boolean the request turned back is an
echo as a word of text (`active=true`, `{"role":"admin"}`), and shows the fake
the client sent; a field of its own kind keeps its value, which is its own.
Only a value with a letter, or of six characters or more, counts as an echo; a shorter number may be any count.
Sosie's own credentials for the upstream count as well: a key, or a value that
passes, that holds one, as written, escaped, or with other separators or
none (`zq_secret_token` for `zq-secret-token`), is faked. What an answer makes of an
echo beyond that, a part of it (an
email's local part) or it encoded (base64) or reversed, is not caught: a field
passes because the team chose to show it. The values a request turned
back are indexed once, so each value is checked against all of them in time of
its own length: a query by a thousand fakes that returns a thousand rows takes
no longer to check than it takes to fake.

## Core: store

One SQLite file for every upstream: `~/.sosie/store/store.db`. One store, one
key: a person's email is the same fake from a database and from an API, through
its format domain, as the high-level design promises. A build before this one
kept a store per upstream, `~/.sosie/<hash>/`, with its own key: it is left as
it is, its fakes are not carried over, and `sosie scan` still reads it until it
is deleted.

```sql
CREATE TABLE value (
  domain    TEXT NOT NULL,     -- 'users.email', 'users.id', 'format:email'; never a value
  mac       BLOB NOT NULL,     -- HMAC-SHA256(key, real value)
  mac_ci    BLOB NOT NULL,     -- HMAC of the value as scan compares it
  fake      TEXT NOT NULL,
  fake_ci   TEXT NOT NULL,     -- the fake as scan compares it
  sealed    BLOB NOT NULL,     -- AES-256-GCM(real value), for queries by a fake
  scannable INTEGER NOT NULL,  -- distinctive enough for scan to look for
  PRIMARY KEY (domain, mac)
) WITHOUT ROWID;
CREATE INDEX value_fake ON value (fake, domain);
CREATE INDEX value_fake_ci ON value (fake_ci, domain);  -- for a query that ignores case
CREATE INDEX value_scan ON value (mac_ci) WHERE scannable = 1;
-- Words a field's json document has for keys (`linkedin`), as scan compares them: structure, not looked for.
CREATE TABLE word (mac_ci BLOB PRIMARY KEY) WITHOUT ROWID;
```

- **Keys.** `~/.sosie/store/key` holds 32 random bytes, created on first start
  with mode 0600 in a folder of mode 0700; the database files are 0600 too. The HMAC, sealing and seeding keys
  are derived from it with HKDF.
- **Allocation.** The fake is drawn from a seed taken from the value's keyed
  hash. A fake is never the value itself, unless the value has no letter or
  digit to fake: draws stop after a fixed number of attempts. In a field, a fake is unique
  within its domain: if it is taken, the seed advances, and an integer gets
  one more digit for every 16 draws that were taken. After 64 taken draws the next is kept, taken or not, so a domain with few
  fakes to draw from (first names, in a large table) can give two real values one fake; a lookup by it, near its field,
  takes one of the two, always the same, as leaving it would find whatever row really holds the fake's text. With no
  field near, a fake that stands for two values stays as written. Computed values only need to be consistent.
- **Timestamps** are looked up in every spelling of their instant: a space or a `T`, no zeros at the end of the fraction,
  and each offset from -12:00 to +14:00, as a client writes one in its own zone and the database in the session's.
- **Booleans, single bits, enums and bytes** are not stored; their fakes come from the key, and a boolean's or a
  bit's is turned back by the same flip.
- **Lookup.** A fake compared with a field is looked up in that field's domain.
  A fake compared with something Sosie cannot place is used when it names
  exactly one real value across all domains, and otherwise left as written.
  Where the query ignores case, a fake that is not found as written is looked up however it is cased.
- **Several Sosies** share the store, for one upstream or several, and may
  start at the same moment: the key is written to a draft file and linked into
  place, so it is made once and whole; SQLite's WAL and a busy timeout
  serialise the rest. A new fake is drawn and stored in a write transaction,
  so two Sosies never give one fake to two values of a domain.

## Core: `sosie scan`

Reads every text file under the paths given, skipping `.git`, `node_modules`
and binary files. Decodes JSON string escapes, since transcripts are JSON lines
(`email\nkim@…`), up to four times, as a tool's result is JSON in a string of JSON, and takes out a terminal's colours. Splits each line into words, lower-cased and without the
punctuation around them, and compares every run of one to four words, by
keyed hash, with the store's real values. Only distinctive values are looked
for: values of text, numbers, uuids, IP addresses and ObjectIds (never a boolean, an enum, a date or bytes), of one to four
words and at least four characters, and numbers of six digits or more, so years, ports and line numbers are not
findings. What people group as they like is stored and compared by its digits and letters alone, in up to nine groups: a
phone number (8 to 15 digits, after a `+` or in three groups or more; `00` counts as its `+`), a number of 13 to 19
digits such as a card's, an IBAN, a MAC address and a UUID. `85,250.50` is compared as `85250.50`, and a URL of more than
four words as a whole. A line is one finding however many values it holds; a symbolic link inside a folder is not followed. A run that is also
a fake, or lies in a fake of up to eight words, is not counted: it is what the agent was shown. An API's own words in
paths and query names are structure, and not looked for; nor is a JSON key a query built that looks like a word
(`paid`, a key of `json_object_agg(status, n)`), nor a real value that is a name in the
schema (a category `Data` beside a column `data`), which every transcript of a query on it holds, nor one that is a
word a field's json document has for a key (a network `LinkedIn`, beside a key `linkedin`), whichever Sosie met first:
the store keeps those words' keyed hashes. Nor is a computed value that is the query's own text, compared with nothing
(a label in a `CASE`, which a source gives as the scope's `own`): whoever wrote it said it first. Read from a field, the
same value is looked for. A key of JSON a query built is the client's, and does not count. A key that
is no word (an email, a name) is looked for. When Sosie starts with a field under `pass`, the values it was faked with
before, in its own domain, are no longer looked for; once it no longer passes, each is again as it is read. A real value that is
a common word held as text rather than an enum (a role `admin`, a status
`paid`) is looked for like any other, so a transcript that uses the word is a
finding: such a field belongs under `pass` in `sosie.yml`, and a field that
passes is neither stored nor looked for. A finding from a domain of no entity
(`*.error`, an error's body) cannot pass: it may be any value an API quotes. It never prints the real value, and
exits 1 if it finds one.

```
  ✗ /home/kim/.claude/projects/app/2026-11-02.jsonl:1203  a real value from email fields
  1 real value found in 412 files.
```

Each path is printed in full. The plugin reads these lines, so their form is an interface: `✗ <file>:<line>  a real
value from <domain>`. The domain is where the store keeps the value: a field's id (`users.id`), a format's
(`format:email`, shared by every field of that format, printed as `email fields`), `objectid`, or `computed:<type>`. Two domains that hold the
same value name whichever the index met last.

## Core: `sosie mcp`

The core serves `describe` from the neutral schemas under `running/`: an entry
per running Sosie, a schema per source in it; each source adds its own tools, which run inside `sosie mcp` and
talk to a running endpoint of their kind, so the MCP process never holds
credentials or real values. Each takes an optional `source`, by its name as `describe` lists it; without one, the
only source of the tool's kind. With several of that kind, the tool names them and asks for one: an agent should
never read the wrong database without knowing.

| Tool | From | Input | Returns |
| --- | --- | --- | --- |
| `describe` | core | `entity` (optional) | Each source by its name, kind and address, with its entities, fields, types, keys, references, which fields pass, and an entity's `note` (rows the upstream hides from the login) |
| `query` | Postgres, MySQL | `sql` | Up to 200 rows per statement as JSON, the row count, and any notice (MySQL: its warnings, Sosie's notes among them); every value a consistent fake |
| `find` | MongoDB | `collection`; `filter`, `projection`, `sort`, `limit` as JSON or Extended JSON (optional) | Up to 200 documents as relaxed Extended JSON, a 64-bit integer past 2^53 kept whole |
| `aggregate` | MongoDB | `collection`, `pipeline` as a JSON array | Up to 200 documents, as `find` |
| `request` | REST | `path`: a path and query, or a link Sosie returned | The status and the JSON body of a GET through Sosie, up to 200 items of each list, within 50 s; it reaches the running Sosie only, whatever the path says |
| `graphql` | GraphQL | `query`, `variables` (optional) | The response of a query through Sosie, up to 200 items of each list, within 50 s |

Sources that share a tool's name share one tool: `query` goes to the Postgres or MySQL source named, and runs as
that source's. Several Sosies (another project's) may run at once: their sources are listed together, the newest
Sosie's first. A name two of them share goes to neither: the tool says where each is, and to stop one or rename
its source. When Sosie is not running, every tool says so, and how to start it. A tool for a
kind that is not running says which kinds are. Every tool is marked read-only. A MongoDB source, and a REST source without a document, learn their fields from the
answers, and their Sosie writes its entry again as they do. For REST, `describe` lists each entity a collection names that the API answered with a list,
with the fields met in it so far. An entity named after another word a client typed (a tenant's slug in
`/jones/profile`) is not listed: such a word is never shown to another request. Until the agent has listed a
collection, such an API is read by its paths.

## The plugin

`plugins/sosie`, in the [Agent Plugins](https://agent-plugins.org) 1.0 format: Sosie's MCP server and a skill, for
Claude Code, GitHub Copilot, VS Code, Cursor, Codex, Kiro and Devin, and hooks for Claude Code, Copilot CLI and VS
Code. It starts no Sosie and holds no credentials; it is a client of a running Sosie, like `sosie mcp`.

```
plugins/sosie/
  plugin.json          the plugin: name, version, description
  README.md            what it runs, and what its hooks read and write
  mcp.json             the MCP server
  skills/sosie/
    SKILL.md           how to read through Sosie
  hooks/
    hooks.json         SessionStart and SessionEnd, for Claude Code and Copilot CLI
    sosie.mjs          what the hooks read of Sosie, and where a session's files are
    session-start.mjs  which Sosies run; what a session's scan found that no session has reported
    session-end.mjs    starts the scan, and returns
    scan.mjs           sosie scan on one session, in a process of its own
  com.github.copilot/hooks/
    hooks.json         SessionStart and Stop, for VS Code
  .claude-plugin/plugin.json, .mcp.json
                       Claude Code's own files, built from plugin.json and mcp.json
.claude-plugin/marketplace.json, .cursor-plugin/marketplace.json, .agents/plugins/marketplace.json
                       the repository as a marketplace, for Claude Code, Copilot, Cursor and Codex
```

`plugin.json` and `mcp.json` are the source. `npx opencastle plugin build plugins/sosie` writes Claude Code's files from
them, keeping the fields only Claude Code reads, and `npx opencastle plugin index --name sosie --owner MonkiLabs`
writes the marketplaces. All are committed: an assistant reads them from the repository as they are.

**The MCP server** is `npx -y @sosie/cli@<version> mcp`, the CLI at the plugin's own version, so updating the plugin
is what moves it. Its tools are [`sosie mcp`'s](#core-sosie-mcp); Claude Code names them
`mcp__plugin_sosie_sosie__describe` and so on.

**The skill** loads when the sosie tools are there, the project has a `sosie.yml`, a database or API answers on
localhost from port 7674, or data looks like consistent fakes. It says:

- Start with `describe`, and use the tool of the source's kind, naming the source; a REST source without a document
  is read by its paths.
- Every value is a fake; a fake the agent saw finds its record again.
- Why a result can look wrong: order and ranges follow the real values, `LIKE` finds no fake, computed values are
  faked by type, `count` passes.
- What Sosie refuses, and that code written against it never hard-codes a fake.
- With no Sosie running: ask the developer to start one in their own terminal. Never start it, never ask for or touch
  a connection string or a variable `sosie.yml` names, nor `.env`; never change a source's `upstream` or `headers`;
  and never connect to an upstream directly.

**The hooks.** Agent Plugins 1.0 has no place for hooks, so each assistant reads its own file, in its own place,
and runs the same scripts. Each finds the plugin's folder by the token it replaces in a command.

| Assistant | Reads | Session start | Session end | Plugin's data |
| --- | --- | --- | --- | --- |
| Claude Code | `hooks/hooks.json`, `${CLAUDE_PLUGIN_ROOT}` | `SessionStart`; context in `hookSpecificOutput.additionalContext`, the report in `systemMessage` too | `SessionEnd`, with `transcript_path`; 1.5 s, nothing it prints shown | `CLAUDE_PLUGIN_DATA` |
| Copilot CLI | the same file, `${CLAUDE_PLUGIN_ROOT}` | `sessionStart`; context in a top-level `additionalContext` | `sessionEnd`, with the session's id only: its files are under `session-state/<id>`, a folder, or `<id>.jsonl` before, in Copilot CLI's folder: the one `--config-dir` names, which holds the plugin's data in `plugin-data/`, or `$COPILOT_HOME`, or `~/.copilot`. A session not found is reported as a scan that failed | `CLAUDE_PLUGIN_DATA` |
| VS Code | `com.github.copilot/hooks/hooks.json`, `${PLUGIN_ROOT}` | `SessionStart`, as Claude Code; also run when a subagent starts | none: `Stop`, after each turn, with `transcript_path`; also run when a subagent stops | none: `$SOSIE_HOME/plugin` |

Copilot CLI is told apart by the `COPILOT_PLUGIN_DATA` it sets beside `CLAUDE_PLUGIN_DATA`. VS Code reads only the
file in its namespace, for an Agent Plugin, and Copilot CLI only `hooks/hooks.json`, so no hook runs twice.

| Hook | Reads | Does |
| --- | --- | --- |
| Session start, within 10 s | `$SOSIE_HOME/running/`, keeping the entries whose process is alive; `sosie.yml` in the session's folder; `scans/` in the plugin's data | Tells the agent each running source, by its name, kind and address (`shop (postgres) at postgres://localhost:7674/shop`), or, with a `sosie.yml` and none running, to ask the developer to start one. Reports what scans of this project's sessions found that no session has reported yet: a scan keeps its session's folder, and one that has none (an older one, or a session without a `cwd`) is reported in any. Says nothing when there is nothing to say. For a subagent, only which Sosies run: the report is the developer's |
| Session end, or VS Code's `Stop` | The session's files: its transcript, and the folder beside it, named the same, where Claude Code keeps subagent transcripts and long tool results; or Copilot CLI's session folder | When a store exists, takes the session's lock, created only if none is there, starts `scan.mjs` in a process of its own with the session's folder, puts its pid in the lock, and returns: two turns that end together start one scan. While a scan of the session holds the lock, asks it to run once more instead; a lock no live scan holds is taken over. Nothing for a subagent |

A hook gets little time, and a scan reads the whole store, so the scan runs on its own and the next session reports
it. `scan.mjs` runs `npx -y @sosie/cli@<version> scan <files>` with `NO_COLOR`, within 10 minutes, from the plugin's
data folder rather than the project's, so a `@sosie/cli` in the project's `node_modules` never runs in its place. It
holds `scans/<session>.lock` while it runs, and runs again while `<session>.again` is there. The lock holds its pid,
written again each time it scans; its output has no cap, as a session that leaked much prints a line per finding: a lock whose pid is not this user's live process, or older than a scan may run, was
left by a scan that was killed, and counts for nothing. On Windows, where `npx` is a batch file only `cmd.exe` runs,
it runs npm's `npx-cli.js` beside `node`, with no shell, or each argument quoted; and no window opens. It reads the
[lines `sosie scan` prints](#core-sosie-scan) and adds, to `scans/<session>.json` (mode 0600), each finding's file,
line and domain: never the value. What earlier scans found stays until a session reports it, each finding once: a
scan that fails keeps it, with what it found before it failed and the line of its error beside it (exit 1 with nothing found is the CLI's own error); a clean one ends the
failure. Each file is written to a draft and renamed into place.

A session start reads each result, reports the findings not in `seen/<session>.json` and the failure, and only once
its answer is written adds them there and removes the result: a start that fails on the way leaves them for the next,
and a result a scan added to meanwhile stays. VS Code scans a session after each turn, and finds the same lines
again. A `seen` that cannot be read is read as empty. A month after its last change, a session's `seen` is
forgotten.

The agent is told to tell the developer first and, when something was found, not to open those files: reading one
would bring the real value into the new session. In Claude Code and VS Code the same text goes in the hook's
`systemMessage`, for the assistant to show the developer; Copilot CLI reads only the context.

**A release** of `@sosie/cli` sets its version in `plugin.json` and in `mcp.json`, then runs `opencastle plugin
build`. `test/plugin.test.ts` fails until both agree with `packages/cli/package.json`.

**Limits.**

- A finding is reported when the next session starts, not as the session ends. Until one starts, it waits.
- Claude Code's documentation does not say whether it shows a SessionStart hook's `systemMessage`. The agent is told
  to say it first either way.
- The skill is advice. A working agent follows it; it is no wall against one that hunts for the credentials (see the
  [threat model](hld.md#threat-model)).
- Cursor and Codex get no hooks yet: their transcripts are for `sosie scan` by hand. Cursor runs a plugin's hooks
  only from its own package format (`.cursor-plugin/plugin.json`), in a hooks format of its own, and reads an Agent
  Plugin for its skills and MCP servers alone. Codex reads hooks as Claude Code writes them, but its code loads none
  from an Agent Plugin (November 2026, Codex 0.166), and asks the developer to trust each plugin's hooks. Either
  would take a package of its own beside this one; neither could be run here to check one.
- In VS Code, a finding is reported at the start of a session, while the session it was found in may still be open.

## Postgres source

### Endpoint

It listens on 127.0.0.1, and on ::1 too, since the address it prints says
`localhost`. Supported: start-up without TLS (SSL and GSS requests are
answered no), any user and database name, no password; protocol 3.0 (a client
asking for 3.2 is told 3.0); the simple query protocol; the extended protocol
(Parse, Bind, Describe, Execute, Close, Sync, Flush), with results and
parameters in text or [binary format](#binary-format); cancel requests, forwarded upstream. Refused with a clear error:
COPY, function calls (answered with an error and
ReadyForQuery, as Postgres answers them). After an error, every message up to
the next Sync is discarded, a simple Query too, as Postgres does. A message
that does not parse closes its own connection, never the process; a malformed
array literal is an error, never a loop.

### Upstream

One `pg` connection per client, opened at its start-up. pg's Client connects
it; Sosie then takes over the connection's messages and relays each frontend
message with a Flush, so its own errors fall in the right place among
upstream's replies. The session is read-only from its start-up options:
`default_transaction_read_only=on`, `statement_timeout` at the source's `timeout` (30 s),
`idle_in_transaction_session_timeout=5min` (a transaction an agent leaves open
would hold locks on the database), ISO dates, hex bytea. A client may lower
either timeout, never lift it. Two more settings are pinned because they change how Postgres reads a
statement's text, which Sosie's parser must read the same way:
`standard_conforming_strings=on` (off, `'a\''` ends elsewhere) and
`client_encoding=UTF8`. Settings in the connection string's own `options`, and
a role's or database's defaults, are overridden: Sosie's come last. Start-up
settings in the connection string itself (`statement_timeout`,
`client_encoding`, `replication` and the like), which Postgres would apply
after Sosie's, are dropped.

**Poolers.** A pooler between may drop what a client asks for at start-up: Supabase's keeps a few settings of `options`
and no other. So each session asks `pg_settings` which of Sosie's settings came from its start-up (`source` is
`client`). If one did not, every transaction sets them all, with `SET LOCAL`, before anything else in it goes upstream.
They are sent ahead of the client's statement without a Sync between, so Postgres takes both as one transaction, with no
round trip of their own, and a `BEGIN` there goes on with it. A statement that follows a `COMMIT` or a `ROLLBACK` in the
same message has them set again. `DISCARD`, which has to be alone in its transaction and reads nothing, goes without.
An error in setting them ends the session.

A plain `SET` after connecting would not do: a client's `RESET ALL` or `DISCARD ALL` undoes it, and a pooler that hands
out a connection per transaction runs the next one on another, and gives this one, still set, to another program. A
timeout or a date style the client sets itself with `SET`, within what the guard allows, is what its next transactions
set; one set with `set_config` lasts for its transaction. The client is told Sosie's values of the settings Postgres
reports (ParameterStatus), as those are what its statements run with.

**TLS.** pg connects without it unless the connection string asks (`sslmode`, `ssl`, `sslrootcert` and the like) or
`PGSSLMODE` does, and says nothing. What crosses there is real, so to another machine (any host but `localhost`,
127.0.0.0/8, `::1` and a socket's folder), where neither says, the first connection asks for TLS. It does not check the
certificate, as many providers sign their own: `sslmode=verify-full` does. Only where the server answers that it has no
TLS does it connect without, with a warning at start; any other failure is an error that names `sslmode=disable`. The
sessions after it do as the first one did, so nobody between can have a later one sent in the clear by answering for
the server. A certificate this machine does not trust is an error that names `sslrootcert`.

At start, the terminal is told what of the login would mislead: a superuser or replication login, a login that can
write, and row security. A table with row security on and no policy that lets the login read (a permissive one, for
`SELECT` or for all, given to everyone or to a role it is in) shows it no row at all (common
where an app reads with a role or key that bypasses it, as on Supabase): its answers would look like an empty
table, so Sosie names such tables, and those that show only the rows their policies allow. The owner,
a superuser and a login with `BYPASSRLS` are not subject to it. The client is told too, as an agent does not see the
terminal: a `NOTICE` before the first answer of its session that reads such a table, and the table's `note` in
`describe`, which also says of a table that the login may not read it.

A simple query is run upstream with the extended protocol, statement by
statement, executing at most `max-rows` + 1 rows: a result cut at the cap
returns `max-rows` rows and a notice.

### Schema

Tables, views, materialised views and foreign tables; columns, types, enum
labels, single-column primary and unique keys, and foreign keys (each column
of a composite one), read once from `pg_catalog` and mapped to the neutral
schema; and the names of user-defined functions, operators and types, which make a query one on data. An extension's
operator in compiled code (`citext`'s `=`) is none: it reads no rows, and psql's `\d` compares the catalogs with an
operator of that name. Field ids are `table.column`, or `schema.table.column` outside
`public`. A partition's columns are its parent's fields. A view column shares
the values of the column it selects unchanged, read from the view's own
definition (`pg_get_viewdef`) with Postgres's parser: `SELECT u.email FROM
users u` shares `users.email`; a column the view computes (`upper(email)`, a
cast, `name || full_name`), or takes from a subquery or a `UNION`, fakes in its
own domain and passes only if `sosie.yml` lists it.

| Postgres | Neutral |
| --- | --- |
| `text`, `varchar`, `char`, `citext`, `name` | `string` (with `maxLength`) |
| `int2`, `int4`, `int8`, `oid` | `integer` |
| `numeric`, `float4`, `float8`, `money` | `decimal` |
| `bool` | `boolean` |
| An enum type | `enum` |
| `date`, `timestamp`, `timestamptz`, `time`, `timetz`, `interval` | `date`, `datetime`, `time`, `interval` |
| `bit`, `varbit` | `bits` |
| `uuid`, `json`, `jsonb`, `bytea`, `inet`, `cidr` | `uuid`, `json`, `json`, `bytes`, `ip`, `ip` |
| A domain | its base type, through a domain over another, an enum or an array |
| Arrays of any of these | `array` |
| A range or a multirange of any of these (`int4range`, `tstzrange`, `datemultirange`) | `range` |
| Anything else | `unknown` |

### Guard

Each statement is parsed. Allowed: `SELECT` and `WITH`, unless they have
`INTO`, a data-changing CTE, `FOR UPDATE` or `FOR SHARE`; `SHOW`; `SET` and
`RESET`, except the settings that keep the session read-only and its login
what it is (`default_transaction_read_only`, `transaction_read_only`, `role`,
`session_authorization`, `READ WRITE` transactions), the pinned settings
(`standard_conforming_strings` and `client_encoding` may only be set to the
values Sosie pinned), and `statement_timeout` or
`idle_in_transaction_session_timeout` above the limit Sosie started with; `BEGIN`, `COMMIT`, `ROLLBACK` and
savepoints; cursors (`DECLARE`, `FETCH`, `CLOSE`), but not `WITH HOLD`, whose
query runs at `COMMIT`; `PREPARE`, `EXECUTE`,
`DEALLOCATE`, `DISCARD`. Refused: everything else, including `EXPLAIN`, whose
plan would print the real values Sosie substituted.

Refused relations, because they hold row values, queries with their values,
credentials, or where the database is: `pg_stats`, `pg_stats_ext`,
`pg_stats_ext_exprs`, `pg_statistic`, `pg_statistic_ext_data`,
`pg_largeobject`, every `pg_toast` table, `pg_stat_activity`,
`pg_stat_statements`, `pg_stat_statements_info`, `pg_prepared_statements`, `pg_cursors`,
`pg_backend_memory_contexts`, `pg_authid`, `pg_shadow`, `pg_user_mapping`, `pg_user_mappings`,
`pg_stat_wal_receiver`, `pg_stat_replication`, `pg_stat_ssl`, `pg_stat_gssapi`, `pg_hba_file_rules`,
`pg_ident_file_mappings`, `pg_file_settings`, `pg_settings`, `pg_config`, `pg_sequences`,
`pg_subscription`, `pg_foreign_server`, `pg_db_role_setting` (per-database and per-role settings may hold secrets),
and in `information_schema`
`foreign_server_options`, `user_mapping_options` and the `_pg_` views behind
them; and the functions behind the refused views. `SHOW` and
`current_setting()` refuse the settings that say where the database is
(`listen_addresses`, `port`, `data_directory`, `primary_conninfo`,
`archive_command`, `log_directory`, `ssl_crl_dir`, `dynamic_library_path` and the like, and `SHOW ALL`), as do
`inet_client_addr()`, `pg_stat_get_backend_client_addr()` and `_port()`,
`pg_config()` and `pg_tablespace_location()`; `pg_settings` and `pg_show_all_settings()`, which list
them all, are refused. `RESET` of the settings that keep the session
read-only is refused like `SET`. Refused functions: those that reveal where the
database is (`inet_server_addr`), read files or raw pages, run SQL given as
text (`query_to_xml` and its family, `ts_stat`, `ts_rewrite`, `dblink`), read
logical decoding or WAL, return other sessions' queries or real key values
(`pg_sequence_last_value`); and `set_config` with a value from anywhere but
the query or a parameter, which could copy a value from the rows into a
setting. Written in the query, its setting and value are checked as `SET`'s
are; a parameter, which Sosie turns back only where it is compared with a
column, may set any setting but those Sosie checks, as asyncpg does around
reading the catalog. A setting named by a parameter is refused. Refused too, because a superuser or replication login
could run them: functions that change the server (replication slots,
`pg_switch_wal`, `pg_reload_conf`, statistics resets and imports, large
objects, `pg_notify`) or hold locks other sessions wait on (advisory locks).
The session is read-only too, so a statement the guard misses still cannot
write.

`pg_roles` and `pg_user` hold the same settings, in `rolconfig` and `useconfig`, beside what psql's `\d` (a
table's policies) and `\du` read of each role: they are read by their other columns, each named. A statement that
reads one is refused when it names the settings column, or could show it: a `*`, a whole row (`r::text`,
`row_to_json(r)`, `r.text`, which calls a function on it), an alias that renames columns, or a named join.

A CTE's query sees only the CTEs before it, and with `RECURSIVE` every one,
itself included, as Postgres reads it: in `WITH users AS (SELECT * FROM users)`
the inner `users` is the table. A relation named without a schema is a catalog only if Postgres has a catalog
of that name and no user table shares it; an alias that renames columns
(`users AS u(a, b)`) makes Sosie place none of its columns.

**Which column a name means** decides how a path into a json column, and what is compared with a column, is faked. It is
read as Postgres reads it: in the nearest query that has the name, and there in one relation alone. A join with an alias
hides the relations in it; a name that `USING` or `NATURAL` merges, or that a relation Sosie does not know may hold, is
placed nowhere; a subquery in a `FROM` sees its neighbours only with `LATERAL`. A table named without its schema is the
first of that name along `search_path`, as the login's sessions start with it. Once the client may have changed that (`SET`,
`set_config`, a function of the database's own), a column of such a table is no longer one that passes, in statements
prepared before as well.

**Catalog-only reads** touch no user table and run no user-defined code (a
function, operator or type, which could read one), and read no setting that
code may have written (custom settings, `application_name`): `\d` in psql, ORMs
reading the schema, `SELECT version()`. Their results pass unchanged and
nothing in them is rewritten, except that a column Postgres says came from a
table other than a system catalog is still faked.

### Rewriting

Constants and parameters compared by equality (`=`, `<>`, `IN`, `= ANY`, `IS
DISTINCT FROM`) are looked up, with the column on the other side when the
statement names one: through aliases, schemas, subqueries, CTEs and enclosing queries. A column
of a catalog is left alone, and so is a number compared with a count. Looked up too, each as it is compared:

- beside `lower(…)` or `upper(…)` of a column, or of a path's text, however the fake is cased, and the real value folded
  the same way; a fake that `SELECT lower(email)` itself showed is a computed one, used when it names one real value;
- the pattern of `LIKE` and `ILIKE` when it is a whole fake, with a `%` before it, after it, both or neither: its real
  value is escaped, so a `%` or `_` in it matches itself. A part of a fake stays as written;
- a path's text (`profile->>'email' = '…'`) in the domain its leaf has;
- a document (`profile @> '{…}'`, `profile->'address' = '{…}'`), each leaf and each faked key in it where it stands; and
  the items of a list (`tags @> '{…}'`, `'…' = ANY(tags)`).

`LIMIT`, `OFFSET` and other constants are never
looked up. A real value found replaces the fake, and the statement is printed
back to SQL; a statement with nothing to replace goes upstream exactly as the
client wrote it. Booleans and enum labels are turned back by their domain's
flip and shuffle. A parameter a client sends in binary format is read back
to text by its type first, and goes upstream as text when it was turned back,
as the client sent it when not; one of a type Sosie cannot read is used as
written.

### Results

`pg` reports each result column's source table OID and column number, which
name the field, even through `SELECT *`, aliases, joins, subqueries, CTEs and
views.

| The result column | Goes to |
| --- | --- |
| A table column | `Faker.value` with its field |
| A column only cast to another type, named in full from a table named in full (`"public"."users"."role"::text`, as Prisma selects enums) | `Faker.value` with its field. A shorter name could mean another column (`search_path`, an alias's column list), so it is computed |
| A constant the client wrote (`SELECT 1 FROM users`) | Unchanged |
| Postgres's own `jsonb_typeof(…)` and `json_typeof(…)` | Unchanged: the kind of a value, which the document's structure shows |
| A column of a system catalog | Unchanged |
| A column of a table Sosie knows, in a statement the guard took for catalog-only | `Faker.value` with its field: Postgres's word wins |
| A column of a table Sosie does not know | `Faker.computed` with its type |
| Postgres's own `count(…)` over rows that come from tables, handed on by a subquery, a CTE, `coalesce` with a constant, or a cast to a built-in number or text | Unchanged: it holds no value from a row. A count over rows a value made (any set-returning function in the catalog, such as `generate_series`, `unnest` or `ts_parse`; a recursive CTE; `TABLESAMPLE`; a `LIMIT`, an `OFFSET` or a window's frame read from a row; user code) is faked, and so is anything a query computes from a count |
| A column of `UNION`, `INTERSECT` or `EXCEPT` | By what the arms have in its place, as Postgres reports no source for it. Unchanged where each has a count, a constant or a field that passes (a count beside a field is neither); `Faker.value` with its field where each has the same one; `Faker.computed` with its type otherwise. A field counts only where the query names the column, itself or in a subquery or a CTE that hands it on, and no other table can be meant: a `*`'s columns may have another order since Sosie read the schema |
| Anything else a query computes | `Faker.computed` with the type of its OID, read from `pg_type` at start-up: a domain as its base type, an array of an enum (`array_agg(role)`) as one |
| From a catalog-only read | Unchanged |

What the guard makes of a select list is matched to the result by place, and by name where the query says it: a result
with other columns than the list (a `*` over a table changed since the start) is faked by type throughout.

Postgres reports some settings when they change (ParameterStatus). Those it checks the values of (encodings, date
styles, the time zone, versions, flags) are relayed as they are. Any other (`application_name`, `search_path`) is
shown when the client wrote that value, at start-up or in the statement it sent last, and faked otherwise: a function
can set one from a row, out of the guard's sight. At start-up only the checked ones, and the client's own
`application_name`, are sent.

### Binary format

Sosie reads every value upstream as text, which is what it fakes, and writes
the faked text in binary for each column a client's Bind asks for that way
(asyncpg and pgx always, JDBC once it prepares a statement), as Postgres's own
send function would; RowDescription says which. A parameter sent in binary is
read back to text by its type, from Parse or from Describe, which Sosie asks
upstream for when the client did not.

A type is known by its send function, read from `pg_type` at start-up: a
domain sends as its base type, an enum as its label, an array by its element.
Written: every type Sosie fakes but `money`, ranges and multiranges, and the catalog's own a driver reads: the
integers, `oid`, `xid`, `float4` and `float8`, `numeric`, the text types,
`name`, `"char"`, `bytea`, `bool`, `uuid`, `json` and `jsonb`, `date`, `time`,
`timetz`, `timestamp`, `timestamptz`, `interval`, `bit`, `varbit`, `inet`, `cidr`, `pg_lsn`,
`int2vector`, `oidvector`, `void`, and arrays of them. A column of another
type asked for in binary is refused before its rows, naming the column and
its type (`0A000`): `regclass` and its family, whose text is a name and
whose binary is an OID; composite values, ranges, geometry, `money`. Text a
codec cannot read, as after a client's `SET DateStyle`, ends the statement
with `22P03` once upstream has finished it. A binary array parameter's header is checked before the array is
built, as Postgres's `array_recv` checks it: at most six dimensions, none negative, an empty array where one is 0, and
no more elements than the message has the four bytes each takes for.

### Errors

What an upstream error or notice says depends on when Postgres raised it,
because no pattern finds every value a message may quote: Postgres prints
some quoted, some unquoted (`date field value out of range: 1988-14-29`), and
some with no digit at all (`operator does not exist: Vantaville`).

- **Before any row is read**, while Postgres parses, checks and plans a
  statement, a message holds only what the client wrote and the schema:
  `column "nope" does not exist`, `invalid input syntax for type integer:
  "x"`. It comes back through `RequestScope.scrub`: each real value Sosie
  substituted is turned back into its fake, and quoted text or a word with a
  digit that the client did not write, and that names no table or column, is
  masked. The hint is kept, scrubbed the same way.
- **While a statement that reads rows runs**, and at `COMMIT` and the end of
  a request, where work deferred to the end of a transaction runs, only the
  code comes back, with what it means: `invalid text representation (22P02): Sosie hides the rest of
  this message, which may quote a value from your rows.` Codes whose messages
  never quote a value keep their text: a cancel or timeout, read-only, division
  by zero, running out of resources, serialisation failures.
- **From function code** (an error or notice with a context, or a `P0` code),
  the text is hidden whenever it comes: `RAISE EXCEPTION 'user % is not
  allowed', email` can say anything.

Detail and context are always dropped, because they quote rows.

A statement Sosie refuses aborts the transaction it is in, as an error does in
Postgres: what follows fails until `ROLLBACK`, and `COMMIT` rolls back. The position is kept only when the statement went
upstream as the client wrote it.

| Situation | Message |
| --- | --- |
| A write | `This statement changes data. Sosie is read-only.` |
| A refused catalog | `pg_stats holds real values from your tables, so Sosie does not read it.` |
| Upstream unreachable at start | `Cannot connect to db.internal:5432/app: …`, in Sosie's terminal |
| Upstream unreachable for a client | `Sosie cannot reach its upstream database. The terminal running Sosie says why.` |

### Limits

- Order and ranges follow the real values: `ORDER BY` sorts by them, and `>`
  or `BETWEEN` compare them.
- `LIKE` and other partial matches filter the real values, so a piece of a fake
  finds nothing.
- A fake in a document or a pattern the query builds (`jsonb_build_object('email', '…')`, `'%' || '…'`) is used as
  written.
- A bare boolean condition (`WHERE active`) filters the real values while the
  fakes may show flipped ones; `active = true` is turned back.
- A value Sosie never showed is used as written, so it filters on the real
  value it happens to be.
- Values passed to a prepared statement in SQL (`EXECUTE p('…')`) are used as
  written; fakes in Bind parameters and in the statement itself are turned
  back.
- Composite values (`SELECT u FROM users u`) and types Sosie does not know come
  back as `NULL`.
- Rows fetched from a cursor carry no source column, so they are faked by type,
  not by field: consistent, but not in the field's domain or format.
- A json column keyed by lowercase words that are data (usernames) keeps those
  keys, since they look like structure.
- A value a function in the database copies into a setting, readable with
  `SHOW` or `current_setting()`: Sosie checks `set_config` from clients, but
  not what the database's own code does.
- A `timestamptz` parameter sent in binary is not turned back: Sosie reads it
  in UTC, and knows a fake as it wrote it, in the session's time zone. It is
  used as the client sent it.
- `count(…)` with a filter answers yes-or-no questions about real values
  (`WHERE id <= (SELECT score …)`), as the threat model says of filters.

## MySQL source

For MySQL 8.0 and later; 8.4 LTS and 9 are tested. MariaDB is refused at start-up, for now. Its `upstream` is
`mysql://user:password@host:3306/database`, its database named.

**TLS.** mysql2 connects without it unless told to. To another machine, where the connection string says nothing of it
or says `ssl-mode=PREFERRED`, the first connection asks for TLS without checking the certificate, as the `mysql` client
does: MySQL makes its own when it is set up, which no machine trusts. Only where the server's greeting says that it has no
TLS does it connect without, with a warning at start, and the sessions after it do as the first one did, as Postgres's
do. `REQUIRED`, `VERIFY_CA` and `VERIFY_IDENTITY` make every session use it: encrypted only; with a certificate this
machine trusts; or with one that also names the server, which takes the server's name in the string and not its address.
Without TLS, `caching_sha2_password` may need the server's public key, which somebody between could replace by their own
to read the password: Sosie asks for it from a server on this machine only, or with `?allowPublicKeyRetrieval=true`, and
else says how to connect.

### Endpoint

It listens on 127.0.0.1, and on ::1 too, and its address says `127.0.0.1`: MySQL's own client takes `localhost` for its
Unix socket. The greeting is the version 10 handshake with the upstream's version, offering `caching_sha2_password`,
protocol 4.1 and pluggable authentication, and neither TLS nor compression. Any user is taken, with any password or
none, which Sosie never checks: the address is this machine's. The database a client names is `USE`d. Supported:
`COM_QUERY` in the text protocol, with the classic EOF packets; prepared statements (below); `COM_INIT_DB`,
`COM_PING`, `COM_QUIT`, `COM_RESET_CONNECTION` (a new session upstream, in the database the client was in, as MySQL
keeps it: the guard reads unqualified names there; prepared statements gone), `COM_SET_OPTION` (multiple statements
on or off), `COM_STATISTICS`, which answers a line of Sosie's own; `COM_FIELD_LIST` answers no columns. Refused:
`COM_CHANGE_USER`; any other command gets `1047 Unknown command`. The status flags of
each OK, whether the session commits each statement and is in a transaction, are the server's; after rows, Sosie sets
the transaction's when autocommit is off and the statement read a table.

Several statements in one query run when the client asked for multiple statements at the handshake, or turned them on
with `COM_SET_OPTION`. The query is split at each semicolon outside quotes and comments, and each piece parsed on its
own: it must be one statement, and the pieces as many as the whole query's statements, or the query is refused. Every
piece is checked before the first runs, a `USE` among them followed, so one refused stops them all; then each is sent
upstream on its own, on a session that runs one statement per query, and answered with `SERVER_MORE_RESULTS_EXISTS`
until the last. The first that fails ends the answer with its error, as MySQL's does.

### Prepared statements

`COM_STMT_PREPARE` checks the statement as `COM_QUERY` does, and asks MySQL to prepare it, its literals turned back,
for its result columns and parameters; Sosie closes it there at once. MySQL's count of parameters must be the guard's,
and each `?` the guard found must be one in the text: otherwise the statement is refused, since each value is written
where the guard read a `?`. The answer gives the client an id of Sosie's, MySQL's parameter definitions, and its
columns, named from the client's text (see Results).

`COM_STMT_EXECUTE` reads the parameters in the binary protocol: the null bitmap, the types (or those bound last), the
values, and a parameter's data sent ahead with `COM_STMT_SEND_LONG_DATA` (64 MB at most, as `max_allowed_packet`).
Each is written into the statement's text as a literal, spaced so it runs into nothing: an integer or a decimal as
itself, a negative one in parentheses, a double as a whole number or with an exponent (a `DOUBLE` to MySQL, not a
`DECIMAL`), a string quoted with backslash escapes, bytes (a `BLOB`, or a string that is not UTF-8) as `X'…'`, a date
or time quoted. A parameter compared with a column is looked up as a literal is (bytes never are: see Limits), a date
or time with each length of fraction that drops only zeros, so a `Date` a driver read from a `DATETIME(3)` fake finds it.
A `NaN` or infinite double has no literal, and a packet cut short reads as none: both get `1210 Incorrect
arguments`. The statement then runs upstream as text, and its
rows are written back in the binary protocol from the text MySQL sent: integers by their width and sign, floats,
dates and times in their binary forms, everything else as bytes. A value that does not read as its type is sent as
`NULL`. A client that asks for a cursor gets the rows at once, as MySQL answers a statement that cannot have one;
`COM_STMT_FETCH` says no cursor is open. `COM_STMT_RESET` drops the data sent ahead; `COM_STMT_CLOSE` the statement.
A session holds 16,382 at most, as `max_prepared_stmt_count`. One run after a `USE` is checked again in the database
the session is now in, and runs there.

### Upstream

One session per client, opened with mysql2 at the handshake, and set at its start:

| Setting | Value |
| --- | --- |
| `transaction_read_only` | `ON` |
| `max_execution_time` | The source's `timeout`, 30 s by default |
| `sql_mode` | The server's, without `ANSI_QUOTES`, `NO_BACKSLASH_ESCAPES`, `PIPES_AS_CONCAT`, `IGNORE_SPACE`, `HIGH_NOT_PRECEDENCE` and `ANSI`: MySQL reads each statement's text as Sosie's parser does |
| `sql_select_limit` | `max-rows` plus one; a `SELECT` with a `LIMIT` of its own is read to its end, the rows past the cap dropped |
| Character set | `utf8mb4` |

Each value comes back as the server's text bytes (mysql2's `typeCast: false`): a 64-bit id keeps its digits, a BLOB
its bytes.

`max_execution_time` stops a `SELECT` only. A statement still running a second past the timeout (a `SET @x = (SELECT
…)`, a `SHOW`, a `SELECT` MySQL let run) is stopped by Sosie with `KILL QUERY`, from a connection of its own, and
answered with error 3024, as MySQL answers a `SELECT`; the next statement waits for the kill. A kill that fails ends
the session.

### Schema

From `information_schema`, every database the login can see but MySQL's own (`information_schema`, `mysql`,
`performance_schema`, `sys`): tables and views, columns and their types, an index of one column that is unique or the
primary key, foreign keys, and stored functions. A field's id is `table.column` in the database the connection string
names, `database.table.column` elsewhere. Types map as `tinyint(1)` to boolean; the integers by size, `year` as a `smallint`; `decimal`,
`float` and `double` to decimal; `char`, `varchar`, the texts and `set` to string, `char` and `varchar` with their length;
the binaries and blobs to bytes; `enum` to an enum with its labels; `json`; the dates and times. `bit` to bits, of its
length; spatial types and `vector` have none: their values come back `NULL`.

A view's column shares its table's values when it is named as a column of exactly one table the view reads, from
`VIEW_TABLE_USAGE`. MySQL shows that only to a login with `SHOW VIEW`: without it, a view's column shares the values
of a column of that name when only one table of its database has one, and Sosie says at start-up how many views it
cannot see into.

`SHOW GRANTS` says whether the login can change data, or is an administrator or may read files (`FILE`): Sosie warns
of either.

### Guard

The parser is sqlparser's MySQL dialect: it reads an executable comment (`/*!50000 … */`) as MySQL runs it, joins
`'a' 'b'` into one literal, and reads backslash escapes and introducers (`_utf8mb4'…'`). A statement it cannot parse
is refused, a valid one included: a guard must not let through what it did not read.

- **Allowed:** `SELECT`, `WITH` and `VALUES`; `SHOW` of tables, columns, databases, `CREATE TABLE` and views,
  indexes, grants, table and routine status, collations and the like; `DESCRIBE`; `USE`; `START TRANSACTION` (not
  `READ WRITE`), `COMMIT`, `ROLLBACK`, savepoints; `SET NAMES` and `SET` of this session's settings.
- **Refused:** whatever changes data (error 1792, SQLSTATE `25006`, `This statement changes data. Sosie is
  read-only.`), `EXPLAIN`, `SELECT
  … INTO`, row locks (`FOR UPDATE`, `FOR SHARE`), and any statement not allowed above.
- **Databases and tables:** `mysql` (password hashes, the general and slow logs), `performance_schema` and `sys`
  (statements with their values), and from `information_schema` the process list, `INNODB_TRX` and the optimizer trace
  (queries), `COLUMN_STATISTICS` (histograms of real values), the lock tables (key values), and `FILES` and the
  tablespace tables (where the files are). The rest of `information_schema` is the schema, and passes.
- **Functions:** `LOAD_FILE()`; `GET_LOCK()`, `RELEASE_LOCK()`, `RELEASE_ALL_LOCKS()` and `IS_USED_LOCK()`, which
  hold a lock other sessions wait on or say which session holds one (`IS_FREE_LOCK()` says only whether one is
  free, and passes); waits on replication; `sys_exec()` and
  `sys_eval()`. A function that is not one of MySQL's own (the names in its help tables), or one named with its
  database, may be stored or loadable, made since Sosie started, and read rows the guard cannot see: the statement
  reads data, and what the function returns is faked.
- **Settings:** `@@datadir`, `@@hostname`, `@@port` and the other settings Sosie lists that say where the database,
  its files, its keys, its certificates or its peers are (`@@caching_sha2_password_private_key_path`,
  `@@innodb_doublewrite_dir`, `@@mysqlx_ssl_*`, the group replication addresses); `SHOW VARIABLES`, `SHOW STATUS`
  (the X Protocol's socket and port, the TLS files) and `SHOW PROCESSLIST`. A `SET` changes this session only, to
  a value written in the query: copied from a row, a setting would come back real from `SELECT @@name`. Kept:
  `transaction_read_only` on, `sql_mode` set by name only, to modes that leave how text is read alone (not by
  number, which can turn any mode on, and not `DEFAULT`, the server's own), `utf8mb4` (`SET NAMES`), `max_execution_time` above zero and within the timeout, `sql_select_limit`
  within the cap. A user variable (`@x`) may hold a row's value: what it gives back is faked. An optimizer hint sets
  for one statement what `SET` does for the session: `MAX_EXECUTION_TIME(n)` is held to the timeout, and each
  `SET_VAR(name = value)` read as `SET SESSION name = value`. `SET GLOBAL`, `PERSIST` and `PERSIST_ONLY` are refused;
  sqlparser reads `SET GLOBAL TRANSACTION` as `SET TRANSACTION`, so a `GLOBAL` anywhere in the statement's text, a
  comment's included, refuses it.

### Rewriting

A literal compared by `=`, `<>`, `<=>` or `IN` with a column, through aliases, databases, derived tables, CTEs,
parentheses, an introducer and `COLLATE`, is looked up in that column's domain: a derived table's or a CTE's column
is the field it selects, renamed or through `*`, and one it computes is no field's. A recursive CTE reads itself, not
a table of that name. A column of MySQL's own catalog is not a fake's. Only the literals turned back are replaced, where sqlparser places them in the text; the rest of the
statement goes upstream as the client wrote it. A literal whose text there does not read as its value (`'a' 'b'`) is
left alone. A real value is written as a number, or quoted with backslash escapes, which Sosie keeps on. A prepared
statement's parameters are written in the same way, each where its `?` is.

### Results

MySQL names each result column's database, table (`org_table`) and column. A column of a table Sosie knows is faked by
its field; of MySQL's own databases, it passes; of a table Sosie does not know, made since it started, it is faked by
its type. A column with no table was computed, and is faked by its protocol type, unless the statement read only the
catalog, or it is `COUNT(…)` or a literal the client wrote. MySQL names no table for a `UNION`'s columns: each is a
count or a literal only where every branch has one in its place, and is otherwise faked by type. A column of MySQL's
data dictionary, a table with no database (`DESCRIBE`, `SHOW INDEX`), passes in a statement that reads only the
catalog. `SHOW` and `DESCRIBE` pass whole. Bytes are faked in hex and written back as bytes; a `BIT`'s bytes are read as
its bits, faked, and written back in as many bytes.

MySQL names a computed column by its text as it received it, at most 255 characters, and a derived table's or a CTE's
column in its `org_name` too: with a real value in it where Sosie turned one back, or wrote a parameter's in. So each
such name is found in what Sosie sent and taken from the client's own text at the same place, a literal Sosie put
there read as the client wrote it: a parameter as `?`, as MySQL names it in a prepared statement. A name not found
there is scrubbed of what was turned back, and anything quoted in it that the client did not write is shown as `'…'`.

So a column MySQL names a table for is faked by what MySQL says of it, whatever the guard made of the statement, and
any such column from a table of yours makes the statement one that reads data. A column it names no table for rests
on the guard's reading: whether the statement reads data, and what is in its place in each branch. Where the guard
cannot tell (a function or table it does not know), it reads the statement as reading data.

### Errors

An error about the statement itself (syntax, an unknown column, table or database, access denied, read-only, the
time limit) comes back with every value Sosie substituted turned back into its fake. Any other comes back as its code,
`Error 1292: Sosie hides the rest of this message, which may quote a value from your rows.` Two nets under that list:

- A syntax error quotes the statement from where MySQL stopped reading, at most 80 characters: of what Sosie sent,
  so it can stop inside a real value, and a part of one is not turned back. Sosie finds the quote in what it sent,
  maps the place back over the literals it replaced, and quotes the client's own text from there.
- Anything else in single quotes that the client did not write, that is not one of MySQL's own phrases (`'where
  clause'`), and of which no dotted part names a database, table or column, is shown as `'…'`. A quote opens and
  closes at a word's edge, so MySQL's "doesn't" opens none.

`SHOW WARNINGS` and `SHOW ERRORS` show the warnings of the last statement sent upstream, scrubbed with what was
substituted in that statement, and hide each message the same way. They list first what Sosie has to say, such as a
result cut at the cap.

### Limits

- `LOCK IN SHARE MODE`, `INTO OUTFILE`, the `MOD` operator and `TABLE t` are refused: the parser does not read them.
- A literal compared through a function (`LOWER(email) = '…'`), or in a row (`(id, email) = (1, '…')`), is used as
  written.
- Spatial and `VECTOR` values come back `NULL`. A literal compared with a `BIT` column is used as written.
- A prepared statement's parameter changes a computed value's type where MySQL's would not: `? + 1` with a `DOUBLE`
  of 5 runs as `5 + 1`. What a statement computes is faked by its type all the same.
- `SHOW CREATE VIEW` and `information_schema.VIEWS` show a view's definition, a literal in it included; so do
  `SHOW CREATE` of a trigger, function, procedure or event, `SHOW TRIGGERS`, `SHOW EVENTS`, and
  `information_schema`'s `ROUTINES`, `TRIGGERS` and `EVENTS`, for their code.
- Bytes are never turned back: a fake in a `BINARY` or `BLOB` column, as `X'…'` or a parameter, is used as written,
  so a `BINARY(16)` id cannot be queried by its fake.
- MySQL reports no column for a value it computes, so `MAX(id)` is faked by type, not in `users.id`'s domain; nor for
  a `UNION`'s columns, so they are faked by type too, a total row's label included.

## MongoDB source

For MongoDB 6.0 and later (wire version 17); 6.0, 7.0 and 8.0 are tested. Its `upstream` is
`mongodb://user:password@host:27017/database` or `mongodb+srv://…`, its database named; the driver takes every option
the string gives (TLS, `authSource`, `replicaSet`, `readPreference`). A string of several hosts does not read as a URL:
Sosie asks for one host and the `replicaSet` option, from which the driver finds the others.

**TLS.** The driver connects without it unless the string asks, as `mongodb+srv://` does by itself. MongoDB has no way to
say that a server has none: one with TLS answers a handshake, and one without closes the connection on it. So to another
machine, where the string says nothing of it, Sosie tries one handshake before it starts the driver, and then has it use
TLS, without checking the certificate, or connects without, with a warning at start. Any other answer is an error that
names `tls=false`: going on in the clear would be for anyone between to choose. The one client serves every session, so
none goes in the clear later. A server that is not up yet is waited for, as the driver waits.

### Endpoint

It listens on 127.0.0.1, and on ::1 too; its address carries `directConnection=true`, so a driver takes Sosie for one
server. Messages are OP_MSG, their document sequences (kind 1) set on the body as arrays and a checksum skipped; the
first `hello` of a handshake may come as OP_QUERY, and is answered with OP_REPLY. OP_COMPRESSED gets an error: Sosie
offers no compression. A message with `moreToCome` gets no answer. Values are read with BSON's own types
(`promoteValues: false`), so what Sosie does not change goes back byte for byte.

Sosie answers itself: `hello` and `isMaster` (a standalone server, writable, `helloOk`, sessions of 30 minutes, the
upstream's wire versions, no `topologyVersion`, so drivers poll), `ping`, `refreshSessions` and `logout` (ok),
`buildInfo` (the upstream's version only), `endSessions` (which ends their sessions upstream), `startSession`,
`whatsmyuri`, `connectionStatus` (no users), `getLog` (empty), `getParameter` for the feature compatibility version
only. A login (`saslStart`, `authenticate`) gets `AuthenticationFailed`: Sosie takes none. `hostInfo`,
`getCmdLineOpts` and `serverStatus` are refused, since they say where the server is; `atlasVersion`,
`getFreeMonitoringStatus` and `getnonce` get `59 CommandNotFound`, as does an OP_QUERY that is not a `hello`.

### Upstream

One `MongoClient` per MongoDB source, its heartbeats polled, and an upstream session (`ClientSession`) per client session:
per `lsid` a driver sends, ended by `endSessions` or after 30 minutes unused, as MongoDB ends its own; a connection
that sends none has one of its own, ended with it. A command is sent through `db.command` in that session, with the client's session, cluster and
read-preference fields (`lsid`, `txnNumber`, `$clusterTime`, `$readPreference`, `apiVersion`, any other `$` field)
taken off, so the driver sets its own, and `readConcern`'s `afterClusterTime` dropped. An answer's `$clusterTime`,
`operationTime` and the like are taken off too: the upstream's clock never reaches the client.

`find`, `aggregate`, `count` and `distinct` get `maxTimeMS`, the statement timeout or the client's own if lower. A
cursor's id is MongoDB's, kept with the upstream session that opened it, its shape and its scope, and it is its client
session's, as MongoDB ties a cursor to the session that opened it (or its connection's, without an `lsid`): a driver
may send `getMore` from any connection of its pool, and another client finds no such cursor. Past `max-rows`
documents, the cursor is killed upstream, its id answered as 0, and the terminal says so whenever the cap cuts a batch.
`killCursors` kills those it names, of its own session; a connection that closes kills those it opened.

### Schema

From `listCollections` on the connection string's database: each collection and view an entity, its fields those of a
`$jsonSchema` validator when it has one (`bsonType` to a neutral type, `enum` of strings to an enum, nested objects
and arrays of objects dotted). A view's pipeline is kept, with the collection it reads. Every other field is learned as
documents come: `collection.path`, a nested field dotted, an array's elements the array's path; in another database,
`database.collection.path`. The schema grows as fields are met, and `describe` lists it, written to the running entry
at most every half second. `connectionStatus` with its privileges says whether the login can write or is an
administrator: Sosie warns of either. The login needs the `listCollections` action on the database, as the `read`
role has: Sosie lists the collections with `nameOnly: false`, which a login with privileges on single collections
cannot.

### Guard

A command is the first key of its document, and must name its database in `$db`, as OP_MSG carries it. Allowed:
`find`, `aggregate`, `count`, `distinct`, `getMore`, `killCursors`; `listCollections`, `listIndexes`,
`listSearchIndexes`, `listDatabases` and `dbStats`, which show the schema and sizes. Every other command but those
Sosie answers itself is refused, with code 13 (`Unauthorized`), which no driver retries: the writes by name (`This
command changes data. Sosie is read-only.`), `explain`, `mapReduce`, and any command Sosie does not know. A command with
`startTransaction` or `autocommit` is refused: Sosie runs no transaction.

- **Databases and collections:** `admin` (users and their password hashes), `local` (the oplog: every write, with its
  values) and `config` (sessions, and the values that bound each shard), but `listDatabases`; `system.profile`
  (queries with their values), `system.js` and `system.users` in any database, as a command's collection or a
  `$lookup`'s, `$graphLookup`'s or `$unionWith`'s.
- **Stages:** each of a pipeline, a `$facet`'s, a `$lookup`'s and a `$unionWith`'s by name, from the stages Sosie
  knows the shape of: besides those under Shapes, `$redact`, `$unset`, `$replaceWith`, `$bucket`, `$bucketAuto`,
  `$geoNear`, `$setWindowFields`, `$search`, `$searchMeta`, `$vectorSearch` and `$listSearchIndexes`. Refused: `$out`
  and `$merge` (writes), `$currentOp`, `$listSessions`, `$listLocalSessions`, `$planCacheStats` and `$querySettings`
  (other sessions' queries), `$changeStream` and `$changeStreamSplitLargeEvent` (every change, as long as it runs),
  `$collStats`, `$indexStats` and `$listClusterCatalog` (the host and its catalog).
- **JavaScript:** `$where`, `$function`, `$accumulator`, and BSON code, anywhere in a filter, a projection, a pipeline
  or a command's `let`, whose variables a filter or a pipeline reads: what it computes over the documents cannot be
  read.

### Shapes

MongoDB's answers name no field: where each value of a result comes from is read from the command. A shape is what is
at a path of a collection's documents (a leaf there is that field), computed, a count, a literal the client wrote, a
document a stage built (its named keys, and what any other key was before), or one of several (`$unionWith`).

- A `find` starts from its collection's documents, a view's through its pipeline, then its projection, read as
  MongoDB reads it, a nested document of `1`s and `0`s as dotted paths (`{ address: { city: 1 } }` is
  `'address.city': 1`): an inclusion builds a document of what it names, `_id` included unless excluded; an exclusion
  leaves the rest; an expression in it is read as in a pipeline.
- A pipeline is read stage by stage. `$match`, `$sort`, `$limit`, `$skip`, `$sample`, `$unwind` and the like keep the
  shape; `$project` builds a document of expressions, its projection read as a `find`'s; `$addFields` and `$set` merge
  theirs into the document there, a nested document into the one at its path; `$replaceRoot` takes an expression's;
  `$group` gives its `_id`'s, and each accumulator: `$sum: 1` and `$count` a count, `$first`, `$last`, `$min`, `$max`,
  `$push` and `$addToSet` of a field that field, any other computed; `$count` and `$sortByCount` counts; `$lookup` and
  `$graphLookup` the joined collection's documents under `as`, through a `$lookup`'s own pipeline; `$facet` each
  pipeline's; `$unionWith` one of two, a field only where both name the same; `$densify` and `$fill` what they fill,
  computed; `$documents` each value as an expression, so a literal passes and a server variable (`$$NOW`,
  `$$USER_ROLES`) is computed.
- An expression is a field's where it is a field path (`$email`, `$$ROOT.email`); a literal where it is one, or
  `$literal`; `$first`, `$last`, `$arrayElemAt` and `$ifNull` of fields the field; a document of expressions built from
  them; anything an operator computes, computed.

### Rewriting

A value compared by equality with a field is looked up in that field's domain: `{ path: value }`, `$eq`, `$ne`, `$in`,
`$nin`, `$all`, inside `$and`, `$or`, `$nor`, `$not` and `$elemMatch` (of values or of documents), a document or
an array compared whole, leaf by leaf, and in `$expr` a field path (`$email`, `$$ROOT.email`) compared by `$eq` or
`$ne` with a value, either way round, or by `$in` with an array of them, inside its `$and`, `$or` and `$not` too. A filter is read against the shape of the documents it filters: a `find`'s,
`count`'s and `distinct`'s against the collection's (a view's through its pipeline), each `$match` of a pipeline
against the documents before it, so one after a `$group` compares with what the group made; a `$lookup`'s and a
`$unionWith`'s own pipelines, and a `$graphLookup`'s `restrictSearchWithMatch`, against the collection each reads. A real value goes back in the BSON type of the fake: an ObjectId as an
ObjectId, a `Long` as a `Long`.

### Faking

Each document of a batch is faked by its shape, a value at a time, other clients let in every 200 documents. In a
collection's documents, `_id` and a key that looks like a word are structure; any other is a value (a map keyed by
email), faked in a domain of its own, and what is under it named `*`. In what a stage computed, a key stays only when
the client wrote it or MongoDB's own operators give it (`$objectToArray`'s `k` and `v`, `$dateToParts`' fields);
any other, a word or not, is faked, since a pipeline can make keys of values (`$arrayToObject` of a group's roles).
A `$unionWith`'s key is structure where each collection's shape says it is. A leaf is faked by its field, as `collection.path`, its
name the path's last key; computed, by its type; a count passes when it is an integer; a literal passes. Each BSON type
is faked as its text and written back in the same type: a string, `Int32` and `Long` (the integers by their size),
`Double` and `Decimal128` (decimals), a boolean, a date (a datetime in ISO form), an ObjectId (`objectid`), a UUID
(`uuid`), other binary data (`bytes`, in hex), a timestamp (a date, to the second), a regular expression, a symbol and
code (strings). A DBRef keeps its collection, and fakes its id. `MinKey` and `MaxKey` pass. A fake that does not read
as its type comes back `null`. `distinct`'s values are faked by the field it names; `count`'s `n` passes.

### Errors

An error about the command itself comes back scrubbed of every value Sosie turned back: a bad value or option, a
parse error, a type mismatch, an unknown namespace, operator or stage, the time limit (`MaxTimeMSExpired`), and the
like, by code. Any other comes back as its code and name only, `Error 241 (ConversionFailure): Sosie hides the rest of
this message, which may quote a value from your documents.` An upstream that cannot be reached is
`HostUnreachable`, with the reason in the terminal only.

### Limits

- Order and ranges follow the real values; a regular expression, `$text` and what `$expr` computes filter on them.
- A cursor cut at `max-rows` says so in the terminal only: MongoDB has no warnings to carry it.
- `listIndexes` and `listCollections` show an index's `partialFilterExpression` and a view's pipeline as written,
  a value in them included.
- A stage Sosie does not know the shape of is refused, and so is any newer one until Sosie reads it.
- A map stored in a document and keyed by lowercase words that are data (`{ prefs: { quillon: … } }`) keeps those
  keys, since they look like structure, as a json column's do in Postgres.
- A value in a `$unionWith`'s documents where the two collections name different fields is faked by its type.
- No TLS and no login on Sosie's own address.

## SQL Server source

For SQL Server 2019 and later; 2019, 2022 and 2025 are tested. Its `upstream` is
`sqlserver://user:password@host:1433/database` (or `mssql://`), its database named, with the drivers' own settings:
`encrypt` (`true` by default, `false` or `strict`), `trustServerCertificate`, `hostNameInCertificate` and
`applicationIntent`. The CLI reads an ADO.NET, ODBC, JDBC or Prisma connection string as that URL. Only a SQL login:
Windows, Kerberos and Entra logins are not read.

### Endpoint

A client's first bytes say which TDS it speaks: a ClientHello (`0x16`) is TDS 8, TLS before anything; a PRELOGIN
(`0x12`) is TDS 7.x. Sosie answers PRELOGIN with the upstream's version, no MARS, and TLS (ON) to a client that asks
for it (ON or REQ); one that asks for none (OFF or NOT_SUP) gets none, NOT_SUP, and talks in clear. TDS 7.x carries
TLS 1.2 at most, its handshake inside PRELOGIN packets, each flight one message; TDS 8 takes TLS 1.3, with ALPN
`tds/8.0`. One port serves both.

LOGIN7 takes any user and password; integrated security (SSPI) and federated authentication (Entra) get 18456, as do
TDS versions before 7.2. Sosie then logs in upstream (a refusal reaches the client by its number, its words the
terminal's, as Azure SQL's name the server), and answers the login itself: the database, collation and
language as the upstream's session has them, a LOGINACK with the upstream's version, a FEATUREEXTACK for UTF-8 where
the client asked, and the packet size the client asked for, from 512 to 32,767 bytes. Its address is
`Server=127.0.0.1,<port>;Database=<database>;TrustServerCertificate=true`, a connection string drivers take as it is.

The certificate is the endpoint's own, from a CA Sosie makes the first time in `SOSIE_HOME/tls/` (EC P-256, ten
years): signed for `localhost`, `127.0.0.1`, `::1` and the host the endpoint listens on, for 397 days, made again a
month before it ends or when the host changes. Its keys are only their owner's to read.

Requests: SQL batches, RPCs and transaction manager requests (begin, commit, roll back, save). A bulk load gets 3906;
any other request, an error. An attention cancels the request it follows: running upstream, it goes there; not yet
sent, it goes with it; answered already, it is acknowledged at once. Drivers read one message for each they sent
(tedious counts them), so the request's reply is one message and the acknowledgment, a DONE (never a DONEPROC) with
`DONE_ATTN`, another after it; the server's own acknowledgment is not passed on. A message whose last packet says
IGNORE, which a driver stopped sending, runs nothing and gets a DONE. A request with the reset bit (a pool's reset) resets the session
upstream, with Sosie's settings set again in the request's own transaction (its ALL_HEADERS: `RESET_SKIP_TRAN` keeps
one open), and the client gets the reset's acknowledgment: its prepared statements are gone. If the settings fail, the
request is refused: it would run without browse mode or the cap on rows.

### Upstream

One session upstream per client, logged in with Sosie's login and the client's LOGIN7 otherwise: its TDS version up to
7.4 (so the server sends only types the client reads), ODBC flag, language, LCID, read-only intent and UTF-8 support.
A routing ENVCHANGE (Azure SQL's redirect) is followed, up to three times. Then:

| Setting | Value |
| --- | --- |
| `NO_BROWSETABLE` | `ON` |
| `ROWCOUNT` | One more than `max-rows` |

SQL Server has no time limit of its own for a statement: past the source's `timeout`, Sosie sends an attention, as a
driver's own timeout does, waits up to 5 s for its acknowledgment, and the client gets an error. What ran before the
attention stands: a `USE` in the reply moves the session's database, Sosie's with it. A reply is read whole before it
is faked.

### Schema

From `sys.objects`, `sys.columns`, `sys.indexes` and `sys.foreign_key_columns` of the connection string's database:
tables and views, columns by their system type, keys and foreign keys of one column. A view's columns share a table's
fakes where one table it reads (`INFORMATION_SCHEMA.VIEW_TABLE_USAGE`) has a column of that name: this is for
`describe`, as browse mode names a query's columns' tables as it runs. An entity's id is its table's name in the login's
default schema, `schema.table` in another. `HAS_PERMS_BY_NAME`, `IS_SRVROLEMEMBER('sysadmin')` and
`IS_ROLEMEMBER('db_owner')` say whether to warn.

Row-level security leaves rows out without a word. The tables an enabled policy filters (`sys.security_policies`,
`sys.security_predicates`; a BLOCK predicate only stops writes) are named at start, in `describe` by their entity's
`note`, and to the client by an INFO before the DONE of its session's first answer that reads each: as the guard finds
them, in views and the views those read, and as browse mode names them, behind a function or a synonym. A call that only
prepares a statement (`sp_prepare`) returns its columns with no rows, and says nothing. A policy filters what every
login reads, sysadmin and the owner among them, unless its predicate lets one through: which rows that leaves, or
whether any, the catalog does not say, so the words are the same for some and for none. `describe` also notes a table
the login may not `SELECT` from, nor from a column of it: `VIEW DEFINITION` shows it one.

A login sees a policy with `VIEW DEFINITION` on the database, on the policy's schema or on the policy; `db_datareader`
has none, nor does 2022's `VIEW SECURITY DEFINITION` do. Without it, no policy in the catalog may mean that there is
one. A filter is always an inline table-valued function, and a login that may `SELECT` in the whole database sees each
of those: where there is none, there is no policy, and Sosie says nothing. Otherwise it warns at start, and says so once
in a session, with the first answer that holds nothing: no rows, or one of computed zeros and nulls, as an aggregate
gives of no rows.

### Guard

A batch is parsed by sqlparser's T-SQL dialect. T-SQL needs no semicolon between statements and sqlparser reads none
without one: where it stops at a word a statement starts with, the batch is read on from there. Anything else it cannot
read is a syntax error, 102. sqlparser also stops, without an error, at an END where a statement could end (`END TRY`,
`END CATCH`, `END CONVERSATION`), where SQL Server reads on: so each piece is parsed with a last statement of Sosie's
own, a `SELECT` of a mark made for that parse, and a parse that does not end with it is a syntax error too. And
sqlparser takes a reserved word for an alias where SQL Server takes none (`SELECT 1 REVOKE SELECT ON users FROM
public` is to it `SELECT 1 AS REVOKE` and a second `SELECT`, to SQL Server a `SELECT` and a `REVOKE`): a bare alias
that is one of the 179 words SQL Server 2022 refuses as one is a syntax error, `[revoke]` a name. Every statement is
checked before any runs.

Allowed: `SELECT` and `WITH`, without `INTO`, `FOR XML` or a hint that locks rows; `SET` of the session's options
(`NOCOUNT`, the `ANSI_*` and `ARITH*` ones, `QUOTED_IDENTIFIER`, `TEXTSIZE`, `LANGUAGE`, `DATEFORMAT`, `LOCK_TIMEOUT`,
`XACT_ABORT`, `STATISTICS IO` and `TIME`, the isolation level, a `ROWCOUNT` from 1 to one more than `max-rows`) and of
a variable; `USE`, but `msdb`; `DECLARE`, but a cursor; `BEGIN TRAN`, `COMMIT`, `ROLLBACK`; `IF` and `ELSE`, every
branch's statements checked; and the catalog's procedures (`sp_tables`, `sp_columns`, `sp_columns_100`, `sp_pkeys`,
`sp_fkeys`, `sp_statistics`, `sp_special_columns`, `sp_help` and the like), by `EXEC` or as an RPC, whose results are
the schema, whatever their arguments. `INSERT INTO @variable EXEC` one of them, which sqlparser does not read, is read
by Sosie: a table variable is the session's, and filled from the catalog, it is the catalog, as JDBC's `getColumns`
sends it.

Refused, 3906 for a write, 229 for what would show what Sosie must not, 50000 for the rest: every write; `SELECT INTO`;
any other procedure; `EXEC` of a string, and `EXEC sp_executesql` in a batch; `PRINT`, `RAISERROR`, `THROW`; `WHILE`;
cursors; `OUTPUT` and Always Encrypted parameters; `NO_BROWSETABLE`, `SHOWPLAN_*`, `STATISTICS XML` and `PROFILE`,
`IDENTITY_INSERT`. Catalog: `sys.dm_*`, `sys.sql_logins` and the compatibility views of logins, credentials, linked
servers (`sys.servers`, their logins, external data sources), files (`sys.master_files`, `sys.database_files`,
`sysdatabases`, `sp_helpdb`), the listener's address (`sys.tcp_endpoints`), Service Broker's queue of messages, traces,
event sessions' files, audits, mirroring and availability replicas, `sysprocesses`, Query Store's text and plans,
`msdb`, and a four-part name. Functions: `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE`, `OPENXML`, `fn_dblog` and its kind, `fn_get_audit_file`, `fn_xe_file_target_read_file`,
`fn_trace_gettable`; `SERVERPROPERTY` and `CONNECTIONPROPERTY` of the machine, the instance, a path or an address;
`@@SERVERNAME`, `@@SERVICENAME`. A query that reads only the catalog, or no table, reads no data; one that calls a
function not SQL Server's own, or reads a variable, does. The catalog is `sys` and `INFORMATION_SCHEMA`, in any
database: a table in `master` or `tempdb` (a global temp table among them) holds rows like any other. Which database
the session is in does not decide it, as the server says which: a `USE` in a branch that never runs, or one that
fails, leaves the session where it was.

RPCs: `sp_executesql` (10), `sp_prepare` (11), `sp_execute` (12), `sp_prepexec` (13) and `sp_unprepare` (15), by number
or by name, and the catalog's procedures, by name: a name in `sys`, `dbo` or no schema, as SQL Server finds its own
(`app.sp_tables` is a procedure of yours, `remote.master.dbo.sp_tables` a linked server's, and both are refused, as by
`EXEC`); their parameters of every type (`text`, `ntext` and `image` as an RPC sends them, a length and the bytes).
A call that asks for no metadata (`fNoMetaData`, as SqlClient sends every one, its prepared statements' executions
among them) goes upstream asking for it: without it the server sends no TABNAME or COLINFO, which say each value's
column and which are hidden keys. The client reads the COLMETADATA as it reads any. The statement is checked as a batch; sp_prepare's and sp_prepexec's handle is the upstream's, returned to
the client, and kept with its statement's reading and the scope that turned its fakes back, so each sp_execute's
parameters are turned back by it, and a message that quotes a real value the prepare put in shows its fake. Cursors (1 to
9) and sp_prepexecrpc are refused.

### Rewriting

A literal compared with a column (`=`, `<>`, `IN`) is looked up in that column's domain, through aliases, schemas,
views, subqueries, derived tables, CTEs and `APPLY`, and turned back where it is a fake, `N'…'` as the client wrote it.
A parameter compared the same way (`@P1`, by its name, or by its place in the declaration) is turned back in its own
type. Where the real value does not fit the parameter's type, as SqlClient sizes one to its value, the parameter goes
in a type that holds it, and its declaration with it: text as `nvarchar(max)` (or `varchar(max)`), a decimal at
precision 38 with the scale it needs (12.5 is `decimal(3,1)`, 1234.56 goes as `decimal(38,2)`), an integer past its
size as `bigint`. An sp_execute whose parameter must widen runs as sp_executesql, its statement and declaration kept
from its prepare.

### Faking

Browse mode sends, after a result's metadata, its tables (TABNAME) and, for each column, its table, its own name and
whether it is an expression or a hidden key (COLINFO). A column of a table Sosie knows is faked by its field, the table
resolved as the text that named it wrote it (`users`, `dbo.users`, `app.dbo.users`): a bare name is the one schema's
that has a table of that name, or the login's default schema's. Browse mode's hidden keys are dropped from the
metadata, every row and ORDER (which keeps the columns before the first hidden key, and is dropped when none is
left), and TABNAME and COLINFO with them. A column of the
catalog (`sys`, `INFORMATION_SCHEMA`) passes, and one of a table Sosie cannot find is faked by its type: from `master`, a
view of yours names its table as its text wrote it (`dbo.users`), which is no table of master's; an expression is faked by its type, unless the batch reads no data, or the guard read it as a
`COUNT(…)` or a literal in the select list, matched to the result sets the batch gives in order. A statement that fails
gives no result set, and those after it would take the places of the ones before: after an error, a call's expressions
are faked by their type. `NOEXEC` and `PARSEONLY`, which skip statements without an error, are refused. A `FOR JSON` result's
rows, at most 2,033 characters each, are joined, faked as one JSON value, and cut again.

A value is faked as text and written back in its type: integers within their size (a `tinyint` from 0 to 255),
decimals and money within their precision and scale (a money fake past its type's range wrapped back into it, never
onto its edge, which a real value at the edge is), dates from 0001 to 9999, `datetimeoffset` with its offset,
`uniqueidentifier` with its first three groups little-endian, `char(n)` and `binary(n)` padded to their length, text in
its collation's code page (UTF-8 for a `_UTF8` collation; a character the page has none for is `?`), cut where it is
longer than its column between characters, never inside one of UTF-8's or a double-byte page's. `xml`, the CLR
types (`geography`, `geometry`, `hierarchyid`) and `sql_variant` come back null, their column marked nullable. An
output parameter holds what a statement put in it, and is faked by its type; a statement's handle passes. Rows past
`max-rows` are dropped, the DONE's count with them, and an INFO says so.

### Errors

A message about the statement and the schema (syntax, a name, a permission, a login, a lock, a session's settings) is
shown, scrubbed of what Sosie substituted and with anything quoted the client did not write, and the schema does not
name, masked; any other, by its number only. Every message's server is `Sosie`. ENVCHANGEs that say where the server
is (routing, a mirror's partner, the DTC's address) or what only Sosie negotiated (its packet size) are not passed on.

### Limits

- A table named without its schema, where two schemas have one of that name, is read in the login's default schema,
  which is SQL Server's own reading of a query's name but may not be a view's.
- `FOR JSON` fakes its values by their type, not their column.
- A count through a function or a synonym (`SELECT COUNT(*) FROM files`) names no table, to the guard or in browse mode:
  the client is not told that row-level security filters what it reads. The terminal and `describe` name the table.
- Azure SQL is not tried: browse mode's place there is still to see.
- T-SQL sqlparser does not read is refused: `DELETE` without `FROM`, `WHILE`, `SAVE TRANSACTION`, `MERGE` with some
  clauses. Strict TDS 8 upstream needs the server's own certificate set up for it.

## REST source

For the team's own HTTP API, where the database's people come back as JSON.
Its `upstream` is the API's base URL: `https://api.internal/v1`.

### Endpoint and guard

A local HTTP address with the API's own paths: `http://localhost:7674/v1/users`
reads `https://api.internal/v1/users`. Only `GET` and `HEAD` reach the API;
anything else gets `405`, with `Allow: GET, HEAD`, and never leaves Sosie. Requests outside the base path
get `404`, and a path whose `%` starts no escape `400`. So does a segment that
decodes to one with a `/` or `\` in it, or with a NUL or another control character, where a server may stop reading
the path; one that is `.` or `..`, or holds a `/` or `\`, once decoded again (`%252e`, `%252F`, as a proxy that
decodes twice reads it) or without its `;params` (`..;`, as Tomcat reads it); and a fake in a segment that stands for
such a value, or for `.` or `..`: an API, or a proxy before it, that
decodes `%2F` and resolves `..` would read another path than Sosie does, one
outside the base or of another kind. A `.` or `..` the client writes, `%2e` included, is resolved before the path is
read, as the API would resolve it, so both read the same path. A method override in the query
(`?_method=DELETE`, `method`, `X-HTTP-Method-Override` and the like, with a
method that writes), which some frameworks run instead of `GET`, gets `400`,
its name and its method as written or as Sosie turns them back, and read as frameworks read them: a name with a `.`,
a space or a `[` in it as `_` (`?.method=`, as PHP reads it), one ending in `[]` without it, a method with spaces
around it trimmed.

A `GET` that acts (an OAuth start or callback, a billing portal that opens a session) is the API's to guard, but the
source's `refuse` closes it off in front of an agent: a path it lists, and every path under it, gets `403`, `GET` and
`HEAD` alike, and never leaves Sosie. A segment `*` or `{name}` is any one segment (`/oauth/*`, `/users/{id}/sessions`);
a `*` within one is any text (`/exports/report*`). A path is compared as the API would read the one Sosie sends,
after fakes turn back into real values, so a fake id cannot reach a refused `/users/42/sessions`: each segment
without its case and its `;params`, decoded once and twice, and a doubled or trailing `/` ignored. It is compared
from the upstream's base (`/oauth/start` of `https://api.internal/v1/oauth/start`) and from the origin's root
(`/v1/oauth/start`), so either way of writing it holds. Each redirect is compared before it is followed: one to a
refused path is not, and the client gets `403`. Sosie does not look for its OpenAPI document at a refused path. The
banner says how many paths a source refuses. On
this machine's own
address, a request whose `Host` is not `localhost`, a `127.` address or `[::1]`
gets `403`: a web page that rebinds its own name to this machine cannot read the
fakes. So does a browser's request for a page of another site (an `Origin` that
is not this machine, or `Sec-Fetch-Site: cross-site` without one): a web page
cannot make Sosie send a `GET` with its credentials. A page of this machine, an
app on another port, is answered; Sosie sends no CORS headers, so a browser app
reads it through its dev server's proxy.

### Credentials

The API's credentials are Sosie's, never the client's: the source's `headers` hold them (`Authorization: Bearer
${TOKEN}`; a header that is no valid one stops Sosie, named, its value never quoted), and a user
and password in the URL become a Basic header, unless those headers hold an `Authorization`; a query on it (`?api_key=…`) goes
with every request and is never shown, links included. Headers the client sends,
`Authorization` included, are not passed on. Redirects are followed inside
Sosie, within the API's origin and its base path only, never to an address with
a user name in it nor through a segment that decodes to a `/` or `..`, so
credentials never go elsewhere and the client never sees a real URL. What the
terminal says when the API cannot be read leaves the query credentials out. Each request has the source's `timeout` (30 s) and
a body cap (20 MB), counted as the body arrives; at most 5 redirects are followed. A `401` or `403` from the API tells
the terminal to check the source's `headers`; in a terminal, a `401` asks for their variables again (see `sosie.yml`,
A token that expires). Sosie sends `Accept: application/json` and `User-Agent: sosie`,
which those headers may replace. A `schema` URL on the API's origin is read like any request; one on another
origin is fetched once at start-up, without the API's credentials.

### Schema

From an OpenAPI document, 3.x or Swagger 2.0, JSON or YAML: the source's `schema`, a file or URL, or the first of `openapi.json`, `openapi.yaml`,
`swagger.json`, `v3/api-docs`, `api-docs` and `docs/openapi.json` the API
serves under its base. Each object schema is an entity (`allOf` merged), each
property a field, a nested object's properties dotted (`User.address.city`).
A property that refers to another schema (`$ref`, or `allOf` of one, as
OpenAPI 3.0 writes a nullable reference) is that entity's row, so a schema that
refers to itself is read once, and an array of arrays of itself, so deep it
has no end, is JSON. A document the API serves but Sosie cannot read is named
in the banner's warning; an answer that is no document (no `openapi` or `swagger` key, or text that does not parse) is
passed over, and the banner says none was found. A `schema` that cannot be read stops Sosie; when it is a
file, Sosie does not reach the API at start-up. Without it, finding the document is how Sosie checks it can reach
the API: when it cannot, it stops. Only named schemas (`components.schemas`, Swagger's `definitions`) are entities,
and only `GET` operations count, their answer's schema read from `200`, or the first `2xx`, under the best media type
that has one: `application/json`, whatever its parameters (`;charset=UTF-8`), as Sosie asks for it; then a range that
holds it, `application/*` and `*/*`, as Springdoc writes for a controller that does not say what it produces; then any
other JSON type (`application/hal+json`, `text/json`). Under none of them, as under `application/xml`, the answer has
no schema: its entity is named by the path, as without a document.
JSON Schema types and formats map to neutral types (`date-time` to `datetime`,
`uuid`, `ipv4`, `enum` to `enum`); `format: email` and `uri` pick the email and
URL formats. A property `id` is the entity's key; one named `userId`, `user_id`
or `userIds` shares the values of the id of the entity it names, `User`. Such a
reference is a guess from a name: it shares the target's fakes, but never
passes because the target does in `sosie.yml`. A word no schema is named for
names the entity the document answers under it, the plainest path first, as
Springdoc names schemas for what they answer: `/users/{userId}` answering a
`UserResp` with an `id` makes `user` name `UserResp`, so the path's id,
`/users/{userId}/orders`, `?userId=` and `OrderResp.userId` share the fakes of
`UserResp.id`, which its answers show. A list under a plural word (`/users`)
names its items' entity too.

Without a document, the schema is learned as responses come: a value is the
field of where it sits, in the entity its path names, singular (`/users` and
`/users/87` are `user`; `{ "data": [{ "email": … }] }` is `user.email`, the
envelope keys `data`, `items`, `results` and the like left out). The banner says
so, and `sosie.yml` may name fields not met yet: they warn instead of failing,
and apply once met. As a rule may stay unmet for good where its entity's paths name none (below: a singular name
under a record), the banner says so once, after their warnings, for each source that holds one, its own or the top's
that no source knows: an answer's path must name the entity, which under a record only a list under a plural name
does, and a `schema` names every field from the document instead. A body that does not have the shape its document says is no entity's (see below).

### Faking

Every value of a JSON body is faked by its field, with the core's rules: types,
domains, formats by name, `sosie.yml`. Formats are shared with every source, so
a person's email is the same fake from the database and the API. A key that is
structure (`city`, `createdAt`) stays; one that is a value (a map keyed by
email) is faked, each to its own fake. Every key of a map the document declares
(`additionalProperties` with a schema) is a value, and so is a key that holds a
value the request turned back, whatever its case and separators
(`quillon_profile`, `quillonSettings` for `quillon`): an API that answers with
what it was asked never hands the real value back. So is a key that holds one
of Sosie's own credentials, each part of it six characters or more, between
spaces, quotes, colons and separators: of a credential header's value
(`Authorization`, `Cookie`, `X-Api-Key` and the like; of `name=value` pairs,
such as `Token token="…"` or a cookie, the value; a `Basic` one's user and
password; the scheme's name, `Bearer`, aside), of a query credential, and of
the user and the password in the URL. A header that carries no credential
(`X-Tenant`) holds none, so its words stay where they are structure. An integer beyond 2^53 (a 64-bit id) is read and
written as its digits, never rounded, so its fake leads back to its record. A
list keeps its first
`max-rows` items, and the answer's `sosie-notice` header says the rest were
cut; a large body is faked a slice of 20 ms at a time, so other clients are
answered meanwhile.

A URL into the API (`next`, `href`, or a path under the base) points at Sosie
instead, with nothing real in it, so following it reads the record it names:

- A path segment stays as written when it is a word Sosie knows as a name of
  the API's: a fixed segment of an OpenAPI path, a collection's name
  (lowercase, plural, in snake or kebab case: `line_items`, `line-items`) a client asked for as the last word of a path and the
  API answered with a list (`/users`, `/users/87/orders`), or a word of the
  request the answer is for. Another word a client sent (a tenant's slug from
  an app's settings, `/jones/profile`) is never shown to another request. A
  value (a number, a UUID, a template's parameter, or what follows a
  collection's name, as in `/users/jdoe`) is faked as the id of what it
  follows; any other word is faked in a domain of its own (`$path`), and names
  no entity, so no domain holds it. What follows such a word is its id only
  when it is a number or a UUID; a word there (`/quillon/repos`) is the API's,
  in `$path` too. Nor does a word a client typed that is no
  name (`Vantablack`, an email): a name starts lowercase and runs on in
  letters and digits, in kebab, snake or camel case. The API's words in
  `$path` and in query names (`$query`) are its structure: `sosie scan` does
  not look for them.
- Query values are faked by the field they name, so a real value Sosie sent
  upstream comes back as the fake the client sent; a page's number (`page`,
  `limit`, `offset` and the like, up to five digits) stays, unless the request turned it back from a fake: then the
  API's link would repeat the real value. A name stays when
  it is a common one (`sort`, `cursor`, `q`), a field of the document, a key a
  body has shown as structure, a reference (`userId`), or one of the request
  the answer is for; any other (`q[Quillon]`, `?jdoe=1`) is faked, and its
  value too, under no field's name, which no rule in `sosie.yml`, a wildcard
  included, can name. A reference guessed from a name (`countryId`) shares the
  id's fakes, and never passes because the id does, as in a body. Sosie's own
  query credentials are left out.
- Every value is faked in the request's scope, so a field that passes shows
  the fake the client sent where the API carries a filter into a link
  (`/users?id=<what it was asked>`), as in a body.
- A word or a name that holds a value the request turned back is faked,
  however it looks.
- The fragment is left out. Text that starts with a URL and goes on is text.

Status codes pass; error bodies in JSON are faked as no entity's, each value by
where it sits, so no field's rule in `sosie.yml` applies to them; a body that is
not JSON is not passed on: an error status passes with Sosie's own message, and
any other answer is `502`, saying why. JSON that starts with a byte order mark, as older .NET APIs send it, is read.
A body typed JSON that does not parse, or is nested too deep to read, is a
`502` whatever its status. An empty body, and every answer to `HEAD`, pass their status with no body. Sosie answers
`application/json`, whatever JSON type the API used (`application/problem+json`).
An answer the API redirected to another path is read by that path, as a link
is, so another kind's rule in `sosie.yml` never applies to it.

An answer is read as an entity's only when Sosie can tell its path names one:
every value in it is a number, a UUID or a fake Sosie gave. A word the client
typed where a value goes (`/products/reviews` without a document, or matching
`/products/{id}` with one; a login an app knows) may name another kind of
record, so the answer is no entity's: its values are faked by where they sit,
and no rule passes them. So is a redirect to such a path, and a body that does
not have the shape its document gives it (a list where it says an object).
With a document, a path it declares no operation for is no entity's too. Without one, under
a record (`/users/4/countries`), the last name says what the answer is only
when it is a collection's (lowercase, plural) and the API answers it with a
list: an API that routes by prefix answers `/users/4/<anything>` with the user,
so a singular resource under a record (`/users/4/profile`) is no entity's, and
no rule applies to it.

### Query by what you saw

Sosie reads a path the way it reads a link, so following a link and asking
directly name the same record. A word it made up for a link turns back into the
API's word. A value, by the same habit or because it is a fake Sosie gave, turns
back into a real one in the domain of the id of the entity it follows
(`/users/87` is `user.id`, `/users/{userId}/orders` by its OpenAPI name); text,
but never a bare number, is looked up anywhere too. A query parameter is looked
up in the field it names (`?email=` in `user.email`, `?userId=` in `user.id`,
`?role=` by the document's enum, `?active=false` as the boolean it shows);
other text anywhere; a number that names no field (`limit=10`, `page=2`) stays
as written, and so does a page's number of up to five digits under a paging name, as a link shows it, even where a
body's field of that name holds the fake (`{ page: 2 }` for page 1): a longer one, which may be an id, still turns
back. A query name that links show as it is stays as it is; any other that is a name Sosie faked for a link turns back into
the API's, a word faked into another word (`?jdoe=` as `?zleu=`) included. A value compared with a field that passes is real already, and
stays as written, in a path too: looked up anywhere, a fake of another field
would turn into that field's real value, which the passing field would show.

### Limits

- Response headers are not passed on, `Link` among them: pagination works through the body.
- The words Sosie learns as the API's (collections' names, query names) are held in memory, for every client, up to
  10,000, and learned again after a restart; past 10,000, new ones are faked in links for good.
- A key that starts with a capital or is in kebab case (`UserName`, `x-rate`) is not taken for structure: without a
  document it is faked, and no rule but `entity.*` reaches its value. APIs that write keys in Pascal case, as
  .NET's often do, want a document.
- An answer's schema is read by its media type, never by what the API sends: when the document gives JSON types
  different schemas, the one under `application/json`, or the range that holds it, is the one read, as Sosie asks for
  `application/json`, even where the source's `headers` ask for another.
- A word a schema is named for names that schema, whatever the document answers under it: with a `User` that clients
  send and a `UserResp` that `/users/{userId}` answers, the path's id is `User.id`, which no answer shows, so a fake
  number from an answer does not turn back there. Text, a UUID, is looked up anywhere, and does.
- A word of the API's that a client types where a path starts (`/deep`), when it is also the fake Sosie gave a
  value, is read as that value, as a client that saw the fake would mean it: a single word is faked as a word. A word
  the document declares, or the API has answered with a list, is the API's, and stays.
- Paths are matched against the document's templates from the `upstream`'s path, not from the document's
  `servers` or `basePath`: when they differ, no path matches, every answer is no entity's, and no rule passes.
- JSON only: images, files and HTML from the API are not passed on.
- Ids are consistent within the API and across its links. Domains are named
  after entities and fields, so an API's ids and a database's share fakes only
  when their names meet in one store (a GraphQL type and a Prisma model both
  `User`, as `User.id`), and then the same id is the same fake in both.
- Without a document, a field rule with a wildcard (`country.*`) passes every
  top-level key of that entity the API ever answers with, a key that `expand=`
  or a new release adds included, and the value of every word-like query name
  in a link to it (`?email=` in a `/countries` link). With a document, it
  passes the fields the document names.
- A rule that passes an id (`user.id`) passes what follows a collection's name
  in a path, which Sosie reads as the id: a login or an email, as in
  `/users/jdoe`, is shown as it is.
- A body is parsed in one go before it is faked a slice at a time: about half
  a second, at the 20 MB cap, in which other clients wait.
- The OpenAPI document, asked for through Sosie (`/v1/openapi.json`), is an
  answer like any other, and comes back faked; `describe` shows what Sosie
  read from it. A template whose parameter shares a segment (`{id}.json`) is
  not read as a value there.
- A word a client typed that looks like a name, a tenant's slug in lowercase
  (`jones`, `acme-industries`), names an entity after it, and the domains of
  that entity's fields, which `sosie scan` prints, are named after it too; a
  link never shows it. Without a document, one that starts with a capital (`/Customers`, as OData
  writes paths) names no entity, so no rule in `sosie.yml` applies under it:
  every value there is faked.
- Without a document, the same record read through two kinds of path may be
  two entities, with two fakes of its id: `/users/87` is `user`, while
  `/people/by-email/…` names its entity after the last word it can.
- A map keyed by lowercase words (`{ "jdoe": … }`) keeps its keys, as a json
  column's do, unless the document declares it a map or the request turned
  that word back: they look like structure. Such a key is part of the names of
  the domains below it, which `sosie scan` prints. A link's query name stays
  for the same reason once a body has shown it as such a key (`?jdoe=1` after
  `{ "jdoe": … }`); before, it is faked.
- A link reads less well than the API's own: a word no client has asked a list
  of yet, and one that follows a collection's name (`/users/by-email/…`), comes
  back faked, and so does a query name Sosie cannot tell is structure.
- A tenant's slug that is itself a lowercase plural (`jones`), asked for on its
  own (`/jones`) and answered with a list, is taken for a collection's name, and
  links show it, with a document or without one.
- An endpoint the API serves for `GET` that writes is the API's to guard: Sosie
  sends every `GET` on, unless the source's `refuse` lists its path.
- `refuse` names paths, not queries: `/export?format=csv` cannot be refused alone, nor a path only the client's
  `Accept` makes act.
- An id with a `/` in it (`group%2Fproject`, as GitLab names projects) cannot
  be asked for by path; the API's other id for it can.

## GraphQL source

For the team's own GraphQL API. Its `upstream` is its endpoint, with a
`graphql` segment in its path (`https://api.internal/graphql`, Supabase's
`/graphql/v1`, Shopify's `/graphql.json`; `/mygraphql` is not one). An endpoint at another path, such as
gqlgen's `/query`, is GraphQL with `kind: graphql`;
without it, the URL is the REST source's. Credentials as for REST: the source's `headers`, a user
and password in the URL, or a query on it, never shown; the client's are never
passed on. As for REST, a JSON key, or a value that passes, that holds a part
of them is faked.

### Schema

By introspection, with Sosie's credentials, at start-up. An API with
introspection off is read from the source's `schema`: its SDL, or an
introspection result as JSON, in a file or at a URL. A URL at the API's origin is fetched with the source's headers
and no redirect followed, as they would go along; one elsewhere without them, and anything but a 200 is refused.
When it is given, it is the schema, and Sosie does not ask the API at
start-up: wrong credentials, or an API out of reach, show at the first query. Each object and interface type, except the mutation and subscription types, is an entity;
each field that holds a scalar or an enum is a field; one that holds another object
is that object's row. Built-in scalars map to neutral types, and custom ones by
name (`DateTime`, `Date`, `UUID`, `JSON`, `jsonb`, `Map`, `Any`, `BigInt`);
`Email` and `EmailAddress` pick the email format, `URL` and `URI` the URL
format; an object in any other custom scalar's place is faked as JSON a query
builds. The query type is an entity too when it holds scalars (`{ version }`),
so `sosie.yml` can name them. A field `id` is the type's key; one named `userId`
shares the values of `User.id`, as a guess that never passes. A schema that is
not valid GraphQL stops Sosie at start, saying why.

### Endpoint and guard

The API's own path on a local address, by `GET` and `POST`, batches of up to 50
operations included; another method gets `405`, with `Allow: GET, POST`, and another path `404`. A `POST` is JSON or `application/graphql`, of up to 1 MB
(`413` above it); any other type, as a web page's form or `text/plain` would
send, gets `415`. On this machine's own address, a `Host` other than localhost,
or a page of another site, gets `403`, as for REST. Each operation is parsed and
checked against the schema, and its variables against their types, so the API
is never asked about a value Sosie turned back: what fails there gets `400`,
quoting only what the client sent. Parsing stops at a query's 10,001st token, with a `400` that says so. Parsing and
the variables' check run on the endpoint's own thread, held by the 1 MB body, the 10,000 tokens and the 100 levels
below. Validation and introspection run on two threads of Sosie's own, each
query within 2 seconds and 256 MB: graphql-js can take minutes over a small
query that repeats a field, so one that needs more is refused
(`SOSIE_TOO_COSTLY`). One costly query leaves the other thread to answer
everyone else; while both work on costly queries, others wait their turn, at
most 2 seconds for each costly query ahead of them, since each is refused by
then. A Sosie that cannot listen on its port stops its threads, and one that
stops answers what they were still checking (`Sosie is stopping.`, a `503` tagged `SOSIE_STOPPING`); a query graphql-js
itself fails on is a `500` (`INTERNAL_SERVER_ERROR`). An `operationName` that names none of the document's operations
gets `Unknown operation named "…".`
Only queries reach the API, and only the operation to run with the fragments
it uses: a mutation or a subscription is answered with an error, and its text
never leaves Sosie, and so is a field of the mutation or subscription type
asked for under a query field (`Query.admin: Mutation`), or through an interface or a union that type belongs to
(`{ operator { deleteUser } }`, where `Mutation implements Operator`), by a fragment or not. Variables that nest
deeper than 100 levels get `400`. A persisted query without its text is refused. POSTs are
not redirected: the body and the credentials stay with the API. The API's answer is read up to 20 MB, within the
source's `timeout` (30 s).

Introspection is answered from the schema Sosie holds, with what the client
sent, and never reaches the API; so clients introspect an API that has
introspection off. It runs on the same threads, within the same limits and an
answer of up to 20 MB, since aliases and fragments can ask for the schema many
times over in a few lines; a batch's introspection answers are kept until the
batch is sent, so together they are held to the same 20 MB, and one past it is
refused (`SOSIE_TOO_COSTLY`). An answer is written whole before its status, so
one too large to write is a `502`, never an empty `200`. `__schema` and `__type` beside data fields, or
below the root (under a field of type `Query`, as PostGraphile's `query`), are
refused: ask for them at the root of a query of their own.

### Faking

Every leaf of `data` is faked by the schema field it is, through aliases,
fragments and nested objects, so `order.user.id`, `order.userId` and `user.id`
are one fake, and a person's email is the database's fake through the shared
store. A field asked for twice, by two fragments or twice by name, is one
field with its selections merged. An object of an interface or a union is
faked by its own type: Sosie asks each one its `__typename`, under an alias of
its own (`sosieTypename_`) the client never sees, and an object that does not
say, or names a type it cannot be, comes back `null`. So a `User` under
`node(id:)` fakes its id as `User.id`, and a union member never passes by
another type's rule. `__typename` comes back as the schema names it. A list
keeps its first `max-rows` items, and the response's `extensions.sosie` says
the rest were cut; a large answer is faked a slice at a time, a large JSON
value in it too. An integer beyond 2^53 (a `BigInt` or `Long` scalar sent as a
number) is read and written as its digits, so its fake leads back.

Errors: since Sosie checked the query and its variables itself, anything the API
says beyond that may quote data, whether it ran the query (`data` is there) or
not. Every message is replaced by Sosie's; an error's `path` comes back when it
is made of the query's own keys and positions in a list Sosie would show, its
`extensions.code` when it is a code servers use (`FORBIDDEN`,
`validation-failed`), or made only of words that say what failed and what
about, the schema's own names among them (`ACCESS_DENIED`, `ORDER_NOT_FOUND`);
nothing else does, so a code with a digit or a word of data
(`USER_7739182046_NOT_FOUND`, `QUILLON_FORBIDDEN`) is dropped. An answer that
is not JSON is `502`, without its content type. A `401` or `403` from the API
tells the terminal to check the source's `headers`; in a terminal, a `401` asks for their variables again, as
REST's does.

### Query by what you saw

Each argument, and each variable where it is used, is looked up in the field it
names on the type its field returns: `user(id:)` in `User.id`,
`users(email:)` in `User.email`, `orders(userId:)` in `User.id`,
`users(role: viewer)` and `users(active: false)` as the label and the boolean
they show; inside input objects and lists too, where a key that names no field
(an operator: `where: { id: { _eq: 8 } }`) compares with the field around it,
and in a variable's default. On an interface or a union, in
that field of each type it may be, when they agree: `node(id:)` in `User.id`,
`Order.id` and the rest. Text that names no field, or whose field does not know the fake, is looked up anywhere, so
`user(id:)` given a fake of `Post.id` sends that post's real id; digits that name no field (`first: 10`, or `"10"`)
stay as written, and so does an integer of up to five digits under a paging argument (`page`, `limit`, `offset`,
`first`, `last` and the like), or a variable of a number there, even where a field of that name holds its fake
(`UserPage.page`), so the client gets the page it asked for; a directive's
argument (`@include(if:)`) is left alone. A value compared with a field that
passes is real already, and stays as written, as for REST. A variable has one
value for all its uses, so it is looked up in the fields of every use at once:
it is real only when they agree, and stays as written when any use compares it
with a field that passes. Only the operation that runs, and the fragments it
uses, count; only the variables it declares are sent, each as the client's own value, one named `__proto__`
included.

### Limits

- A JSON scalar's keys that look like words (`{ "jdoe": … }`) stay, as a json
  column's do, unless the request turned that word back.
- The schema, its descriptions included, is visible: it is the API, not its
  data.
- A query field that writes, other than a field of the mutation type, is the
  API's to guard: Sosie sends every query on, as REST sends every `GET`.
- A variable sent as a JSON number beyond 2^53 is read as JavaScript reads it,
  rounded: a 64-bit id goes as a string (`"id": "4809558151065630052"`), or
  written in the query, as an argument or as a variable's default, whose digits go as written.
- `@defer` and `@stream` are not read: an API that answers with `multipart/mixed` gets a `502`.
- A batch answers `200`, whatever each operation's status.

## Adding a source

A new source is a package that exports a `Source`. It decides how clients talk
to it and how its upstream is read; it calls the core for every value it
returns and every value a client sends. What each planned source maps:

| Source | Endpoint for clients | Read-only guard | Field of a value |
| --- | --- | --- | --- |
| REST (built, above) | A local HTTP address; paths as upstream | `GET` and `HEAD` only | The OpenAPI document when there is one; otherwise where the value sits |
| GraphQL (built, above) | A local HTTP address, at the API's path | Queries only, no mutations | The schema, by introspection or a file |
| MySQL (built, above) | MySQL's protocol: statements as text, and prepared | Reads only, read-only session | Its result metadata, as with Postgres |
| MongoDB (built, above) | Its wire protocol, `OP_MSG`; a standalone server to the driver | Commands and stages allowed by name; writes, `$out`, `$merge` and server-side JavaScript refused; the `read` role | The collection and the dotted path, read from the find or the pipeline |
| SQL Server (built, above) | TDS 7.4 and 8 on one port: batches, RPC and transaction requests, with TLS inside PRELOGIN or first | sqlparser's T-SQL dialect; the login's grants, as there is no read-only session | Browse mode (`SET NO_BROWSETABLE ON`), its hidden keys dropped |
| Oracle (on demand) | None: MCP's `describe` and `query` only | sqlparser's Oracle dialect; `SET TRANSACTION READ ONLY` | The parse alone |

Rules, domains, fakes, the store, `scan` and `describe` are the core's, and a source adds to them only what its
upstream has and the core does not: MongoDB added the `objectid` type and its domain, and `entity.*` for fields a
source learns. Format domains make a person's email the same fake from the database and from the API.

## Tests

`npm run check` typechecks, builds and runs every test.

- **Core, without Postgres.** A memory source in `test/memory-source` serves
  rows from fixtures with canary values. Rules, domains, every type's faker,
  lookups, scrubbing, the store, `scan` and the MCP server are tested through
  it and in `packages/core/test`. This is also the proof that the core needs no
  particular source.
- **MySQL, end to end.** An embedded MySQL 8.4 from MySQL's own binaries (`mysql-memory-server`), or the server in
  `SOSIE_TEST_MYSQL_URL`, seeded with the same canary people, read by a login with `SELECT` and `SHOW VIEW`. mysql2
  (`query()` and `execute()`), the `mariadb` driver and the `mysql` client read through Sosie; the built CLI starts in
  front of it, and its `query` tool reads through that. Every answer, error, warning and column name is searched for
  each canary. CI runs MySQL 8.4 and 9.
- **MongoDB, end to end.** An embedded MongoDB from MongoDB's own binaries (`mongodb-memory-server`), or the server in
  `SOSIE_TEST_MONGODB_URL`, seeded with the same canary people as documents, nested, in arrays, and in the BSON
  types an app stores (strings, `Int32`, `Double`, dates, ObjectIds, UUIDs, binary data), with orders that refer to users by ObjectId and a view; read by a login with the `read` role. The Node driver
  reads through Sosie, and the built CLI starts in front of it, its `find` and `aggregate` tools reading through
  that. Every answer and error is searched for each canary, and for the seed's ObjectIds. CI runs MongoDB 6.0, 7.0
  and 8.0; mongosh was checked by hand. `Long`, `Decimal128`, a timestamp, a DBRef and code are faked in the
  package's unit tests; `MinKey` and `MaxKey` were checked by hand; a regular expression and a symbol
  are not tested.
- **SQL Server, end to end.** The server in `SOSIE_TEST_SQLSERVER_URL`, as `sa`, which makes its own database: no
  SQL Server runs without a container, so without one these tests are skipped. Seeded with the same canary people, a
  schema of its own, a view, and a table of every type SQL Server has; read by a `db_datareader` login. tedious reads
  through Sosie (batches, `sp_executesql`, prepared statements, transactions, a reset, a cancel at its own time limit,
  TLS 1.2, TDS 8 with the CA trusted, and no TLS), and Sosie's own TDS client sends what SqlClient does (a prepared
  statement run again, asking for no metadata); the built CLI starts in front of it, its `query` tool reading through
  that. Row-level security has a database of its own, its policies on, off and only blocking writes, read by a login that
  cannot see them, by one that can and by `sa`. Every answer and error is searched for each canary. CI runs SQL Server
  2019, 2022 and 2025. ODBC Driver 18
  (`sqlcmd`), JDBC 13.6 and SqlClient 7.1 were checked by hand: metadata, prepared statements run twice, parameters
  turned back, transactions, a pool's reset, and a timeout's cancel followed by the next query.
- **SQL Server's session, without SQL Server.** In `packages/sqlserver/test/session.test.ts`, a stand-in server
  answers a real `Session` as SQL Server would, and tedious, or a client of raw TDS, drives it: an attention's
  acknowledgment and its order, an ignored message, a pool's reset in a transaction, a prepared statement's messages,
  parameters widened, an RPC's options and procedure names, a login refused, and requests no driver sends. The guard,
  the parser's reading of a batch, replies and types are tested on their own in the package's other tests.
- **Postgres, end to end.** An embedded PostgreSQL 18, or the server in
  `SOSIE_TEST_DATABASE_URL`, seeded with canary values: unique emails, names,
  phone numbers, keys and numbers; values with nothing to fake (`''`, `-`,
  `NaN`, `infinity`); and functions that write, or raise row values. A read-only role reads it, as a developer
  would set up. Every output and error is searched for each canary; any match
  fails the run.
- **Postgres's TLS.** `test/e2e/tls.test.ts` puts a relay in front of the test database, on an address that is not this
  machine's loopback, which takes TLS, says that it has none, or answers with neither: each session's way upstream,
  the warning, and each error are checked. MySQL's and MongoDB's own `tls.test.ts` do the same.
- **Consistency.** Joins through faked keys match; views and their tables
  agree; lookups by a fake in literals, parameters, `IN` lists and arrays find
  their rows; the same fakes come back in the next session.
- **Drivers.** `psql` (with `\d`), `node-postgres`, `postgres.js`, Drizzle over
  both, and Prisma 7 through its node-postgres adapter. The psql tests skip
  where psql is missing, except in CI.
- **Binary format.** A wire client asks for every type in binary, constants and
  each faked column of the test database, and each value must be, byte for
  byte, what Postgres's own send function gives for the text Sosie faked; fakes
  sent back as binary parameters must find their rows. asyncpg 0.32 and
  pgJDBC 42.7 (`prepareThreshold=-1`, `binaryTransfer=true`) were run by hand.
- **REST, end to end.** A fake API under `/v1` wants a bearer token and serves
  the database's canary people as JSON: an envelope, a map keyed by email, a
  map the document declares, links with canaries in every part, an image, a
  long list, an error that quotes a canary; with and without an OpenAPI
  document. A redirect away goes to a recording server, which must receive
  nothing. A person's email is the same fake from the database and from the
  API.
- **GraphQL, end to end.** A fake GraphQL API built with graphql-js serves the
  same people: relations both ways, an interface and a union, aliases,
  fragments that ask a field twice, variables, batches, a mutation that must
  never run, a resolver whose error quotes a canary, a server that refuses
  without `data` and quotes canaries, a redirect to a recording server, and
  introspection on and off. Fakes the client saw are sent back in variables of
  the wrong type and through introspection: no canary may come back.
- **The CLI.** The built CLI is run: start one source, and a database, a REST API and a GraphQL API in one Sosie, from
  a `sosie.yml` and the variables it names; MCP over stdio, each source by its name; `scan`, Ctrl+C, and the errors a
  developer meets first, `sosie.yml`'s among them; each flag, and each that an earlier version took; SIGTERM. It is run
  as in a terminal too, its input a TTY: the first run writes `sosie.yml` and starts with the string typed, and a
  variable not set is asked for. `sosie init` and the prompts are run with what a terminal sends: a CRLF, whole or in
  two pieces, Ctrl+C, a backspace, raw mode on and off. Ports are tested on real sockets: a given one kept for its
  source, the next free taken, and one that cannot listen closing those that did. A source to send a variable not
  allowed yet stops Sosie without a terminal and after a no, with nothing sent to the API; a yes is kept, and an edit
  that has the header carry another variable is asked about again.
- **The dependency rule.** A test reads the imports and manifests.
- **The release.** `npm run release` is run with an npm of the test's own: it stops on a Node older than the packages
  need, before anything runs; publishes nothing when a check fails; and publishes one package at a time, the core
  first and the CLI last, each after the packages it depends on, passing over one already on npm and stopping at one
  that fails, so a release that stops partway leaves nothing that fails to install, and running it again finishes it.
  With `--checked`, as CI's release job runs it, it runs no check. The release plan is run with a git of the test's
  own: a version a tag names releases nothing, and so does a push that does not move the version, though no tag names
  it; a push that moves it releases it, as a run by hand releases one no tag names; one no tag names is released, its
  notes the CHANGELOG's section for it and how to install that version; and it stops, with nothing published, at a
  version below the latest tag, at a prerelease, at a version the CHANGELOG has no section for, and when the tags or
  the commit before the push cannot be read. Every package is at one version, each depending on the others at it, and
  the CHANGELOG has a section for it.
- **The README.** `test/readme.test.ts`: the README and each translation in `i18n/` open with the same badges (npm's
  version, CI on `main`, Node, the license), each of which updates itself, then the same language bar, their own
  language in bold; none names a version of Sosie, which a release would leave behind, and each links only to files
  that are there; and each translation has the English README's code blocks as they are, and says the English one is
  current. So a new command in the English README moves every translation with it; their prose may trail.
- **The plugin.** `test/plugin.test.ts`: the plugin's version and the CLI its server runs are `@sosie/cli`'s, in its
  source and in Claude Code's files, and its hooks read the `running/` entries the core writes. Each assistant's hooks
  file names scripts that are there, by the token it replaces; a session's files are found from a transcript or a
  Copilot CLI session id, `--config-dir` too; a finding is reported once, kept through a scan that fails, and marked
  told only once reported; a lock left by a killed scan counts for nothing; the context comes in each assistant's
  shape, and none of the report to a subagent. With a stub `npx` on `PATH`, in VS Code's environment (no plugin data
  folder): a subagent's stop scans nothing, a turn that ends while a scan runs asks it for one more, and the next
  start reports what the first found and that the second failed. Copilot CLI was run with the plugin: the context reached the agent, the session's scan found a
  planted value, and the next session reported it. A CI job runs
  `opencastle plugin check`, which loads it as each assistant would, and checks that the marketplaces list it as it
  is. The hooks were run by hand against a running Sosie: what Claude Code would send them, and what they answer.
- **A command that never ends.** Each run of the built CLI has 20 s. One that has not ended is asked for Node's
  diagnostic report, its JavaScript stack and what keeps its event loop waiting, and on Linux for each thread's state
  from `/proc`, before it is killed: the test fails saying where it was, rather than holding the run.
- **CI.** Each test job has 15 minutes, the plugin's 10, so a run that hangs fails rather than waits for GitHub's
  limit. PostgreSQL 15, 16, 17 and 18 on Node 26, and 18 on Node 24; each with MySQL 8.4 or 9 and MongoDB 6.0, 7.0
  or 8.0 beside it (8.0 on Ubuntu 22.04, as mongod 8.0 does not start on the newer kernel); and the plugin's check.

## Defaults

| Setting | Default |
| --- | --- |
| Address | 127.0.0.1, the first source at 7674 (7674 spells "sosi" on a phone keypad) and each next at the next free port, and ::1 too, where `localhost` often goes first; a port another program holds on ::1 counts as taken |
| Rows per query; items per list of an API's answer | 1,000 |
| Rows per MCP query | 200 |
| Statement timeout upstream | 30 s, or `timeout` |
| Configuration | `./sosie.yml`, the only one: no flags, no variables of Sosie's own but `SOSIE_HOME` |
| Store | `$SOSIE_HOME/store/`, or `~/.sosie/store/` |
| What each source may send | `$SOSIE_HOME/allowed.json`: the variables' names, as allowed in a terminal |

## Open items

- Prisma's own schema engine (`prisma db pull`, migrations) is not checked:
  migrations write, and `db pull` reads the catalogs, which pass.
- Postgres types without a neutral type come back `NULL`, such as `xml`, `tsvector`, `tsquery`, `macaddr` and the
  geometric types. An array of ranges is shaped, not faked bound by bound; a range compared in a query is used as
  written.
- MySQL: MariaDB, refused at start-up.
- MongoDB: a fake in a `$lookup`'s `let`, an index bound (`min`, `max`, `hint` by value), or what `$expr` computes is used as
  written; Compass and the drivers other than Node's are not checked; a cursor cut at `max-rows` says so only in the
  terminal.
