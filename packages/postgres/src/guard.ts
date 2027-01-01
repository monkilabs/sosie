import type { Field } from '@sosie/core'
import { parseSync } from 'pgsql-parser'
import type { Catalog } from './schema.js'
import { IDLE_IN_TRANSACTION } from './settings.js'

/* eslint-disable @typescript-eslint/no-explicit-any -- the parse tree is Postgres's own, untyped here. */
type Node = Record<string, any>

export interface Parsed {
  stmt: Node
  /** The statement's own text, as the client sent it. */
  text: string
}

/** Split a query into statements with Postgres's own parser. Throws its syntax errors. */
export function parseStatements(text: string): Parsed[] {
  if (!text.trim()) return []
  const tree = parseSync(text) as { stmts?: { stmt: Node; stmt_location?: number; stmt_len?: number }[] }
  const bytes = Buffer.from(text, 'utf8')
  return (tree.stmts ?? []).map((s) => {
    const start = s.stmt_location ?? 0
    return { stmt: s.stmt, text: bytes.subarray(start, s.stmt_len ? start + s.stmt_len : undefined).toString('utf8') }
  })
}

export interface Refusal {
  code: string
  message: string
}

/** Where a constant or parameter is compared: a field, a catalog column, or something Sosie cannot tell. */
export type Near = Field | 'catalog' | undefined

/** How a constant or parameter is compared, where it is not equality as written. */
export interface How {
  /** lower(email) = '…', or upper: the column is folded, so the real value is too. */
  fold?: 'lower' | 'upper'
  /** lower(email) = lower('…'): the query folds what is sent, and only the fake's case is to be ignored. */
  folded?: boolean
  /** LIKE, or ILIKE, with its pattern: a whole fake in it, a % before or after it or not, is turned back. */
  like?: 'case' | 'nocase'
  /** data @> '{…}': a document, each fake in it turned back where it stands. */
  json?: boolean
}

export interface ParamRef {
  near: Near
  /** An array literal, '{1,2}', compared with = ANY. */
  array: boolean
  how?: How
}

export interface ConstRef extends ParamRef {
  /** The A_Const node, to rewrite in place. */
  node: Node
}

/**
 * An item of a select list: count(…); a *; a constant the client wrote; the kind of a json value (jsonb_typeof); a
 * column cast to another type, or a path into a json column (its field); or anything else. What a subquery, a CTE or a
 * cast only hands on is what it was inside.
 */
export type Target = 'count' | 'star' | 'constant' | 'kind' | 'other' | Field

export interface Analysis {
  refusal?: Refusal
  /** Reads only the catalogs, or no table at all: results pass unchanged, and nothing is rewritten. */
  catalogOnly: boolean
  /** The command tag of a result cut at the row cap. */
  command: string
  /** What each item of the select list is, to tell count(…) from values. */
  targets?: Target[]
  /** The name each of them gives its column, where the query says it: a result whose names differ is not this list's. */
  names?: (string | undefined)[]
  /** Constants compared with something; parameters by number. */
  consts: ConstRef[]
  params: Map<number, ParamRef>
  /** Text the client wrote that is compared with nothing, such as a CASE's labels: its own words, in whatever comes back. */
  own?: Set<string>
  /** Tables the statement reads whose rows row security hides from the login. */
  hidden?: { all: string[]; some: string[] }
  /** It may change search_path: a table's name alone may then mean another from here on. */
  movesPath?: boolean
  /** It ends the transaction it runs in. */
  ends?: boolean
  /** The setting of the session it gives a value, or takes its own back from; without a name, all of them. */
  sets?: { name?: string; value: boolean }
}

export interface Limits {
  statementTimeout: number
  /** The schemas a table's name alone is looked for in, in order; absent once the client may have changed them. */
  path?: string[]
  /** Whether a field passes: one that does is taken for a column only where no other table can be meant. */
  passes?: (field: Field) => boolean
}

const WRITE: Refusal = { code: '25006', message: 'This statement changes data. Sosie is read-only.' }

const WHERE = 'would reveal where your database is'
const READS = 'reads data out of Sosie’s sight'
const ROWS = 'holds real values from your tables'
const QUERIES = 'holds queries with the real values in them'

/** Catalogs that hold values from rows or queries, or say where the database is. */
const REFUSED_RELATIONS: Record<string, string> = {
  pg_stats: ROWS,
  pg_stats_ext: ROWS,
  pg_stats_ext_exprs: ROWS,
  pg_statistic: ROWS,
  pg_statistic_ext_data: ROWS,
  pg_largeobject: ROWS,
  pg_stat_activity: QUERIES,
  pg_stat_statements: QUERIES,
  pg_stat_statements_info: QUERIES,
  pg_prepared_statements: QUERIES,
  pg_cursors: QUERIES,
  pg_backend_memory_contexts: QUERIES,
  pg_authid: 'holds password hashes',
  pg_shadow: 'holds password hashes',
  pg_user_mapping: 'holds credentials',
  pg_user_mappings: 'holds credentials',
  user_mapping_options: 'holds credentials',
  pg_subscription: 'holds credentials',
  pg_sequences: 'holds real key values',
  pg_settings: WHERE,
  pg_db_role_setting: 'holds settings, which may hold secrets',
  _pg_foreign_servers: WHERE,
  _pg_user_mappings: 'holds credentials',
  pg_foreign_server: WHERE,
  foreign_server_options: WHERE,
  pg_stat_wal_receiver: WHERE,
  pg_stat_replication: WHERE,
  pg_hba_file_rules: WHERE,
  pg_ident_file_mappings: WHERE,
  pg_file_settings: WHERE,
  // pg_config() as a view: the paths Postgres was built and installed with.
  pg_config: WHERE,
  pg_stat_ssl: WHERE,
  pg_stat_gssapi: WHERE,
}

/** Settings that say where the database is: refused in SHOW and current_setting, as inet_server_addr() is. */
const LOCATION = new Set([
  'all',
  'listen_addresses',
  'port',
  'data_directory',
  'config_file',
  'hba_file',
  'ident_file',
  'external_pid_file',
  'unix_socket_directories',
  'cluster_name',
  'archive_command',
  'archive_library',
  'archive_cleanup_command',
  'restore_command',
  'recovery_end_command',
  'primary_conninfo',
  'primary_slot_name',
  'krb_server_keyfile',
  'ssl_cert_file',
  'ssl_key_file',
  'ssl_ca_file',
  'ssl_crl_file',
  'ssl_crl_dir',
  'ssl_dh_params_file',
  'ssl_passphrase_command',
  'log_directory',
  'dynamic_library_path',
  'extension_control_path',
])

/** Settings a query's own code may have written a row value into: their values are faked. */
const WRITABLE_SETTING = (name: string) => name.includes('.') || name === 'application_name'

/** Functions that return rows made from a value: a count of their rows would be that value. */
const ROWS_FROM_VALUES =
  /^(generate_\w+|unnest|regexp_(matches|split_to_table)|string_to_table|jsonb?_(array_elements\w*|each\w*|object_keys|populate_recordset|to_recordset)|jsonb_path_query\w*)$/
const REFUSED_FUNCTIONS: Record<string, string> = {
  inet_server_addr: WHERE,
  inet_server_port: WHERE,
  inet_client_addr: WHERE,
  inet_client_port: WHERE,
  pg_stat_get_backend_client_addr: WHERE,
  pg_stat_get_backend_client_port: WHERE,
  pg_config: WHERE,
  pg_tablespace_location: WHERE,
  pg_read_file: READS,
  pg_read_binary_file: READS,
  pg_ls_dir: READS,
  pg_ls_logdir: READS,
  pg_ls_waldir: READS,
  pg_stat_file: READS,
  pg_current_logfile: READS,
  pg_stat_get_activity: 'returns other sessions’ queries with their values',
  pg_stat_statements: 'returns queries with their values',
  pg_stat_statements_info: 'returns queries with their values',
  lo_get: READS,
  lo_export: READS,
  lo_import: READS,
  lo_open: READS,
  loread: READS,
  pg_terminate_backend: 'acts on other sessions',
  pg_cancel_backend: 'acts on other sessions',
  pg_stat_get_backend_activity: 'returns other sessions’ queries with their values',
  pg_prepared_statement: 'returns statements with the real values Sosie put in them',
  pg_cursor: 'returns statements with the real values Sosie put in them',
  pg_get_backend_memory_contexts: 'returns statements with the real values Sosie put in them',
  pg_show_all_settings: WHERE,
  pg_show_all_file_settings: WHERE,
  pg_hba_file_rules: WHERE,
  pg_ident_file_mappings: WHERE,
  pg_stat_get_wal_receiver: WHERE,
  pg_sequence_last_value: 'returns real key values',
  ts_stat: READS,
  ts_rewrite: READS,
  get_raw_page: READS,
  heap_page_items: READS,
  heap_page_item_attrs: READS,
  tuple_data_split: READS,
  bt_page_items: READS,
}
/**
 * Views that hold each role's settings, which may hold secrets, in one column (rolconfig, useconfig), beside what
 * psql's \d and \du and ORMs read of a role. They are read by their other columns, named, only: a *, a whole row
 * (r::text, row_to_json(r), or r.text, a function called on it), an alias that renames columns, or a named join
 * would show the settings too.
 */
const ROLE_VIEWS: Record<string, { settings: string; columns: Set<string> }> = {
  pg_roles: {
    settings: 'rolconfig',
    columns: new Set([
      'rolname', 'rolsuper', 'rolinherit', 'rolcreaterole', 'rolcreatedb', 'rolcanlogin', 'rolreplication',
      'rolconnlimit', 'rolpassword', 'rolvaliduntil', 'rolbypassrls', 'oid',
    ]),
  },
  pg_user: {
    settings: 'useconfig',
    columns: new Set(['usename', 'usesysid', 'usecreatedb', 'usesuper', 'userepl', 'usebypassrls', 'passwd', 'valuntil']),
  },
}

/** Functions that run SQL given as text, or read raw data: the guard cannot see what they read. */
const READERS = /^((query|table|cursor|schema|database)_to_xml|dblink|pg_logical_slot_|pg_get_wal_)/

/** Functions that change the server or hold locks other sessions wait on: refused even when the login could run them. */
const ADMIN =
  /^(pg_(create|drop|copy)_\w+|pg_replication_\w+|pg_switch_wal|pg_reload_conf|pg_rotate_logfile|pg_stat_reset\w*|pg_stat_statements_reset|pg_notify|pg_(try_)?advisory_\w+|pg_backup_(start|stop)|pg_(start|stop)_backup|pg_promote|pg_wal_replay_\w+|pg_log_\w+|pg_logical_\w+|pg_sync_replication_slots|pg_file_\w+|pg_(restore|clear|set)_\w+_stats|pg_import_system_collations|lo_\w+|lowrite)$/

/** DECLARE … WITH HOLD, in a cursor's options. */
const CURSOR_OPT_HOLD = 0x20

/** Timeouts that protect the database: a client may lower them, never lift them. */
const TIMEOUTS = (limits: Limits): Record<string, number> => ({
  statement_timeout: limits.statementTimeout,
  idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION,
})

/** What ends a transaction. ROLLBACK TO a savepoint does not. */
const ENDS = new Set(['TRANS_STMT_COMMIT', 'TRANS_STMT_ROLLBACK'])

/** Settings a client may not change through Sosie: they keep the session read-only and its login what it is. */
const PROTECTED = new Set(['default_transaction_read_only', 'transaction_read_only', 'session_authorization', 'role'])

/**
 * Settings Sosie pins at start-up because they change how Postgres reads a
 * statement's text, which Sosie must read the same way: with
 * standard_conforming_strings off, 'a\'' ends somewhere else.
 */
const PINNED: Record<string, { value: string; allowed: RegExp }> = {
  standard_conforming_strings: { value: 'on', allowed: /^(on|true|yes|1)$/i },
  client_encoding: { value: 'UTF8', allowed: /^(utf-?8|unicode)$/i },
}

const roleSettings = (view: string): Refusal => ({
  code: '42501',
  message: `${view} holds each role’s settings, which may hold secrets, in ${ROLE_VIEWS[view]!.settings}, so Sosie reads it by its other columns only, each named.`,
})

/** What a statement does, whether Sosie runs it, and what in it may be a fake to look up. */
export function analyze(stmt: Node, catalog: Catalog, limits: Limits): Analysis {
  return new Analyzer(catalog, limits).statement(stmt)
}

interface Relation {
  alias?: string
  schema?: string
  /** Empty for one the query cannot be seen to name, as a function's rows without an alias. */
  name: string
  fields?: Map<string, Field>
  /**
   * Which table it is: 'sure' where the query or search_path says its schema; 'likely' where the client may have
   * changed search_path, and it is the one table of its name that was there when Sosie started.
   */
  known?: 'sure' | 'likely'
  /** What a subquery or a CTE hands out; absent when Sosie cannot tell, as for a function's rows. */
  columns?: Column[]
  catalog: boolean
}

/** A column of a select list: its name, where the query says it, and what it holds. */
interface Column {
  name?: string
  target: Target
  /**
   * The table's own column it is, where the query names it and Sosie is certain: Postgres says so itself of a result,
   * but not through a UNION. Not for a *, whose columns may have another order since Sosie read the schema.
   */
  field?: Field
}

interface Scope {
  relations: Relation[]
  ctes: Map<string, Column[] | undefined>
  /** A join here merges columns (USING, NATURAL): one name may then hold either side's value. */
  merged?: boolean
  parent?: Scope
}

/** What a select list hands on unchanged and that holds no value from a row. */
const PLAIN = new Set<Target>(['count', 'constant', 'kind'])

/** One side of a comparison. */
interface Side {
  /** The constant's or the parameter's node, without its casts. */
  literal?: Node
  /** That constant is in lower(…) or upper(…). */
  folded?: 'lower' | 'upper'
  /** A column, whatever Sosie makes of its name. */
  column?: boolean
  near?: Near
  how?: How
  /** A count: what is compared with it is a number, and no fake. */
  counts?: boolean
}

class Analyzer {
  #refusal: Refusal | undefined
  #data = false
  /** Rows come from a function, a recursive query or user code: a count of them may be a value. */
  #rowsFromValues = false
  readonly #consts: ConstRef[] = []
  readonly #params = new Map<number, ParamRef>()
  /** What is compared with a count: a number of its own, and no fake, unless the statement's counts are faked. */
  readonly #counted: (() => void)[] = []
  /** The columns each select read so far gives, by its node. */
  readonly #columns = new Map<Node, Column[] | undefined>()
  readonly #hidden = { all: new Set<string>(), some: new Set<string>() }
  #movesPath = false
  #sets: Analysis['sets']
  /** The role views the statement reads, by the names that mean them in it. */
  readonly #roleViews = new Map<string, string>()

  constructor(
    readonly catalog: Catalog,
    readonly limits: Limits,
  ) {}

  statement(stmt: Node): Analysis {
    const [type, body] = Object.entries(stmt)[0] as [string, Node]
    let command = type.replace(/Stmt$/, '').toUpperCase()
    let columns: Column[] | undefined
    switch (type) {
      case 'SelectStmt':
        command = 'SELECT'
        columns = this.#select(body, undefined)
        break
      case 'VariableShowStmt':
        this.#setting(String(body.name ?? '').toLowerCase())
        break
      case 'ClosePortalStmt':
      case 'DeallocateStmt':
        break
      case 'DiscardStmt':
        if (body.target === 'DISCARD_ALL') this.#sets = { value: false }
        break
      case 'VariableSetStmt':
        this.#set(body)
        if (body.kind === 'VAR_RESET_ALL') this.#sets = { value: false }
        else if (!body.is_local) this.#sets = { name: String(body.name ?? '').toLowerCase(), value: body.kind === 'VAR_SET_VALUE' }
        break
      case 'TransactionStmt':
        this.#transaction(body)
        // COMMIT runs what was deferred to it: its errors are treated as those of a read.
        this.#data = true
        break
      case 'DeclareCursorStmt':
      case 'PrepareStmt':
        if (type === 'DeclareCursorStmt' && body.options & CURSOR_OPT_HOLD) {
          this.#refuse({
            code: '0A000',
            message: 'Sosie does not keep cursors past their transaction (WITH HOLD): their query runs at COMMIT, out of its sight.',
          })
        }
        this.#walk(body.query, undefined)
        this.#data = true
        break
      case 'FetchStmt':
        command = 'FETCH'
        this.#data = true
        break
      case 'ExecuteStmt':
        command = 'SELECT'
        this.#walk(body.params, undefined)
        this.#data = true
        break
      case 'ExplainStmt':
        this.#refuse({
          code: '0A000',
          message: 'Sosie does not run EXPLAIN: a plan would show the real values Sosie puts in your query.',
        })
        break
      case 'CopyStmt':
        this.#refuse({ code: '0A000', message: 'Sosie does not run COPY. Use SELECT.' })
        break
      case 'ListenStmt':
      case 'UnlistenStmt':
      case 'NotifyStmt':
        this.#refuse({ code: '0A000', message: 'Sosie does not support LISTEN and NOTIFY.' })
        break
      default:
        this.#refuse(WRITE)
    }
    if (this.#roleViews.size) this.#roleSettings(stmt)
    // A count of rows a value made is that value, so it is faked, and what is compared with it may be its fake.
    if (this.#rowsFromValues) for (const record of this.#counted) record()
    const compared = new Set(this.#consts.map((c) => c.node))
    const own = this.#data ? ownText(stmt, compared) : new Set<string>()
    const { all, some } = this.#hidden
    return {
      ...(this.#refusal && { refusal: this.#refusal }),
      catalogOnly: !this.#data,
      command,
      ...(columns && {
        targets: columns.map(({ target }): Target => (target === 'count' && this.#rowsFromValues ? 'other' : target)),
        names: columns.map(({ name }) => name),
      }),
      consts: this.#consts,
      params: this.#params,
      ...(own.size && { own }),
      ...((all.size || some.size) && { hidden: { all: [...all], some: [...some] } }),
      ...(this.#movesPath && { movesPath: true }),
      ...(type === 'TransactionStmt' && ENDS.has(body.kind) && { ends: true }),
      ...(this.#sets && { sets: this.#sets }),
    }
  }

  #refuse(refusal: Refusal): void {
    this.#refusal ??= refusal
  }

  #set(body: Node): void {
    const name = String(body.name ?? '').toLowerCase()
    if (name === 'search_path') this.#movesPath = true
    if (body.kind === 'VAR_RESET' && PROTECTED.has(name)) {
      return this.#refuse({ code: '42501', message: `Sosie keeps ${name} as it is: the session stays read-only.` })
    }
    if (body.kind === 'VAR_RESET' || body.kind === 'VAR_RESET_ALL') return
    const pinned = PINNED[name]
    if (PROTECTED.has(name)) {
      this.#refuse({ code: '42501', message: `Sosie keeps ${name} as it is: the session stays read-only.` })
    } else if (pinned) {
      const value = constValue(body.args?.[0]?.A_Const)
      if (body.kind !== 'VAR_SET_DEFAULT' && !(body.kind === 'VAR_SET_VALUE' && pinned.allowed.test(String(value)))) {
        this.#refuse({ code: '42501', message: `Sosie keeps ${name} at ${pinned.value}: it must read each statement as Postgres does.` })
      }
    } else if (name === 'transaction' || name === 'session characteristics') {
      this.#transaction({ options: body.args })
    } else if (name in TIMEOUTS(this.limits) && body.kind === 'VAR_SET_VALUE') {
      const limit = TIMEOUTS(this.limits)[name]!
      const ms = milliseconds(body.args?.[0]?.A_Const)
      if (ms === undefined || ms <= 0 || ms > limit) {
        this.#refuse({ code: '42501', message: `Sosie allows ${name} up to ${limit} ms, the limit it was started with.` })
      }
    }
  }

  /**
   * set_config(setting, value, is_local), as asyncpg runs it around reading the catalog. With the setting named in
   * the query, it is a SET: a value written there is checked as one; a parameter is the client's own text, which Sosie
   * turns back only where it is compared with a column, so it may set any setting but those Sosie checks. A value
   * from anywhere else could copy one from your rows into a setting that shows it.
   */
  #setConfig(args: Node[]): void {
    const literal = (node: Node | undefined) => uncast(node)?.A_Const
    const param = (node: Node | undefined) => uncast(node)?.ParamRef
    const [setting, value, local] = args
    const name = literal(setting) ? String(constValue(literal(setting))).toLowerCase() : undefined
    if (args.length !== 3 || !name || !(literal(value) || param(value)) || !(literal(local) || param(local))) {
      return this.#refuse({
        code: '42501',
        message: 'Sosie runs set_config() with the setting named in the query, and its value written there or given as a parameter: a value from your rows could reach a setting. Use SET.',
      })
    }
    if (literal(value)) return this.#set({ kind: 'VAR_SET_VALUE', name, args: [{ A_Const: literal(value) }] })
    if (name === 'search_path') this.#movesPath = true
    if (PROTECTED.has(name) || name in PINNED || name in TIMEOUTS(this.limits)) {
      this.#refuse({ code: '42501', message: `Sosie checks ${name} before it is set: write its value in the query.` })
    }
  }

  /** Reading a setting: where the database is, refused; a setting code may have written, faked. */
  #setting(name: string | undefined): void {
    if (name === undefined) {
      this.#data = true
    } else if (LOCATION.has(name)) {
      this.#refuse({ code: '42501', message: `Sosie does not show ${name}: it ${WHERE}.` })
    } else if (WRITABLE_SETTING(name)) {
      this.#data = true
    }
  }

  #transaction(body: Node): void {
    if (['TRANS_STMT_PREPARE', 'TRANS_STMT_COMMIT_PREPARED', 'TRANS_STMT_ROLLBACK_PREPARED'].includes(body.kind)) {
      this.#refuse({ code: '0A000', message: 'Sosie does not support two-phase transactions.' })
    }
    for (const option of body.options ?? []) {
      const def = option.DefElem
      if (def?.defname === 'transaction_read_only' && !constValue(def.arg?.A_Const)) {
        this.#refuse({ code: '25006', message: 'Sosie is read-only: a transaction cannot be READ WRITE.' })
      }
    }
  }

  /** Visit every node; those that matter are handled on the way. */
  #walk(node: unknown, scope: Scope | undefined): void {
    if (Array.isArray(node)) {
      for (const item of node) this.#walk(item, scope)
      return
    }
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (!value || typeof value !== 'object') continue
      if (/^[A-Z]/.test(key)) this.#visit(key, value as Node, scope)
      else this.#walk(value, scope)
    }
  }

  #visit(type: string, body: Node, scope: Scope | undefined): void {
    switch (type) {
      case 'SelectStmt':
        this.#select(body, scope)
        return
      case 'InsertStmt':
      case 'UpdateStmt':
      case 'DeleteStmt':
      case 'MergeStmt':
        return this.#refuse(WRITE)
      case 'RangeVar':
        this.#relation(body, scope)
        return
      case 'FuncCall':
        this.#call(body)
        // OVER (…), which the tree holds without naming its type.
        this.#bound([body.over?.startOffset, body.over?.endOffset])
        return this.#walk(body, scope)
      case 'A_Expr': {
        // A user-defined operator runs user code, which may read rows.
        const op = body.name?.at(-1)?.String?.sval
        if (op && this.catalog.operators.has(op)) this.#userCode()
        // Its subqueries first: a comparison with one's count is told by what it gives.
        this.#walk(body, scope)
        return this.#comparison(body, scope)
      }
      case 'TypeCast':
        // A cast to a user-defined type may run user code.
        if (this.#ownType(body)) this.#data = true
        return this.#walk(body, scope)
      case 'WindowDef':
        this.#bound([body.startOffset, body.endOffset])
        return this.#walk(body, scope)
      default:
        return this.#walk(body, scope)
    }
  }

  /** The database's own code runs: it may read rows, make them from a value, or set search_path, as one that picks a tenant does. */
  #userCode(): void {
    this.#data = this.#rowsFromValues = this.#movesPath = true
  }

  /** How many rows are kept (LIMIT, OFFSET, a window's frame): read from a row, a count of them is its value. */
  #bound(rows: unknown): void {
    if (reads(rows)) this.#rowsFromValues = true
  }

  /** A select, in its own scope, and the columns it gives; undefined when Sosie cannot tell them. */
  #select(body: Node, outer: Scope | undefined): Column[] | undefined {
    const columns = this.#read(body, outer)
    this.#columns.set(body, columns)
    return columns
  }

  #read(body: Node, outer: Scope | undefined): Column[] | undefined {
    const withScope = this.#with(body, outer)
    this.#bound([body.limitCount, body.limitOffset])
    if (body.op && body.op !== 'SETOP_NONE') {
      // UNION, INTERSECT, EXCEPT: Postgres reports no source for these columns, so each is what both arms have in its
      // place: a count or a constant where both have one; one field, or one that passes where all that is there passes;
      // and anything else otherwise. The names are the first arm's.
      const left = this.#select(body.larg, withScope)
      const right = this.#select(body.rarg, withScope)
      this.#walk([body.sortClause, body.limitCount, body.limitOffset], withScope)
      if (!left || !right || left.length !== right.length || [...left, ...right].some((c) => c.target === 'star')) return undefined
      return left.map(({ name, ...column }, i): Column => ({ ...(name !== undefined && { name }), target: this.#both(column, right[i]!) }))
    }
    if (body.intoClause) this.#refuse({ code: '25006', message: 'SELECT INTO creates a table. Sosie is read-only.' })
    if (body.lockingClause) this.#refuse({ code: '25006', message: 'Sosie does not lock rows: it is read-only.' })

    const scope: Scope = { relations: [], ctes: new Map(), parent: withScope }
    for (const item of body.fromClause ?? []) this.#from(item, scope)
    this.#walk(
      [
        body.targetList,
        body.whereClause,
        body.groupClause,
        body.havingClause,
        body.windowClause,
        body.distinctClause,
        body.sortClause,
        body.limitCount,
        body.limitOffset,
        body.valuesLists,
      ],
      scope,
    )
    // VALUES has no select list.
    return body.targetList?.flatMap((t: Node) => this.#given(t.ResTarget, scope))
  }

  /** What a column of a UNION holds, by what each arm has in its place. */
  #both(left: Column, right: Column): Target {
    const [a, b] = [left, right].map(({ target, field }) => (target === 'other' ? (field ?? target) : target)) as [Target, Target]
    if (a === b) return a
    if (a === 'constant' || b === 'constant') {
      const other = a === 'constant' ? b : a
      return typeof other !== 'object' || this.limits.passes?.(other) ? other : 'other'
    }
    return typeof a === 'object' && typeof b === 'object' && this.limits.passes?.(a) && this.limits.passes(b) ? a : 'other'
  }

  /** The columns an item of a select list gives: one, or a *'s, each of its relations' in turn where Sosie knows them all. */
  #given(item: Node, scope: Scope): Column[] {
    const target = this.#target(item?.val, scope)
    if (target !== 'star') {
      const name = item?.name ?? nameOf(item?.val)
      const names = target === 'other' && (item?.val?.ColumnRef?.fields as Node[] | undefined)
      // A subquery's own word for its column: one that computes it, or mixes two fields, has none.
      const held = names ? this.#held(names, scope) : undefined
      const field = held ? held.field : names ? this.#field(names, scope) : undefined
      return [{ ...(name !== undefined && { name }), target, ...(field && field !== 'catalog' && { field }) }]
    }
    const star: Column[] = [{ target: 'star' }]
    const fields = item.val.ColumnRef?.fields as Node[] | undefined
    if (!fields) return star
    let relations = scope.relations
    if (fields.length > 1) {
      if (fields.length > 2) return star
      const found = relations.filter((r) => (r.alias ?? r.name) === fields[0]!.String?.sval)
      if (found.length !== 1) return star
      relations = found
      // The columns a join merges come first in its *, once.
    } else if (scope.merged) return star
    const columns = relations.map((r) => r.columns ?? (r.fields && [...r.fields.keys()].map((name): Column => ({ name, target: 'other' }))))
    return columns.every((c) => c !== undefined) ? columns.flat() : star
  }

  /**
   * The scope of a WITH clause: its CTEs are checked, and their names hide tables of the same name. A CTE's own query
   * sees only the CTEs before it, as Postgres reads it: in WITH users AS (SELECT * FROM users), the inner users is the
   * table. With RECURSIVE, every CTE of the clause is in scope, itself included.
   */
  #with(body: Node, outer: Scope | undefined): Scope {
    const recursive = !!body.withClause?.recursive
    if (recursive) this.#rowsFromValues = true
    const ctes: Scope['ctes'] = new Map()
    const scope: Scope = { relations: [], ctes, ...(outer && { parent: outer }) }
    const list = (body.withClause?.ctes ?? []) as Node[]
    if (recursive) for (const cte of list) ctes.set(cte.CommonTableExpr.ctename, undefined)
    for (const cte of list) {
      const { ctename, ctequery, aliascolnames } = cte.CommonTableExpr
      this.#walk(ctequery, scope)
      ctes.set(ctename, renamed(this.#columns.get(ctequery.SelectStmt), aliascolnames))
    }
    return scope
  }

  #from(item: Node, scope: Scope): void {
    if (item.RangeVar) scope.relations.push(this.#relation(item.RangeVar, scope))
    else if (item.JoinExpr) {
      const join = item.JoinExpr
      // A join with an alias of its own hides the names inside it, and may rename its columns: outside, only the alias
      // is there, and Sosie places none of its columns. Inside, its own condition still reads them.
      const inside: Scope = join.alias ? { ...scope, relations: [...scope.relations] } : scope
      this.#from(join.larg, inside)
      this.#from(join.rarg, inside)
      this.#walk(join.quals, inside)
      if (join.usingClause?.length || join.isNatural) inside.merged = true
      if (join.alias) scope.relations.push({ name: join.alias.aliasname, catalog: false })
      if (join.join_using_alias) scope.relations.push({ name: join.join_using_alias.aliasname, catalog: false })
    } else if (item.RangeSubselect) {
      const { subquery, alias, lateral } = item.RangeSubselect
      // Without LATERAL, a subquery does not see what is beside it in the FROM: a name there is the enclosing query's.
      this.#walk(subquery, lateral ? scope : scope.parent)
      const columns = renamed(this.#columns.get(subquery.SelectStmt), alias?.colnames)
      scope.relations.push({ name: alias?.aliasname ?? '', catalog: false, ...(columns && { columns }) })
    } else if (item.RangeTableSample) {
      // How many rows of a table it takes may come from a value.
      this.#rowsFromValues = true
      this.#from(item.RangeTableSample.relation, scope)
      this.#walk([item.RangeTableSample.args, item.RangeTableSample.repeatable], scope)
    } else {
      // A function, XMLTABLE, JSON_TABLE and anything else that makes rows.
      this.#rowsFromValues = true
      this.#walk(item.RangeFunction?.functions ?? item, scope)
      const [made] = Object.values(item) as Node[]
      scope.relations.push({ name: made?.alias?.aliasname ?? '', catalog: false })
    }
  }

  #relation(rv: Node, scope: Scope | undefined): Relation {
    const name: string = rv.relname
    const schema: string | undefined = rv.schemaname
    const alias: string | undefined = rv.alias?.aliasname
    const reason = !schema || schema === 'pg_catalog' || schema === 'information_schema' ? REFUSED_RELATIONS[name] : undefined
    if (reason) this.#refuse({ code: '42501', message: `${name} ${reason}, so Sosie does not read it.` })
    if (schema === 'pg_toast' || name.startsWith('pg_toast')) {
      this.#refuse({ code: '42501', message: `${name} holds your tables' values in raw form, so Sosie does not read it.` })
    }
    if (!schema) {
      for (let s = scope; s; s = s.parent) {
        if (!s.ctes.has(name)) continue
        const columns = renamed(s.ctes.get(name), rv.alias?.colnames)
        return { name, catalog: false, ...(alias && { alias }), ...(columns && { columns }) }
      }
    }
    // Unqualified, Postgres reads pg_catalog first, a table of the same name or not.
    if ((!schema || schema === 'pg_catalog') && ROLE_VIEWS[name]) {
      this.#roleViews.set(alias ?? name, name)
      if (rv.alias?.colnames) this.#refuse(roleSettings(name))
    }
    const { path } = this.limits
    const at = schema ?? path?.find((s) => this.catalog.relations.has(`${s}.${name}`))
    const unique = schema ? undefined : this.#unique(name)
    const known = this.catalog.relations.get(`${at ?? 'public'}.${name}`) ?? unique
    // Unqualified, a name is a catalog only if Postgres has a catalog of that name and no user table shares it.
    const catalog =
      !known &&
      (schema === 'pg_catalog' ||
        schema === 'information_schema' ||
        (!schema && this.catalog.system.has(name) && ![...this.catalog.relations.keys()].some((k) => k.endsWith(`.${name}`))))
    if (!catalog) this.#data = true
    if (known?.hidden) this.#hidden[known.hidden].add(known.name)
    // An alias that renames columns (users AS u(a, b)) makes names mean other columns: Sosie does not place them.
    const fields = known && !rv.alias?.colnames ? known.byName : undefined
    const which = at !== undefined ? 'sure' : unique && 'likely'
    return { name, catalog, ...(alias && { alias }), ...(schema && { schema }), ...(fields && { fields }), ...(fields && which && { known: which }) }
  }

  /**
   * In a statement that reads a role view, every column reference must name one of its other columns: no *, no whole
   * row of it or of a join, and its settings column by no qualifier at all.
   */
  #roleSettings(stmt: Node): void {
    const settings = new Set([...this.#roleViews.values()].map((view) => ROLE_VIEWS[view]!.settings))
    const shows = (node: unknown): string | undefined => {
      if (Array.isArray(node)) {
        for (const item of node) {
          const view = shows(item)
          if (view) return view
        }
        return undefined
      }
      if (!node || typeof node !== 'object') return undefined
      for (const [key, value] of Object.entries(node as Node)) {
        if (key === 'A_Star' || (key === 'JoinExpr' && value?.alias)) return [...this.#roleViews.values()][0]
        if (key === 'ColumnRef') {
          const fields = (value.fields ?? []) as Node[]
          if (fields.some((f) => f.A_Star)) return [...this.#roleViews.values()][0]
          const names = fields.map((f) => f.String?.sval as string)
          const last = names.at(-1)!
          // A whole row, by its alias or its name.
          if (this.#roleViews.has(last)) return this.#roleViews.get(last)
          const view = names.length > 1 ? this.#roleViews.get(names.at(-2)!) : undefined
          if (view && !ROLE_VIEWS[view]!.columns.has(last)) return view
          if (settings.has(last)) return [...this.#roleViews.values()].find((v) => ROLE_VIEWS[v]!.settings === last)
        }
        const view = shows(value)
        if (view) return view
      }
      return undefined
    }
    const view = shows(stmt)
    if (view) this.#refuse(roleSettings(view))
  }

  #unique(name: string) {
    const found = [...this.catalog.relations].filter(([key]) => key.endsWith(`.${name}`) && key.split('.').length === 2)
    return found.length === 1 ? found[0]![1] : undefined
  }

  #call(body: Node): void {
    const names: string[] = (body.funcname ?? []).map((n: Node) => n.String?.sval)
    const name = names.at(-1) ?? ''
    const schema = names.length > 1 ? names[0] : undefined
    const reason = REFUSED_FUNCTIONS[name] ?? (READERS.test(name) ? READS : undefined)
    if (reason) this.#refuse({ code: '42501', message: `Sosie does not run ${name}(): it ${reason}.` })
    if (ADMIN.test(name)) this.#refuse({ code: '25006', message: `Sosie does not run ${name}(): it changes the server. Sosie is read-only.` })
    if (name === 'set_config') this.#setConfig(body.args ?? [])
    if (name === 'current_setting') {
      const setting = body.args?.[0]?.A_Const?.sval?.sval
      this.#setting(typeof setting === 'string' ? setting.toLowerCase() : undefined)
    }
    if (ROWS_FROM_VALUES.test(name) || this.catalog.setReturning.has(name)) this.#rowsFromValues = true
    if (this.catalog.functions.has(name) && schema !== 'pg_catalog') this.#userCode()
  }

  /**
   * Comparisons: the constant or parameter on one side, with what it is compared with on the other. Equality, IN and
   * = ANY; LIKE and ILIKE, whose pattern may be a whole fake; and @>, a document or a list that the column holds.
   */
  #comparison(body: Node, scope: Scope | undefined): void {
    const op = body.name?.at(-1)?.String?.sval
    const equal = ['=', '<>', '!='].includes(op)
    switch (body.kind) {
      case 'AEXPR_OP':
        if (op === '@>') return this.#contains(body, scope)
      // falls through
      case 'AEXPR_DISTINCT':
      case 'AEXPR_NOT_DISTINCT': {
        if (!equal) return
        const left = this.#side(body.lexpr, scope)
        const right = this.#side(body.rexpr, scope)
        if (left.column && right.literal) this.#record(right, left, false)
        else if (right.column && left.literal) this.#record(left, right, false)
        else if (right.literal && !left.literal) this.#record(right, left, false)
        else if (left.literal && !right.literal) this.#record(left, right, false)
        return
      }
      case 'AEXPR_IN': {
        if (!equal) return
        const left = this.#side(body.lexpr, scope)
        for (const item of body.rexpr?.List?.items ?? []) this.#record(this.#side(item, scope), left, false)
        return
      }
      case 'AEXPR_OP_ANY':
      case 'AEXPR_OP_ALL': {
        if (!equal) return
        const left = this.#side(body.lexpr, scope)
        const array = uncast(body.rexpr)
        if (array?.A_ArrayExpr) {
          for (const item of array.A_ArrayExpr.elements ?? []) this.#record(this.#side(item, scope), left, false)
          return
        }
        const right = this.#side(body.rexpr, scope)
        // 'x' = ANY(tags): an item of the column's list, faked as the list's are.
        if (left.literal && right.column) this.#record(left, { ...right, near: itemOf(right.near) }, false)
        else this.#record(right, left, true)
        return
      }
      case 'AEXPR_LIKE':
      case 'AEXPR_ILIKE': {
        const left = this.#side(body.lexpr, scope)
        if (!left.near || left.near === 'catalog') return
        const like = body.kind === 'AEXPR_ILIKE' ? 'nocase' : 'case'
        this.#record(this.#side(body.rexpr, scope), { ...left, how: { ...left.how, like } }, false)
      }
    }
  }

  /** data @> '{"city": "…"}' and tags @> '{…}': what the column holds, among the rest it does. */
  #contains(body: Node, scope: Scope | undefined): void {
    const left = this.#side(body.lexpr, scope)
    if (!left.near || left.near === 'catalog') return
    if (left.near.type.kind === 'json') return this.#record(this.#side(body.rexpr, scope), { ...left, how: { json: true } }, false)
    if (left.near.type.kind !== 'array') return
    const array = uncast(body.rexpr)
    if (array?.A_ArrayExpr) for (const item of array.A_ArrayExpr.elements ?? []) this.#record(this.#side(item, scope), { near: itemOf(left.near) }, false)
    else this.#record(this.#side(body.rexpr, scope), left, true)
  }

  /**
   * One side of a comparison: the constant or parameter it is, or what it reads. A column, a path into a json column
   * (data->>'city'), or either in lower() or upper(), is its field; a count is nothing that has a fake.
   */
  #side(node: Node | undefined, scope: Scope | undefined): Side {
    const fold = this.#fold(node)
    const inner = fold ? fold.arg : node
    if (literal(inner)) return { literal: uncast(inner)!, ...(fold && { folded: fold.to }) }
    const reference = column(inner)
    const how = fold && { how: { fold: fold.to } }
    if (reference) {
      // Named through a subquery or a CTE that hands on a count: compared with a number, not with a fake.
      const handed = this.#held(reference, scope)?.target
      if (handed === 'count') return { counts: true }
      if (handed === 'kind' || handed === 'constant') return { near: 'catalog' }
      return { column: true, near: typeof handed === 'object' ? handed : this.#resolve(reference, scope), ...how }
    }
    const path = this.#jsonPath(uncast(inner), scope, (fields) => this.#resolve(fields, scope))
    if (path) return { near: path, ...how }
    const target = this.#target(inner, scope)
    if (target === 'count') return { counts: true }
    return target === 'kind' || target === 'constant' ? { near: 'catalog' } : { ...how }
  }

  /** Postgres's own lower(…) or upper(…), and what it folds. */
  #fold(node: Node | undefined): { to: 'lower' | 'upper'; arg: Node } | undefined {
    const call = uncast(node)?.FuncCall
    const name = this.#builtin(call)
    return (name === 'lower' || name === 'upper') && call!.args?.length === 1 ? { to: name, arg: call!.args[0] } : undefined
  }

  /** The name of a function of Postgres's own that a call names; undefined when the database has one of that name. */
  #builtin(call: Node | undefined): string | undefined {
    const names = call?.funcname?.map((n: Node) => n.String?.sval) as string[] | undefined
    const name = names?.at(-1)
    return name && (names!.length === 1 || names![0] === 'pg_catalog') && !this.catalog.functions.has(name) ? name : undefined
  }

  /** A cast to a type of the database's own. */
  #ownType(cast: Node): boolean {
    return this.catalog.types.has(cast.typeName?.names?.at(-1)?.String?.sval)
  }

  /** What an item of a select list is: see Target. Its subqueries have been read. */
  #target(value: Node | undefined, scope: Scope | undefined): Target {
    if (value?.ColumnRef?.fields?.at(-1)?.A_Star || value?.A_Indirection?.indirection?.at(-1)?.A_Star) return 'star'
    // Only Postgres's own: a function of the same name elsewhere could return anything.
    const call = this.#builtin(value?.FuncCall)
    if (call === 'count') return 'count'
    // array, object, string: the json column's document, whose structure is real, says it too.
    if (call === 'jsonb_typeof' || call === 'json_typeof') return 'kind'
    // A constant the client wrote holds nothing from a row.
    if (uncast(value)?.A_Const) return 'constant'
    if (value?.ColumnRef) return this.#held(value.ColumnRef.fields ?? [], scope)?.target ?? 'other'
    // (SELECT count(*) FROM orders …), as a column.
    if (value?.SubLink?.subLinkType === 'EXPR_SUBLINK') {
      const columns = this.#columns.get(value.SubLink.subselect?.SelectStmt)
      return columns?.length === 1 && columns[0]!.target !== 'star' ? columns[0]!.target : 'other'
    }
    // coalesce(n, 0), of a count a join may leave out.
    if (value?.CoalesceExpr) {
      const args = ((value.CoalesceExpr.args ?? []) as Node[]).map((arg) => this.#target(arg, scope))
      if (args.every((arg) => arg === 'count' || arg === 'constant')) return args.includes('count') ? 'count' : 'constant'
      return 'other'
    }
    if (value?.TypeCast && !this.#ownType(value.TypeCast)) {
      const inner = this.#target(value.TypeCast.arg, scope)
      if (PLAIN.has(inner)) return inner
    }
    // A path into a json column (profile->'address', profile #> '{work,0}', profile->>'nickname'): the column's
    // document from there, faked as the whole is, its word keys kept and its leaves the same fakes.
    const path = this.#jsonPath(value, scope, (fields) => this.#field(fields, scope))
    if (path) return path
    // "public"."users"."role"::text, as Prisma selects enums: Postgres reports a computed column, but its values
    // are the field's. Only a column named in full, of a table named in full with no alias: anything shorter
    // could mean another column (search_path, an alias's column list), and the field's rules would apply to it.
    const names = value?.TypeCast ? column(value)?.map((f: Node) => f.String?.sval as string | undefined) : undefined
    if (names?.length === 3 && names.every(Boolean)) {
      const [schema, table, name] = names as [string, string, string]
      for (let s: Scope | undefined = scope; s; s = s.parent) {
        const relation = s.relations.find((r) => r.schema === schema && r.name === table && !r.alias)
        const field = relation?.fields?.get(name)
        if (field) return field
      }
    }
    return 'other'
  }

  /**
   * The one column a reference can mean, as Postgres reads names: in the nearest query that has it, and there in one
   * relation alone. Undefined when it may be another: a name a join merges, one of several, or a relation whose
   * columns Sosie does not know. What a result shows rests on this, so a doubt is no answer.
   */
  #place(fields: Node[], scope: Scope | undefined): { relation: Relation; name: string } | undefined {
    const names = fields.map((f) => f.String?.sval as string | undefined)
    if (names.length > 2 || names.some((n) => n === undefined)) return undefined
    const name = names.at(-1)!
    /** Whether a relation has a column of this name: undefined when Sosie cannot tell. */
    const has = (r: Relation) => {
      if (r.fields) return r.fields.has(name)
      if (r.columns?.some((c) => c.name === name)) return true
      return r.columns?.every((c) => c.name !== undefined && c.target !== 'star') ? false : undefined
    }
    for (let s = scope; s; s = s.parent) {
      const { relations, merged } = s
      if (names.length === 2) {
        const named = relations.filter((r) => (r.alias ?? r.name) === names[0])
        if (named.length) return named.length === 1 && has(named[0]!) ? { relation: named[0]!, name } : undefined
        if (relations.some((r) => !r.name)) return undefined
        continue
      }
      const holding = relations.filter((r) => has(r))
      const unknown = relations.some((r) => has(r) === undefined)
      // Beside a relation Sosie does not know, the name is still this one's, or Postgres calls it ambiguous: unless a join merges them.
      if (holding.length === 1 && !(merged && unknown)) return { relation: holding[0]!, name }
      if (holding.length || unknown) return undefined
    }
    return undefined
  }

  /** What a subquery or a CTE hands on in the column a reference names; undefined for a table's own column. */
  #held(fields: Node[], scope: Scope | undefined): Column | undefined {
    const place = this.#place(fields, scope)
    const held = place?.relation.columns?.filter((c) => c.name === place.name)
    return held?.length === 1 ? held[0] : undefined
  }

  /** The field a reference names for certain: a table's own column, or one a subquery hands on. */
  #field(fields: Node[], scope: Scope | undefined): Near {
    const place = this.#place(fields, scope)
    const field = place?.relation.fields?.get(place.name)
    return field && this.#certain(place!.relation, field) ? field : undefined
  }

  /** Whether a relation's column is this field: one that passes is only where no other table can be meant. */
  #certain({ known }: Relation, field: Field): boolean {
    return known === 'sure' || (known === 'likely' && !this.limits.passes?.(field))
  }

  /**
   * A json column read along a path of constants: its field, with the path where the value is in the column's
   * document. `->>` and `#>>` give the path's text. Anything else (a parameter, a computed key) is not a path.
   */
  #jsonPath(value: Node | undefined, scope: Scope | undefined, resolve: (fields: Node[]) => Near): Field | undefined {
    const expr = value?.A_Expr
    if (expr?.kind !== 'AEXPR_OP') return undefined
    const op = (expr.name ?? []).map((n: Node) => n.String?.sval).join('')
    if (!['->', '->>', '#>', '#>>'].includes(op)) return undefined
    let base: Field | undefined
    if (expr.lexpr?.ColumnRef) {
      const near = resolve(expr.lexpr.ColumnRef.fields ?? [])
      if (near && near !== 'catalog' && near.type.kind === 'json' && !near.type.at) base = near
    } else {
      const inner = this.#jsonPath(expr.lexpr, scope, resolve)
      if (inner?.type.kind === 'json' && !inner.type.text) base = inner
    }
    if (!base || base.type.kind !== 'json') return undefined
    const step = jsonStep(op, expr.rexpr)
    if (step === undefined) return undefined
    return { ...base, type: { kind: 'json', at: `${base.type.at ?? ''}${step}`, ...(op.endsWith('>>') && { text: true }) } }
  }

  /** Keep a constant or parameter, with what it is compared with. */
  #record(value: Side, other: Side, array: boolean): void {
    if (!value.literal || other.near === 'catalog') return
    const { near } = other
    let how = other.how
    // lower('…') in the query folds the real value itself, which only a side folded the same way is compared with.
    if (value.folded) {
      if (how?.fold !== value.folded) return
      how = { ...how, folded: true }
    }
    // A document compared whole (profile = '{…}', profile->'city' = '"…"'), and a list: each fake in it is looked up.
    if (near?.type.kind === 'json' && !near.type.text && !how) how = { json: true }
    const ref: ParamRef = { near, array: array || near?.type.kind === 'array', ...(how && { how }) }
    const keep = () => {
      const { ParamRef, A_Const } = value.literal!
      if (ParamRef) {
        // One parameter in several places is turned back once: as written, where one of them compares it so.
        const kept = this.#params.get(ParamRef.number)
        if (!ref.how || !kept || kept.how) this.#params.set(ParamRef.number, ref)
      } else if (A_Const && !A_Const.isnull) this.#consts.push({ node: A_Const, ...ref })
    }
    if (other.counts) this.#counted.push(keep)
    else keep()
  }

  /** The field a column reference names, looking out through enclosing queries. */
  #resolve(fields: Node[], scope: Scope | undefined): Near {
    const names = fields.map((f) => f.String?.sval as string | undefined)
    if (names.some((n) => n === undefined)) return undefined
    const columnName = names.at(-1)!
    if (names.length === 1) {
      for (let s = scope; s; s = s.parent) {
        const holding = s.relations.filter((r) => r.fields?.has(columnName))
        if (holding.length === 1) return holding[0]!.fields!.get(columnName)
        if (holding.length > 1) return undefined
        if (s.relations.length && s.relations.every((r) => r.catalog)) return 'catalog'
        if (s.relations.some((r) => !r.fields && !r.catalog)) return undefined
      }
      return undefined
    }
    const relationName = names.at(-2)!
    const schema = names.length > 2 ? names.at(-3) : undefined
    for (let s = scope; s; s = s.parent) {
      const relation = s.relations.find((r) => (r.alias ?? r.name) === relationName && (!schema || r.schema === schema))
      if (relation) return relation.fields?.get(columnName) ?? (relation.catalog ? 'catalog' : undefined)
    }
    return undefined
  }
}

/** Whether an expression may read a row: it has a subquery or a call in it. */
function reads(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(reads)
  if (!node || typeof node !== 'object') return false
  return Object.entries(node).some(([key, value]) => key === 'SubLink' || key === 'FuncCall' || reads(value))
}

/** The field of one item of a list. */
function itemOf(near: Near): Near {
  return near && near !== 'catalog' && near.type.kind === 'array' ? { ...near, type: near.type.of } : near
}

/** The columns of a subquery or a CTE under the names an alias gives them, t(a, b): undefined when a * hides which is which. */
function renamed(columns: Column[] | undefined, names: Node[] | undefined): Column[] | undefined {
  if (!names?.length || !columns) return columns
  if (names.length > columns.length || columns.some((c) => c.target === 'star')) return undefined
  return columns.map((c, i) => (i < names.length ? { ...c, name: names[i]!.String?.sval } : c))
}

/** The name Postgres gives a column the query does not name: a column's or a function's own, through a cast. */
function nameOf(value: Node | undefined): string | undefined {
  const inner = uncast(value)
  return inner?.ColumnRef?.fields?.at(-1)?.String?.sval ?? inner?.FuncCall?.funcname?.at(-1)?.String?.sval
}

/** Every text constant of a statement but those compared with something. */
function ownText(node: unknown, compared: Set<Node>, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const item of node) ownText(item, compared, out)
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'A_Const') ownText(value, compared, out)
      else if (typeof (value as Node).sval?.sval === 'string' && !compared.has(value as Node)) out.add((value as Node).sval.sval)
    }
  }
  return out
}

function uncast(node: Node | undefined): Node | undefined {
  let n = node
  while (n?.TypeCast) n = n.TypeCast.arg
  return n
}

function literal(node: Node | undefined): boolean {
  const n = uncast(node)
  return !!(n?.ParamRef || (n?.A_Const && !n.A_Const.isnull))
}

function column(node: Node | undefined): Node[] | undefined {
  return uncast(node)?.ColumnRef?.fields
}

/** The value of a constant: the text of a string, number or boolean. */
export function constValue(node: Node | undefined): string | number | boolean | undefined {
  if (!node) return undefined
  if (node.sval) return node.sval.sval ?? ''
  if (node.ival) return node.ival.ival ?? 0
  if (node.fval) return node.fval.fval
  if (node.boolval) return node.boolval.boolval ?? false
  return undefined
}

function milliseconds(node: Node | undefined): number | undefined {
  const value = constValue(node)
  if (typeof value === 'number') return value
  if (typeof value !== 'string') return undefined
  const m = /^\s*(\d+(?:\.\d+)?)\s*(us|ms|s|min|h|d)?\s*$/.exec(value)
  if (!m) return undefined
  const unit = { us: 0.001, ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] ?? 'ms']!
  return Number(m[1]) * unit
}

/**
 * One step of a json path as the core writes it: `.key` for an object's key, `[]` for an array's element. `->` takes
 * one key or index; `#>` a text array of them ('{work,0,name}'), each a number as an index.
 */
function jsonStep(op: string, rexpr: Node | undefined): string | undefined {
  const value = rexpr?.A_Const
  if (!value || value.isnull) return undefined
  if (op === '->' || op === '->>') {
    if ('ival' in value) return '[]'
    const key = value.sval?.sval
    return typeof key === 'string' ? `.${key}` : undefined
  }
  const text = value.sval?.sval
  if (typeof text !== 'string' || !/^\{[^"\\]*\}$/.test(text.trim())) return undefined
  const items = text.trim().slice(1, -1).split(',').map((item) => item.trim()).filter(Boolean)
  return items.map((item) => (/^-?\d+$/.test(item) ? '[]' : `.${item}`)).join('')
}
