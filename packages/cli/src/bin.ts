#!/usr/bin/env node
/**
 * What `sosie` runs: it loads the CLI, or says which Node Sosie needs on one too old to load it. Such a Node stops at
 * a module it does not have, such as node:sqlite, before a line of cli.ts runs, so only a file that imports nothing
 * can say so. An older Node that loads the CLI all the same runs it.
 */
const NEEDS = 24

try {
  await import('./cli.js')
} catch (error) {
  if (Number(process.versions.node.split('.')[0]) >= NEEDS) throw error
  // On one line, as the plugin's hook passes on the last. 2, as for a scan that could not run: 1 says it found something.
  process.stderr.write(`  ✗ Sosie needs Node ${NEEDS} or later, and this is Node ${process.versions.node}. Get a newer one at https://nodejs.org\n`)
  process.exitCode = 2
}
