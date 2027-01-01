# Contributing to Sosie

A bug report, a question or a corrected sentence helps as much as code. By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Report a problem

[Open an issue](https://github.com/monkilabs/sosie/issues/new/choose). The most useful ones are a query that should work and doesn't, a type that is faked badly, and a driver or client that gets confused.

**Never paste a real value, a connection string or a real row.** Make up a table that shows the same problem, or use the sample shop: run `npx @sosie/cli` in an empty folder and press Enter.

Did a real value reach the client? That is a security problem. Report it [in private](SECURITY.md).

## Run it from source

You need Node 24 or 26.

```sh
git clone https://github.com/monkilabs/sosie
cd sosie
npm ci
npm run build
node packages/cli/dist/bin.js     # the Sosie you just built
```

`npm run check` runs the type check and every test. It starts Postgres, MySQL and MongoDB by itself, from their own binaries, which it downloads the first time. The `psql` tests run when `psql` is on the PATH, or at `PSQL`.

To use servers of your own, set a variable to a superuser's connection string. The tests create a database and a login there, and drop both when they end:

| Variable | Without it |
| --- | --- |
| `SOSIE_TEST_DATABASE_URL` | An embedded PostgreSQL 18 |
| `SOSIE_TEST_MYSQL_URL` | MySQL 8.4 |
| `SOSIE_TEST_MONGODB_URL` | MongoDB 8 |
| `SOSIE_TEST_SQLSERVER_URL`, as `sa` | SQL Server's tests don't run, because it needs a container |

## Where things are

| Folder | What it holds |
| --- | --- |
| `packages/core` | How a fake is chosen and turned back, `sosie.yml`, the MCP server, the scan |
| `packages/postgres`, `mysql`, `mongodb`, `sqlserver`, `rest`, `graphql` | One source each |
| `packages/cli` | The `sosie` command |
| `plugins/sosie` | The plugin for Claude Code, Copilot, Codex and Cursor |
| `website` | The docs site |
| `docs` | The design: [why](docs/hld.md) and [how](docs/lld.md) |

## Send a change

1. For anything bigger than a fix, open an issue first, so nobody works for nothing.
2. Add a test that fails without your change.
3. Run `npm run check`.
4. Start the pull request's title and each commit with a type: `fix:`, `feat:`, `docs:`, `test:` or `chore:`.

A new source is a package behind the same interface as the others: read [how Sosie grows](docs/hld.md#how-sosie-grows) before you start one.
