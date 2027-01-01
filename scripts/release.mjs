#!/usr/bin/env node
/**
 * Every package published, as one release. CI's release job runs it once a release's pull request merges
 * (scripts/release-plan.mjs says when); npm run release runs it by hand, from a checkout of the release's commit.
 *
 * - On the Node the packages need, or not at all: an older one fails the tests on what it prints, not on the code.
 * - After every check, as CI runs them. With --checked it runs none: CI's release job passes it, after every other
 *   job of the run passed on the same commit.
 * - One package at a time, in the order the workspaces list them, the core first and the CLI last, each after every
 *   package it depends on. One that fails stops the rest.
 * - The CLI only once npm serves every other package: its publish makes the version the latest, which npx @sosie/cli
 *   takes at once, and cannot install while npm lacks one the CLI needs.
 * - A package already on npm at this version is passed over, so running it again after a stop finishes the release.
 *   So is one npm took before but does not serve yet: npm refuses to take it again, with a 409.
 * - It ends once npm serves every package it published: lists the version, and has its archive. npm takes minutes to
 *   list a version it took, and until then says it has none: so does the MCP Registry, which CI lists the version in
 *   next, and so would a re-run, which would publish it again. The archive can come minutes later still, as 0.9.1's
 *   core did, and until then npm install fails with a 404. It asks every SOSIE_RELEASE_POLL_MS (15 s), and gives up
 *   after SOSIE_RELEASE_WAIT_MS (10 minutes), before the CLI and again after it.
 */
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const root = new URL('..', import.meta.url)
const manifest = (dir) => JSON.parse(readFileSync(new URL(`${dir}/package.json`, root), 'utf8'))
const { engines, workspaces } = manifest('.')
const checked = process.argv.includes('--checked')

const need = Number(/\d+/.exec(engines.node)[0])
if (Number(process.versions.node.split('.')[0]) < need) {
  console.error(`  ✗ This is Node ${process.versions.node}; the packages need ${engines.node}. Run nvm use: .nvmrc names the one CI tests.`)
  process.exit(1)
}

const npm = (args, stdio = 'inherit') => spawnSync('npm', args, { cwd: root, stdio, encoding: 'utf8' })
/**
 * Whether npm serves the package at this version, as npm install and the MCP Registry would find it: it lists the
 * version, and its archive downloads, whole. npm pack is told to ask the registry, as an older npm takes the archive
 * from its own cache, where npm publish left it; and to take a version this new, whatever release age the settings of
 * whoever releases by hand ask for.
 */
const served = (name, version) =>
  npm(['view', `${name}@${version}`, 'version'], 'pipe').stdout?.trim() === version &&
  npm(['pack', `${name}@${version}`, '--dry-run', '--prefer-online', '--min-release-age=0'], 'pipe').status === 0
const POLL = Number(process.env.SOSIE_RELEASE_POLL_MS || 15_000)
const WAIT = Number(process.env.SOSIE_RELEASE_WAIT_MS || 10 * 60_000)
const again = checked ? 'Re-running the job' : 'npm run release again'
/** What npm says, in a 409 or an older 403, of a version it took already. */
const TAKEN = /cannot publish over (the )?previously (staged|published) version/i

/**
 * npm publish, its errors shown as they come and kept, to tell npm's refusal of a version it took already. Its input
 * and output stay the terminal's, where npm asks for a one-time password by hand.
 */
function publish(dir) {
  return new Promise((resolve) => {
    const child = spawn('npm', ['publish', '--workspace', dir], { cwd: root, stdio: ['inherit', 'inherit', 'pipe'] })
    let errors = ''
    child.stderr.on('data', (chunk) => {
      process.stderr.write(chunk)
      errors += chunk
    })
    child.on('error', (error) => resolve({ status: null, errors: String(error) }))
    child.on('close', (status) => resolve({ status, errors }))
  })
}

/** What npm took in this run, or in one before it; each `served` once npm was seen to serve it. */
const published = []

/** Until npm serves every package published so far, or the release stops: it gives up WAIT after it began to ask. */
async function untilServed() {
  const since = Date.now()
  for (const taken of published) {
    const { name, version } = taken
    let said = false
    while (!(taken.served ||= served(name, version))) {
      const waited = Math.round((Date.now() - since) / 1000)
      if (Date.now() - since >= WAIT) {
        console.error(
          `  ✗ npm does not serve ${name}@${version} yet, after ${waited} s of waiting. ${again}, once\n` +
            `    npm view ${name}@${version} answers, finishes the release.`,
        )
        process.exit(1)
      }
      if (!said) console.log(`  … waiting for npm to serve ${name}@${version}`)
      said = true
      await sleep(POLL)
    }
  }
}

if (!checked && npm(['run', 'check']).status !== 0) {
  console.error('  ✗ A check failed: nothing was published.')
  process.exit(1)
}

for (const dir of workspaces) {
  const { name, version } = manifest(dir)
  if (served(name, version)) {
    console.log(`  ✓ ${name}@${version} is on npm already`)
    continue
  }
  if (name === '@sosie/cli') await untilServed()
  // By hand, npm asks in the terminal for a one-time password, one package at a time; CI's OIDC token needs none.
  const { status, errors } = await publish(dir)
  if (status !== 0 && TAKEN.test(errors)) console.log(`  ✓ ${name}@${version} is on npm already: npm took it before, and does not serve it yet`)
  else if (status !== 0) {
    console.error(`  ✗ ${name}@${version} was not published, nor those after it. ${again} publishes the rest.`)
    process.exit(1)
  } else console.log(`  ✓ ${name}@${version} published`)
  published.push({ name, version })
}

if (published.length) {
  await untilServed()
  console.log(`  ✓ npm serves every package at ${published[0].version}`)
}
