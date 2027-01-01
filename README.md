<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/sosie-logo-white.svg">
    <img alt="Sosie" src="assets/sosie-logo-black.svg" height="56">
  </picture>
</h1>

[![npm version](https://img.shields.io/npm/v/@sosie/cli)](https://www.npmjs.com/package/@sosie/cli) [![CI](https://github.com/monkilabs/sosie/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/monkilabs/sosie/actions/workflows/ci.yml?query=branch%3Amain) [![Node version](https://img.shields.io/node/v/@sosie/cli)](https://nodejs.org/) [![License](https://img.shields.io/npm/l/@sosie/cli)](https://github.com/monkilabs/sosie/blob/main/LICENSE)

**English** · [Español](i18n/README.es.md) · [Português (Brasil)](i18n/README.pt-BR.md) · [Français](i18n/README.fr.md) · [Deutsch](i18n/README.de.md) · [简体中文](i18n/README.zh-CN.md)

**Your AI agent sees a double of your data. Never the real thing.**

![One query's rows twice: as the database holds them, and as the agent sees them through Sosie. Kim Lindqvist is Isaac Homenick V in both orders.](assets/sosie-double.png)

[Watch it run, in 45 seconds](https://monkilabs.github.io/sosie/#demo).

Sosie is a proxy that runs on your machine. You give your agent Sosie's address instead of your database's or API's, and every value it reads comes back as a realistic fake. In a column and the foreign keys to it, the same real value is always the same fake, so joins still work, and code written against the fakes runs on the real data.

It works with **PostgreSQL, MySQL, MongoDB, SQL Server, REST and GraphQL**. It only reads, and it sends nothing to anyone, us included.

## Try it

You need Node 24 or 26. Run this in your own terminal, not your agent's:

```sh
npx -y @sosie/cli
```

Press Enter at the first prompt, and again when it asks to download a small Postgres (10 MB, once). Sosie starts on a sample shop, writes nothing to your folder, and shows one query twice:

```
  In the database:
    Kim Lindqvist        kim@lindqvist.example          shipped    2247.60
    Giulia Marchetti     giulia@marchetti.example       cancelled  189.00

  What your agent sees:
    Nathan Homenick DVM  alana_russel@example.org       shipped    5835.42
    Edmund Kunde         afton.halvorson90@example.org  cancelled  613.45
```

## Use it on your own data

**1. Start it** with the same command, in your project's folder. Paste your connection string at the hidden prompt. A login that can only read is safest. Sosie never saves the string: it writes a `sosie.yml` with only the name of a variable for it, and you can commit that file. Next time, paste the string again, or set the variable first without leaving it in your shell's history:

```sh
read -rs APP_URL && export APP_URL
```

**2. Use the address it prints** wherever you used the real one: in your agent, your app, its tests or `psql`.

```sh
psql postgres://localhost:7674/app -c 'SELECT email, status FROM orders JOIN users ON users.id = user_id'
```

**3. Connect your assistant.** In Claude Code:

```sh
claude plugin marketplace add monkilabs/sosie
claude plugin install sosie@sosie
```

[Copilot, Cursor, Codex and any MCP client](https://monkilabs.github.io/sosie/docs/mcp-and-scan/) work too.

Would you rather have your agent guide you? Paste this into it. It never asks for a password:

> Set up Sosie with me by following https://monkilabs.github.io/sosie/llms.txt

## Commands

| Command | What it does |
| --- | --- |
| `sosie` | Starts Sosie. The first time, it asks what to read, or shows you the sample |
| `sosie init` | Only writes `sosie.yml` |
| `sosie mcp` | The MCP server that an assistant runs |
| `sosie scan <path>` | Searches transcripts and logs for real values that Sosie has faked |

Put `npx @sosie/cli` in place of `sosie`, or install it once with `npm i -g @sosie/cli`.

## Settings

There is one file, `sosie.yml`. It names what Sosie reads, and the fields that stay real. Your code needs that for any value it compares with, such as `status = 'paid'`:

```yaml
pass:
  - orders.status

sources:
  app:
    upstream: ${APP_URL}
```

A second database or an API goes under `sources` too. A person is the same fake in every source. [All settings](https://monkilabs.github.io/sosie/docs/configuration/).

## What it reads

[PostgreSQL](https://monkilabs.github.io/sosie/docs/postgres/) 15 to 18, [MySQL](https://monkilabs.github.io/sosie/docs/mysql/) 8.4 and 9, [MongoDB](https://monkilabs.github.io/sosie/docs/mongodb/) 6.0 to 8.0, [SQL Server](https://monkilabs.github.io/sosie/docs/sqlserver/) 2019 to 2025, [REST](https://monkilabs.github.io/sosie/docs/rest/) and [GraphQL](https://monkilabs.github.io/sosie/docs/graphql/) APIs. Each page shows how to make a login that can only read.

## Good to know

- **A fake finds its row again.** `WHERE email = 'van29@example.com'` reads the real row behind that fake. In a big table two people can share a fake first name, and then you find one of them.
- **After a migration, start Sosie again.** It reads the tables once, at its start.
- **Order and ranges follow the real values,** so a sorted list of fakes looks unsorted.
- **`LIKE '%van%'` doesn't find fakes,** because it filters the real values.
- **What a query computes is a fake too,** such as `sum(total)`. Only a `count(…)` of your tables' rows is real.
- **JSON that a query builds is faked by itself.** An `id` inside `json_agg(…)` points at somebody else than the column `id`. Select the columns instead.
- **Writes and `EXPLAIN` are refused.** A query plan would show real values.

## What it doesn't protect against

- **An agent that sets out to guess.** Filters run on the real data, so many yes-or-no queries can work out a value.
- **An agent on the same machine that goes looking.** It can read what you can, your credentials included. [Run Sosie on another host](https://monkilabs.github.io/sosie/docs/security/#where-to-run-it) against that.
- **What never went through Sosie,** such as a log file with real names in it.
- **Booleans and enum labels,** such as a role. They are only shuffled among themselves, so some come back as they are.
- **What someone wrote into the structure,** such as a name in a column's comment. Table and column names stay as they are.

[Security](https://monkilabs.github.io/sosie/docs/security/) has more, and says what Sosie keeps on your machine.

## More

- [Getting started](https://monkilabs.github.io/sosie/docs/), [how the fakes are made](https://monkilabs.github.io/sosie/docs/how-it-works/), and [how Sosie compares with other tools](https://monkilabs.github.io/sosie/docs/comparison/)
- [Contributing](CONTRIBUTING.md) and the [design](docs/hld.md)
- [Report a vulnerability](SECURITY.md) in private

*Sosie* is French for a lookalike, after a servant in Molière's *Amphitryon* who meets his own exact double. MIT licence.
