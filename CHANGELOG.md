# Changelog

## 1.0.0, 2 January 2027

Sosie is stable: what you set up with 1.0 keeps working in every 1.x. Nothing in `sosie.yml` needs changing, and the code
is 0.9.2's.

**What 1.0 promises.** Only a 2.0 may break these:

- **`sosie.yml`:** every key [the docs list](https://sosie.monkilabs.dev/docs/configuration/#every-key) keeps its name and
  its meaning. A new version may add keys.
- **The commands:** `sosie`, `sosie init`, `sosie mcp` and `sosie scan <path>…`, with `--help` and `--version`.
- **Their exit codes:** `0`, `1` for a failure or a real value that `scan` found, and `2` for a command that could not
  start, [as the docs list them](https://sosie.monkilabs.dev/docs/configuration/#exit-codes).

**What it does not promise:**

- **The interface for sources**, and the code of `@sosie/core` and the other packages that `@sosie/cli` is made of. They
  may change in any release. Sources from other packages are not supported yet.
- **The words Sosie prints**, and the MCP server's tools, which an agent reads anew in each session.
- **What gets through.** When a real value or a write could slip past Sosie, the fix may fake or refuse what passed
  before, in any release.

## 0.9.2, 2 January 2027

Connections to MySQL and MongoDB on another machine are encrypted, and `references` holds in sources that learn their
fields. Nothing in `sosie.yml` needs changing, unless your MongoDB server wants a certificate of its clients: see below.

- **Encrypted by default, MySQL and MongoDB too.** Sosie encrypts its connection to a server on another machine, as it
  does for Postgres since 0.9.0. Before, it did so only if the connection string asked, and said nothing when it didn't.
  Where the server has no TLS, Sosie connects without it, and warns at start. `ssl-mode=DISABLED` (MySQL) and `tls=false`
  (MongoDB) turn it off; `ssl-mode=VERIFY_IDENTITY` and `tls=true` also check who answers.
- MySQL: `ssl-mode=PREFERRED` encrypts where the server can, as MySQL means it. Before, it meant no encryption.
- MySQL: the usual login to another machine works without anything in the connection string, where the server has TLS.
  Before, it stopped with "this login needs TLS".
- MongoDB: a server that takes only encrypted connections is connected to without `tls=true`.
- MongoDB: a server that takes TLS, and then wants a certificate of the client's, now stops Sosie with an error. Add
  `tls=true&tlsCertificateKeyFile=/path/to/client.pem` to the connection string, or `tls=false` to connect unencrypted as
  before.
- **`references`** holds where Sosie learns the fields as values come: in MongoDB without a validator, and in an API
  without an OpenAPI document. Before, a field that references an email, a phone number, a name, a city or the like showed
  other fakes than that field, and a search by them found nothing. A value that Sosie has faked before gets a new fake in
  the field that references.
- MongoDB: an id kept as text fakes as the ObjectId it is, where `sosie.yml` says which field's it is:
  `orders.buyer: users._id`.

## 0.9.1, 1 January 2027

Postgres: read-only behind a connection pooler too, and fields that pass do so through a `UNION`. Nothing in `sosie.yml`
needs changing.

- **Behind a connection pooler**, Postgres sessions are read-only and have Sosie's timeouts also where the pooler drops
  the settings a client asks for when it connects, as Supabase's does. Sosie then sets them in every transaction, and
  leaves nothing behind on a connection that the pooler gives to another program next. A login that can only read is
  still the safer choice.
- A field that passes also passes through a `UNION`, an `INTERSECT` or an `EXCEPT` where every arm names such a field, or a
  constant, in its place. Before, it came back faked. Where every arm has the same field, its fakes are that field's.

## 0.9.0, 1 January 2027

Postgres: what a first project ran into. Connections to another machine are encrypted, counts are real in more places, a
fake is found by more kinds of search, and `sosie.yml` can say which fields hold the same values. Nothing in `sosie.yml`
needs changing.

- **Encrypted by default.** Sosie encrypts its connection to a Postgres database on another machine. Before, it did so
  only if the connection string asked, and said nothing when it didn't. Where the server has no TLS, Sosie connects
  without it, and warns at start. `sslmode=disable` turns it off, and `sslmode=verify-full` also checks who answers.
- A certificate that your machine doesn't trust gets an error that says what to add to the connection string.
- **Counts.** A `count(…)` from a subquery or a CTE, in a cast, in `coalesce(n, 0)` or in every arm of a `UNION` is real.
  Before, each came back faked, though the docs said that counts are real. The docs now also say which counts stay fakes:
  those of rows that a value made, such as `jsonb_array_elements` or `generate_series`.
- `jsonb_typeof(…)` says `array` or `object`, as it is. Before, it came back as another word.
- **Searching by a fake** works with `lower(email) = '…'`, `ILIKE`, `LIKE` with a whole fake, `profile->>'email' = '…'`,
  `profile @> '{"email": "…"}'`, `tags @> '{…}'` and `'…' = ANY(tags)`. Before, most of these found nothing, or only
  some of the rows.
- **`references`** is a new key of `sosie.yml`, for fields that hold another field's values where the database has no
  foreign key: `sessions.account: users.id`. Both then show the same fakes, and a join between them works.
- `format` and `references` also take a path into a JSON column, such as `users.profile.address.city: users.city`, so a
  person has one name and one city in a table and in a document.
- **Row level security.** An answer from a table that hides rows from Sosie's login comes with a notice, and `describe`
  has a note on the table. Before, only Sosie's terminal said so, and an agent took the table for empty. The warning at
  start names the tables, and counts a table whose policies are all for somebody else as one that hides every row.
- `describe` notes the tables that Sosie's login may not read.
- `sosie scan` no longer takes a word that the query itself wrote, such as a label in a `CASE`, for a real value, nor
  the `array` of `jsonb_typeof`.
- A path into a JSON column that passes is faked where the query doesn't settle which table it is from, such as after
  `SET search_path`. Name the table with its schema: `public.users`.

## 0.8.2, 1 January 2027

Sosie says which Node it needs. Nothing in `sosie.yml` needs changing.

- On a Node too old to run it, such as Node 20, Sosie says which one it needs, and ends with 2. Before, it printed a
  stack trace about `node:sqlite` and ended with 1, which from `sosie scan` means a real value was found.

## 0.8.1, 30 December 2026

MySQL works again on a new install. Nothing in `sosie.yml` needs changing, unless a MySQL address in it has an `ssl-mode`:
see below.

- MySQL: Sosie logs in again without TLS to a server on your machine. mysql2 3.26, which a new install takes since 30
  November, refuses the usual login there, `caching_sha2_password`, unless the server remembers it from before. For a
  server across a network, Sosie says how to connect: with `?ssl-mode=VERIFY_IDENTITY`, or
  `?allowPublicKeyRetrieval=true` on a network you trust.
- MySQL: a prepared statement is closed on your server again as soon as Sosie has read what it returns. With mysql2 3.25,
  from 29 November, each stayed open until the client disconnected, and MySQL caps them for the whole server.
- MySQL: `?ssl-mode=VERIFY_IDENTITY` compares the server's name with the certificate's. Before, it took any certificate
  this machine trusts, as `VERIFY_CA` does, whoever's it was. A connection that names another server than the certificate
  now fails, and so does one to an IP address: use the server's name.
- MySQL: an `ssl-mode` that MySQL does not have, such as a mistyped one, is refused. Before, it meant `REQUIRED`.
- MySQL: a server at an IPv6 address, such as `[::1]`, is found.
- Sosie installs mysql2 3.26.0 and the MongoDB driver 7.9.0 at least, both without a published security advisory.

## 0.8.0, 28 December 2026

Easier to start with. Somebody who had never seen Sosie tried it, and this release answers what stopped them. Nothing in
`sosie.yml` needs changing.

- `sosie scan` finds a phone number by its digits, however it is grouped. Before, it missed one written in five groups
  or more, such as `+46 70 555 01 42`. The numbers an earlier version stored are found once Sosie reads them again.
- `sosie scan` finds a card number, an IBAN, a MAC address and a UUID however they are grouped, `85,250.50` for 85250.50,
  and a long URL.
- `sosie scan` finds a value as it stands in a sentence or a URL: `Kim Novak's`, `@knovak`, `kim%40novak.example`.
- `sosie scan` looks for a field's values again once it no longer passes. Before, a field that had passed for one session
  was never looked for again.
- `sosie scan` on a folder without a text file says that nothing was scanned, and exits with 2.
- `sosie scan` finds a value in JSON inside of JSON, as a tool's result is kept, and between the colours of a terminal. It
  no longer takes a word of a fake for a leak, such as the Simon of a fake Simon Maggio, remembers what it has compared,
  and shows how far it is.
- Every number of a field has a fake of its own while there are enough, so `WHERE stars = 6` finds the rows that show a 6.
  Before, two of a rating's few numbers could share a fake, and a search by it found the wrong rows or none. A fake that a
  store has given already stays.
- A timestamp finds its row again as a driver sends it: with a `T`, a `Z`, or another offset, as node-postgres writes a
  `Date`.
- `psql`'s `\d` works on a database with `citext` or `hstore`. Before, its answer came back faked.
- The MCP tool `query` no longer asks an assistant for T-SQL on Postgres and MySQL.
- A password with `#` in a connection string gets the reason, and how to write it.
- Sosie says at its start that booleans and enum labels are only shuffled, so some come back as they are, and names the
  fields that pass unchanged.
- `sosie scan` names a person's kind of field as `email fields`, no longer as `format:email`. After only the sample has
  run, it says that the sample's people are made up, no longer that Sosie has faked nothing.
- A connection string given as an argument is refused with the reason, and never repeated on the screen. Before, it came
  back whole, as an unknown command.
- A typing error in a command or an option gets one line, with what was probably meant. `sosie help scan` explains one
  command, and what it exits with. `sosie help` and `sosie version` work.
- Starting Sosie twice says that another one serves a source of the same name, which `sosie mcp` could not tell apart.
- The questions at the first start say what they ask for, and a database that nothing has connected to yet has no `✓`.
- One wrong field or format in `sosie.yml` is one error, no longer two.
- The docs say that a column holding another table's id shows other fakes than that table unless a foreign key is
  declared, that JSON which a query builds is faked by itself, what `sosie scan` can't find, what of a database's
  structure is shown, that an agent can guess a value through filters wherever Sosie runs, and how to set a variable
  without leaving it in the shell's history.

## 0.7.1, 24 December 2026

One Enter is enough at every question. Nothing in `sosie.yml` needs changing.

- After the hidden prompt, Sosie dropped the next Enter pressed on its own. At *Download it? (Y/n)*, the sample's
  question in 0.7.0, one Enter did nothing, and Sosie seemed to hang until a second one.

## 0.7.0, 24 December 2026

See Sosie work before giving it a connection string. Nothing in `sosie.yml` needs changing.

- Without a `sosie.yml`, Enter alone at the first prompt starts Sosie on a sample shop. It shows one query's rows as the
  database holds them and as an agent sees them, then serves the sample as any source: to `psql`, an app, and
  `sosie mcp`. Nothing is written to the folder, and the sample is gone when Sosie stops.
- The sample's database is PGlite, a Postgres that runs inside Node. It is no dependency, so installing Sosie takes what
  it did: Sosie asks first, then has npm fetch the one version, checked by its hash, with no install script run. It is
  10 MB, kept in `SOSIE_HOME/sample`.

## 0.6.2, 19 December 2026

The packages hold 0.6.1's code; what changes is how a release reaches npm. Nothing in `sosie.yml` needs changing.

- Releases publish with npm's trusted publishing: each `@sosie` package trusts this repository's CI, and the run's own
  OIDC token is the credential, so no npm token is stored, and each package keeps its provenance. npm plans to end
  direct publishing with a granular access token in early 2027.
- Releasing waits until npm serves each package it published, for up to 10 minutes, before it lists the version in
  the MCP Registry. npm takes minutes to serve a version it took: 0.6.1's release stopped twice on that, and was
  finished by hand. A re-run passes over a package npm took but does not serve yet, which npm refuses to take again.
  Listing it in the MCP Registry is tried again while the registry says its refusal is worth retrying.

## 0.6.1, 18 December 2026

One version of `@sosie/cli`, the one the plugin runs, now installs one version of Sosie's code; nothing in
`sosie.yml` needs changing.

- Each `@sosie/*` package depends on the others at exactly its own version, not at a range from it. So
  `@sosie/cli` at one version, which the plugin runs, installs Sosie's core and sources at that version only, each
  published from the release's tag with provenance. Before, a later `@sosie/core` or source could install under it.
- The plugin has a README of its own: the published package it runs, and what its hooks read and write.

## 0.6.0, 18 November 2026

SQL Server, a source of its own, and the eighth package: `@sosie/sqlserver`, which `@sosie/cli` depends on. All
eight packages move to 0.6.0 together; nothing in `sosie.yml` needs changing.

- SQL Server 2019 and later, from a `sqlserver://` connection string or the one a developer has: ADO.NET's, ODBC's,
  JDBC's and Prisma's are read as one. `sqlcmd`, ODBC Driver 18, JDBC, SqlClient and tedious read through it, with
  their own drivers: batches, with or without semicolons between statements; parameters, as `sp_executesql` and
  prepared statements send them; transactions; pooled connections, whose reset is done upstream; a cancel; and the
  catalog, as JDBC's `getTables` and `getColumns` and SqlClient's `GetSchema` read it.
- SQL Server's browse mode names the table and column of every value it returns, through views, synonyms, CTEs and
  functions: each is faked by its field. Browse mode's hidden keys never reach the client. `FOR JSON` is faked as JSON.
  A fake in a literal or a parameter compared with a column is turned back, a parameter widened where the real value
  is longer than its type.
- The endpoint serves TLS, as SQL Server's drivers ask for it: TDS 7.4's, inside its packets, and TDS 8's (strict),
  first. Its certificate is from a CA Sosie makes in `SOSIE_HOME/tls/`; the address it prints says
  `TrustServerCertificate=true`, and a client that trusts the CA checks the certificate, in strict mode too.
- The guard refuses writes, procedures but the catalog's, `PRINT`, `TRY…CATCH`, cursors, `NOEXEC`, the dynamic
  management views, password hashes, linked servers, `OPENROWSET` and what says where the server is. Only `sys` and
  `INFORMATION_SCHEMA` are the catalog, in any database. A batch it would read apart from SQL Server, a reserved word
  as a bare alias among them, is refused as a syntax error. A login is warned of when it can write.
- Reviewed by a panel of three in three rounds before its release, which tried to get real values, writes and the
  server's whereabouts past it, and to break a driver's session, against SQL Server 2022: what it found is fixed, each
  with a test that failed before, and the last round passed.
- Every source: a datetime's or a time's fraction of a second is faked too. It kept the real digits, which, seven of
  them in SQL Server's `datetime2`, can tell a row apart; now its digits are drawn but the last, which stays so a fake
  reads back as written where a source rounds it (SQL Server's `datetime`, to 1/300 of a second). A fraction of zeros
  stays, as does a time zone's offset. A value the store has faked before keeps that fake.
- From a trial in front of a Postgres database on Supabase, its documents in json columns:
  - Postgres: the terminal says at start how many tables row security hides rows of from the login. A Supabase table
    has none until it is given a policy, so through a plain reader login every answer was empty, and nothing said why.
  - Postgres: a path into a json column (`profile->'address'`, `#>`, and `->>`'s text) is faked as the column from
    there, its word keys kept and its leaves the same fakes as in the whole document. Its keys came back faked.
  - A month in text, `2019-03`, as JSON Resume writes a job's dates, is shifted by 1 to 12 months: it was faked by its
    shape, into months that do not exist (`7408-37`).
  - `sosie scan` no longer looks for a JSON key that looks like a word, nor for a value that is a name in the schema.
    On clean output, it found 50 such "real values".
  - MySQL: a path into a json column (`profile->'$.address'`, `JSON_EXTRACT`, and `->>`'s text) is faked as the
    column from there, as in Postgres.
  - `sosie scan` no longer looks for a value that a json document has for a key (`LinkedIn`, beside a key
    `linkedin`), nor for the values a field was faked with before it was put under `pass`.
- SQL Server: a `money` or `smallmoney` fake past its type's range is wrapped back into it: cut to the edge, it was the
  edge, which a real value at the edge is.
- A release now publishes eight packages: the npm token must be allowed to publish `@sosie/sqlserver`, a new package.

## 0.5.0, 14 November 2026

The asks of a trial in front of a Spring Boot API
([#37](https://github.com/monkilabs/sosie/issues/37)) beyond its fix in 0.4.2,
the packages published from CI, and the README in five more languages. All
seven packages move to 0.5.0 together; nothing in `sosie.yml` needs changing.

- REST: a source's `refuse` lists paths Sosie never sends a request to, each
  with every path under it: `refuse: [/oauth/*, /billing/portal]`. A `GET`
  that acts, such as an OAuth callback or a portal that opens a session, is
  the API's to guard, and this closes it off in front of an agent. A refused
  path gets `403`. It is compared as the API would read what Sosie sends,
  fakes turned back into real values: in any case, without `;params`, decoded
  twice, from the base or the root. A redirect to one is not followed. The
  banner says how many paths a source refuses.
- REST and GraphQL: a short-lived token in a header no longer needs a restart.
  When the API answers `401`, Sosie asks in its terminal, at a hidden prompt,
  for the variables that source's headers read, each kept with Enter; every
  source that reads one typed sends the new value from then on, and Sosie
  keeps running, with the words it has learned. A source is asked once, until
  its API answers `2xx` or its headers are renewed. Without a terminal,
  nothing is asked, as before.
- REST: without a document, a rule for a field not met yet said only that it
  applies once Sosie meets it, though under a record a singular name
  (`/teams/87/billing`) names no entity, so it may never apply. The banner
  says why once, after such rules, for each source that holds one: an
  answer's path must name the entity, which under a record only a list under a
  plural name does; and that a `schema` names every field from the document.
- The packages are published from CI, with provenance: npm shows the commit and
  the workflow run that built each one, and `npm audit signatures` checks it. A
  release's pull request sets the version and dates this changelog; its merge
  publishes the seven packages, tags the commit and makes the GitHub Release.
  No other merge publishes: one that changes only the docs, a README or code
  waits for the next release.
- The README in Spanish, Brazilian Portuguese, French, German and Simplified
  Chinese, in `i18n/`, each linked from a language bar at the top of every
  version. The English one stays current; the docs they link to are in English.

## 0.4.2, 13 November 2026

Fixes from a trial of 0.4.1 in front of a Spring Boot API documented by
Springdoc ([#37](https://github.com/monkilabs/sosie/issues/37)): the schemas of
its answers, under `*/*`, were not read, so `sosie.yml`'s rules for them never
applied; and a fake id from an answer did not turn back. And a bit field's
values no longer share fakes. All seven packages move to 0.4.2 together. Each
fix is marked with the release it came in.

- (0.4) Two values of a bit field could share a fake, in a short field almost
  always: a field of four bits gave twelve values six fakes. A WHERE on such a
  fake ran as written, and found no row, or the rows it does not stand for.
  Bits are faked as text is: no two values of a field share a fake while it has
  bits to spare.
- (0.1) REST: with a document whose schemas are named for what they answer, as
  Springdoc's are (`UserResp` under `/users/{userId}`), a path's id was read as
  `user.id`, which no answer shows. A fake number from an answer did not turn
  back: `/users/<fake id>` asked the API for that number, another record or
  none. A word no schema is named for names the entity the document answers
  under it, so the path's id, `?userId=` and `OrderResp.userId` share the fakes
  of `UserResp.id`.
- (0.1) REST: an answer's schema was read under `application/json` only.
  Springdoc writes `*/*` for every controller that does not say what it
  produces, its default, so most of a Spring API's answers had no schema:
  `sosie.yml`'s rules for its schemas never applied, though the banner said
  they pass, and an enum was faked as any text, not as one of its labels. The
  schema is read under the best media type that has one: `application/json`,
  whatever its parameters (`;charset=UTF-8`); then `application/*` or `*/*`;
  then any other JSON type (`application/hal+json`).

## 0.4.1, 6 November 2026

The fixes a review of 0.4.0 found, two of them queries that found the wrong rows
and one a tool that read the wrong database; and Sosie asks before a source
sends a variable it never sent, so an edited `sosie.yml` cannot send a token
elsewhere unasked. All seven packages move to 0.4.1 together. Each fix is
marked with the release it came in.

- (0.4) A single bit a client was shown did not turn back: `WHERE flag = '0'`
  ran on the real `0`s, which showed as `1`, so it found the opposite rows. It
  turns back by the flip that faked it. Postgres: a bit-string constant,
  `B'0101'` or `X'5'`, turns back too, as a string of bits does.
- (0.4) A list cut at the cap told the client to start Sosie with a higher
  `--max-rows`, a flag Sosie refuses. It says to raise `max-rows` in
  `sosie.yml`.
- (0.4) A header's `$${NAME}` is text, and was sent so, but Sosie asked for the
  variable all the same, or stopped when it was not set.
- (0.4) GraphQL: a `schema` given as a URL was read as a file path, and Sosie
  stopped. It is fetched, as REST's is: with the source's `headers` at the
  API's own origin, following no redirect; without them elsewhere.
- (0.1) REST: a `schema` URL that answered anything but `200` was read as the
  document all the same, and Sosie said it was not an OpenAPI document. It says
  what the URL answered; one elsewhere is capped as an answer is.
- (0.4) MCP: two running Sosies with a source of one name, as two projects'
  `app` may be, sent a tool to the newest, named or not: the agent read one
  database while it meant the other. The tool says where each is, and to stop
  one or rename it.
- (0.4) `sosie.yml`: a top rule no source holds is told with every other
  problem, not once they are fixed. One that only a source learning its fields
  kept is told at start, as it may be a typo. A reference a rule breaks is told
  where the rule is, at the top or under its source.
- (0.4) `sosie.yml`: a misspelt `sources` key was never named; in a terminal,
  `sosie init` wrote a second one beside it. Only a file whose one problem is
  that it names no sources is written by `sosie init`; any other is told. A
  `sources:` with none under it says to add one there, as `sosie init` does.
- (0.4) `sosie.yml`: a header is sent as it is written. `X-Version: 1.0` was
  sent as `1`, and `0x1F` as `31`; `X-Debug: true` was refused.
- (0.4) MongoDB: a fake under `$expr`'s `$and`, `$or` or `$not` written with
  one argument and no array, `{ $not: { $ne: … } }`, turns back.
- (0.4) `sosie init`: an empty `sosie.yml` is written as a new one, with its
  header; a CRLF pasted in two pieces ends one line, so the next question no
  longer takes an empty answer as its default.
- (0.1) A string with no `//` after its scheme, `kim:secret@db` or
  `localhost:5432/shop`, is said to be no URL. Sosie said it read no `kim://`
  upstreams, quoting the user name, or the host.
- (0.1) A YAML error in `sosie.yml` ends as a sentence, not with a colon.
- (0.4) Upgrading said to keep `SOSIE_UPSTREAM` set and write
  `upstream: ${SOSIE_UPSTREAM}`; done, Sosie still said `SOSIE_UPSTREAM` was not
  read any more. A variable an earlier version read is told only when
  `sosie.yml` does not name it.
- (0.4) `sosie init` tells a problem in `sosie.yml` as starting does, with
  exit 1, and never says to run `sosie init`.
- (0.4) The plugin's session start names the newest Sosie's sources first, as
  `describe` does; it named them in the order their files were read.
- An edited `sosie.yml` could have a header carry another of the terminal's
  variables, or have a source send one to a host another variable holds. A
  source that is to send a variable it has not sent before is asked about at
  start, with where it goes, and nothing is sent until the developer says yes;
  the answer is kept in `$SOSIE_HOME/allowed.json`, never in `sosie.yml`.
  Without a terminal to ask in, Sosie stops and says so.

## 0.4.0, 6 November 2026

One Sosie for every source of a project, all set up in `sosie.yml`, which `sosie
init` writes; values that came back `NULL` faked; and a command that could hang
for good after its work no longer does. All seven packages move to 0.4.0
together. This changes how Sosie starts: see Upgrading, below.

- `sosie.yml` names every source of the project, two databases, a REST API, a
  GraphQL one, each by a name of the team's, with the same keys: `upstream`,
  and where needed `kind`, `schema`, `headers` and `port`. One Sosie serves
  them all, each at an address of its own, from 7674 up; every source connects
  before any serves, and one that cannot stops Sosie, named. Settings at the top
  (`pass`, `format`, `host`, `max-rows`, `timeout`) hold for every source, and
  a source may set its own: a rule at the top holds where its table exists.
- Credentials are never written in `sosie.yml`, nor arguments: each `${NAME}`
  the file names is read from the terminal Sosie starts in, or asked for at a
  hidden prompt. `upstream` is always one whole variable, so a file an agent can
  edit never sends a credential to a host it chose.
- `sosie init` writes `sosie.yml` with the first source, its connection string
  asked for at a hidden prompt; `sosie` without a `sosie.yml` runs it, then
  starts.
- MCP: `describe` lists each source by its name, and a tool takes a `source`
  by that name. With several of its kind, it asks for one rather than guess.
- The plugin's session start names each source, and its kind and address.

Upgrading: `SOSIE_UPSTREAM`, `SOSIE_UPSTREAM_HEADERS`, `SOSIE_OPENAPI`,
`SOSIE_GRAPHQL_SCHEMA` and the flags `--port`, `--host`, `--rules` and
`--max-rows` are gone, each a key of `sosie.yml` now. A
`sosie.yml` of rules only gets its first source from `sosie init`, its rules
kept. With `SOSIE_UPSTREAM` still set, `upstream: ${SOSIE_UPSTREAM}` reads it;
Sosie says so when one of them is set, and a flag given says where it went.

Fixes and the rest, those marked with a version in that release and the ones
after it:

- Postgres: a column of a domain over another domain, an enum or an array,
  and an enum array a query computes (`array_agg(role)`), are faked by their
  type; they came back `NULL`.
- Postgres: `interval` is faked as another duration in the same form, each
  number another of as many digits, so a computed one (`age(born_on)`) is
  faked too; it came back `NULL`.
- Postgres: ranges and multiranges (`tstzrange`, `int4range`,
  `datemultirange`) are faked bound by bound, as their subtype, and put back
  in order; they came back `NULL`. `describe` shows them as `range(…)`.
- Postgres: `bit` and `varbit` are faked as as many bits, in text and in
  binary; MySQL's `BIT` too, and a single bit, as Hibernate maps a boolean to
  `BIT(1)`, is a flag that flips as a boolean does. They came back `NULL`.
- `timeout` sets how long a statement, a command or a request may run
  upstream, from 1 to 3600 seconds; it was 30 s, with no way to change it.
- REST: a collection named in kebab case (`/line-items`) is learned as one in
  snake case is, so links show it as it is.
- GraphQL: a refusal says why. Sosie stopping is a `503` tagged
  `SOSIE_STOPPING`, a failure of graphql-js's own a `500`; only a query that
  asks too much is tagged `SOSIE_TOO_COSTLY`. An `operationName` that names
  no operation gets `Unknown operation named "…"`.
- MongoDB: a fake compared with a field in `$expr` (`$eq`, `$ne`, `$in`)
  turns back, as one in a filter does.
- (0.1) A command could hang after its work was done, `sosie scan` most of
  all, and with it the plugin's scans and CI: Node's `process.exit()` can wait
  for good on one of V8's own threads (nodejs/node#54918). Each command now
  ends by letting Node's event loop run dry, with its exit code.

## 0.3.0, 5 November 2026

MongoDB, a source of its own; MySQL's prepared statements, several statements to
a query, and its `query` tool; and the fixes a review of everything up to 0.2.0
found, seven of them leaks or a write in released code. All seven packages move
to 0.3.0 together; `@sosie/mongodb` is new, and `@sosie/cli` depends on it.

- MySQL: prepared statements, as mysql2's `execute()` and the `mariadb` driver
  send them (both tested), answered in MySQL's binary protocol. Each runs as
  text upstream, its parameters written in as literals, so it is checked,
  turned back and faked as a statement sent as text is; a fake in a parameter
  finds its row as one in a literal does.
- MySQL: several statements in one query, when the client turns them on. Each
  is checked before the first runs, and sent upstream on its own.
- MySQL: `sosie mcp`'s `query` tool reads a MySQL Sosie as it does a Postgres
  one.
- MySQL: a computed column's name no longer shows a real value. MySQL names
  such a column by its text as Sosie sent it, with the real value in it where
  Sosie turned back a fake (`email = 'real@…'`), a derived table's column in
  its `org_name` too; the name is now taken from the client's own text.
- MySQL: a `tinyint` is faked within its own range, not a `smallint`'s.
- MongoDB, a source of its own (`@sosie/mongodb`): `SOSIE_UPSTREAM=mongodb://…`
  or `mongodb+srv://…` starts a local MongoDB endpoint in front of MongoDB 6.0
  and later (6.0, 7.0 and 8.0 tested). The Node driver reads through it, as
  the tests do; mongosh was checked by hand.
  Commands are allowed by name: `find`, `aggregate`, `count`, `distinct` and the
  schema's; writes, `explain`, JavaScript on the server, stages that write or
  show other sessions, and the `admin`, `local` and `config` databases are
  refused. Each value is faked by the collection field it comes from, read from
  the find's projection or the pipeline stage by stage, or by its BSON type
  where a stage computed it, in its own BSON type; in what a stage computed, a
  key is faked too, unless the client wrote it. A fake compared by equality
  in a filter or a `$match` is turned back. A cursor is its client session's,
  as MongoDB's is. `sosie mcp` adds `find` and `aggregate`.
- The core: an `objectid` type. An ObjectId's fake is 24 hex digits with its
  time shifted, and every field that holds one shares one domain, so a
  reference to a document is the fake of its `_id`.

Fixes from a review of everything up to here. Those marked with a version were
in that release and the ones after it; upgrade.

- Postgres (0.1): `WITH users AS (SELECT * FROM users)` read the inner `users`
  as the CTE, not the table, so the statement read no table and a computed
  column (`users::text`) passed unfaked. A CTE's query now sees only the CTEs
  before it, and with `RECURSIVE` all of them, as Postgres reads it.
- MySQL (0.2.0): `sql_mode` set by number (`SET sql_mode = 1048576`) turned on
  `NO_BACKSLASH_ESCAPES` or `ANSI_QUOTES`, which the guard refused only by name,
  and a literal Sosie wrote could be ended early. `sql_mode` is now set only by
  name, to modes that leave how a statement is read alone.
- GraphQL (0.1): a mutation field asked for through an interface or union the
  mutation type belongs to (`{ operator { deleteUser(id: "1") } }`) was let
  through, and the API ran the write. It is refused now.
- REST (0.1): a fake sent under a paging name (`?limit=<a fake>`) was turned
  back for the API, which repeated the real value in its next link, and the
  link kept it as written. A link now keeps a paging value only when the
  request did not turn it back.
- Postgres (0.1): `pg_roles.rolconfig` and `pg_user.useconfig` showed the role
  settings `pg_db_role_setting` was refused for, secrets included. The two
  views are now read only by their other columns, each named, as psql's `\d`
  and `\du` read them; a `*` or a whole row of either is refused.
- Postgres (0.1): a setting Postgres reports when it changes
  (`application_name`, `search_path`) is relayed only when the client wrote
  that value, and faked otherwise; a function could set one from a row.
- Postgres (0.2.0): a binary array parameter's header is checked before the
  array is built; one that asked for two billion empty arrays ran Sosie out of
  memory.
- MySQL (0.2.0): `SHOW STATUS` is refused, as `SHOW VARIABLES` is: it named
  the server's socket, address and certificate files.
- Postgres (0.1) and MySQL (0.2.0): more settings, views and functions that say
  where the database is or who its clients are are refused (`ssl_crl_dir`,
  `log_directory`, `pg_config`, `pg_stat_ssl`; `@@innodb_doublewrite_dir`,
  `@@mysqlx_ssl_*`, the group replication addresses and more).
- MySQL (0.2.0): a fake compared with a derived table's or a CTE's column turns
  back in that column's field; a recursive CTE reads itself, not a table, so
  what it makes from nothing is not faked.
- REST and GraphQL (0.1): a page number of up to five digits under a paging
  name goes to the API as written, as a link shows it. A page faked in the body
  was turned back into another page, and a client that pages to the end could
  loop.
- REST (0.1): method overrides are read as frameworks read them
  (`?.method=DELETE`, `?_method[]=DELETE`, a value with spaces around it), and
  a path segment an API or a proxy could read as another path is refused (a
  NUL, `..;`, `%252e`, `;params`).
- GraphQL (0.1): a variable named `__proto__` is sent as the client's value; it
  set the copy's prototype and the query asked for everything.
- The core (0.1): JSON that starts with a byte order mark is read, not answered
  with 502.
- The plugin (0.2.0): a scan that finds thousands of real values reports them
  all (past about 7,500 it failed with `ENOBUFS`); a session's findings are told
  in its own project, not in whichever session starts next; and two turns that
  end together start one scan.
- The CLI (0.1): a `--rules` file that is not there is a usage error (exit 2)
  before Sosie connects. A MongoDB list of hosts without ports gets the
  one-host message too.
- The core (0.1.1): `entity.*` in `sosie.yml` holds for the fields a source
  learns later, as REST's without an OpenAPI document and MongoDB's are; it
  passed only those known at start, none for such a source.
- Postgres (0.1) and MySQL (0.2.0): a large message is joined once its chunks
  have all come, not copied with each one.
- MySQL: an execution whose parameter length is cut short gets MySQL's
  `Incorrect arguments`, not a dropped connection.

## 0.2.0, 5 November 2026

MySQL, a source of its own; Postgres in binary, as asyncpg and pgx read it;
and the plugin's hooks in Copilot CLI and VS Code. All six packages move to
0.2.0 together; `@sosie/mysql` is new, and `@sosie/cli` depends on it.

- The plugin's hooks run in Copilot CLI and VS Code as well as Claude Code:
  each session starts knowing which Sosies run, and its transcript is scanned
  when it ends, or in VS Code after each turn. Each finding is reported once,
  and a scan that fails keeps what earlier scans found and says so beside it.
- Postgres: binary results and parameters, as asyncpg and pgx always use them
  and JDBC once it prepares a statement. Sosie still reads and fakes text, and
  writes each fake as Postgres would send it, byte for byte; a fake sent back
  in binary turns back like one sent as text. A type it cannot write from its
  text (`regclass`, composites, ranges) is refused in binary, naming the column.
- Postgres: `set_config` with its value written in the query is checked like
  `SET`, and one given as a parameter may set any setting but those Sosie
  checks, as asyncpg does before it reads the catalog. A value from a row is
  still refused.
- MySQL, a source of its own (`@sosie/mysql`): `SOSIE_UPSTREAM=mysql://…`
  starts a local MySQL endpoint in front of MySQL 8.0 and later (8.4 and 9
  tested). The `mysql` client and mysql2's `query()` read through it, every
  value faked by the column MySQL names, or by its type where it names none (a
  `UNION`'s, anything computed), fakes in literals turned back; writes,
  `mysql`, `performance_schema`, `LOAD_FILE()`, the server's settings and
  settings that say where the database is are refused. Any statement is stopped
  at the time limit, a `SELECT` or not. Prepared statements come later.

## 0.1.1, 4 November 2026

Sosie as a plugin for the agent's assistant, and the fixes a review of 0.1.0
against its design found. All five packages move to 0.1.1 together;
`@sosie/postgres` is unchanged.

- REST: a method override in the query is refused when its method is a fake
  Sosie gave, as when a link that carried one is followed as given: Sosie
  turned the fake back into the method, and sent it on.
- A plugin, in `plugins/sosie`, for Claude Code, GitHub Copilot, VS Code,
  Cursor, Codex, Kiro and Devin: Sosie's MCP server, and a skill that tells the
  agent how to read through Sosie. The repository is its marketplace:
  `claude plugin marketplace add monkilabs/sosie`.
- In Claude Code, the plugin tells the agent which Sosies are running when a
  session starts, and scans each session's transcript when it ends, its
  subagents' transcripts and long tool results included; the next session
  reports a real value it found.
- `sosie` suggests the plugin for Claude Code when it starts, and
  `npx @sosie/cli mcp` for any other MCP client.
- REST without an OpenAPI document: `describe` lists the fields Sosie has met,
  under each collection the API answered with a list.
- REST: a link whose query name Sosie faked into another word (`?jdoe=` as
  `?zleu=`) leads back to the API's own name when followed.
- GraphQL: a 64-bit id written as a variable's default goes with its digits as
  written, turned back, rather than rounded.
- `--port` above 65535 is a usage error, before Sosie connects; and
  `sosie mcp` serves with a flag before the command too (`sosie --rules x mcp`).

## 0.1.0, 29 October 2026

The first release: an AI agent works against a real Postgres database and the
team's own REST and GraphQL APIs, and the model never sees a real value.

- `npx @sosie/cli` starts a local, read-only endpoint in front of your database
  or API. Every value comes back as a realistic fake; the same real value is
  always the same fake, so joins hold and a value the agent saw finds its
  record again.
- Postgres: the Postgres wire protocol, for `psql`, ORMs and any Postgres MCP
  server. PostgreSQL 15 to 18; tested with psql, node-postgres, postgres.js,
  Drizzle and Prisma 7.
- REST: `GET` and `HEAD` only, with Sosie's credentials, never the agent's.
  Values are named from the API's OpenAPI document, or by where they sit;
  links point at Sosie with every value in them faked.
- GraphQL: queries only, checked against the schema; introspection is answered
  from the schema Sosie holds and never reaches the API.
- Several Sosies, one per upstream, share one store, so a person is the same
  fake from the database and from the API.
- `sosie.yml`, optional, lists the fields that may pass unchanged and the format
  of a field Sosie cannot tell from its name.
- `npx @sosie/cli mcp` serves agents that prefer MCP: `describe`, and each
  source's own tool, `query`, `request` or `graphql`.
- `npx @sosie/cli scan <path>` searches transcripts and logs for real values and
  exits 1 if it finds one.
- Node 24 and 26.

Reviewed by an independent panel that tried to get planted values out: five
rounds for the Postgres endpoint, seven for the shared store and the API
sources. What it found is fixed; what remains is in the
[threat model](docs/hld.md#threat-model) and the limits of each source in the
[low-level design](docs/lld.md).
