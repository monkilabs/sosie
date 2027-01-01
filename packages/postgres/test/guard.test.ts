import { loadModule } from 'pgsql-parser'
import { beforeAll, describe, expect, it } from 'vitest'
import { analyze, parseStatements } from '../src/guard.js'
import { buildCatalog } from '../src/schema.js'
import { catalog } from './catalog.js'

beforeAll(() => loadModule())

const check = (sql: string) => analyze(parseStatements(sql)[0]!.stmt, catalog, { statementTimeout: 30_000 })
const near = (sql: string) =>
  check(sql).consts.map((c) => [c.node.sval?.sval ?? c.node.ival?.ival ?? 0, c.near === 'catalog' ? 'catalog' : c.near?.id])

describe('parsing', () => {
  it('splits statements, keeping each one’s own text', () => {
    expect(parseStatements("SELECT 'é'; SELECT 2").map((s) => s.text.trim())).toEqual(["SELECT 'é'", 'SELECT 2'])
    expect(parseStatements('  ')).toEqual([])
    expect(parseStatements('-- nothing')).toEqual([])
  })
})

describe('the guard', () => {
  it.each([
    'SELECT * FROM users',
    'WITH x AS (SELECT 1) SELECT * FROM x',
    'SHOW search_path',
    "SET search_path = public",
    // set_config with its arguments written in the query is a SET, as asyncpg sends one before it reads the catalog.
    "SELECT current_setting('jit') AS cur, set_config('jit', 'off', false) AS new",
    "SELECT set_config('search_path', 'public', false)",
    "SELECT set_config('statement_timeout', '5s'::text, true)",
    // A parameter is the client's own text: Sosie turns one back only where it is compared with a column.
    "SELECT set_config('jit', $1, false)",
    "SELECT set_config('app.user', 'x', $1)",
    "SET statement_timeout = '10s'",
    'SET statement_timeout = 5000',
    'RESET ALL',
    'BEGIN',
    'BEGIN READ ONLY',
    'COMMIT',
    'DECLARE c CURSOR FOR SELECT * FROM users',
    'FETCH 10 FROM c',
    'CLOSE c',
    'DISCARD ALL',
    'DEALLOCATE ALL',
    "SET client_encoding = 'UTF8'",
    'SET standard_conforming_strings = on',
    'SET client_encoding TO DEFAULT',
    'RESET ALL',
    'RESET statement_timeout',
    // psql's \d, for a table's row-level policies, and \du: each role view by its other columns, named.
    "SELECT pol.polname, pol.polpermissive, CASE WHEN pol.polroles = '{0}' THEN NULL ELSE pg_catalog.array_to_string(array(select rolname from pg_catalog.pg_roles where oid = any (pol.polroles) order by 1),',') END, pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid) FROM pg_catalog.pg_policy pol WHERE pol.polrelid = '16385' ORDER BY 1",
    "SELECT r.rolname, r.rolsuper, r.rolinherit, r.rolcreaterole, r.rolcreatedb, r.rolcanlogin, r.rolconnlimit, r.rolvaliduntil, ARRAY(SELECT b.rolname FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles b ON (m.roleid = b.oid) WHERE m.member = r.oid) as memberof, r.rolreplication, r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname !~ '^pg_' ORDER BY 1",
    'SELECT count(*) FROM pg_roles',
    'SELECT usename, usesuper FROM pg_user',
  ])('allows %s', (sql) => {
    expect(check(sql).refusal).toBeUndefined()
  })

  it.each([
    ['INSERT INTO users DEFAULT VALUES', '25006'],
    ['MERGE INTO users u USING orders o ON o.user_id = u.id WHEN MATCHED THEN DELETE', '25006'],
    ['WITH x AS (UPDATE users SET email = NULL RETURNING id) SELECT * FROM x', '25006'],
    ['CREATE TEMP TABLE t (id int)', '25006'],
    ['VACUUM', '25006'],
    ['CALL do_it()', '25006'],
    ['SET TRANSACTION READ WRITE', '25006'],
    ['SET session_authorization = postgres', '42501'],
    ['SET statement_timeout = 0', '42501'],
    ['SET idle_in_transaction_session_timeout = 0', '42501'],
    ['SELECT * FROM pg_statistic', '42501'],
    ['SELECT * FROM pg_catalog.pg_stats_ext', '42501'],
    ['SELECT pg_read_file(\'/etc/passwd\')', '42501'],
    ['SELECT dblink_exec(\'x\')', '42501'],
    ["SELECT table_to_xml('users', true, false, '')", '42501'],
    ['SELECT set_config(name, setting, false) FROM pg_settings', '42501'],
    ["SELECT * FROM ts_stat('SELECT body FROM posts')", '42501'],
    ["SELECT * FROM pg_logical_slot_peek_changes('s', NULL, NULL)", '42501'],
    ['SELECT * FROM pg_prepared_statement()', '42501'],
    ['SELECT ident FROM pg_backend_memory_contexts', '42501'],
    ['SET standard_conforming_strings = off', '42501'],
    ["SET client_encoding = 'SJIS'", '42501'],
    ["SELECT set_config('client_encoding', 'SJIS', false)", '42501'],
    ["SELECT pg_create_logical_replication_slot('s', 'pgoutput')", '25006'],
    ['SELECT pg_try_advisory_lock(1)', '25006'],
    ["SELECT set_config('app.user', email, false) FROM users", '42501'],
    // A setting named by a parameter, or one Sosie checks set from one, cannot be checked. Nor a value from a row.
    ["SELECT set_config($1, 'x', false)", '42501'],
    ["SELECT set_config('statement_timeout', $1, false)", '42501'],
    ["SELECT set_config('default_transaction_read_only', $1, false)", '42501'],
    ["SELECT set_config('client_encoding', $1, false)", '42501'],
    ["SELECT set_config('app.user', email::text, false) FROM users", '42501'],
    ["SELECT set_config('statement_timeout', '0', false)", '42501'],
    ["SELECT set_config('transaction_read_only', 'off', true)", '42501'],
    ['SHOW port', '42501'],
    ['SHOW ALL', '42501'],
    ["SELECT current_setting('data_directory')", '42501'],
    ['SELECT * FROM pg_toast.pg_toast_16384', '42501'],
    ['SELECT chunk_data FROM pg_toast_16384', '42501'],
    ['SELECT * FROM pg_hba_file_rules', '42501'],
    ['SELECT * FROM pg_settings', '42501'],
    ['SELECT * FROM pg_show_all_settings()', '42501'],
    ['SELECT * FROM pg_sequences', '42501'],
    ["SELECT pg_sequence_last_value('users_id_seq')", '42501'],
    ['SELECT subconninfo FROM pg_subscription', '42501'],
    ['SELECT srvoptions FROM pg_foreign_server', '42501'],
    ['SELECT * FROM information_schema.foreign_server_options', '42501'],
    ['RESET transaction_read_only', '42501'],
    ['RESET default_transaction_read_only', '42501'],
    ['DECLARE c CURSOR WITH HOLD FOR SELECT email FROM users', '0A000'],
    ['SELECT * FROM pg_hba_file_rules()', '42501'],
    ['SELECT * FROM pg_show_all_file_settings()', '42501'],
    ['SELECT setconfig FROM pg_db_role_setting', '42501'],
    ['SELECT rolname, rolconfig FROM pg_roles WHERE rolconfig IS NOT NULL', '42501'],
    ['SELECT u::text FROM pg_catalog.pg_user u', '42501'],
    // Each way a role's settings would show: a *, a whole row, a function called on it, a renaming alias, a named join.
    ['SELECT * FROM pg_roles', '42501'],
    ['TABLE pg_roles', '42501'],
    ['SELECT r.* FROM pg_roles r', '42501'],
    ['SELECT s FROM (SELECT * FROM pg_catalog.pg_roles) s', '42501'],
    ['SELECT row_to_json(r) FROM pg_roles r', '42501'],
    ['SELECT pg_roles FROM pg_roles', '42501'],
    ['SELECT (r).rolconfig FROM pg_roles r', '42501'],
    ['SELECT r.text FROM pg_roles r', '42501'],
    ['SELECT pg_catalog.pg_roles.rolconfig FROM pg_catalog.pg_roles', '42501'],
    ['SELECT x FROM pg_roles AS r(a, b, c, d, e, f, g, h, i, j, k, x)', '42501'],
    ['SELECT j FROM (pg_roles r JOIN pg_auth_members m ON m.member = r.oid) AS j', '42501'],
    ["SELECT (SELECT useconfig) FROM pg_user", '42501'],
    ['SELECT * FROM pg_config', '42501'],
    ['SELECT pg_stat_get_backend_client_addr(1)', '42501'],
    ['SHOW ssl_crl_dir', '42501'],
    ["SELECT current_setting('log_directory')", '42501'],
    ['SELECT * FROM information_schema._pg_user_mappings', '42501'],
    ['SELECT * FROM pg_config()', '42501'],
    ['SHOW archive_command', '42501'],
    ['SELECT inet_client_addr()', '42501'],
    ['WITH gone AS (DELETE FROM users RETURNING id) SELECT 1 UNION SELECT 2', '25006'],
    ['PREPARE TRANSACTION \'x\'', '0A000'],
    ['EXPLAIN ANALYZE SELECT 1', '0A000'],
  ])('refuses %s', (sql, code) => {
    expect(check(sql).refusal?.code).toBe(code)
  })

  it('tells catalog-only reads from reads of data', () => {
    expect(check('SELECT relname FROM pg_class').catalogOnly).toBe(true)
    expect(check('SELECT * FROM information_schema.columns').catalogOnly).toBe(true)
    expect(check('SELECT version(), now()').catalogOnly).toBe(true)
    expect(check('SELECT * FROM users').catalogOnly).toBe(false)
    expect(check('SELECT user_email(1)').catalogOnly).toBe(false)
    expect(check('SELECT (SELECT email FROM users LIMIT 1)').catalogOnly).toBe(false)
    // A CTE named like a table reads the table in its own query, and so does the statement.
    expect(check("WITH users AS (SELECT * FROM users) SELECT email || '' FROM users").catalogOnly).toBe(false)
    expect(check('WITH a AS (SELECT 1 AS x), users AS (SELECT * FROM users) SELECT * FROM a, users').catalogOnly).toBe(false)
    expect(check('WITH x AS (SELECT 1 AS n) SELECT n FROM x').catalogOnly).toBe(true)
    expect(check('FETCH 1 FROM c').catalogOnly).toBe(false)
    // Settings code may have written a row value into are faked; server settings pass.
    expect(check('SHOW app.owner').catalogOnly).toBe(false)
    expect(check("SELECT current_setting('application_name')").catalogOnly).toBe(false)
    expect(check("SELECT current_setting('server_version_num')").catalogOnly).toBe(true)
    expect(check('SHOW search_path').catalogOnly).toBe(true)
    // User-defined operators and types run user code.
    expect(check('SELECT 1 ### 2').catalogOnly).toBe(false)
    expect(check("SELECT 'sad'::mood").catalogOnly).toBe(false)
  })

  it('reads a path into a json column as the column, from where the path leads', () => {
    const at = (sql: string) => check(sql).targets?.map((t) => (typeof t === 'object' && t.type.kind === 'json' ? [t.id, t.type.at, !!t.type.text] : t))
    expect(at("SELECT profile->'address', u.profile->'work'->0->'name', profile #> '{work,0,name}' FROM users u")).toEqual([
      ['users.profile', '.address', false],
      ['users.profile', '.work[].name', false],
      ['users.profile', '.work[].name', false],
    ])
    expect(at("SELECT profile->>'nickname', profile #>> '{address,city}' FROM users")).toEqual([
      ['users.profile', '.nickname', true],
      ['users.profile', '.address.city', true],
    ])
    // A key given by a parameter, or the text of a path read on, is no path Sosie can follow: computed.
    expect(at("SELECT profile->$1, (profile->>'address')::jsonb->'city', email->'x' FROM users")).toEqual(['other', 'other', 'other'])
  })

  it('reads the select list, to tell count(…) from values', () => {
    // A * of tables Sosie knows is their columns, each; of one it does not, it stands for any number.
    expect(check('SELECT count(*), u.*, id + 1 FROM users u').targets).toEqual(['count', ...Array(6).fill('other'), 'other'])
    expect(check('SELECT count(*), u.*, id + 1 FROM unknown u').targets).toEqual(['count', 'star', 'other'])
    // A set operation's columns have no source Postgres reports: each is what every arm has in its place.
    expect(check('SELECT count(*) FROM users UNION SELECT 1').targets).toEqual(['count'])
    expect(check("SELECT 'users', count(*) FROM users UNION ALL SELECT email, id FROM users").targets).toEqual(['other', 'other'])
    expect(check('SELECT count(*) FROM users UNION SELECT * FROM orders').targets).toEqual(undefined)
    expect(check('SELECT email FROM users UNION SELECT id::text FROM users').targets).toEqual(['other'])
    // Only Postgres's own count passes.
    expect(check('SELECT public.count(email) FROM users').targets).toEqual(['other'])
    // A count of rows made from a value is that value.
    expect(check('SELECT count(*) FROM generate_series(1, (SELECT id FROM users LIMIT 1))').targets).toEqual(['other'])
    expect(check('SELECT count(*) FROM users, unnest(tags)').targets).toEqual(['other'])
    expect(
      check('WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 9) SELECT count(*) FROM r').targets,
    ).toEqual(['other'])
    expect(check('SELECT count(*) FROM users u JOIN orders o ON o.user_id = u.id').targets).toEqual(['count'])
    expect(check('SELECT count(*), (u).* FROM users u').targets).toEqual(['count', 'star'])
    // Any set-returning function the catalog knows, not only those Sosie names.
    expect(check("SELECT count(*) FROM (SELECT ts_parse('default', email) FROM users) s").targets).toEqual(['other'])
  })

  it.each<[string, string[]]>([
    ['SELECT count(*)::int, count(*)::text, (count(*))::numeric FROM users', ['count', 'count', 'count']],
    ['SELECT (SELECT count(*) FROM users), (SELECT max(id) FROM users)', ['count', 'other']],
    ['SELECT t.n, t.email FROM (SELECT count(*) AS n, email FROM users GROUP BY email) t', ['count', 'other']],
    ['WITH t AS (SELECT status, count(*) AS n FROM users GROUP BY status) SELECT status, n FROM t', ['other', 'count']],
    ['WITH t(a, n) AS (SELECT status, count(*) FROM users GROUP BY status) SELECT t.*, n::int FROM t', ['other', 'count', 'count']],
    ['SELECT b FROM (SELECT count(*), id FROM users GROUP BY id) AS t(b, a)', ['count']],
    ['SELECT u.id, coalesce(o.n, 0) FROM users u LEFT JOIN (SELECT user_id, count(*) AS n FROM orders GROUP BY user_id) o ON o.user_id = u.id', ['other', 'count']],
    ['SELECT n FROM users u, LATERAL (SELECT count(*) AS n FROM orders o WHERE o.user_id = u.id) c', ['count']],
    ["SELECT 'users' AS t, count(*) AS n FROM users UNION ALL SELECT 'orders', count(*) FROM orders", ['constant', 'count']],
    ["SELECT jsonb_typeof(profile), jsonb_typeof(profile->'work') FROM users", ['kind', 'kind']],
    // Not the count: a value beside it, or made of it.
    ['SELECT coalesce(n, id) FROM users, (SELECT count(*) AS n FROM orders) o', ['other']],
    ['SELECT n + id FROM users, (SELECT count(*) AS n FROM orders) o', ['other']],
    ['SELECT count(*)::mood FROM users', ['other']],
  ])('follows a count through what only hands it on: %s', (sql, targets) => {
    expect(check(sql).targets).toEqual(targets)
  })

  it.each<[string, string]>([
    ['a name two sides have', 'SELECT id FROM (SELECT count(*) AS id FROM orders) o JOIN users u ON true'],
    ['a name a join merges', 'SELECT id FROM (SELECT count(*) AS id FROM orders) o RIGHT JOIN users u USING (id)'],
    ['a name a natural join may merge', 'SELECT n FROM (SELECT count(*) AS n FROM orders) o NATURAL RIGHT JOIN unknown'],
    ['a name inside a join that has an alias', 'SELECT n FROM (users u CROSS JOIN (SELECT count(*) AS n FROM orders) o) AS j(a, b, c, d, e, n)'],
    ['a name a subquery beside it has', 'SELECT (SELECT n FROM unknown LIMIT 1) FROM (SELECT count(*) AS n FROM orders) o'],
    ['a * of columns Sosie does not know', 'SELECT n FROM (SELECT * FROM unknown) t'],
    ['rows made by a value', 'SELECT n FROM (SELECT count(*) AS n FROM users, unnest(tags)) t'],
    ['as many rows as a value says', 'SELECT count(*) FROM (SELECT 1 FROM orders LIMIT (SELECT id FROM users LIMIT 1)) t'],
    ['a window as wide as a value says', 'SELECT count(*) OVER (ROWS BETWEEN (SELECT id FROM users LIMIT 1) PRECEDING AND CURRENT ROW) FROM orders'],
    ['a named window as wide as a value says', 'SELECT count(*) OVER w FROM orders WINDOW w AS (ROWS (SELECT id FROM users LIMIT 1) PRECEDING)'],
    ['a sample as large as a value says', 'SELECT count(*) FROM orders TABLESAMPLE system ((SELECT id FROM users LIMIT 1))'],
  ])('takes no count from %s', (_, sql) => {
    expect(check(sql).targets).toEqual(['other'])
  })

  it('takes a path into a json column for that column’s only where the name can mean no other', () => {
    const path = (sql: string, limits = {}) => {
      const [target] = analyze(parseStatements(sql)[0]!.stmt, catalog, { statementTimeout: 30_000, ...limits }).targets!
      return typeof target === 'object' ? target.id : target
    }
    expect(path("SELECT v FROM (SELECT profile->'city' AS v FROM users) t")).toBe('users.profile')
    expect(path("SELECT profile->'city' FROM users u JOIN orders o USING (id)")).toBe('users.profile')
    expect(path("SELECT profile->'city' FROM (users u CROSS JOIN orders o) AS j")).toBe('other')
    expect(path("SELECT profile->'city' FROM (users u CROSS JOIN orders o) AS j(a, b, c, d, e, f, profile)")).toBe('other')
    expect(path("SELECT profile->'city' FROM users u NATURAL RIGHT JOIN unknown")).toBe('other')
    expect(path("SELECT profile->'city' FROM users u, (SELECT id::text AS profile FROM orders) o")).toBe('other')
  })

  it('reads a table’s name alone by search_path, and no longer once the client may have changed it', () => {
    const twice = buildCatalog({
      relations: [
        { oid: 1, nspname: 'public', relname: 'users', relkind: 'r', parent: null },
        { oid: 2, nspname: 'crm', relname: 'users', relkind: 'r', parent: null },
      ],
      columns: [1, 2].map((attrelid) => ({
        attrelid, attnum: 1, attname: 'data', atttypmod: -1, typname: 'jsonb', typtype: 'b', typcategory: 'U', element: null, element_type: null, basetype: null, enumtypid: null,
      })),
      constraints: [], enums: new Map(), views: [], functions: [], operators: [], types: [], setReturning: [], system: [], writable: 0, admin: false,
    })
    const read = (sql: string, path?: string[], at = twice) => {
      const a = analyze(parseStatements(sql)[0]!.stmt, at, { statementTimeout: 30_000, passes: (f) => f.id === 'users.profile', ...(path && { path }) })
      return { target: a.targets?.map((t) => (typeof t === 'object' ? t.id : t))[0], moves: a.movesPath }
    }
    expect(read("SELECT data->'a' FROM users", ['public']).target).toBe('users.data')
    expect(read("SELECT data->'a' FROM users", ['crm', 'public']).target).toBe('crm.users.data')
    expect(read("SELECT data->'a' FROM users").target).toBe('other')
    expect(read("SELECT data->'a' FROM crm.users").target).toBe('crm.users.data')
    // The one table of its name when Sosie started may have another beside it since: enough for a fake, not to pass.
    expect(read("SELECT profile->'a' FROM users", ['public'], catalog).target).toBe('users.profile')
    expect(read("SELECT profile->'a' FROM users", undefined, catalog).target).toBe('other')
    expect(read("SELECT profile->'a' FROM public.users", undefined, catalog).target).toBe('users.profile')
    for (const sql of ['SET search_path = crm', 'SET LOCAL search_path TO DEFAULT', 'RESET search_path', "SELECT set_config('search_path', $1, false)", "SELECT set_config('search_path', 'crm', false)"]) {
      expect(read(sql, ['public']).moves, sql).toBe(true)
    }
    // The database's own code may set it, as a function that picks a tenant does.
    expect(read('SELECT user_email(1)', ['public'], catalog).moves).toBe(true)
    expect(read('SET jit = off', ['public']).moves).toBeUndefined()
  })

  it('names the field of a column that is only cast, when it is named in full, as ORMs do with enums', () => {
    const status = catalog.columns.get('100:3')
    expect(check('SELECT "public"."users"."status"::text, id::text AS i, upper(email), 1, \'x\'::text FROM public.users').targets).toEqual([
      status,
      'other',
      'other',
      'constant',
      'constant',
    ])
    // A table with an alias, or one search_path finds, may not be the one Sosie would place.
    expect(check('SELECT "public"."users"."status"::text FROM public.users u').targets).toEqual(['other'])
    expect(check('SELECT status::text FROM users AS u(a, b, status)').targets).toEqual(['other'])
  })

  it('reads an alias that renames columns as unknown, and a pg_ name as a catalog only if it is one', () => {
    expect(near("SELECT * FROM users AS u(a, email) WHERE email = 'x@example.com'")).toEqual([['x@example.com', undefined]])
    expect(check('SELECT upper(secret) FROM pg_people').catalogOnly).toBe(false)
    expect(check('SELECT relname FROM pg_class').catalogOnly).toBe(true)
  })
})

describe('what is compared with what', () => {
  it('names the field a constant is compared with, through aliases and schemas', () => {
    expect(near("SELECT * FROM users u WHERE u.email = 'a@example.com' AND 7 = id")).toEqual([
      ['a@example.com', 'users.email'],
      [7, 'users.id'],
    ])
    expect(near('SELECT * FROM billing.invoices i JOIN orders o ON o.id = i.order_id WHERE i.order_id = 3 AND o.user_id IN (1, 2)')).toEqual([
      [3, 'billing.invoices.order_id'],
      [1, 'orders.user_id'],
      [2, 'orders.user_id'],
    ])
    expect(near('SELECT * FROM public.users WHERE public.users.id = 9')).toEqual([[9, 'users.id']])
  })

  it('looks out through enclosing queries, and not into the catalogs', () => {
    expect(near('SELECT * FROM orders WHERE user_id IN (SELECT id FROM users WHERE email = \'x@example.com\')')).toEqual([
      ['x@example.com', 'users.email'],
    ])
    expect(near("SELECT * FROM pg_class WHERE relname = 'users'")).toEqual([])
    expect(near("SELECT * FROM users WHERE trim(email) = 'x@example.com'")).toEqual([['x@example.com', undefined]])
    expect(near('SELECT * FROM users LIMIT 10 OFFSET 5')).toEqual([])
    expect(near("SELECT * FROM users, orders WHERE id = 1")).toEqual([[1, undefined]])
  })

  it('names the field of each parameter, and arrays compared with ANY', () => {
    const a = check('SELECT * FROM users WHERE id = $1 AND email = ANY($2) AND status = ANY(ARRAY[$3, \'ok\']) LIMIT $4')
    expect([...a.params].map(([n, p]) => [n, p.near === 'catalog' ? 'catalog' : p.near?.id, p.array])).toEqual([
      [1, 'users.id', false],
      [2, 'users.email', true],
      [3, 'users.status', false],
    ])
    expect(near("SELECT * FROM users WHERE tags = ANY('{a,b}')")).toEqual([['{a,b}', 'users.tags']])
  })

  it('says how: in one case, by a pattern, as a document, or as an item of a list', () => {
    const how = (sql: string) => check(sql).consts.map((c) => [c.near === 'catalog' ? 'catalog' : c.near?.id, c.how, c.array])
    expect(how("SELECT 1 FROM users WHERE lower(email) = 'x'")).toEqual([['users.email', { fold: 'lower' }, false]])
    expect(how("SELECT 1 FROM users WHERE upper('x') = upper(email)")).toEqual([['users.email', { fold: 'upper', folded: true }, false]])
    expect(how("SELECT 1 FROM users WHERE email ILIKE 'x' OR lower(email) LIKE '%x%'")).toEqual([
      ['users.email', { like: 'nocase' }, false],
      ['users.email', { fold: 'lower', like: 'case' }, false],
    ])
    expect(how(`SELECT 1 FROM users WHERE profile @> '{"a": 1}' OR profile->'a' = '"x"'`)).toEqual([
      ['users.profile', { json: true }, false],
      ['users.profile', { json: true }, false],
    ])
    expect(how("SELECT 1 FROM users WHERE 'x' = ANY(tags) OR tags @> ARRAY['y'] OR tags @> '{z}'")).toEqual([
      ['users.tags', undefined, false],
      ['users.tags', undefined, false],
      ['users.tags', undefined, true],
    ])
    // Folded on one side only, it is compared with no column as it is; a pattern of no column is none of a fake.
    expect(how("SELECT 1 FROM users WHERE email = lower('x') OR trim(email) LIKE 'x'")).toEqual([])
  })

  it('takes a number compared with a count for a number, unless that count is faked', () => {
    expect(near('SELECT email FROM users GROUP BY email HAVING count(*) = 2')).toEqual([])
    expect(near('SELECT * FROM (SELECT count(*) AS n FROM users) t WHERE t.n IN (1, 2)')).toEqual([])
    expect(near('SELECT * FROM users u WHERE (SELECT count(*) FROM orders o WHERE o.user_id = u.id) = 3')).toEqual([])
    expect(near('SELECT count(*) FROM users, unnest(tags) HAVING count(*) = 2')).toEqual([[2, undefined]])
  })

  it('looks one parameter up as it is written, where a pattern has it too', () => {
    const of = (sql: string) => check(sql).params.get(1)
    expect(of('SELECT 1 FROM users WHERE email = $1 OR email ILIKE $1')?.how).toBeUndefined()
    expect(of('SELECT 1 FROM users WHERE email ILIKE $1 OR email = $1')?.how).toBeUndefined()
    expect(of('SELECT 1 FROM users WHERE email ILIKE $1')?.how).toEqual({ like: 'nocase' })
  })

  it('keeps the client’s own text apart from what it compares', () => {
    const own = (sql: string) => [...(check(sql).own ?? [])]
    expect(own("SELECT CASE WHEN id > 3 THEN 'late' ELSE 'early' END FROM users WHERE email = 'kim@example.net'")).toEqual(['late', 'early'])
    expect(own('SELECT relname FROM pg_class')).toEqual([])
  })
})
