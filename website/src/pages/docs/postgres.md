---
layout: ../../layouts/Docs.astro
title: Postgres
description: Sosie in front of PostgreSQL 15 to 18 - the wire protocol, which clients work, what the guard allows, and the limits.
lead: A local endpoint that speaks the Postgres protocol. psql, your ORM and any Postgres MCP server connect to it unchanged.
---

## Start it

A source in `sosie.yml`, its connection string in a variable of yours. `npx @sosie/cli` writes this for you the first
time.

```yaml
sources:
  app:
    upstream: ${APP_URL}
```

Then start Sosie, and paste `postgres://readonly:…@db.internal:5432/app` when it asks. Or set the variable first:

```sh
# Paste it and press Enter. It isn't shown, and doesn't go into your shell history
read -rs APP_URL && export APP_URL
npx @sosie/cli
```

```
  ✓ app  db.internal:5432/app, read-only: 42 tables, 3 views
  ✓ Every value is faked. Booleans and enum labels are only shuffled, so one may come back as it is

  app:                       postgres://localhost:7674/app
```

The address takes any user and database name and no password. It listens on `127.0.0.1` and `::1` only, unless
`sosie.yml` gives another `host`.

## A read-only login

Sosie's session is read-only from its start-up options, and its guard refuses writes, but a login that cannot write is
safer. Sosie warns when its login can write, or is a superuser.

```sql
CREATE ROLE sosie_reader LOGIN PASSWORD '…';
GRANT CONNECT ON DATABASE app TO sosie_reader;
GRANT USAGE ON SCHEMA public TO sosie_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO sosie_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO sosie_reader;
```

> **Row-level security.** A table with row-level security on shows a login only the rows its policies allow. With no
> policy for this login, as on a Supabase project with RLS on and no policies, it sees no rows: give it a policy, or
> `BYPASSRLS`. Sosie says at start which tables hide rows from its login, so an empty answer is not taken for an empty
> table:
>
> ```
>   ! app: Row security hides every row of 2 tables (documents, events) from the login: no policy lets it read them.
>     Give the login BYPASSRLS, or a policy that lets it read.
> ```
>
> Whoever asks is told as well: the first answer that reads such a table comes with a notice, and `describe` has a note
> on it. It also notes each table that the login may not read at all.

## Encryption

Sosie encrypts its connection to a database on another machine, whether the connection string asks for it or not. Where
the server has no TLS, it connects without, and warns at start:

```
  ! app: The connection to db.internal is not encrypted: whoever is on the network between can read the real values
    Sosie reads. The database has no TLS: turn it on there, or connect through a tunnel.
```

What the connection string says about it wins, and so does `PGSSLMODE`:

| In the connection string | The connection |
| --- | --- |
| Nothing | Encrypted if the server can, without checking who answers |
| `sslmode=verify-full` | Encrypted, and the server's certificate checked. Use it across a network you don't trust |
| `sslmode=no-verify` | Encrypted, without checking who answers |
| `sslmode=disable` | Not encrypted, with the warning |

`require`, `prefer` and `verify-ca` do the same as `verify-full`, as node-postgres reads them. If your provider signs
its own certificates, download its CA certificate and add `&sslrootcert=/path/to/ca.pem`.

A database on your own machine, or behind a tunnel that ends there, is connected to as the string says, without a word.
Sosie's own address has no TLS: it is on your machine.

## Clients

Tested with `psql` (including `\d`), `node-postgres`, `postgres.js`, Drizzle over both, and Prisma 7 through its
node-postgres adapter; in binary, checked by hand with asyncpg 0.32 and pgJDBC 42.7. The simple and extended query protocols work, as do
cursors, prepared statements and cancel requests.

**Binary results and parameters**, which asyncpg and pgx always use and JDBC once it prepares a statement, work: Sosie
writes each fake as Postgres would send it, and reads a fake sent in binary back like one sent as text. A column of a
type it cannot write from text, such as `regclass`, `money`, a composite value or a range, is refused in binary with an error
that names the column; ask for it in text, or cast it. `COPY` and function calls are refused.

## What the guard allows

Each statement is parsed before it goes anywhere.

- **Allowed:** `SELECT` and `WITH` without `INTO`, data-changing CTEs or row locks; `SHOW`; `SET` and `RESET`;
  transactions and savepoints; cursors; `PREPARE`, `EXECUTE`, `DEALLOCATE`, `DISCARD`.
- **Refused:** everything else, including `EXPLAIN`, whose plan would print the real values Sosie substituted. A
  statement that changes data gets `This statement changes data. Sosie is read-only.`
- **Refused catalogs:** the ones that hold real values, queries with their values, credentials or where the database
  is: `pg_stats`, `pg_statistic`, `pg_stat_activity`, `pg_stat_statements`, `pg_settings`, `pg_authid`,
  `pg_db_role_setting` and the like. `pg_roles` and `pg_user` are read only by their columns other than the role
  settings, which may hold secrets (`rolconfig`, `useconfig`), each named: psql's `\d` and `\du` work, and
  `SELECT *` from them is refused.
- **Refused settings and functions:** those that say where the database is (`inet_server_addr`, `SHOW port`), read
  files, run SQL given as text, or copy a value from your rows into a setting (`set_config` with anything but a value
  written in the query or a parameter).
- **Settings that keep the session safe** cannot be changed: read-only, the role, and a statement timeout above the one
  Sosie started with.

Catalog reads that touch no user table, such as `\d` in psql or an ORM reading the schema, pass unchanged.

A setting Postgres reports to the client when it changes (`application_name`, `search_path`) is shown as it is when
you wrote that value, and faked otherwise: a function of yours may have set it from a row. Encodings, date styles,
the time zone and the server's version pass.

## The session upstream

One connection upstream per client, read-only from its start, with:

| Setting | Value |
| --- | --- |
| `default_transaction_read_only` | `on` |
| `statement_timeout` | 30 s, or the source's `timeout`; a client may lower it, never lift it |
| `idle_in_transaction_session_timeout` | 5 min, so a transaction an agent leaves open does not hold locks |
| Rows per query | `max-rows`, 1,000 by default; a result cut at the cap ends with a notice |

**Behind a connection pooler.** A pooler may drop the settings a client asks for when it connects, as Supabase's does.
Sosie checks, and then sets them at the start of every transaction instead. They end with it, so a connection that the
pooler gives to another program next is as it was.

## Query by what you saw

A fake in a query is turned back into its real value before the query runs, as a constant or a parameter. A statement
with nothing to turn back goes upstream exactly as the client wrote it.

```sql
SELECT o.id, o.total FROM orders o JOIN users u ON u.id = o.user_id WHERE u.email = 'van29@example.com';
```

| Compared by | Example |
| --- | --- |
| Equality | `email = '…'`, `<>`, `IN (…)`, `= ANY(…)`, `IS DISTINCT FROM` |
| Equality in another case | `lower(email) = '…'`, `upper(email) = '…'`, `lower(email) = lower('…')` |
| `LIKE` and `ILIKE` with a whole fake | `email ILIKE '…'`, `full_name ILIKE '%…%'` |
| A path into a JSON column | `profile->>'email' = '…'`, `lower(profile->>'email') = '…'` |
| What a JSON column or a list holds | `profile @> '{"email": "…"}'`, `tags @> '{…}'`, `'…' = ANY(tags)` |

## What each result column becomes

| The result column | Becomes |
| --- | --- |
| A table's column, through `SELECT *`, aliases, joins, subqueries, CTEs and views | A fake by its field |
| A view's column that selects a table's column unchanged | A fake in that column's domain |
| `count(…)` over rows from tables | Unchanged: it holds no value from a row. Also from a subquery, a CTE or every arm of a `UNION`, in a cast to a number or text, and in `coalesce(n, 0)` |
| A constant the client wrote | Unchanged |
| A column of a `UNION`, `INTERSECT` or `EXCEPT` | Unchanged where every arm names a field that passes, or a constant; a fake by its field where every arm has the same field; otherwise a fake by its type |
| `jsonb_typeof(…)` and `json_typeof(…)` | Unchanged: `object`, `array`, `string` and the like |
| A system catalog's column | Unchanged |
| A path into a json column (`profile->'address'`, `profile #> '{work,0}'`, `profile->>'city'`) | The column's JSON from there: its word keys kept, its leaves the fakes they are in the whole column |
| Anything else a query computes (`length(email)`, `max(id)`, `profile->$1`) | A fake by its type |

**Counts that are fakes.** A count of rows that a value made tells that value, so it is faked: rows from
`jsonb_array_elements`, `unnest`, `generate_series` or any other function that makes rows, from a recursive CTE, or kept
by a `LIMIT` read from a row. So is every count in a statement that calls a function or an operator of your own, and
what a query computes from a count (`count(*) * 2`, `round(count(*) / 7.0)`, `sum(n)`). Count first, and do the sum
yourself.

## Errors

What an upstream error says depends on when Postgres raised it, because no pattern finds every value a message may
quote.

- **Before any row is read**, while Postgres parses and plans, a message holds only what the client wrote and the
  schema. It comes back with every value Sosie substituted turned back into its fake.
- **While rows are read**, only the error's code comes back, with what it means:
  `invalid text representation (22P02): Sosie hides the rest of this message, which may quote a value from your rows.`
- **From a function in the database**, the text is always hidden: `RAISE EXCEPTION` can say anything.

Detail and context are always dropped.

## Limits

- Order and ranges follow the real values: `ORDER BY` sorts by them, and `>` or `BETWEEN` compare them.
- `LIKE` and other partial matches filter the real values, so a piece of a fake finds nothing; a whole one does.
- A fake in a document that the query builds (`profile @> jsonb_build_object('email', '…')`) is used as written. Write
  the document itself: `profile @> '{"email": "…"}'`.
- After `SET search_path`, or a call of a function of your own, a path into a JSON column that passes is faked unless
  the query names the table's schema (`public.users`): the same name may then mean another table.
- A bare boolean condition (`WHERE active`) filters the real values, while the fakes may show flipped ones;
  `active = true` is turned back.
- A value Sosie never showed is used as written, so it filters on the real value it happens to be.
- Values passed to a prepared statement in SQL (`EXECUTE p('…')`) are used as written; fakes in Bind parameters are
  turned back.
- Composite values (`SELECT u FROM users u`) and types Sosie does not know come back as `NULL`.
- Rows fetched from a cursor are faked by type, not by field: consistent, but not in the field's format.
- A json column keyed by lowercase words that are data (usernames) keeps those keys, since they look like structure.
