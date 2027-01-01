/**
 * The contract between the core and a source. A source knows one kind of
 * upstream (Postgres, REST, GraphQL; other databases later): it
 * describes the upstream in the neutral schema, serves an endpoint, and hands
 * every value it returns to the core's Faker. The core never sees a protocol.
 */

/** A value as a source hands it over: text, null, or a list of values. */
export type Value = string | null | Value[]

/** Called once per value faked: now and then it returns a pause, which lets other clients in. */
export type Pace = () => Promise<void> | undefined

export interface Schema {
  entities: Entity[]
}

export interface Entity {
  /** 'users', or 'billing.invoices' outside the default namespace. */
  id: string
  name: string
  fields: Field[]
  /** What whoever reads it should know, for `describe`: rows the upstream hides from Sosie's login. */
  note?: string
}

export interface Field {
  /** 'users.email': the name rules use. */
  id: string
  /** 'email': picks a realistic format. */
  name: string
  type: FieldType
  key?: 'primary' | 'unique'
  /** The id of the field whose values this one shares: a foreign key's target, or a view column's source. */
  references?: string
  /**
   * The reference was guessed from the field's name (userId to User.id), not read from the upstream: it shares
   * the target's fakes, but never passes because the target does, since a wrong guess must let nothing through.
   */
  guessed?: boolean
  /** A format the upstream's own schema gives (OpenAPI's format: email), used when sosie.yml names none. */
  format?: string
  /** The upstream's own words (a path's, a query's names): faked so none shows, but structure, so `sosie scan` does not look for them. */
  words?: boolean
}

export type FieldType =
  | { kind: 'string'; maxLength?: number }
  | { kind: 'integer'; bytes?: 1 | 2 | 4 | 8 }
  | { kind: 'decimal' }
  | { kind: 'boolean' }
  | { kind: 'enum'; labels: string[] }
  | { kind: 'date' | 'datetime' | 'time' }
  /** A duration, as its source writes it: Postgres's interval. */
  | { kind: 'interval' }
  /** A string of bits, as 0s and 1s: Postgres's bit and varbit, MySQL's BIT; `length`, where the type fixes it. */
  | { kind: 'bits'; length?: number }
  /** objectid: MongoDB's 12-byte id, as 24 hex digits. */
  | { kind: 'uuid' | 'bytes' | 'ip' | 'objectid' }
  /**
   * JSON. `at`, a path into a json field's document where this value is (`.address`, `.work[]`, `.work[].name`), as a
   * source reads `profile->'address'`: its keys and leaves are faked as they are in the whole document. `text`, the
   * value is that path's text (`->>`), a string leaf unquoted.
   */
  | { kind: 'json'; at?: string; text?: boolean }
  | { kind: 'array'; of: FieldType }
  /** A range of a type, and its bounds of that type: Postgres's ranges and multiranges. Each bound is faked as `of`. */
  | { kind: 'range'; of: FieldType }
  | { kind: 'unknown' }

export interface Faker {
  /**
   * The fake of a value read from a field. Null stays null; a field that passes returns the value unchanged.
   * With the request's scope, a JSON key that holds a value the request turned back is faked, however it
   * looks, and a field that passes shows the fake the client sent in place of such a value.
   */
  value(value: Value, field: Field, scope?: RequestScope): Value
  /**
   * The fake of a value no field holds, such as length(email) or upper(name).
   * `sent` is what the client sent: a JSON key it wrote is structure, not a value.
   */
  computed(value: Value, type: FieldType, sent?: string, scope?: RequestScope): Value
  /** `value`, with a large JSON value faked a slice at a time: `pace` lets other clients in between. */
  valuePaced(value: Value, field: Field, scope: RequestScope | undefined, pace: Pace): Promise<Value>
  /** `computed`, a slice at a time. */
  computedPaced(value: Value, type: FieldType, sent: string, scope: RequestScope | undefined, pace: Pace): Promise<Value>
  /** Whether a field's values pass unchanged. */
  passes(field: Field): boolean
  /**
   * A scope per request, so its errors can be scrubbed of what it substituted.
   * `sent` is what the client sent; `from` is an earlier scope of the same
   * request, such as a prepared statement's, whose substitutions carry over.
   * `secrets` are Sosie's own credentials for the upstream, as `secretParts`
   * gives them: a key, or a value that passes, that holds one is faked.
   */
  request(sent?: string, from?: RequestScope, secrets?: readonly string[]): RequestScope
}

export interface RequestScope {
  /**
   * The real value behind a fake the client sent. With `near`, the field the
   * client compared it with, the fake is looked up in that field's domain;
   * without it, a fake that names exactly one real value is used. Undefined
   * leaves the value as written.
   */
  lookup(fake: string, near?: Field, how?: Lookup): string | undefined
  /**
   * A JSON document the client compares with a json field, or with what is at a path of one (`data @> '{"city": "…"}'`),
   * each fake in it turned back where it stands. Undefined when it holds none, or is no JSON.
   */
  lookupJson(text: string, near: Field): string | undefined
  /**
   * Text the client wrote in its query as its own, compared with nothing: a label in a CASE. A computed value equal to
   * one is the client's words, which `sosie scan` does not look for. Set by a source that tells them apart.
   */
  own?: ReadonlySet<string>
  /** Whether this request turned a fake into this real value, ignoring case: an answer that holds it is echoing it. */
  turnedBack(real: string): boolean
  /** Text with every real value this request substituted turned back into its fake, and anything quoted the client did not send masked. */
  scrub(text: string): string
}

/** How a query compares a fake, where it is not by equality as written. */
export interface Lookup {
  /** The query ignores case (ILIKE, lower(email) = …): so does the lookup, after it has tried the fake as written. */
  ignoreCase?: boolean
  /** The real value as the query needs it: in lower case, or escaped for LIKE. */
  as?: (real: string) => string
}

export interface SourceOptions {
  /** Rows a query returns at most. */
  maxRows: number
  /** Milliseconds a statement may run upstream. */
  statementTimeout: number
  /** sosie.yml's `headers` for an HTTP upstream, each ${VAR} read: credentials, sent upstream and never shown. */
  headers?: Record<string, string>
  /** sosie.yml's `schema`: a file, by an absolute path, or a URL. */
  schema?: string
  /** sosie.yml's `refuse`: paths of an HTTP upstream Sosie never sends a request to, each with every path under it. */
  refuse?: readonly string[]
  /**
   * Told when an HTTP upstream answers a client 401, as an expired token makes it: once, until it answers 2xx, or the
   * connection's headers are renewed. The CLI then asks for the headers' variables again.
   */
  unauthorized?: () => void
}

export interface Source {
  /** 'postgres', 'mysql', 'mongodb', 'sqlserver', 'rest', 'graphql'. */
  readonly kind: string
  /** What it reads, for the terminal: 'Postgres database', 'REST API'. */
  readonly title: string
  /** The URL schemes it reads, as URL's protocol writes them: 'postgres:'. A `kind` given for another is an error. */
  readonly schemes: readonly string[]
  /** Whether this source reads this upstream, when sosie.yml gives it no kind; or serves this endpoint address. */
  matches(url: URL): boolean
  /** The keys of a source in sosie.yml it takes beyond every source's. Any other is an error. */
  readonly settings?: readonly ('headers' | 'schema' | 'refuse')[]
  /** Connect read-only and describe the upstream in neutral terms. */
  connect(upstream: URL, options: SourceOptions): Promise<Connection>
  /** MCP tools this source adds beside the core's describe: Postgres adds query. They talk to the running endpoint, never to the upstream. */
  readonly tools?: McpTool[]
}

export interface Connection {
  readonly schema: Schema
  /** Where the upstream is, without credentials: 'db.internal:5432/app'. Shown in the terminal. */
  readonly label: string
  /** What was found, for the terminal: '42 tables'. */
  readonly summary: string
  /** Things the developer should know, for the terminal. */
  readonly warnings: string[]
  /** The schema grows as values come (an API without a schema): sosie.yml may name fields not met yet. */
  readonly learns?: boolean
  /** Why a rule for a field not met yet may never apply, and what would name it: told once, after such rules' warnings. */
  readonly whyUnmet?: string
  /** Send these headers from now on: sosie.yml's, read again with new values. One that is no valid header throws, and renews nothing. */
  renew?(headers: Record<string, string>): void
  /**
   * Start the endpoint clients use. Every value it returns goes through the Faker. A source that `learns` its fields
   * calls `learned` with its schema as it grows, so `sosie mcp` can describe what it has met.
   */
  serve(listen: { host: string; port: number }, faker: Faker, learned?: (schema: Schema) => void): Promise<Endpoint>
  close(): Promise<void>
}

export interface Endpoint {
  /** What clients use: postgres://localhost:7674/app. */
  readonly address: string
  close(): Promise<void>
}

/** What `sosie mcp` knows about a source a running Sosie serves. */
export interface Running {
  /** Its name in sosie.yml. */
  name: string
  kind: string
  address: string
  schema: Schema
  /** Ids of the fields whose values pass unchanged. */
  passing: string[]
}

export interface McpTool {
  name: string
  description: string
  /** Each input is a string. */
  input: Record<string, { description: string; optional?: boolean }>
  run(input: Record<string, string | undefined>, running: Running): Promise<unknown>
}
