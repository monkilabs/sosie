#!/usr/bin/env node
/**
 * The version listed in the MCP Registry: `<mcp-publisher> publish`, as CI's release job runs it once npm serves every
 * package. The registry reads @sosie/cli from npm itself, which may not serve it the version yet, though it serves the
 * job: the registry's refusal then says it is worth retrying (`"retryable":true`), and after how long. So it publishes
 * again after that long, SOSIE_RELEASE_POLL_MS in its place when set, for up to SOSIE_RELEASE_WAIT_MS (10 minutes).
 * Any other refusal stops it at once.
 */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const [publisher] = process.argv.slice(2)
if (!publisher) {
  console.error('  ✗ Name the mcp-publisher to run: node scripts/mcp-registry.mjs ./mcp-publisher')
  process.exit(2)
}
const WAIT = Number(process.env.SOSIE_RELEASE_WAIT_MS || 10 * 60_000)

/** One publish, what it prints shown as it comes and kept. */
function publish() {
  return new Promise((resolve) => {
    const child = spawn(publisher, ['publish'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    child.stdout.on('data', (chunk) => {
      process.stdout.write(chunk)
      said += chunk
    })
    child.stderr.on('data', (chunk) => {
      process.stderr.write(chunk)
      said += chunk
    })
    child.on('error', (error) => resolve({ status: null, said: String(error) }))
    child.on('close', (status) => resolve({ status, said }))
  })
}

const since = Date.now()
for (;;) {
  const { status, said } = await publish()
  if (status === 0) break
  if (!/"retryable"\s*:\s*true/.test(said)) process.exit(status || 1)
  const seconds = Number(/"retryAfterSeconds"\s*:\s*(\d+)/.exec(said)?.[1] ?? 15)
  const after = Number(process.env.SOSIE_RELEASE_POLL_MS || seconds * 1000)
  if (Date.now() - since + after > WAIT) {
    console.error(`  ✗ The MCP Registry still refuses the version, after ${Math.round((Date.now() - since) / 1000)} s. Re-running the job lists it.`)
    process.exit(1)
  }
  console.log(`  … The MCP Registry says to try again, in ${Math.round(after / 1000)} s.`)
  await sleep(after)
}
