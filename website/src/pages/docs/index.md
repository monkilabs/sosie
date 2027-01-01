---
layout: ../../layouts/Docs.astro
title: Getting started
description: Start Sosie in front of your databases and APIs, connect your agent, and check that nothing real reached a transcript.
lead: From nothing installed to your agent's first faked query in under a minute. Sosie writes its sosie.yml as it starts.
---

## Just looking?

Run `npx -y @sosie/cli` in any folder and press Enter at the first prompt. Sosie starts on a sample shop: customers,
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
npx -y @sosie/cli
```

`-y` lets npm download Sosie without asking, so the first thing you are asked for is Sosie's own hidden prompt.

The first time, there is no `sosie.yml` yet: Sosie asks for your first source at a hidden prompt, and writes one.

```
  No sosie.yml here yet. Let's write one: which database or API should Sosie read?
  Just looking? Press Enter, and Sosie starts on a sample database instead.

  Its connection string, or the API's URL (hidden):
  That is a Postgres database: db.internal:5432/app
  A name for it (app):
  The variable to keep it in (APP_URL):
  ✓ Wrote sosie.yml. It names APP_URL, never the string itself, so commit it.
    Next time, paste it again, or set it first:  read -rs APP_URL && export APP_URL

  ✓ app  db.internal:5432/app, read-only: 42 tables, 3 views
  ✓ Every value is faked. Booleans and enum labels are only shuffled, so one may come back as it is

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

Commit it. Next time, paste the string at the prompt again, or set `APP_URL` first, in a way that keeps it out of your
shell history:

```sh
# Paste it and press Enter. It isn't shown, and doesn't go into your shell history
read -rs APP_URL && export APP_URL
npx @sosie/cli
```

It is never an argument: arguments show in shell history and the process list, where an agent can read them. Is it in a
`.env` file already? Sosie does not read those: [load it into your terminal](./configuration/#credentials).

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

Every value is a fake of the real one, of the same type and format. In a field, the same real value is always the same
fake, so a value the agent saw finds its row again:

```sql
SELECT * FROM users WHERE email = 'van29@example.com';
```

Sosie turns `van29@example.com` back into the real email before the query runs, and fakes the row that comes back. The
same goes for ids in API paths (`/users/87`) and GraphQL arguments (`user(id: "87")`).

A foreign key shows the same fakes as the key it points to. A column that holds another table's id with no foreign key
declared shows other fakes: a `JOIN` on it still finds the right rows, as the database compares the real ids, but an id
copied from it finds nothing in the other table, or somebody else's row.

Where a field has more values than there are fakes, such as the first names of a large table, two people share a fake. A
search by it finds one of them: search by the id or the email instead.

Sosie reads the tables once, when it starts. After a migration, start it again: until then it doesn't know a new table or
column, and a value copied from there can find a wrong row.

## 4. Let through what must be real

Code that compares a value with a fixed one, such as `status = 'paid'`, needs the real one: a status kept as text comes
back as any other word. List such a field in `sosie.yml`:

```yaml
pass:
  - orders.status
sources:
  app:
    upstream: ${APP_URL}
```

At the top, a rule holds for every source that has the table; under a source, for that one.
Then stop Sosie with Ctrl+C and start it again: it reads the file when it starts. [Configuration](./configuration/) has
every rule.

## 5. Check the transcripts

When it matters, check that nothing real reached a transcript or a log:

```sh
npx @sosie/cli scan ~/.claude/projects
```

```
  ✓ No real values found in 412 files.
```

It exits 1 when it finds a real value. Run it on the machine Sosie ran on: it compares with the values Sosie faked there.
[What it can't find](./mcp-and-scan/#what-it-cannot-find) is worth knowing.

## For the whole team

Each developer can run a Sosie of their own. `sosie.yml` is in the repository, so everybody has the same sources and rules.
The fakes differ from machine to machine, though: each Sosie makes its own key, so Kim is one person on your screen and
another on your colleague's.

To give everybody the same fakes, and to keep the credentials off their machines, run one Sosie on a host that your team
can reach. [Where to run it](./security/#where-to-run-it) shows how, and what to be careful about: its address has no
password. `sosie mcp` and the plugin find only a Sosie on their own machine, so agents use the address itself there.

## Install it once

```sh
npm i -g @sosie/cli
```

Then the command is just `sosie`: `sosie`, `sosie init`, `sosie mcp` and `sosie scan`.

## Good to know

- **Order and ranges follow the real values.** `ORDER BY id` sorts by the real ids, so the fakes come back out of
  order; `WHERE total > 100` compares real totals.
- **Values a query computes are fakes too.** `sum(total)`, `avg(total)` and `max(id)` come back as fakes, which add up to
  nothing. A `count(…)` of your tables' rows is real.
- **JSON that a query builds is faked by itself.** The `id` inside `json_agg(…)` or `json_build_object(…)` is another fake
  than the column `id`, so it points at somebody else, and `pass` has no effect there. Select the columns themselves.
- **Booleans and enum labels are only shuffled** among themselves, so some come back as they are.
- **A fake phone number can belong to somebody.** Don't call one, or send it a message. Fake emails are safe: they end in
  `example.com`, `.net` or `.org`.
- **`EXPLAIN` is refused,** because a plan shows the real values. Read your query plans without Sosie.
- **Partial matches do not find fakes.** `LIKE '%van%'` filters the real values, so a piece of a fake finds nothing.
- **Binary results** (asyncpg, pgx, JDBC) are the fakes written as Postgres would send them. A type Sosie cannot write
  that way (`regclass`, `money`, composites, ranges) is refused in binary, with an error that names it.
