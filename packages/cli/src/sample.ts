import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { SEED } from './sample-data.js'
import type { SampleMessage, SampleTask } from './sample-worker.js'

/**
 * PGlite, a Postgres built to run inside Node: the sample's database. Not a dependency, as it would add a third to
 * every install: npm fetches this version, by this hash, once somebody asks for the sample.
 */
const PGLITE = {
  name: '@electric-sql/pglite',
  version: '0.5.4',
  integrity: 'sha512-yYZUyyXrHU7tPlCjwZQJ6hIG9DscdCCn7Uk0mYKwC1FeHX286AbcmFveMiRBEak8e9iPupjsoVImN3yJZVed2g==',
}
export const PGLITE_SIZE = '10 MB'

/** What sosie.yml would say of the sample. */
export const SAMPLE_VARIABLE = 'SAMPLE_URL'
export const SAMPLE_CONFIG = `sources:
  shop:
    upstream: \${${SAMPLE_VARIABLE}}
    pass:
      - orders.status
`

export interface Sample {
  /** Its connection string. */
  url: string
  /** What the first look's query returns from the database itself. */
  rows: string[][]
  close(): Promise<void>
}

/** The sample's own folder: what it downloads, and its own store, so its people are no real values of yours to scan for. */
export const sampleHome = (home: string) => join(home, 'sample')

const packageDir = (home: string) => join(sampleHome(home), 'node_modules', ...PGLITE.name.split('/'))

/** Whether the version of PGlite the sample runs on is downloaded. */
export function downloaded(home: string): boolean {
  try {
    return JSON.parse(readFileSync(join(packageDir(home), 'package.json'), 'utf8')).version === PGLITE.version
  } catch {
    return false
  }
}

/** Fetch PGlite with npm, which knows the machine's registry and proxy: the one version, checked by its hash, no script run. */
export async function download(home: string): Promise<void> {
  const dir = sampleHome(home)
  const { name, version, integrity } = PGLITE
  const dependencies = { [name]: version }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'sosie-sample', private: true, dependencies }))
  writeFileSync(
    join(dir, 'package-lock.json'),
    JSON.stringify({
      name: 'sosie-sample',
      lockfileVersion: 3,
      packages: {
        '': { name: 'sosie-sample', dependencies },
        [`node_modules/${name}`]: { version, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`, integrity },
      },
    }),
  )
  const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error']
  // npx says where its npm is, and what it runs as: the folder and scope it was called for are not this install's.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_(global|location|local_prefix|prefix|workspaces?|package|call)$/i.test(key)))
  const npm = process.env.npm_execpath
  const child =
    npm && /npm-cli\.[cm]?js$/.test(npm)
      ? spawn(process.execPath, [npm, ...args], { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'] })
      : spawn('npm', args, { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'], shell: process.platform === 'win32' })
  let said = ''
  child.stderr.on('data', (d) => (said += d))
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT' ? new Error('The sample is fetched with npm, and there is no npm here.') : error))
    child.on('close', resolve)
  })
  if (code !== 0 || !downloaded(home)) throw new Error(`npm could not fetch PGlite.${said.trim() ? `\n${said.trim().replace(/^/gm, '    ')}` : ''}`)
}

/** Start the sample database, in memory: nothing of it is left once Sosie stops, but a copy to start the next from. */
export async function startSample(home: string): Promise<Sample> {
  const module = pathToFileURL(join(packageDir(home), 'dist', 'index.js')).href
  const file = join(sampleHome(home), 'shop.tar.gz')
  // Making the shop takes 3 s, starting a copy of it 0.3 s: it is made once, on a worker that ends with it.
  const made = join(sampleHome(home), 'shop.sql')
  const current = `-- PGlite ${PGLITE.version}\n${SEED}`
  if (!existsSync(file) || !existsSync(made) || readFileSync(made, 'utf8') !== current) {
    const { worker, message } = await run({ module })
    await worker.terminate()
    writeFileSync(`${file}.${process.pid}`, (message as { copy: Uint8Array }).copy)
    renameSync(`${file}.${process.pid}`, file)
    writeFileSync(made, current)
  }
  const { worker, message } = await run({ module, copy: new Uint8Array(readFileSync(file)) })
  const { port, rows } = message as { port: number; rows: string[][] }
  return { url: `postgres://sosie_reader@127.0.0.1:${port}/shop`, rows, close: async () => void (await worker.terminate()) }
}

/** Start the worker, and wait for the one message it posts. */
function run(task: SampleTask): Promise<{ worker: Worker; message: SampleMessage }> {
  const worker = new Worker(new URL('./sample-worker.js', import.meta.url), { workerData: task })
  return new Promise((resolve, reject) => {
    worker.once('message', (message: SampleMessage) => resolve({ worker, message }))
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('The sample database ended.')))
  })
}
