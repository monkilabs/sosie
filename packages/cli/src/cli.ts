import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  clearRunning,
  ConfigError,
  createFaker,
  headerVariables,
  interpolate,
  readConfig,
  readRunning,
  RulesError,
  rulesFor,
  scan,
  serveMcp,
  settingsProblems,
  sosieHome,
  suggest,
  Store,
  storeDir,
  storeDirs,
  unheldRules,
  unmetRules,
  upstreamHeaders,
  variablesOf,
  withReferences,
  writeRunning,
  type Config,
  type Connection,
  type Endpoint,
  type Running,
  type Schema,
  type Source,
  type SourceConfig,
  type SourceRules,
} from '@sosie/core'
import { allow, unallowed } from './allowed.js'
import { init, labelOf, sourceFor, upstreamUrl } from './init.js'
import { loopback } from './listen.js'
import { columns, fail, found, ok, warn } from './print.js'
import { hiddenPrompt, prompt } from './prompt.js'
import { download, downloaded, PGLITE_SIZE, SAMPLE_CONFIG, SAMPLE_VARIABLE, sampleHome, startSample, type Sample } from './sample.js'
import { FIRST_LOOK } from './sample-data.js'
import { serveAll } from './serve.js'
import { sources } from './sources.js'

const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const USAGE = `Sosie: your AI agent sees a double of your data. Never the real thing.

Usage:
  sosie                 Start Sosie. The first time, it asks what to read, or shows you a sample.
  sosie init            Write sosie.yml, and do not start.
  sosie mcp             The MCP server an assistant runs. It needs a Sosie that is running.
  sosie scan <path>...  Search files and folders for real values that Sosie faked.

  sosie help <command>  What a command does, and what it exits with.

Its settings are in one file, sosie.yml, in the folder you start Sosie in:
https://monkilabs.github.io/sosie/docs/configuration/
`

const HELP: Record<string, string> = {
  start: `sosie

Starts every source that sosie.yml names, each at an address of its own, and runs until Ctrl+C.

Without a sosie.yml, it asks for your first database or API at a hidden prompt and writes the file.
Press Enter there instead, and it starts on a sample shop.

  sources:
    shop:
      upstream: \${SHOP_URL}

A connection string is never an argument and never in sosie.yml. Sosie reads it from the variable
the file names, or asks for it at a hidden prompt.
`,
  init: `sosie init

Asks for your first database or API at a hidden prompt, and writes sosie.yml. It starts nothing.
To add another one, write it under sources: in sosie.yml.
`,
  mcp: `sosie mcp

The MCP server, over stdio, for every Sosie that is running on this machine. Your assistant starts
it, not you. Start Sosie first, in your own terminal.

  { "mcpServers": { "sosie": { "command": "npx", "args": ["@sosie/cli", "mcp"] } } }
`,
  scan: `sosie scan <path>...

Searches files and folders for real values that Sosie has faked on this machine, and prints the
file, the line and the field. It never prints the value.

  sosie scan ~/.claude/projects

It cannot find a value that Sosie has not faked, a text of more than four words, or a value too
common to tell apart: under four characters, or a number under six digits.

Exits with 0 when it finds nothing, 1 when it finds a real value, 2 when it could not scan.
`,
}
/** Other words for a command that people try. */
const ALIASES: Record<string, string> = { serve: 'start', run: 'start', up: 'start' }

/** What earlier versions read, and what in sosie.yml says it now. */
const GONE_VARIABLES: Record<string, string> = {
  SOSIE_UPSTREAM: "a source's upstream: upstream: ${SOSIE_UPSTREAM} reads it",
  SOSIE_UPSTREAM_HEADERS: "a source's headers",
  SOSIE_OPENAPI: "a source's schema",
  SOSIE_GRAPHQL_SCHEMA: "a source's schema, with kind: graphql",
}
const GONE_FLAGS: Record<string, string> = {
  port: 'set port under a source',
  host: 'set host',
  rules: 'write pass and format',
  'max-rows': 'set max-rows',
  timeout: 'set timeout',
}

class Exit extends Error {
  constructor(
    readonly code: number,
    message = '',
  ) {
    super(message)
  }
}

async function main(argv: string[]): Promise<void> {
  for (const arg of argv) {
    // Never repeated: it holds a password, and what is on the screen may be read or recorded.
    if (holdsCredentials(arg)) {
      throw new Exit(2, fail('A connection string is never an argument: it is in your shell history now, where an agent can read it.\n    Take it out of there, then run sosie and paste it at the hidden prompt.'))
    }
    // A flag of an earlier version, and the first many try: said where it is, not refused as unknown.
    const flag = /^--([a-z-]+)(=|$)/.exec(arg)?.[1]
    if (flag && GONE_FLAGS[flag]) throw new Exit(2, fail(`There is no --${flag}: ${GONE_FLAGS[flag]} in sosie.yml.`))
  }
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
    })
  } catch (error) {
    const option = argv.find((arg) => /^-./.test(arg) && !['--help', '-h', '--version', '-v', '--'].includes(arg))
    if (!option) throw new Exit(2, fail((error as Error).message))
    const meant = suggest(option.replace(/=.*/s, ''), ['--help', '--version'])
    throw new Exit(2, fail(`There is no option ${option.replace(/=.*/s, '')}.${meant ? ` Did you mean ${meant}?` : ''} See sosie --help.`))
  }
  const { values, positionals } = parsed
  if (values.version || positionals[0] === 'version') return void process.stdout.write(`${VERSION}\n`)
  const [first, ...rest] = positionals
  const asked = first === 'help' ? rest[0] : first
  const command = asked === undefined ? undefined : (ALIASES[asked] ?? asked)
  if (command !== undefined && !HELP[command]) {
    const meant = suggest(command, Object.keys(HELP))
    // Quoted only when it looks like a word: anything else may hold a secret.
    const said = /^[\w-]{1,40}$/.test(command) ? `There is no command ${command}.` : 'That is no command.'
    throw new Exit(2, fail(`${said}${meant ? ` Did you mean sosie${meant === 'start' ? '' : ` ${meant}`}?` : ''} See sosie --help.`))
  }
  if (values.help || first === 'help') return void process.stdout.write(command ? HELP[command]! : USAGE)
  if (command === 'mcp') return mcp()
  if (command === 'scan') return scanCommand(rest)
  if (command === 'init') return void (await initCommand())
  return start()
}

/** A connection string, whole or in SQL Server's words, or a URL with a password in it. */
function holdsCredentials(given: string): boolean {
  const arg = given.replace(/^--?[a-z-]+=/i, '')
  return (
    /^[a-z][a-z0-9+.-]*:\/\/[^/]*@/i.test(arg) ||
    /^(jdbc:)?(postgres(ql)?|mysql|mongodb(\+srv)?|sqlserver|mssql):/i.test(arg) ||
    /^[^\s/:@]+:[^\s@]+@[^\s@]/.test(arg) ||
    /(^|[;\s])(password|pwd)\s*=/i.test(arg)
  )
}

/* sosie init */

const FILE = 'sosie.yml'

const EXAMPLE = `  sources:
    shop:
      upstream: \${SHOP_URL}     # set SHOP_URL in your terminal, never here
`

/**
 * Write sosie.yml with its first source. Starting, the string typed is kept in `typed`, for this run only; false when
 * the sample was asked for instead, and nothing written.
 */
async function initCommand(typed?: Record<string, string>): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new Exit(2, `${fail('sosie init asks for the first source at a hidden prompt: run it in a terminal, or write sosie.yml yourself:')}\n\n${EXAMPLE}`)
  }
  try {
    const written = await init(resolve(FILE), { input: process.stdin, output: process.stdout }, sources, { sample: !!typed })
    if (!written) return false
    if (typed) typed[written.variable] = written.value
    else process.stdout.write('    Start Sosie with npx @sosie/cli.\n')
    return true
  } catch (error) {
    if (error instanceof ConfigError) throw new Exit(1, error.problems.map(fail).join('\n'))
    throw new Exit(2, fail((error as Error).message))
  }
}

/** The sample database, PGlite fetched first where it is not there yet and may be. */
async function openSample(home: string): Promise<Sample> {
  try {
    if (!downloaded(home)) {
      process.stdout.write(`\n  The sample runs on PGlite, a Postgres inside Node: ${PGLITE_SIZE} from npm, once, kept in ${sampleHome(home)}.\n`)
      const answer = await prompt('  Download it? (Y/n) ', process.stdin, process.stdout)
      if (!/^(y(es)?)?$/i.test(answer)) throw new Exit(1, fail('Nothing downloaded.'))
      process.stdout.write('  Downloading it…\n')
      await download(home)
    }
    process.stdout.write(`${ok('A sample shop, in memory: every person in it is made up. Nothing is written to this folder.')}\n`)
    return await startSample(home)
  } catch (error) {
    if (error instanceof Exit) throw error
    throw new Exit(1, fail((error as Error).message))
  }
}

/** The first look: a query's rows as the database holds them, then as Sosie answers it. */
async function firstLook(real: string[][], plan: Plan, running: Running): Promise<string[]> {
  const query = plan.source.tools!.find((tool) => tool.name === 'query')!
  const { rows } = (await query.run({ sql: FIRST_LOOK }, running)) as { rows: Record<string, unknown>[] }
  const faked = rows.map((row) => Object.values(row).map(String))
  const widths = [...real, ...faked].reduce((all, row) => row.map((value, i) => Math.max(all[i] ?? 0, value.length)), [] as number[])
  const table = (some: string[][]) => some.map((row) => `    ${row.map((value, i) => value.padEnd(widths[i]!)).join('  ')}`.trimEnd())
  return ['  One query, twice:', '', ...FIRST_LOOK.split('\n').map((line) => `    ${line}`), '', '  In the database:', ...table(real), '', '  What your agent sees:', ...table(faked), '']
}

/* sosie */

/** A source of sosie.yml, its upstream read and its kind's source found. */
interface Plan {
  config: SourceConfig
  source: Source
  upstream: URL
  headers: Record<string, string>
}

async function start(): Promise<void> {
  // Without a sosie.yml, or one that names no sources, its first source is asked for, then Sosie starts with it.
  const file = resolve(FILE)
  const home = sosieHome()
  const typed: Record<string, string> = {}
  let sample: Sample | undefined
  if (!existsSync(file) || noSources(file)) {
    if (!process.stdin.isTTY) {
      const why = existsSync(file) ? 'sosie.yml names no sources.' : 'There is no sosie.yml here.'
      const hint = process.env.SOSIE_UPSTREAM ? '\n  SOSIE_UPSTREAM is set: upstream: ${SOSIE_UPSTREAM} reads it.\n' : ''
      throw new Exit(2, `${fail(`${why} Run sosie init in a terminal, or write it:`)}\n\n${EXAMPLE}${hint}`)
    }
    if (!(await initCommand(typed))) {
      sample = await openSample(home)
      typed[SAMPLE_VARIABLE] = sample.url
    }
  }

  let config: Config
  try {
    config = readConfig(sample ? SAMPLE_CONFIG : readFileSync(file, 'utf8'), file, sources)
  } catch (error) {
    if (error instanceof ConfigError) throw new Exit(1, error.problems.map(fail).join('\n'))
    throw error
  }
  // A variable an earlier version read, left set, is told; not one sosie.yml reads, as upgrading says to.
  const read = variablesOf(config)
  const notes = Object.entries(GONE_VARIABLES)
    .filter(([name]) => process.env[name] && !read.includes(name))
    .map(([name, now]) => `${name} is not read any more: sosie.yml says it, as ${now}.`)

  const values = await readVariables(config, typed)
  const plans = planSources(config, values)
  // The sample has no file, and sends nothing.
  if (!sample) await askToSend(file, plans)
  // Read before this one is among them: an agent that asks over MCP for a name two Sosies have gets neither.
  const twice = alreadyRunning(home).filter((r) => plans.some((p) => p.config.name === r.name))

  const connections: Connection[] = []
  const closeAll = async () => {
    for (const connection of connections) await connection.close().catch(() => {})
    await sample?.close()
  }
  let stopping = false
  const renewal = renewer(plans, connections, values, () => stopping)
  for (const [i, plan] of plans.entries()) {
    try {
      connections.push(await plan.source.connect(plan.upstream, { ...optionsOf(plan), ...renewal(i) }))
    } catch (error) {
      await closeAll()
      const again = plan.config.upstream in typed ? `\n    Nothing is lost: sosie.yml names only ${plan.config.upstream}. Run sosie again, and paste the right string.` : ''
      throw new Exit(1, `${fail(`${plan.config.name}: ${(error as Error).message}`)}${again}`)
    }
  }

  const rules: SourceRules[] = []
  const problems: string[] = []
  // The top's rules each source holds, its own rules right or wrong: one that no source holds is told with the rest.
  const held: Set<string>[] = []
  plans.forEach((plan, i) => {
    const connection = connections[i]!
    try {
      rules.push(rulesFor(connection.schema, { own: plan.config.rules, shared: config.rules, file: FILE, source: plan.config.name, learns: !!connection.learns }))
      held.push(rules.at(-1)!.applied)
    } catch (error) {
      if (!(error instanceof RulesError)) throw error
      problems.push(...error.problems)
      if (error.applied) held.push(error.applied)
    }
  })
  problems.push(...unheldRules(config.rules, held, FILE, connections.flatMap((c) => c.schema.entities.flatMap((e) => [`${e.id}.*`, ...e.fields.map((f) => f.id)]))))
  if (problems.length) {
    await closeAll()
    throw new Exit(1, problems.map(fail).join('\n'))
  }

  const store = Store.open(storeDir(sample ? sampleHome(home) : home))
  const fakers = plans.map((_, i) => createFaker({ schema: connections[i]!.schema, rules: rules[i]!, store }))

  // What sosie mcp reads: written once every endpoint listens, and again as a source that learns its fields meets them.
  const startedAt = Date.now()
  const schemas = connections.map((c) => c.schema)
  const addresses: string[] = []
  let rewrite: NodeJS.Timeout | undefined
  const entry = () => {
    const running: Running[] = plans.map((plan, i) => {
      const passing = new Set([...rules[i]!.pass, ...schemas[i]!.entities.flatMap((e) => e.fields.filter((f) => fakers[i]!.passes(f)).map((f) => f.id))])
      return { name: plan.config.name, kind: plan.source.kind, address: addresses[i]!, schema: withReferences(schemas[i]!, rules[i]!), passing: [...passing] }
    })
    writeRunning(home, running, process.pid, startedAt)
  }
  const learned = (i: number) => (schema: Schema) => {
    schemas[i] = schema
    rewrite ??= setTimeout(() => {
      rewrite = undefined
      if (!stopping && addresses.length) entry()
    }, 200)
  }

  let endpoints: Endpoint[]
  try {
    endpoints = await serveAll(
      plans.map((plan, i) => ({
        name: plan.config.name,
        port: plan.config.port,
        listen: (port: number) => connections[i]!.serve({ host: plan.config.host, port }, fakers[i]!, connections[i]!.learns ? learned(i) : undefined),
      })),
    )
  } catch (error) {
    store.close()
    await closeAll()
    throw new Exit(1, fail((error as Error).message))
  }
  // Ctrl+C, a kill, or the terminal closing: each stops Sosie and leaves no running/ file behind, from before
  // the file is written and the addresses printed, so a client that starts on an address can stop it too.
  const stopped = new Promise<void>((done) => {
    const stop = async () => {
      stopping = true
      clearTimeout(rewrite)
      clearRunning(home)
      for (const endpoint of endpoints) await endpoint.close()
      await closeAll()
      store.close()
      done()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    process.once('SIGHUP', stop)
  })
  addresses.push(...endpoints.map((e) => e.address))
  entry()

  const width = Math.max(...plans.map((p) => p.config.name.length))
  // Fields each source has: a rule kept for fields a source may meet later passes none yet.
  const passing = [...new Set(rules.flatMap((_, i) => schemas[i]!.entities.flatMap((e) => e.fields.filter((f) => fakers[i]!.passes(f)).map((f) => f.id))))]
  const hosts = [...new Set(plans.map((p) => p.config.host))].filter((host) => !loopback(host))
  // A source holding a rule whose field it does not know yet, its own or one of the top's no source knows, says why
  // such a rule may never apply.
  const unknown = (r: SourceRules) => r.warnings.length > 0 || [...r.kept].some((id) => !rules.some((o) => o.applied.has(id) && !o.kept.has(id)))
  const whyUnmet = plans.flatMap((plan, i) => (connections[i]!.whyUnmet && unknown(rules[i]!) ? [`${plan.config.name}: ${connections[i]!.whyUnmet}`] : []))
  const lines = [
    '',
    ...plans.map((plan, i) => ok(`${plan.config.name.padEnd(width)}  ${connections[i]!.label}, read-only: ${connections[i]!.summary}`)),
    ok(`Every value is faked. Booleans and enum labels are only shuffled, so one may come back as it is`),
    ...(passing.length ? [ok(`${passing.length === 1 ? 'One field passes' : `${passing.length} fields pass`} unchanged: ${passing.slice(0, 8).join(', ')}${passing.length > 8 ? `, and ${passing.length - 8} more` : ''}`)] : []),
    ...plans.flatMap((plan, i) => connections[i]!.warnings.map((w) => warn(`${plan.config.name}: ${w}`))),
    ...rules.flatMap((r) => r.warnings).map(warn),
    ...unmetRules(rules, FILE).map(warn),
    ...whyUnmet.map(warn),
    ...notes.map(warn),
    ...twice.map((r) => warn(`Another Sosie serves a source named ${r.name}, at ${r.address}. sosie mcp cannot tell the two apart: stop one${sample ? '' : ', or rename this one in sosie.yml'}.`)),
    ...hosts.map((host) => warn(`Listening on ${host}, with no password: anyone who can reach it can query the fakes and filter on the real values.`)),
    '',
    ...(sample ? await firstLook(sample.rows, plans[0]!, readRunning(home).find((r) => r.address === addresses[0])!) : []),
    ...columns([
      ...plans.map((plan, i): [string, string] => [`${plan.config.name}:`, endpoints[i]!.address]),
      ['Claude Code:', 'claude plugin marketplace add monkilabs/sosie'],
      ['', 'claude plugin install sosie@sosie'],
      ['Any MCP client:', 'npx @sosie/cli mcp'],
      ...(sample ? ([['Your own data:', 'stop Sosie with Ctrl+C, and start it again with a connection string']] as [string, string][]) : []),
    ]),
    '',
  ]
  process.stdout.write(lines.join('\n') + '\n')
  await stopped
}

/** The sources other Sosies serve on this machine. */
function alreadyRunning(home: string): Running[] {
  try {
    return readRunning(home)
  } catch {
    return []
  }
}

/**
 * Whether sosie.yml has no sources key and nothing else wrong, so that its first source is still to be written. One
 * with something else wrong (a sources key misspelt) is told when it is read, never written a second.
 */
function noSources(file: string): boolean {
  try {
    readConfig(readFileSync(file, 'utf8'), file, sources)
    return false
  } catch (error) {
    return error instanceof ConfigError && error.unwritten
  }
}

/** Every variable sosie.yml names: from the terminal's environment, or asked for at a hidden prompt. Never echoed. */
async function readVariables(config: Config, typed: Record<string, string>): Promise<Record<string, string>> {
  const values: Record<string, string> = {}
  const missing: string[] = []
  for (const name of variablesOf(config)) {
    const value = typed[name] ?? process.env[name]
    if (value) values[name] = value
    else missing.push(name)
  }
  if (!missing.length) return values
  if (!process.stdin.isTTY) {
    const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(', ')} and ${missing.at(-1)}`
    throw new Exit(2, fail(`Set ${list}, which sosie.yml names, in the terminal Sosie starts in, or start it in a terminal to type ${missing.length === 1 ? 'it' : 'them'}.`))
  }
  for (const name of missing) {
    try {
      values[name] = await hiddenPrompt(`  ${name} is not set in this terminal. Its value (hidden): `, process.stdin, process.stdout)
    } catch (error) {
      throw new Exit(2, fail((error as Error).message))
    }
  }
  return values
}

/**
 * A source that sends a variable it has not sent to its upstream before, as sosie.yml now says, is asked about before
 * anything is sent: an agent may edit sosie.yml, and have a header carry another of the terminal's variables, or send
 * one to a host another variable holds. Once allowed, this machine remembers it; without a terminal, Sosie stops.
 */
async function askToSend(file: string, plans: Plan[]): Promise<void> {
  const home = sosieHome()
  const asked = unallowed(home, file, plans.map((p) => p.config))
  if (!asked.length) return
  let count = 0
  const lines = asked.map((config) => {
    const plan = plans.find((p) => p.config === config)!
    const sent = Object.entries(config.headers).flatMap(([header, template]) => {
      const names = headerVariables(template)
      count += names.length
      return names.length ? [`${names.join(' and ')}, in ${header}`] : []
    })
    return `    ${config.name} sends ${sent.join('; ')}, to ${labelOf(plan.upstream)} (${config.upstream}).`
  })
  const what = 'sosie.yml has a source send a variable it has not sent to its upstream before'
  if (!process.stdin.isTTY) throw new Exit(2, [fail(`${what}, and there is no terminal to ask in. Start Sosie in a terminal once to allow it:`), ...lines].join('\n'))
  process.stdout.write(`${[warn(`${what}:`), ...lines].join('\n')}\n`)
  let answer: string
  try {
    answer = await prompt(`  Send ${count === 1 ? 'it' : 'them'}? (y/N) `, process.stdin, process.stdout)
  } catch (error) {
    throw new Exit(2, fail((error as Error).message))
  }
  if (!/^y(es)?$/i.test(answer)) throw new Exit(1, fail('Nothing sent.'))
  allow(home, file, plans.map((p) => p.config))
}

/** Each source's upstream read, its kind's source found, its headers' variables filled in: every problem at once. */
function planSources(config: Config, values: Record<string, string>): Plan[] {
  const plans: Plan[] = []
  const problems: string[] = []
  for (const source of config.sources) {
    let upstream: URL
    let kind: Source
    try {
      upstream = upstreamUrl(values[source.upstream]!)
    } catch (error) {
      // Never the value: it may hold a credential.
      problems.push(`${FILE}: sources.${source.name}: ${source.upstream}: ${(error as Error).message.replace(/^That is/, 'it is')}`)
      continue
    }
    try {
      kind = sourceFor(upstream, source.kind, sources)
    } catch (error) {
      problems.push(`${FILE}: sources.${source.name}: ${(error as Error).message}`)
      continue
    }
    problems.push(...settingsProblems(source, kind, FILE))
    const headers = Object.fromEntries(Object.entries(source.headers).map(([name, template]) => [name, interpolate(template, values)]))
    plans.push({ config: source, source: kind, upstream, headers })
  }
  if (problems.length) throw new Exit(1, problems.map(fail).join('\n'))
  return plans
}

/**
 * A token that expires mid-run: when a source's API answers 401, the variables its headers read are asked for again at
 * a hidden prompt, each kept with Enter, and every source whose headers read one sends the new value from then on, so
 * Sosie keeps running, and keeps what it has learned. Only in a terminal, one prompt at a time; never while stopping.
 */
function renewer(plans: Plan[], connections: Connection[], values: Record<string, string>, stopping: () => boolean) {
  const namesOf = (plan: Plan) => [...new Set(Object.values(plan.config.headers).flatMap(headerVariables))]
  const headersOf = (plan: Plan, read: Record<string, string>) =>
    Object.fromEntries(Object.entries(plan.config.headers).map(([name, template]) => [name, interpolate(template, read)]))
  const say = (line: string) => process.stdout.write(`${line}\n`)
  let asking = false
  let closed = false
  const renew = async (i: number) => {
    if (asking || closed || stopping()) return
    asking = true
    const plan = plans[i]!
    const names = namesOf(plan)
    try {
      say(warn(`${plan.config.name}: the API answered 401: a value its headers send may have expired.`))
      const typed: Record<string, string> = {}
      for (const name of names) {
        const value = await hiddenPrompt(`  ${name}, a new value (hidden), or Enter to keep it: `, process.stdin, process.stdout)
        if (value) typed[name] = value
      }
      const renewed = Object.keys(typed)
      if (!renewed.length) return say(`  ${plan.config.name} sends ${and(names)} as before.`)
      const read = { ...values, ...typed }
      const changed = plans.filter((p) => namesOf(p).some((name) => renewed.includes(name)))
      // Each checked before any is renewed: a value that is no valid header renews nothing.
      for (const p of changed) upstreamHeaders(headersOf(p, read))
      for (const p of changed) {
        p.headers = headersOf(p, read)
        connections[plans.indexOf(p)]!.renew?.(p.headers)
      }
      Object.assign(values, typed)
      say(ok(`${and(renewed)} renewed: ${and(changed.map((p) => p.config.name))} ${changed.length === 1 ? 'sends' : 'send'} the new value from now on.`))
    } catch (error) {
      const message = (error as Error).message
      // Ctrl+C at the prompt stops Sosie, as it does anywhere else; a terminal that closed is asked nothing again.
      if (message === 'Cancelled.') process.kill(process.pid, 'SIGINT')
      else if (message === 'No input.') closed = true
      else say(fail(`${message} ${plan.config.name} sends ${and(names)} as before.`))
    } finally {
      asking = false
    }
  }
  return (i: number) => (process.stdin.isTTY && namesOf(plans[i]!).length ? { unauthorized: () => void renew(i) } : {})
}

/** 'A', 'A and B', 'A, B and C'. */
const and = (items: string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

const optionsOf = (plan: Plan) => ({
  maxRows: plan.config.maxRows,
  statementTimeout: plan.config.timeout * 1000,
  headers: plan.headers,
  ...(plan.config.schema && { schema: plan.config.schema }),
  ...(plan.config.refuse && { refuse: plan.config.refuse }),
})

/* sosie mcp */

/** Set once the MCP server serves: it runs on stdio until its client closes, so main's end is not the process's. */
let serving = false

async function mcp(): Promise<void> {
  serving = true
  const home = sosieHome()
  await serveMcp({
    version: VERSION,
    tools: sources.flatMap((s) => (s.tools ?? []).map((tool) => ({ kind: s.kind, tool }))),
    running: async () => readRunning(home),
    transport: new StdioServerTransport(),
  })
}

/* sosie scan */

/** Where a value came from, in words: 'email fields', 'computed values', or the field, 'users.api_key'. */
const placeOf = (domain: string) => domain.replace(/^format:(.*)$/, '$1 fields').replace(/^computed:.*$/, 'computed values')

async function scanCommand(paths: string[]): Promise<void> {
  if (!paths.length) throw new Exit(2, fail('Which files or folders? For example: sosie scan ~/.claude/projects'))
  for (const path of paths) if (!existsSync(path)) throw new Exit(2, fail(`No such file or folder: ${path}`))
  const home = sosieHome()
  const dirs = storeDirs(home)
  if (!dirs.length) {
    const why = storeDirs(sampleHome(home)).length ? 'Sosie has only run on the sample here, and its people are made up' : 'Sosie has not faked any value on this machine'
    throw new Exit(2, fail(`Nothing to look for yet: ${why}. Start it on your own database or API, query it, and scan again.`))
  }
  const stores = dirs.map((dir) => Store.open(dir, { create: false }))
  // A folder of transcripts takes minutes: a terminal sees how far it is, and a script nothing of it.
  let shown = 0
  const progress = (files: number) => {
    if (!process.stderr.isTTY || Date.now() - shown < 200) return
    shown = Date.now()
    process.stderr.write(`\r  Scanning file ${files} …`)
  }
  const result = await scan(
    paths.map((p) => resolve(p)),
    stores.map((s) => s.scanIndex()),
    ({ files }) => progress(files),
  )
  if (shown) process.stderr.write('\r\u001b[K')
  for (const store of stores) store.close()

  if (!result.files) throw new Exit(2, fail('Nothing was scanned: there is no text file there.'))
  const files = `${result.files} ${result.files === 1 ? 'file' : 'files'}`
  for (const f of result.findings) process.stdout.write(`${found(`${f.file}:${f.line}`)}  a real value from ${placeOf(f.domain)}\n`)
  if (result.findings.length) {
    const n = result.findings.length
    process.stdout.write(`  ${n} real ${n === 1 ? 'value' : 'values'} found in ${files}.\n`)
    throw new Exit(1)
  }
  process.stdout.write(`${ok(`No real values found in ${files}.`)}\n`)
}

/**
 * End with this exit code by letting the event loop run dry, never by process.exit() alone: that joins V8's worker
 * threads while one may be waiting on the main thread, and can hang there for good (nodejs/node#54918). A command
 * that left a handle open would keep running, so after a second process.exit() ends it all the same.
 */
function end(code: number): void {
  process.exitCode = code
  setTimeout(() => process.exit(code), 1000).unref()
}

main(process.argv.slice(2)).then(
  () => {
    // By the command parsed, not by the first argument: `sosie -v mcp` is the version, `sosie mcp` serves.
    if (!serving) end(0)
  },
  (error) => {
    if (error instanceof Exit) {
      if (error.message) process.stderr.write(`${error.message}\n`)
      return end(error.code)
    }
    process.stderr.write(`${fail((error as Error).stack ?? String(error))}\n`)
    end(1)
  },
)
