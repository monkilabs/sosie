import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = join(root, 'scripts', 'release.mjs')
const PLAN = join(root, 'scripts', 'release-plan.mjs')
const REGISTRY = join(root, 'scripts', 'mcp-registry.mjs')
const manifest = (dir: string) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
const { workspaces, engines } = manifest('.') as { workspaces: string[]; engines: { node: string } }

/**
 * npm run release, with an npm of the test's own on PATH that publishes nothing: it writes down each call, and fails
 * the check or a package's publish as told. `published` are the packages on npm at this version already. A package it
 * publishes, npm view serves after `lag` more asks, as npm takes minutes to serve a version it took; or never.
 * `archive` is a package whose archive npm pack finds only after `lag` asks, or never, though npm view lists it.
 * `taken` is a package npm took in an earlier run and does not serve yet: its publish is refused with npm's 409.
 */
function release({
  node,
  checked = false,
  failCheck = false,
  published = [],
  failPublish = '',
  lag = 0,
  archive,
  taken = '',
}: {
  node?: string
  checked?: boolean
  failCheck?: boolean
  published?: string[]
  failPublish?: string
  lag?: number | 'never'
  archive?: { of: string; lag: number | 'never' }
  taken?: string
} = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'sosie-npm-'))
  const log = join(bin, 'calls')
  // Each package by its folder's name, which is its name's after @sosie/: what npm view counts down before serving it,
  // and npm pack before it finds the archive.
  for (const name of published) writeFileSync(join(bin, `left-${name.split('/')[1]}`), '0')
  if (archive) writeFileSync(join(bin, `archive-${archive.of.split('/')[1]}`), String(archive.lag))
  writeFileSync(
    join(bin, 'npm'),
    `#!/bin/sh
echo "$*" >> "${log}"
case "$1" in
  run) [ "${failCheck ? 1 : 0}" = 0 ] ;;
  view)
    name="\${2%@*}"
    left="${bin}/left-\${name##*/}"
    if [ -f "$left" ]; then
      n=$(cat "$left")
      if [ "$n" = 0 ]; then echo "\${2##*@}"; elif [ "$n" != never ]; then echo $((n - 1)) > "$left"; fi
    fi
    true ;;
  pack)
    name="\${2%@*}"
    left="${bin}/archive-\${name##*/}"
    n=$(cat "$left" 2>/dev/null || echo 0)
    if [ "$n" != 0 ]; then
      [ "$n" = never ] || echo $((n - 1)) > "$left"
      echo 'npm error code E404' >&2
      exit 1
    fi ;;
  publish)
    [ "$3" != "${failPublish}" ] || exit 1
    echo "${lag}" > "${bin}/left-\${3##*/}"
    if [ "$3" = "${taken}" ]; then
      echo 'npm error code E409' >&2
      echo 'npm error 409 Conflict - PUT https://registry.npmjs.org/@sosie%2fmysql - Cannot publish over previously staged version "1.0.0".' >&2
      exit 1
    fi ;;
esac
`,
  )
  chmodSync(join(bin, 'npm'), 0o755)
  // Another Node, as the one a shell's nvm may pick: the version the script reads, the rest this one.
  const older = node ? ['--import', `data:text/javascript,Object.defineProperty(process,"versions",{value:{...process.versions,node:"${node}"}})`] : []
  const result = spawnSync(process.execPath, [...older, SCRIPT, ...(checked ? ['--checked'] : [])], {
    encoding: 'utf8',
    // npm is asked again at once, and given up on in a moment, not in minutes.
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SOSIE_RELEASE_POLL_MS: '1', SOSIE_RELEASE_WAIT_MS: '1500' },
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] }
}

/** What every release's notes end with: how to install that version. */
const install = (version: string) =>
  `## Install\n\n\`\`\`sh\nnpx @sosie/cli@${version}\n\`\`\`\n\nIn Claude Code, with Sosie's MCP server and skill:\n\n` +
  '```sh\nclaude plugin marketplace add monkilabs/sosie\nclaude plugin install sosie@sosie\n```\n'

/**
 * CI's release plan, with a git of the test's own on PATH that lists the tags given, or fails. With `before`, it runs
 * as after a push: the commit before it, 5e1d0a, has `@sosie/cli` at that version, unless `failFetch`. Without, as by
 * hand. With `tree`, the plan runs in a repository of its own, with that version and CHANGELOG; otherwise in this one.
 */
function plan({
  tags = [],
  failGit = false,
  before,
  failFetch = false,
  tree,
}: { tags?: string[]; failGit?: boolean; before?: string; failFetch?: boolean; tree?: { version: string; changelog: string } } = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'sosie-git-'))
  const listed = tags.map((tag) => `printf '0f3c1e\\trefs/tags/%s\\n' '${tag}'`).join('; ')
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh
case "$*" in
  "ls-remote --tags --refs origin") ${failGit ? "echo 'fatal: unable to access the remote' >&2; exit 128" : listed || 'true'} ;;
  "fetch --quiet --no-tags --depth=1 origin 5e1d0a") ${failFetch ? "echo 'fatal: remote error: upload-pack: not our ref 5e1d0a' >&2; exit 128" : 'true'} ;;
  "show 5e1d0a:packages/cli/package.json") echo '{ "name": "@sosie/cli", "version": "${before}" }' ;;
  *) echo "git $* was not expected" >&2; exit 2 ;;
esac
`,
  )
  chmodSync(join(bin, 'git'), 0o755)
  let script = PLAN
  if (tree) {
    const own = mkdtempSync(join(tmpdir(), 'sosie-repo-'))
    mkdirSync(join(own, 'scripts'))
    mkdirSync(join(own, 'packages', 'cli'), { recursive: true })
    script = join(own, 'scripts', 'release-plan.mjs')
    copyFileSync(PLAN, script)
    writeFileSync(join(own, 'packages', 'cli', 'package.json'), JSON.stringify({ name: '@sosie/cli', version: tree.version }))
    writeFileSync(join(own, 'CHANGELOG.md'), tree.changelog)
  }
  const notes = join(bin, 'notes.md')
  const since = before !== undefined || failFetch ? ['--since', '5e1d0a'] : []
  const result = spawnSync(process.execPath, [script, notes, ...since], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, notes: existsSync(notes) ? readFileSync(notes, 'utf8') : undefined }
}

const version = (manifest('packages/cli') as { version: string }).version
/**
 * What the script asks npm to learn whether it serves a package: the version, then the archive. From the registry, not
 * npm's cache, where the publish left the archive, and at any age, whatever the terminal's own npm settings say.
 */
const lists = (dir: string) => `view ${manifest(dir).name}@${version} version`
const downloads = (dir: string) => `pack ${manifest(dir).name}@${version} --dry-run --prefer-online --min-release-age=0`
const serves = (dir: string) => [lists(dir), downloads(dir)]
const publishes = (dir: string) => `publish --workspace ${dir}`
/** Every package but the CLI, which comes last. */
const others = workspaces.slice(0, -1)
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')

describe('npm run release', () => {
  it('stops on a Node older than the packages need, before it runs anything, and says which to use', () => {
    const result = release({ node: '22.21.1' })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`  ✗ This is Node 22.21.1; the packages need ${engines.node}. Run nvm use: .nvmrc names the one CI tests.\n`)
    expect(result.calls).toEqual([])
  })

  it('publishes nothing when a check fails', () => {
    const result = release({ failCheck: true })
    expect(result.status).toBe(1)
    expect(result.calls).toEqual(['run check'])
    expect(result.stderr).toBe('  ✗ A check failed: nothing was published.\n')
  })

  it('publishes one package at a time, in the workspaces’ order, passing over one on npm already', () => {
    const result = release({ published: ['@sosie/core'] })
    expect(result.status).toBe(0)
    const sources = others.filter((dir) => dir !== 'packages/core')
    expect(result.calls).toEqual([
      'run check',
      ...serves('packages/core'),
      ...sources.flatMap((dir) => [lists(dir), publishes(dir)]),
      // The CLI once npm serves each of them, then whether npm serves the CLI.
      lists('packages/cli'),
      ...sources.flatMap(serves),
      publishes('packages/cli'),
      ...serves('packages/cli'),
    ])
    expect(result.stdout).toContain(`  ✓ @sosie/core@${version} is on npm already\n`)
    expect(result.stdout).toMatch(new RegExp(`  ✓ npm serves every package at ${version.replaceAll('.', '\\.')}\\n$`))
  })

  // What runs after it reads npm: the MCP Registry, which refused 0.6.1 seconds after its publish, and a re-run.
  it('ends once npm serves every package it published, as npm takes minutes to serve one', () => {
    const result = release({ checked: true, lag: 3 })
    expect(result.status).toBe(0)
    const cli = `view @sosie/cli@${version} version`
    // Asked once before it publishes, then until npm serves it: three asks that find nothing, and the one that does.
    expect(result.calls.filter((c) => c === cli)).toHaveLength(1 + 4)
    expect(result.stdout).toContain(`  … waiting for npm to serve @sosie/core@${version}\n`)
    expect(result.stdout).toMatch(new RegExp(`  ✓ npm serves every package at ${version.replaceAll('.', '\\.')}\\n$`))
  })

  // As 0.9.1's core: its archive answered 404 for four minutes after npm view listed the version, and npm install with it.
  it('waits for a package’s archive too, which npm can serve minutes after it lists the version', () => {
    const result = release({ checked: true, archive: { of: 'packages/core', lag: 3 } })
    expect(result.status).toBe(0)
    expect(result.calls.filter((c) => c === downloads('packages/core'))).toHaveLength(4)
    expect(result.stdout).toContain(`  … waiting for npm to serve @sosie/core@${version}\n`)
    expect(result.stdout).toMatch(new RegExp(`  ✓ npm serves every package at ${version.replaceAll('.', '\\.')}\\n$`))
  })

  it('stops when an archive does not come in time, though npm lists the version, and leaves the CLI unpublished', () => {
    const result = release({ checked: true, archive: { of: 'packages/core', lag: 'never' } })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(new RegExp(`  ✗ npm does not serve @sosie/core@${version.replaceAll('.', '\\.')} yet, after \\d+ s of waiting\\.`))
    expect(result.stdout).not.toContain('npm serves every package')
    expect(result.calls.filter((c) => c.startsWith('publish'))).toEqual(others.map(publishes))
  })

  // npx @sosie/cli takes the latest version, which the CLI's publish moves.
  it('publishes the CLI only once npm serves every package it depends on', () => {
    const { calls } = release({ checked: true, lag: 2, archive: { of: 'packages/postgres', lag: 3 } })
    const before = calls.slice(0, calls.indexOf(publishes('packages/cli')))
    // Each listed at the third ask after its publish, and its archive there at the first, or at the fourth.
    for (const dir of others) expect(before.filter((c) => c === downloads(dir)), dir).toHaveLength(dir === 'packages/postgres' ? 4 : 1)
    expect(calls.slice(before.length)).toEqual([publishes('packages/cli'), lists('packages/cli'), lists('packages/cli'), ...serves('packages/cli')])
  })

  it('waits, in a re-run, for the archive of a package npm lists already', () => {
    const result = release({ checked: true, published: ['@sosie/core'], taken: 'packages/core', archive: { of: 'packages/core', lag: 2 } })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`  ✓ @sosie/core@${version} is on npm already: npm took it before, and does not serve it yet\n`)
    expect(result.calls.filter((c) => c === downloads('packages/core'))).toHaveLength(3)
  })

  // As 0.6.1's re-run found @sosie/mongodb, minutes after the run before published it.
  it('passes over a package npm took before but does not serve yet, which npm refuses to take again, and waits for it', () => {
    const result = release({ checked: true, taken: 'packages/mysql', lag: 2 })
    expect(result.status).toBe(0)
    expect(result.calls.filter((c) => c.startsWith('publish'))).toEqual(workspaces.map((dir) => `publish --workspace ${dir}`))
    expect(result.stderr).toContain('Cannot publish over previously staged version')
    expect(result.stdout).toContain(`  ✓ @sosie/mysql@${version} is on npm already: npm took it before, and does not serve it yet\n`)
    expect(result.stdout).toMatch(new RegExp(`  ✓ npm serves every package at ${version.replaceAll('.', '\\.')}\\n$`))
  })

  it('stops, saying what to do, when npm does not serve a package it published in time', () => {
    const result = release({ checked: true, lag: 'never' })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(new RegExp(`  ✗ npm does not serve @sosie/core@${version.replaceAll('.', '\\.')} yet, after \\d+ s of waiting\\. Re-running the job, once\\n    npm view @sosie/core@${version.replaceAll('.', '\\.')} answers, finishes the release\\.\\n`))
  })

  it('stops at a package that fails, and publishes none after it', () => {
    const result = release({ failPublish: 'packages/mysql' })
    expect(result.status).toBe(1)
    const at = workspaces.indexOf('packages/mysql')
    expect(result.calls.filter((c) => c.startsWith('publish'))).toEqual(workspaces.slice(0, at + 1).map((dir) => `publish --workspace ${dir}`))
    expect(result.stderr).toContain('was not published, nor those after it. npm run release again publishes the rest.')
  })

  it('runs no check with --checked, as CI does after every other job passed on the commit, and says to re-run the job', () => {
    const passed = release({ checked: true })
    expect(passed.status).toBe(0)
    expect(passed.calls).toEqual([
      ...others.flatMap((dir) => [lists(dir), publishes(dir)]),
      lists('packages/cli'),
      ...others.flatMap(serves),
      publishes('packages/cli'),
      ...serves('packages/cli'),
    ])
    const stopped = release({ checked: true, failPublish: 'packages/mysql' })
    expect(stopped.status).toBe(1)
    expect(stopped.stderr).toContain('was not published, nor those after it. Re-running the job publishes the rest.')
  })

  it('runs on the Node .nvmrc names, which the packages take and CI tests', () => {
    const nvmrc = Number(readFileSync(join(root, '.nvmrc'), 'utf8').trim())
    expect(nvmrc).toBeGreaterThanOrEqual(Number(/\d+/.exec(engines.node)![0]))
    expect(readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8')).toMatch(new RegExp(`node-version: ${nvmrc}\\b`))
  })
})

/**
 * Listing the version in the MCP Registry, with an mcp-publisher of the test's own: it is refused `refusals` times,
 * with the registry's answer when npm does not serve the version to it yet, or as told; then it lists it.
 */
function list({ refusals = 0, refusal = RETRYABLE }: { refusals?: number; refusal?: string } = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'sosie-mcp-'))
  const log = join(bin, 'calls')
  writeFileSync(join(bin, 'left'), String(refusals))
  writeFileSync(
    join(bin, 'mcp-publisher'),
    `#!/bin/sh
echo "$*" >> "${log}"
left=$(cat "${bin}/left")
if [ "$left" -gt 0 ]; then
  echo $((left - 1)) > "${bin}/left"
  echo 'Publishing to https://registry.modelcontextprotocol.io...'
  printf '%s\\n' '${refusal}' >&2
  exit 1
fi
echo '✓ Successfully published'
`,
  )
  chmodSync(join(bin, 'mcp-publisher'), 0o755)
  const result = spawnSync(process.execPath, [REGISTRY, join(bin, 'mcp-publisher')], {
    encoding: 'utf8',
    env: { ...process.env, SOSIE_RELEASE_POLL_MS: '1', SOSIE_RELEASE_WAIT_MS: '1500' },
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] }
}

/** What the MCP Registry answered 0.6.1's release, seconds after it published. */
const RETRYABLE =
  'Error: publish failed: server returned status 400: {"title":"Bad Request","status":400,"detail":"Failed to publish server","errors":[{"message":"registry validation failed for package 0 (@sosie/cli): NPM package \\u0027@sosie/cli\\u0027 exists, but version \\u00271.0.0\\u0027 was not found (status: 404)."}],"code":"package_version_not_found","retryable":true,"retryAfterSeconds":10,"registryType":"npm"}'

describe('listing the version in the MCP Registry', () => {
  it('is what CI runs, with the mcp-publisher it checked', () => {
    expect(readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8')).toContain('node scripts/mcp-registry.mjs ./mcp-publisher\n')
  })

  it('publishes again while the registry says its refusal is worth retrying, as when npm does not serve the version to it yet', () => {
    const result = list({ refusals: 2 })
    expect(result.status).toBe(0)
    expect(result.calls).toEqual(['publish', 'publish', 'publish'])
    expect(result.stdout).toContain('  … The MCP Registry says to try again, in 0 s.\n')
    expect(result.stdout).toContain('✓ Successfully published')
  })

  it('stops at once at any other refusal, with the registry’s answer', () => {
    const refusal = 'Error: publish failed: server returned status 403: {"title":"Forbidden","retryable":false}'
    const result = list({ refusals: 1, refusal })
    expect(result.status).toBe(1)
    expect(result.calls).toEqual(['publish'])
    expect(result.stderr).toContain(refusal)
  })

  it('stops, saying what to do, when the registry still refuses after the time it is given', () => {
    const result = list({ refusals: 1_000_000 })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/  ✗ The MCP Registry still refuses the version, after \d+ s\. Re-running the job lists it\.\n$/)
  })
})

describe('the order packages are published in', () => {
  it('has each package after every package of Sosie’s it depends on: the core first, the CLI last', () => {
    const names = workspaces.map((dir) => manifest(dir).name as string)
    for (const [i, dir] of workspaces.entries()) {
      const needs = Object.keys(manifest(dir).dependencies ?? {}).filter((n) => n.startsWith('@sosie/'))
      for (const name of needs) expect(names.indexOf(name), `${names[i]} needs ${name}`).toBeLessThan(i)
    }
    expect([names[0], names.at(-1)]).toEqual(['@sosie/core', '@sosie/cli'])
  })
})

describe('a release', () => {
  // Exactly it, not a range: the plugin runs @sosie/cli at one version, and with it no other version of Sosie's code.
  it('moves every package to one version, each depending on the others at exactly it', () => {
    for (const dir of workspaces) {
      const { name, version: own, dependencies = {} } = manifest(dir) as { name: string; version: string; dependencies?: Record<string, string> }
      expect(own, name).toBe(version)
      for (const [needed, range] of Object.entries(dependencies)) if (needed.startsWith('@sosie/')) expect(range, `${name} needs ${needed}`).toBe(version)
    }
  })

  it('dates the CHANGELOG’s section for that version, which becomes its notes', () => {
    expect(changelog).toMatch(new RegExp(`^## ${version.replaceAll('.', '\\.')}(,|$)`, 'm'))
  })

  // CI lists each release in the MCP Registry, which checks that the package on npm names the server it lists.
  it('lists that version of @sosie/cli in the MCP Registry, under the name the package gives', () => {
    const { mcpName } = manifest('packages/cli') as { mcpName: string }
    const server = JSON.parse(readFileSync(join(root, 'server.json'), 'utf8'))
    expect(server.name).toBe(mcpName)
    expect(server.version).toBe(version)
    expect(server.packages).toEqual([expect.objectContaining({ registryType: 'npm', identifier: '@sosie/cli', version })])
  })
})

describe('the release plan, after a push to main', () => {
  const [major] = version.split('.').map(Number) as [number]

  it('releases nothing after a push that does not move the version, though no tag names it: the docs, a README or code', () => {
    const result = plan({ tags: ['v0.0.1'], before: version })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`version=${version}\nrelease=false\n`)
    expect(result.stderr).toBe(
      `  ✓ This push does not move the version: nothing to release. ${version} is not released yet: re-run the job of\n` +
        '    the push that moved it, or run CI on main by hand (Actions → CI → Run workflow), to release it.\n',
    )
    expect(result.notes).toBeUndefined()
  })

  it('releases the version a push moved, as run by hand releases one no tag names', () => {
    const pushed = plan({ tags: ['v0.0.1'], before: '0.0.1' })
    expect(pushed.status).toBe(0)
    expect(pushed.stdout).toBe(`version=${version}\nrelease=true\n`)
    expect(pushed.notes).toBe(plan({ tags: ['v0.0.1'] }).notes)
  })

  it('stops when the commit before the push cannot be read, as the push would seem to move the version', () => {
    const result = plan({ tags: ['v0.0.1'], failFetch: true })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(
      '  ✗ The commit before the push, 5e1d0a, could not be read: fatal: remote error: upload-pack: not our ref 5e1d0a. Nothing was published.\n',
    )
    expect(result.notes).toBeUndefined()
  })

  it('releases nothing when a tag names the version', () => {
    const result = plan({ tags: ['v0.0.1', `v${version}`, 'latest'] })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`version=${version}\nrelease=false\n`)
    expect(result.stderr).toBe(`  ✓ v${version} is tagged already: nothing to release.\n`)
    expect(result.notes).toBeUndefined()
  })

  it('releases a version no tag names yet, its notes the CHANGELOG’s section for it and how to install it; the first one too', () => {
    const start = changelog.indexOf('\n', changelog.search(new RegExp(`^## ${version.replaceAll('.', '\\.')}(,|$)`, 'm'))) + 1
    const end = changelog.indexOf('\n## ', start)
    const section = `${changelog.slice(start, end < 0 ? undefined : end).trim()}\n`
    for (const tags of [['v0.0.1', 'latest'], []]) {
      const result = plan({ tags })
      expect(result.status).toBe(0)
      expect(result.stdout).toBe(`version=${version}\nrelease=true\n`)
      expect(result.notes).toBe(`${section}\n${install(version)}`)
    }
    expect(section).not.toMatch(/^#/m)
  })

  it('takes the last section, and a heading with no date', () => {
    const result = plan({ tree: { version: '2.0.0', changelog: '# Changelog\n\n## 2.0.0\n\nThe last one.\n' } })
    expect(result.stdout).toBe('version=2.0.0\nrelease=true\n')
    expect(result.notes).toBe(`The last one.\n\n${install('2.0.0')}`)
  })

  it('stops, with nothing published, at a version below the latest tag', () => {
    const result = plan({ tags: [`v${major + 1}.0.0`, 'v0.0.1'] })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(`  ✗ ${version} is below v${major + 1}.0.0, the latest tag: npm would serve it as the latest. Nothing was published.\n`)
    expect(result.notes).toBeUndefined()
  })

  it('stops when the tags cannot be read, as the version would seem untagged and be released again', () => {
    const result = plan({ failGit: true })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('  ✗ The tags could not be read: fatal: unable to access the remote. Nothing was published.\n')
  })

  it('stops at a version npm would serve as the latest though it is a prerelease, and at one the CHANGELOG has no section for', () => {
    const changelog = '# Changelog\n\n## Unreleased\n\nSoon.\n\n## 2.0.1, 1 December 2026\n\nA fix.\n'
    const prerelease = plan({ tree: { version: '2.1.0-rc.1', changelog } })
    expect(prerelease.status).toBe(1)
    expect(prerelease.stderr).toBe('  ✗ CI releases versions such as 1.2.3 only: npm would serve 2.1.0-rc.1 as the latest. Nothing was published.\n')
    const undated = plan({ tree: { version: '2.1.0', changelog } })
    expect(undated.status).toBe(1)
    expect(undated.stdout).toBe('')
    expect(undated.stderr).toBe(
      "  ✗ CHANGELOG.md has no section for 2.1.0: a release's pull request dates the Unreleased one. Nothing was published.\n",
    )
    expect(undated.notes).toBeUndefined()
  })
})
