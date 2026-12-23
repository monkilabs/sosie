---
layout: ../../layouts/Docs.astro
title: Getting started
description: Start Sosie in front of your databases and APIs, connect your agent, and check that nothing real reached a transcript.
lead: From nothing installed to your agent's first faked query in under a minute. Sosie writes its sosie.yml as it starts.
---

## Just looking?

Run `npx @sosie/cli` in any folder and press Enter at the first prompt. Sosie starts on a sample shop: customers,
products and orders, every person in it made up. It shows one query twice, as the database answers it and as your agent
would see it:

```
In the database:
  Kim Lindqvist        kim@lindqvist.example          shipped    2247.60
  Kim Lindqvist        kim@lindqvist.example          shipped    85.80
  Giulia Marchetti     giulia@marchetti.example       cancelled  189.00

What your agent sees:
  Nathan Homenick DVM  alana_russel@example.org       shipped    5835.42
  Nathan Homenick DVM  alana_russel@example.org       shipped    22.92
  Edmund Kunde         afton.halvorson90@example.org  cancelled  613.45
```

The address it prints works like that of any source: query it with `psql`, or [point your agent at it](#2-point-your-agent-at-it).
The status is real because the sample's rules let `orders.status` pass; [yours are in `sosie.yml`](#4-let-through-what-must-be-real).

The database is [PGlite](https://pglite.dev), a Postgres that runs inside Node. Sosie asks before it fetches it from
npm: 10 MB, once, kept in `~/.sosie/sample`. The sample runs in memory, writes nothing to the folder you are in, and is
gone when you stop Sosie. Delete `~/.sosie/sample` to remove the rest.

## What you need

- **Node 24 or 26.** `npx` comes with it.
- **An upstream:** a PostgreSQL 15 to 18, MySQL 8.4 or 9, MongoDB 6.0 to 8.0, or SQL Server 2019 to 2025 database, or
  your team's own REST or GraphQL API.
- **A read-only login** for it. Sosie's own session is read-only either way, but a login that cannot write is
  safer. [Postgres](./postgres/#a-read-only-login), [MySQL](./mysql/#a-read-only-login) and
  [SQL Server](./sqlserver/#a-read-only-login) show one.

## 1. Start Sosie, in your own terminal

Run it in your project's folder, in a terminal of yours, not the agent's: the connection string is for Sosie only.

```sh
npx @sosie/cli
```

The first time, there is no `sosie.yml` yet: Sosie asks for your first source at a hidden prompt, and writes one.

```
  No sosie.yml here yet: one, with the first database or API Sosie reads.
  Just looking? Press Enter, and Sosie starts on a sample database instead.

  Its connection string, or the API's URL (hidden):
  ✓ A Postgres database: db.internal:5432/app
  A name for it (app):
  The variable to keep it in (APP_URL):
  ✓ Wrote sosie.yml: app, its upstream read from ${APP_URL}, never written there. Commit it.
    Set APP_URL in your terminal, and Sosie starts without asking for it.

  ✓ app  db.internal:5432/app, read-only: 42 tables, 3 views
  ✓ Every value is faked

  app:                       postgres://localhost:7674/app
  Claude Code:               claude plugin marketplace add monkilabs/sosie
                             claude plugin install sosie@sosie
  Any MCP client:            npx @sosie/cli mcp
```

`sosie.yml` names the variable, never the string:

```yaml
sources:
  app:
    upstream: ${APP_URL}
```

Commit it. Next time, set `APP_URL` in your terminal, or type the string at the prompt again. It is never an argument:
arguments show in shell history and the process list, where an agent can read them.

### Every source of the project

Two databases, a REST API, a GraphQL API: list each under `sources:`, and one Sosie serves them all, each at an address
of its own, from 7674 up. An API's credentials go in `headers`, read from a variable too:

```yaml
sources:
  app:
    upstream: ${APP_URL}
  billing:
    upstream: ${BILLING_API_URL}
    headers:
      Authorization: Bearer ${BILLING_TOKEN}
```

A URL with a `graphql` segment in its path (`/graphql`, `/graphql/v1`) is the [GraphQL source](./graphql/); any other
`http(s)` URL the [REST source](./rest/); `kind: graphql` says a GraphQL API elsewhere is one.
[Configuration](./configuration/) has every key.

## 2. Point your agent at it

Everything that speaks the upstream's protocol uses the address Sosie printed for its source, unchanged: the agent, your app, its
tests, `psql`, `curl`, any Postgres MCP server.

```
$ psql postgres://localhost:7674/app -c 'SELECT u.full_name, o.status, o.total FROM orders o JOIN users u ON u.id = o.user_id'
    full_name     |  status   |  total
------------------+-----------+---------
 Janick Dach      | cancelled |  512.87
 Janick Dach      | paid      |    7.06
 Cristian Kuhlman | shipped   | 3916.25
```

Agents that prefer MCP get Sosie's own server, which talks to the running Sosie and never to your database. In Claude
Code, the [plugin](./mcp-and-scan/#the-plugin) brings it with a skill that tells the agent how to read through Sosie:

```sh
claude plugin marketplace add monkilabs/sosie
claude plugin install sosie@sosie
```

Copilot, Cursor and Codex add the same marketplace. Any other MCP client takes the server in its configuration:

```json
{
  "mcpServers": {
    "sosie": { "command": "npx", "args": ["@sosie/cli", "mcp"] }
  }
}
```

[MCP and scan](./mcp-and-scan/) lists its tools.

## 3. Query by what you saw

Every value is a fake of the real one, of the same type and format. The same real value is always the same fake, so a
value the agent saw finds its row again:

```sql
SELECT * FROM users WHERE email = 'van29@example.com';
```

Sosie turns `van29@example.com` back into the real email before the query runs, and fakes the row that comes back. The
same goes for ids in API paths (`/users/87`) and GraphQL arguments (`user(id: "87")`).

## 4. Let through what must be real

If a fake breaks your app's logic, a status that must be a real one, list that field in `sosie.yml`:

```yaml
pass:
  - orders.status
sources:
  app:
    upstream: ${APP_URL}
```

At the top, a rule holds for every source that has the table; under a source, for that one.
[Configuration](./configuration/) has every rule.

## 5. Check the transcripts

When it matters, check that nothing real reached a transcript or a log:

```sh
npx @sosie/cli scan ~/.claude/projects
```

```
  ✓ No real values found in 412 files.
```

It exits 1 when it finds a real value, so CI can run it.

## Install it once

```sh
npm i -g @sosie/cli
```

Then the command is just `sosie`: `sosie`, `sosie init`, `sosie mcp` and `sosie scan`.

## Good to know

- **Order and ranges follow the real values.** `ORDER BY id` sorts by the real ids, so the fakes come back out of
  order; `WHERE total > 100` compares real totals.
- **Values a query computes are faked by type.** `length(email)` or `max(id)` are not the length or maximum of the
  fakes. `count(…)` passes unchanged.
- **Partial matches do not find fakes.** `LIKE '%van%'` filters the real values, so a piece of a fake finds nothing.
- **Binary results** (asyncpg, pgx, JDBC) are the fakes written as Postgres would send them. A type Sosie cannot write
  that way (`regclass`, `money`, composites, ranges) is refused in binary, with an error that names it.
