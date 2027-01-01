---
layout: ../../layouts/Docs.astro
title: Security
description: What Sosie protects against, what it does not, where to run it, and what it keeps on your machine.
lead: What Sosie promises, plainly, and where the promise ends.
---

## What Sosie protects against

Real values reaching a model through normal agent work:

- **Query results**, from the database and from an API: every value is a fake unless `sosie.yml` lets its field pass.
- **Error messages**, which can quote values from your rows: scrubbed, or reduced to their code.
- **Queries echoed back** with the real values Sosie substituted: the client sees the fakes it sent.
- **The way from a Postgres, MySQL or MongoDB database on another machine**: encrypted wherever the server can, unless
  you turn it off, and Sosie warns when it isn't ([Postgres](../postgres/#encryption),
  [MySQL](../mysql/#encryption), [MongoDB](../mongodb/#encryption)).
- **Links an API returns**: they point at Sosie, with nothing real in them.
- **Transcripts kept afterwards**: `sosie scan` finds the real values that reached one, [within its limits](../mcp-and-scan/#what-it-cannot-find).

And it keeps the source safe: a read-only login and session, a statement timeout and a row cap protect the database;
only `GET`, `HEAD` and GraphQL queries reach an API.

## What it does not protect against

- **An agent hunting for secrets on the same machine.** An agent runs as your user, so it can read the files and
  processes your user can, Sosie's store and environment among them. See [where to run it](#where-to-run-it).
- **Guessing through filters.** A query filters on the real data, so `WHERE id = 7 AND email LIKE 'k%'` answers a
  yes-or-no question about it. An agent that asks many of them can work out a value, letter by letter. Normal work does
  not do that, and no other place to run Sosie prevents it.
- **Decoding by comparison.** A value a query computes is faked consistently, so an agent set on it can compute fakes
  of values it chose (`chr(65)`) beside fakes of real ones (`substr(email, 1, 1)`) and match them. Like filters, this
  takes a deliberate sequence of queries, not normal work.
- **Shape.** Row counts, which values are null, and the rough size of values are visible. Order follows the real values.
- **Booleans and enum labels.** They are shuffled among themselves, by one shuffle for each field, and a shuffle can leave
  one, or a short enum, as it is. If a role or a flag is a secret, don't rely on Sosie to hide it.
- **The country code of a phone number or an IBAN,** which its fake keeps.
- **Who can reach the endpoint.** It has no password. On `127.0.0.1`, only this machine can, and web pages cannot: an
  HTTP endpoint answers only requests addressed to `localhost`, and none from a page of another site. On another
  `host`, anyone who reaches that address can query the fakes and filter on the real values, and those two checks
  are off: a web page open in any browser on that network can send requests through Sosie, with its credentials.
- **The API's and the database's structure.** Paths, the GraphQL schema with its descriptions,
  status codes, table and column names, the definitions of views and functions, and the server's version are visible:
  they are the system, not values from it. The OpenAPI document itself is no such text: read through Sosie, its values
  are faked as any answer's.
- **What someone wrote into the structure.** A name or a number in it is shown as it is: a literal in a view or a
  function, a column's default, a `CHECK` constraint, the bounds of a partition, the condition of a partial index or of a
  row security policy, a trigger's arguments, a comment on a table or a column, and the names of roles and databases.
- **JSON keys that look like words.** A key such as `status` is taken for a field's name and shown, so an object keyed
  by a user name shows it: `jdoe` in `{"jdoe": 3}`. Any other key, an email for one, is faked.
- **What the team lets pass.** A field listed under `pass` shows its own values.
- **An edited `sosie.yml`.** It is committed, and an agent can edit it: a field it adds under `pass` shows real values
  once you start Sosie again. Sosie never lets the file hold a credential, nor send one to a host the file writes out:
  each `upstream` is a variable of yours. An edit that has a source send a variable it never sent, or send one to an
  upstream another variable names, is asked about in your terminal before anything is sent, and your answer is kept
  on your machine, not in the file. Each start prints every source's host and how many fields pass; review the file
  as you review code.
- **Fakes crossing sources.** One store serves every source, so a fake from the database typed into an API request turns
  back into its real value, which goes to that API. It never reaches the client.
- **A `GET`, or a GraphQL query field, that writes.** That is the API's to guard; Sosie sends every `GET` and every query
  on. A REST source's `refuse` closes off the paths it lists: an OAuth callback, a portal that opens a session.

## Where to run it

On your own machine, Sosie keeps real values out of what the agent is shown, which is what normal agent work needs.

When an agent must not be able to reach the credentials or the store, run Sosie on another host, with the credentials only
there, and give the agent only Sosie's address. It then has no way around Sosie. It can still [guess through
filters](#what-it-does-not-protect-against), as it can anywhere:

```yaml
# sosie.yml on the host that holds the credentials
host: 10.0.0.12
sources:
  app:
    upstream: ${APP_URL}
```

```sh
# From a file, so the string stays out of shell history
export APP_URL="$(cat /etc/sosie/app-url)"
sosie
```

Sosie warns that the endpoint has no password: anyone who reaches that address can query it, and so can any web page a
browser on that network opens, as the checks for `localhost` and another site's pages hold on `127.0.0.1` only. Keep it
on a network only your team reaches, and no browser there. [Over Tailscale](../tailscale/) is one way to do that, step by
step, with a rule that opens Sosie's port and nothing else.

## What stays on your machine

- **The store**, `~/.sosie/store/store.db`: each real value as a keyed hash beside its fake, and sealed with AES-256-GCM
  for queries by a fake. It is readable only by your user, as is its key.
- **Nothing else.** Sosie has no account, no telemetry and no hosted part. It talks to your upstream and to its clients,
  and to nothing else.

## Reporting a vulnerability

Please report security issues privately through
[GitHub's security advisories](https://github.com/monkilabs/sosie/security/advisories/new) for the repository, not in a
public issue.
