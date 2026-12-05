import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { assertSupportedNode, buildPlan, parseArgs, parseNameStatus, runCheck, testCount } from './check-changed.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(ROOT, 'scripts/check-changed.mjs')

test('parseArgs defaults to origin/main and refuses unknown, duplicate or extra arguments', () => {
  assert.deepEqual(parseArgs([]), { staticMode: false, base: 'origin/main' })
  assert.deepEqual(parseArgs(['--static', 'main']), { staticMode: true, base: 'main' })
  assert.throws(() => parseArgs(['--unknown']), /Unknown option/)
  assert.throws(() => parseArgs(['--static', '--static']), /once/)
  assert.throws(() => parseArgs(['main', 'HEAD']), /at most one base/)
})

test('assertSupportedNode accepts the existing Node floor and refuses older or malformed versions', () => {
  assert.doesNotThrow(() => assertSupportedNode('22.0.0'))
  assert.doesNotThrow(() => assertSupportedNode('v24.22.2'))
  assert.throws(() => assertSupportedNode('20.19.0'), /Node.js 22\+/)
  assert.throws(() => assertSupportedNode('unknown'), /Node.js 22\+/)
})

test('parseNameStatus preserves rename pairs and deletions', () => {
  assert.deepEqual(parseNameStatus('M\0src/changed.mjs\0R100\0tests/old.test.mjs\0tests/new.test.mjs\0D\0tests/gone.test.mjs\0'), [
    { status: 'M', path: 'src/changed.mjs' },
    { status: 'R', path: 'tests/new.test.mjs', oldPath: 'tests/old.test.mjs' },
    { status: 'D', path: 'tests/gone.test.mjs' },
  ])
})

test('buildPlan maps source, config, docs and named test paths', () => {
  const plan = buildPlan([
    { status: 'M', path: 'scripts/check-conventions.mjs' },
    { status: 'M', path: 'package.json' },
    { status: 'M', path: 'README.md' },
    { status: 'M', path: 'scripts/check-changed.test.mjs' },
  ])
  assert.deepEqual(plan.sourcePaths, ['scripts/check-conventions.mjs'])
  assert.deepEqual(plan.configPaths, ['package.json'])
  assert.deepEqual(plan.docsPaths, ['README.md'])
  assert.deepEqual(plan.testPaths, ['scripts/check-changed.test.mjs'])
  assert.deepEqual(plan.syntaxPaths, ['package.json', 'scripts/check-changed.test.mjs', 'scripts/check-conventions.mjs'])
  assert.equal(plan.testSelection, 'full')
})

test('deleted and renamed-away tests still expand the suite; renamed tests stay runnable by name', () => {
  const deleted = buildPlan([{ status: 'D', path: 'tests/old.test.mjs' }])
  assert.equal(deleted.deletedTest, true)
  assert.equal(deleted.testSelection, 'full')

  const movedAway = buildPlan([{ status: 'R', oldPath: 'tests/old.test.mjs', path: 'docs/old-test.md' }])
  assert.equal(movedAway.deletedTest, true)
  assert.equal(movedAway.testSelection, 'full')

  const renamed = buildPlan([{ status: 'R', oldPath: 'tests/old.test.mjs', path: 'tests/new.test.mjs' }])
  assert.equal(renamed.deletedTest, true)
  assert.deepEqual(renamed.testPaths, ['tests/new.test.mjs'])
  assert.equal(renamed.testSelection, 'full')
})

test('testCount distinguishes a real passing test from zero executed tests', () => {
  assert.equal(testCount('# tests 3\n# pass 3\n'), 3)
  assert.equal(testCount('ℹ tests 3\nℹ pass 3\n'), 3)
  assert.equal(testCount('# tests 0\n# pass 0\n'), 0)
  assert.equal(testCount('TAP version 13\n# Subtest: tests/empty.test.mjs\nok 1 - tests/empty.test.mjs\n1..1\n# tests 1\n# pass 1\n', ['tests/empty.test.mjs']), 0)
  assert.equal(testCount('TAP version 13\n# Subtest: tests/a.test.mjs\nok 1 - tests/a.test.mjs\n# Subtest: tests/b.test.mjs\nok 2 - tests/b.test.mjs\n1..2\n# tests 2\n# pass 2\n', ['tests/a.test.mjs', 'tests/b.test.mjs']), 0)
  assert.equal(testCount('TAP version 13\n# Subtest: real test\nok 1 - real test\n1..1\n# tests 1\n# pass 1\n', ['tests/empty.test.mjs']), 1)
  assert.equal(testCount('runner failed before reporting'), null)
})

function command(bin, args, cwd, env = process.env) {
  const result = spawnSync(bin, args, { cwd, env, encoding: 'utf8', timeout: 30_000 })
  if (result.error || result.status !== 0) {
    throw new Error(`${bin} ${args.join(' ')} failed: ${result.error?.message ?? result.stderr}`)
  }
  return `${result.stdout}${result.stderr}`
}

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'check-changed-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'scripts'), { recursive: true })
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, 'tests'), { recursive: true })
  mkdirSync(path.join(root, 'docs'), { recursive: true })
  copyFileSync(SCRIPT, path.join(root, 'scripts/check-changed.mjs'))
  writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n')
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'check-changed-fixture',
    engines: { node: '>=22' },
    scripts: {
      'check:changed': 'node scripts/check-changed.mjs',
      test: 'node --test tests/sample.test.mjs',
      'test:files': 'node --test --test-reporter=tap',
    },
  }, null, 2) + '\n')
  writeFileSync(path.join(root, 'src/index.mjs'), 'export const value = 1\n')
  writeFileSync(path.join(root, 'src/staged.mjs'), 'export const staged = 1\n')
  writeFileSync(path.join(root, 'src/unstaged.mjs'), 'export const unstaged = 1\n')
  writeFileSync(path.join(root, 'docs/README.md'), '# Fixture\n')
  writeFileSync(path.join(root, 'tests/sample.test.mjs'), "import test from 'node:test'; test('base case', () => {})\n")
  command('git', ['init', '--initial-branch=main'], root)
  command('git', ['config', 'user.name', 'Fixture'], root)
  command('git', ['config', 'user.email', 'fixture@example.invalid'], root)
  command('git', ['add', '.'], root)
  command('git', ['commit', '-m', 'fixture base'], root)
  const base = command('git', ['rev-parse', 'HEAD'], root).trim()
  command('git', ['update-ref', 'refs/remotes/origin/main', base], root)
  return { root, base }
}

function pnpmRun(root, args) {
  const result = spawnSync('pnpm', args, {
    cwd: root,
    env: { ...process.env, PNPM_CONFIG_LOCKFILE: 'false' },
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

function nodeRun(root, args) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...process.env, PNPM_CONFIG_LOCKFILE: 'false' },
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

test('the documented pnpm command covers committed, staged, unstaged and untracked paths', (t) => {
  const { root, base } = fixture(t)
  writeFileSync(path.join(root, 'src/committed.mjs'), 'export const committed = 1\n')
  command('git', ['add', 'src/committed.mjs'], root)
  command('git', ['commit', '-m', 'committed source'], root)
  writeFileSync(path.join(root, 'src/staged.mjs'), 'export const staged = 2\n')
  command('git', ['add', 'src/staged.mjs'], root)
  writeFileSync(path.join(root, 'src/unstaged.mjs'), 'export const unstaged = 2\n')
  writeFileSync(path.join(root, 'docs/README.md'), '# Updated fixture\n')
  writeFileSync(path.join(root, 'docs/untracked.md'), '# Untracked fixture\n')

  const result = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(result.status, 0, result.output)
  for (const changed of ['src/committed.mjs', 'src/staged.mjs', 'src/unstaged.mjs', 'docs/README.md', 'docs/untracked.md']) {
    assert.ok(result.output.includes(changed), `missing ${changed}\n${result.output}`)
  }
  assert.match(result.output, /syntax: pass/)
  assert.match(result.output, /full test suite: skip \(static mode skips suite expansion/)
  assert.ok(!existsSync(path.join(root, 'pnpm-lock.yaml')), 'command-local setting must prevent a generated lockfile')
  const status = command('git', ['status', '--short'], root)
  assert.ok(!status.includes('node_modules'), 'generated package-manager metadata must remain ignored')
})

test('full mode runs the existing suite for source changes and static mode still runs a renamed test by name', (t) => {
  const { root, base } = fixture(t)
  writeFileSync(path.join(root, 'src/index.mjs'), 'export const value = 2\n')
  const full = pnpmRun(root, ['check:changed', base])
  assert.equal(full.status, 0, full.output)
  assert.match(full.output, /full test suite: pass \(1 test\)/)

  command('git', ['mv', 'tests/sample.test.mjs', 'tests/renamed.test.mjs'], root)
  const staticRun = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(staticRun.status, 0, staticRun.output)
  assert.match(staticRun.output, /changed tests: pass \(1 test in 1 file\)/)
  assert.match(staticRun.output, /full test suite: skip/)
})

test('the CLI rejects bad JavaScript and JSON and expands configuration changes to the full suite', (t) => {
  const { root, base } = fixture(t)
  writeFileSync(path.join(root, 'src/index.mjs'), 'export const value = ;\n')
  const invalidJavaScript = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(invalidJavaScript.status, 1, invalidJavaScript.output)
  assert.match(invalidJavaScript.output, /JavaScript syntax: fail/)

  writeFileSync(path.join(root, 'src/index.mjs'), 'export const value = 2\n')
  writeFileSync(path.join(root, 'package.json'), '{ invalid json\n')
  const invalidJson = nodeRun(root, [path.join(root, 'scripts/check-changed.mjs'), '--static', base])
  assert.equal(invalidJson.status, 1, invalidJson.output)
  assert.match(invalidJson.output, /JSON syntax: fail/)

  writeFileSync(path.join(root, 'src/index.mjs'), 'export const value = 1\n')
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'check-changed-fixture',
    engines: { node: '>=22' },
    scripts: {
      'check:changed': 'node scripts/check-changed.mjs',
      test: 'node --test tests/sample.test.mjs',
      'test:files': 'node --test --test-reporter=tap',
    },
  }, null, 2) + '\n')
  writeFileSync(path.join(root, '.npmrc'), 'save-exact=false\n')
  const configChange = pnpmRun(root, ['check:changed', base])
  assert.equal(configChange.status, 0, configChange.output)
  assert.match(configChange.output, /\.npmrc/)
  assert.match(configChange.output, /full test suite: pass \(1 test\)/)
})

test('the CLI refuses unknown options and an unsupported runtime before selecting checks', (t) => {
  const { root, base } = fixture(t)
  const unknownOption = nodeRun(root, [path.join(root, 'scripts/check-changed.mjs'), '--unknown'])
  assert.equal(unknownOption.status, 2, unknownOption.output)
  assert.match(unknownOption.output, /Unknown option: --unknown/)

  const preload = path.join(root, 'old-runtime.cjs')
  writeFileSync(preload, "Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '20.19.0' } })\n")
  const unsupported = nodeRun(root, ['--require', preload, path.join(root, 'scripts/check-changed.mjs'), '--static', base])
  assert.equal(unsupported.status, 2, unsupported.output)
  assert.match(unsupported.output, /Node\.js 22\+ is required/)
})

test('a deleted test selects the existing full suite', (t) => {
  const { root, base } = fixture(t)
  command('git', ['rm', 'tests/sample.test.mjs'], root)
  const result = pnpmRun(root, ['check:changed', base])
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, /tests\/sample\.test\.mjs/)
  assert.match(result.output, /full test suite: fail/)
})

test('docs-only change skips tests and reports the absent docs build', (t) => {
  const { root, base } = fixture(t)
  writeFileSync(path.join(root, 'docs/README.md'), '# Updated docs\n')
  const result = pnpmRun(root, ['check:changed', base])
  assert.equal(result.status, 0, result.output)
  assert.match(result.output, /documentation build: skip \(no documentation build is configured/)
  assert.match(result.output, /tests: skip \(no source\/config or test changes/)
})

test('whitespace checks use final tracked content and check untracked additions', (t) => {
  const { root, base } = fixture(t)
  writeFileSync(path.join(root, 'src/index.mjs'), 'export const value = 2   \n')
  command('git', ['add', 'src/index.mjs'], root)
  command('git', ['commit', '-m', 'introduce trailing whitespace'], root)
  writeFileSync(path.join(root, 'src/index.mjs'), 'export const value = 2\n')
  const fixed = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(fixed.status, 0, fixed.output)
  assert.match(fixed.output, /whitespace: pass/)

  writeFileSync(path.join(root, 'docs/untracked.md'), '# Has trailing whitespace   \n')
  const untrackedFailure = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(untrackedFailure.status, 1, untrackedFailure.output)
  assert.match(untrackedFailure.output, /whitespace: fail/)
})

test('test-only change runs named tests and fails when the selected file executes zero tests', (t) => {
  const { root, base } = fixture(t)
  const testPath = path.join(root, 'tests/sample.test.mjs')
  writeFileSync(testPath, `${readFileSync(testPath, 'utf8')}\ntest('changed case', () => {})\n`)
  const passing = pnpmRun(root, ['check:changed', base])
  assert.equal(passing.status, 0, passing.output)
  assert.match(passing.output, /changed tests: pass \(2 tests in 1 file\)/)

  writeFileSync(testPath, '// no tests\n')
  const empty = pnpmRun(root, ['check:changed', base])
  assert.equal(empty.status, 1, empty.output)
  assert.match(empty.output, /executed zero tests/)

  writeFileSync(path.join(root, 'tests/empty.test.mjs'), '// no tests\n')
  const twoEmpty = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(twoEmpty.status, 1, twoEmpty.output)
  assert.match(twoEmpty.output, /executed zero tests/)
})

test('renamed-away test selects the full suite and reveals a stale fixed test list', (t) => {
  const { root, base } = fixture(t)
  command('git', ['mv', 'tests/sample.test.mjs', 'src/sample.mjs'], root)
  const result = pnpmRun(root, ['check:changed', base])
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, /full test suite: fail/)
  assert.match(result.output, /tests\/sample\.test\.mjs/)
})

test('unknown base and unsupported runtime misuse exit 2 with actionable text', (t) => {
  const { root } = fixture(t)
  const unknown = pnpmRun(root, ['check:changed', 'missing-base'])
  assert.equal(unknown.status, 2, unknown.output)
  assert.match(unknown.output, /Unknown base ref/)
})

test('timed out child retires an owned descendant that ignores TERM and closes its output', async (t) => {
  if (process.platform === 'win32') return t.skip('Windows process-tree termination is exercised by the runner timeout path')
  const root = mkdtempSync(path.join(os.tmpdir(), 'check-changed-child-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const ready = path.join(root, 'ready')
  const runnerPidPath = path.join(root, 'runner.pid')
  const script = `
    import { spawn } from 'node:child_process'
    import { writeFileSync } from 'node:fs'
    writeFileSync(${JSON.stringify(runnerPidPath)}, String(process.pid))
    const worker = spawn(process.execPath, ['--input-type=module', '-e', \`
      import { renameSync, writeFileSync } from 'node:fs'
      process.on('SIGTERM', () => {})
      process.stdout.destroy()
      process.stderr.destroy()
      writeFileSync(${JSON.stringify(ready)} + '.tmp', String(process.pid))
      renameSync(${JSON.stringify(ready)} + '.tmp', ${JSON.stringify(ready)})
      setInterval(() => {}, 1000)
    \`], { stdio: ['ignore', 'pipe', 'pipe'] })
    worker.stdout.resume()
    worker.stderr.resume()
    await new Promise((resolve, reject) => {
      worker.once('spawn', resolve)
      worker.once('error', reject)
    })
    process.on('SIGTERM', () => process.exit(0))
    process.stdout.write('READY\\n')
    setInterval(() => {}, 1000)
  `
  let triggerTimeout
  let interceptedDeadline
  let timeoutTriggered = false
  let running
  const readyState = new Promise((resolve, reject) => {
    const watcher = watch(root, (event, name) => {
      if (name?.toString() === 'ready' && existsSync(ready)) { watcher.close(); clearTimeout(guard); resolve() }
    })
    const guard = setTimeout(() => { watcher.close(); reject(new Error('descendant did not reach ready state')) }, 5_000)
    watcher.on('error', (error) => { clearTimeout(guard); reject(error) })
  })
  const realSetTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay === 10_000) {
      triggerTimeout = () => callback(...args)
      interceptedDeadline = realSetTimeout(() => {}, 60_000)
      return interceptedDeadline
    }
    return realSetTimeout(callback, delay, ...args)
  })
  const triggerCapturedTimeout = () => {
    if (!timeoutTriggered && triggerTimeout) {
      timeoutTriggered = true
      triggerTimeout()
    }
  }
  try {
    running = runCheck(process.execPath, ['--input-type=module', '-e', script], 10_000)
    await Promise.race([readyState, running.then(() => { throw new Error('check exited before descendant readiness') })])
    assert.equal(typeof triggerTimeout, 'function')
    const workerPid = Number(readFileSync(ready, 'utf8'))
    assert.ok(Number.isSafeInteger(workerPid) && workerPid > 1, 'ready marker must contain a valid owned worker PID')
    triggerCapturedTimeout()
    const result = await running
    assert.equal(result.ok, false)
    assert.equal(result.timedOut, true)
    assert.match(result.reason, /timed out after 10000ms/)
    assert.equal(result.cleanupError, undefined)
    assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' })
  } finally {
    triggerCapturedTimeout()
    clearTimeout(interceptedDeadline)
    if (running) {
      let cleanupGuard
      const completed = await Promise.race([
        running.then(() => true, () => true),
        new Promise((resolve) => { cleanupGuard = realSetTimeout(() => resolve(false), 5_000) }),
      ])
      clearTimeout(cleanupGuard)
      if (!completed && process.platform !== 'win32' && existsSync(runnerPidPath)) {
        const runnerPid = Number(readFileSync(runnerPidPath, 'utf8'))
        if (Number.isSafeInteger(runnerPid) && runnerPid > 1) {
          try {
            process.kill(-runnerPid, 0)
            process.kill(-runnerPid, 'SIGKILL')
          } catch (error) {
            if (error?.code !== 'ESRCH' && error?.code !== 'EPERM') throw error
          }
        }
      }
    }
  }
})

test('timeout harness retires the process group when a controlled readiness check fails', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX process-group cleanup is not available on Windows')
  const root = mkdtempSync(path.join(os.tmpdir(), 'check-changed-readiness-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const ready = path.join(root, 'worker-ready')
  const runnerPidPath = path.join(root, 'runner.pid')
  const script = `
    import { spawn } from 'node:child_process'
    import { writeFileSync } from 'node:fs'
    writeFileSync(${JSON.stringify(runnerPidPath)}, String(process.pid))
    const worker = spawn(process.execPath, ['--input-type=module', '-e', \`
      import { renameSync, writeFileSync } from 'node:fs'
      process.on('SIGTERM', () => {})
      process.stdout.destroy()
      process.stderr.destroy()
      writeFileSync(${JSON.stringify(ready)} + '.tmp', String(process.pid))
      renameSync(${JSON.stringify(ready)} + '.tmp', ${JSON.stringify(ready)})
      setInterval(() => {}, 1000)
    \`], { stdio: ['ignore', 'pipe', 'pipe'] })
    worker.stdout.resume()
    worker.stderr.resume()
    await new Promise((resolve, reject) => {
      worker.once('spawn', resolve)
      worker.once('error', reject)
    })
    process.on('SIGTERM', () => process.exit(0))
    setInterval(() => {}, 1000)
  `
  let triggerTimeout
  let interceptedDeadline
  let timeoutTriggered = false
  let running
  const realSetTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay === 10_000) {
      triggerTimeout = () => callback(...args)
      interceptedDeadline = realSetTimeout(() => {}, 60_000)
      return interceptedDeadline
    }
    return realSetTimeout(callback, delay, ...args)
  })
  const rejectReadiness = () => { throw new Error('injected readiness failure') }
  const readyState = new Promise((resolve, reject) => {
    const watcher = watch(root, (event, name) => {
      if (name?.toString() === 'worker-ready' && existsSync(ready)) { watcher.close(); clearTimeout(guard); resolve() }
    })
    const guard = setTimeout(() => { watcher.close(); reject(new Error('worker did not reach ready state')) }, 5_000)
    watcher.on('error', (error) => { clearTimeout(guard); reject(error) })
  })
  try {
    running = runCheck(process.execPath, ['--input-type=module', '-e', script], 10_000)
    await readyState
    assert.throws(rejectReadiness, /injected readiness failure/)
  } finally {
    if (!timeoutTriggered && triggerTimeout) {
      timeoutTriggered = true
      triggerTimeout()
    }
    clearTimeout(interceptedDeadline)
    if (running) {
      let cleanupGuard
      const completed = await Promise.race([
        running.then(() => true, () => true),
        new Promise((resolve) => { cleanupGuard = realSetTimeout(() => resolve(false), 5_000) }),
      ])
      clearTimeout(cleanupGuard)
      if (!completed && existsSync(runnerPidPath)) {
        const runnerPid = Number(readFileSync(runnerPidPath, 'utf8'))
        if (Number.isSafeInteger(runnerPid) && runnerPid > 1) {
          try {
            process.kill(-runnerPid, 0)
            process.kill(-runnerPid, 'SIGKILL')
          } catch (error) {
            if (error?.code !== 'ESRCH' && error?.code !== 'EPERM') throw error
          }
        }
      }
    }
  }
  const workerPid = Number(readFileSync(ready, 'utf8'))
  assert.ok(Number.isSafeInteger(workerPid) && workerPid > 1, 'ready marker must contain a valid owned worker PID')
  assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' })
})
