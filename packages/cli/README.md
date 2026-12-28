<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/monkilabs/sosie/main/assets/sosie-logo-white.svg">
  <img alt="Sosie" src="https://raw.githubusercontent.com/monkilabs/sosie/main/assets/sosie-logo-black.svg" height="48">
</picture>

# @sosie/cli

**Your AI agent sees a double of your data. Never the real thing.**

Sosie is a proxy that runs on your machine. You give your agent Sosie's address instead of your database's or API's, and
every value it reads comes back as a realistic fake. In a column and the foreign keys to it, the same real value is
always the same fake, so joins still work,
and code written against the fakes runs unchanged on the real data. It works with PostgreSQL, MySQL, MongoDB, SQL
Server, REST and GraphQL, and only reads.

Run it in your own terminal, not the agent's:

```sh
npx -y @sosie/cli
```

**Just looking?** Press Enter at the first prompt, and Sosie starts on a sample shop. It asks before it downloads a small
Postgres (10 MB, once), and writes nothing to your folder.

**Your own data?** Run it in your project's folder, and paste your connection string at the hidden prompt. Sosie prints an
address to use in its place, and writes `sosie.yml`, its one settings file. That names the variable that holds the
string, never the string itself:

```yaml
sources:
  app:
    upstream: ${APP_URL}
  billing:
    upstream: ${BILLING_API_URL}
    headers:
      Authorization: Bearer ${BILLING_TOKEN}
```

One Sosie serves them all, each at an address of its own.

| Command | What it does |
| --- | --- |
| `sosie` | Starts Sosie. The first time, it asks what to read, or shows you the sample |
| `sosie init` | Only writes `sosie.yml` |
| `sosie mcp` | The MCP server that an assistant runs |
| `sosie scan <path>` | Searches transcripts and logs for real values that Sosie has faked |

PostgreSQL 15 to 18, MySQL 8.4 and 9, MongoDB 6.0 to 8.0, SQL Server 2019 to 2025, REST and GraphQL APIs; Node 24 or 26.

**It is no wall against an agent that sets out to guess.** Filters run on the real data, so many yes-or-no queries can
work out a value. [What it protects against, and what it doesn't](https://monkilabs.github.io/sosie/docs/security/).

The [docs](https://monkilabs.github.io/sosie/docs/) say more, and the [repository](https://github.com/monkilabs/sosie) has the code.
