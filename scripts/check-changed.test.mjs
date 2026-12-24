import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { assertSupportedNode, buildPlan, parseArgs, parseNameStatus, runCheck, runChild, testCount } from './check-changed.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(ROOT, 'scripts/check-changed.mjs')
const realSetTimeout = globalThis.setTimeout.bind(globalThis)
const realClearTimeout = globalThis.clearTimeout.bind(globalThis)

function ownedGroupExists(pid, kill) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try {
    kill(-pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'EPERM') return true
    if (error?.code === 'ESRCH') return false
    throw error
  }
}

async function waitForCheck(promise, timeoutMs = 5_000) {
  let guard
  const outcome = await Promise.race([
    promise.then((result) => ({ result }), (error) => ({ error })),
    new Promise((resolve) => { guard = realSetTimeout(() => resolve(null), timeoutMs) }),
  ])
  realClearTimeout(guard)
  return outcome
}

async function boundedWait(promise, message, timeoutMs = 10_000) {
  let guard
  try {
    return await Promise.race([
      promise,
      new Promise((resolve, reject) => { guard = realSetTimeout(() => reject(new Error(message)), timeoutMs) }),
    ])
  } finally {
    realClearTimeout(guard)
  }
}

async function retireOwnedPid(pid, kill = process.kill.bind(process)) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try {
    kill(pid, 0)
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    throw error
  }
  try {
    kill(pid, 'SIGKILL')
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    throw error
  }
  const deadline = Date.now() + 5_000
  while (true) {
    try {
      kill(pid, 0)
    } catch (error) {
      if (error?.code === 'ESRCH') return true
      throw error
    }
    if (Date.now() >= deadline) throw new Error('owned child process remained after fixture cleanup')
    await new Promise((resolve) => realSetTimeout(resolve, 25))
  }
}

async function retireOwnedTestGroup(pid, kill) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || !ownedGroupExists(pid, kill)) return false
  try {
    kill(-pid, 'SIGKILL')
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    throw error
  }
  const deadline = Date.now() + 5_000
  while (ownedGroupExists(pid, kill)) {
    if (Date.now() >= deadline) throw new Error('owned runner process group remained after fixture cleanup')
    await new Promise((resolve) => realSetTimeout(resolve, 25))
  }
  return true
}

test('parseArgs defaults to origin/main and refuses unknown, duplicate or extra arguments', () => {
  assert.deepEqual(parseArgs([]), { staticMode: false, base: 'origin/main' })
  assert.deepEqual(parseArgs(['--static', 'main']), { staticMode: true, base: 'main' })
  assert.throws(() => parseArgs(['--unknown']), /Unknown option/)
  assert.throws(() => parseArgs(['--static', '--static']), /once/)
  assert.throws(() => parseArgs(['main', 'HEAD']), /at most one base/)
})

test('assertSupportedNode accepts the existing Node floor and refuses older or malformed versions', () => {
  assert.doesNotThrow(() => assertSupportedNode('24.11.1'))
  assert.doesNotThrow(() => assertSupportedNode('v24.22.2'))
  assert.throws(() => assertSupportedNode('20.19.0'), /Node\.js 24\.11\.1 or later/)
  assert.throws(() => assertSupportedNode('v24.11.0'), /Node\.js 24\.11\.1 or later/)
  assert.throws(() => assertSupportedNode('unknown'), /Node\.js 24\.11\.1 or later/)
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
  assert.equal(testCount('TAP version 13\n1..3\n# tests 3\n# pass 3\n# fail 0\n# skipped 0\n# todo 0\n'), 3)
  assert.equal(testCount('ℹ tests 3\nℹ pass 3\nℹ skipped 0\nℹ todo 0\n'), 3)
  assert.equal(testCount('TAP version 13\n1..0\n# tests 0\n# suites 1\n# pass 0\n# fail 0\n# skipped 0\n# todo 0\n'), 0)
  assert.equal(testCount('TAP version 13\n1..3\n# tests 3\n# pass 1\n# fail 0\n# skipped 1\n# todo 1\n'), 1)
  assert.equal(testCount('runner failed before reporting'), null)
})

test('runChild removes temporary signal handlers when native spawn rejects synchronously', async (t) => {
  const timeoutMs = 8_765
  const signalListeners = {
    SIGINT: process.listenerCount('SIGINT'),
    SIGTERM: process.listenerCount('SIGTERM'),
  }
  const realTimer = globalThis.setTimeout
  let timeoutCreated = false
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay === timeoutMs) timeoutCreated = true
    return realTimer(callback, delay, ...args)
  })

  await assert.rejects(runChild(process.execPath, ['\0'], { timeoutMs }), { code: 'ERR_INVALID_ARG_VALUE' })
  assert.equal(process.listenerCount('SIGINT'), signalListeners.SIGINT)
  assert.equal(process.listenerCount('SIGTERM'), signalListeners.SIGTERM)
  assert.equal(timeoutCreated, false)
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
  for (const file of ['node-floor.mjs', 'test-file-accounting.mjs']) {
    copyFileSync(path.join(ROOT, 'scripts', file), path.join(root, 'scripts', file))
  }
  writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n')
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'check-changed-fixture',
    engines: { node: '>=24.11.1' },
    scripts: {
      'check:changed': 'node scripts/check-changed.mjs',
      test: 'node --import ./scripts/test-file-accounting.mjs --test --test-reporter=tap tests/sample.test.mjs',
      'test:files': 'node --import ./scripts/test-file-accounting.mjs --test --test-reporter=tap',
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
  const env = { ...process.env, PNPM_CONFIG_LOCKFILE: 'false' }
  delete env.NODE_TEST_CONTEXT
  delete env.CHECK_CHANGED_TEST_ACCOUNTING
  const result = spawnSync('pnpm', args, {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

function nodeRun(root, args) {
  const env = { ...process.env, PNPM_CONFIG_LOCKFILE: 'false' }
  delete env.NODE_TEST_CONTEXT
  delete env.CHECK_CHANGED_TEST_ACCOUNTING
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env,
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
  writeFileSync(path.join(root, '--example.mjs'), 'export const dashNamed = true\n')

  const result = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(result.status, 0, result.output)
  for (const changed of ['src/committed.mjs', 'src/staged.mjs', 'src/unstaged.mjs', 'docs/README.md', 'docs/untracked.md', '--example.mjs']) {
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
    engines: { node: '>=24.11.1' },
    scripts: {
      'check:changed': 'node scripts/check-changed.mjs',
      test: 'node --import ./scripts/test-file-accounting.mjs --test --test-reporter=tap tests/sample.test.mjs',
      'test:files': 'node --import ./scripts/test-file-accounting.mjs --test --test-reporter=tap',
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
  assert.match(unsupported.output, /Node\.js 24\.11\.1 or later is required/)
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

  const normalEmptyRun = pnpmRun(root, ['run', 'test:files', '--', 'tests/empty.test.mjs'])
  assert.equal(normalEmptyRun.status, 0, normalEmptyRun.output)
  assert.match(normalEmptyRun.output, /# tests 1/, 'the preload leaves ordinary test output unchanged without the runner flag')

  writeFileSync(testPath, "import test from 'node:test'; test(import.meta.filename, () => {})\n")
  const mixed = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(mixed.status, 0, mixed.output)
  assert.match(mixed.output, /changed tests: pass \(1 test in 2 files\)/)

  writeFileSync(testPath, "import test from 'node:test'; test.skip('skipped case', () => {})\n")
  const allSkipped = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(allSkipped.status, 1, allSkipped.output)
  assert.match(allSkipped.output, /executed zero tests/)

  writeFileSync(testPath, "import test from 'node:test'; test('todo case', { todo: true }, () => {})\n")
  const allTodo = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(allTodo.status, 1, allTodo.output)
  assert.match(allTodo.output, /executed zero tests/)

  writeFileSync(testPath, "import test from 'node:test'; test('failing case', () => { throw new Error('expected failure') })\n")
  const failing = pnpmRun(root, ['check:changed', '--static', base])
  assert.equal(failing.status, 1, failing.output)
  assert.match(failing.output, /changed tests: fail \(exited 1\)/)
  assert.match(failing.output, /# fail 1/)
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
    import { renameSync, writeFileSync } from 'node:fs'
    writeFileSync(${JSON.stringify(runnerPidPath)} + '.tmp', String(process.pid))
    renameSync(${JSON.stringify(runnerPidPath)} + '.tmp', ${JSON.stringify(runnerPidPath)})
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
    realClearTimeout(interceptedDeadline)
    if (running) {
      const outcome = await waitForCheck(running)
      const runnerPid = Number(readFileSync(runnerPidPath, 'utf8'))
      assert.ok(Number.isSafeInteger(runnerPid) && runnerPid > 1, 'runner marker must contain a valid owned PID')
      await retireOwnedTestGroup(runnerPid, process.kill.bind(process))
      if (!outcome) assert.ok(await waitForCheck(running, 1_000), 'runner should settle after its owned group is retired')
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
    import { renameSync, writeFileSync } from 'node:fs'
    writeFileSync(${JSON.stringify(runnerPidPath)} + '.tmp', String(process.pid))
    renameSync(${JSON.stringify(runnerPidPath)} + '.tmp', ${JSON.stringify(runnerPidPath)})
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
  const realKill = process.kill.bind(process)
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay === 10_000) {
      triggerTimeout = () => callback(...args)
      interceptedDeadline = realSetTimeout(() => {}, 60_000)
      return interceptedDeadline
    }
    return realSetTimeout(callback, delay, ...args)
  })
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid < -1 && signal === 'SIGKILL') return undefined
    return realKill(pid, signal)
  })
  let rejectReadiness
  const readinessFailure = new Promise((resolve, reject) => { rejectReadiness = reject })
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
    rejectReadiness(new Error('injected readiness failure'))
    await assert.rejects(readinessFailure, /injected readiness failure/)
  } finally {
    if (!timeoutTriggered && triggerTimeout) {
      timeoutTriggered = true
      triggerTimeout()
    }
    realClearTimeout(interceptedDeadline)
    if (running) {
      const outcome = await waitForCheck(running)
      const runnerPid = Number(readFileSync(runnerPidPath, 'utf8'))
      assert.ok(Number.isSafeInteger(runnerPid) && runnerPid > 1, 'runner marker must contain a valid owned PID')
      try {
        assert.ok(outcome?.result?.cleanupError, 'runner should report cleanup failure while its descendant remains')
        assert.ok(ownedGroupExists(runnerPid, realKill), 'fixture must still own the descendant before fallback cleanup')
      } finally {
        await retireOwnedTestGroup(runnerPid, realKill)
      }
      assert.ok(outcome?.result, 'runner should finish after the owned group is retired')
      assert.equal(ownedGroupExists(runnerPid, realKill), false, 'fixture cleanup must confirm group retirement')
    }
  }
  const workerPid = Number(readFileSync(ready, 'utf8'))
  assert.ok(Number.isSafeInteger(workerPid) && workerPid > 1, 'ready marker must contain a valid owned worker PID')
  assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' })
})

test('CLI interrupts retire active child groups and exit with the signal status', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX signal handling is not available on Windows')
  for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    await t.test(signal, async (subtest) => {
      const { root, base } = fixture(subtest)
      const readyPath = path.join(root, 'worker.ready')
      const workerPidPath = path.join(root, 'worker.pid')
      const workerProgram = `
        import { renameSync, writeFileSync } from 'node:fs'
        process.on('SIGTERM', () => {})
        process.stdout.destroy()
        process.stderr.destroy()
        writeFileSync(${JSON.stringify(readyPath)} + '.tmp', String(process.pid))
        renameSync(${JSON.stringify(readyPath)} + '.tmp', ${JSON.stringify(readyPath)})
        setInterval(() => {}, 1000)
      `
      writeFileSync(path.join(root, 'src/index.mjs'), 'export const value = 2\n')
      writeFileSync(path.join(root, 'package.json'), JSON.stringify({
        name: 'check-changed-signal-fixture',
        engines: { node: '>=24.11.1' },
        scripts: {
          'check:changed': 'node scripts/check-changed.mjs',
          test: 'node --import ./scripts/test-file-accounting.mjs --test --test-reporter=tap tests/hang.test.mjs',
          'test:files': 'node --import ./scripts/test-file-accounting.mjs --test --test-reporter=tap',
        },
      }, null, 2) + '\n')
      writeFileSync(path.join(root, 'tests/hang.test.mjs'), `
        import { spawn } from 'node:child_process'
        import { renameSync, writeFileSync } from 'node:fs'
        import test from 'node:test'
        test('waits on the owned worker', async () => {
          const worker = spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(workerProgram)}], { stdio: ['ignore', 'pipe', 'pipe'] })
          worker.stdout.resume()
          worker.stderr.resume()
          await new Promise((resolve, reject) => {
            worker.once('spawn', () => {
              writeFileSync(${JSON.stringify(workerPidPath)} + '.tmp', String(worker.pid))
              renameSync(${JSON.stringify(workerPidPath)} + '.tmp', ${JSON.stringify(workerPidPath)})
              resolve()
            })
            worker.once('error', reject)
          })
          await new Promise(() => {})
        })
      `)
      const readyState = new Promise((resolve, reject) => {
        const watcher = watch(root, (event, name) => {
          if (name?.toString() === 'worker.ready' && existsSync(readyPath)) { watcher.close(); realClearTimeout(guard); resolve() }
        })
        const guard = realSetTimeout(() => { watcher.close(); reject(new Error(`${signal} fixture worker did not become ready`)) }, 15_000)
        watcher.on('error', (error) => { realClearTimeout(guard); reject(error) })
      })
      const cliEnv = { ...process.env, PNPM_CONFIG_LOCKFILE: 'false' }
      delete cliEnv.NODE_TEST_CONTEXT
      delete cliEnv.CHECK_CHANGED_TEST_ACCOUNTING
      const cli = spawn(process.execPath, [path.join(root, 'scripts/check-changed.mjs'), base], {
        cwd: root,
        env: cliEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      let output = ''
      let closeInfo
      cli.stdout.on('data', (data) => { output += data.toString() })
      cli.stderr.on('data', (data) => { output += data.toString() })
      const closed = new Promise((resolve, reject) => {
        cli.once('close', (code, childSignal) => { closeInfo = { code, signal: childSignal }; resolve(closeInfo) })
        cli.once('error', reject)
      })
      let workerPid
      try {
        await Promise.race([readyState, closed.then(() => { throw new Error(`${signal} CLI exited before worker readiness`) })])
        workerPid = Number(readFileSync(workerPidPath, 'utf8'))
        assert.ok(Number.isSafeInteger(workerPid) && workerPid > 1, 'worker marker must contain a valid owned PID')
        process.kill(cli.pid, signal)
        const result = await boundedWait(closed, `${signal} CLI did not finish cleanup`)
        assert.equal(result.code, exitCode, output)
        assert.equal(result.signal, null, output)
        assert.match(output, new RegExp(`check:changed: interrupted \\(received ${signal}\\b`))
        assert.doesNotMatch(output, /full test suite: (?:pass|fail)/)
        assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' })
      } finally {
        if (!closeInfo) {
          try { process.kill(cli.pid, 'SIGTERM') } catch (error) { if (error?.code !== 'ESRCH') throw error }
          await boundedWait(closed, 'CLI fixture did not close during cleanup').catch(() => undefined)
        }
        if (existsSync(workerPidPath)) {
          const ownedPid = workerPid ?? Number(readFileSync(workerPidPath, 'utf8'))
          await retireOwnedPid(ownedPid)
        }
        await retireOwnedTestGroup(cli.pid, process.kill.bind(process))
      }
    })
  }
})
