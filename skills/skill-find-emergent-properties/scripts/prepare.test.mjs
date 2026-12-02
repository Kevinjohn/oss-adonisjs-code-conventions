import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  createBraceScanner,
  isTestFile,
  parseCli,
  prepareEmergentProperties,
  recommendedShardingForCount,
  scanSourceSignals,
} from './prepare.mjs'

test('scanSourceSignals extracts boolean clusters, catches, await-in-loop, unbounded deletes/increments, clocks, and gates', () => {
  const sample = [
    'export interface ViewState {',
    '  isLoading: boolean',
    '  isError: boolean',
    '  hasData: boolean',
    '}',
    'export async function syncAll(ids: string[], db: any, config: any) {',
    '  const now = Date.now()',
    '  const raw = Buffer.from("abc")',
    '  const copy = Array.from(ids)',
    '  const rows = await db.from("tokens").where("active", true)',
    '  await db.from("expired_tokens").where("expires_at", "<", now).delete()',
    '  await db.from("accounts").increment("credits", 1)',
    '  if (config.enabled.includes("social")) {',
    '    for (const id of ids) {',
    '      const label = `user ${id} { inside }`',
    '      try {',
    '        await db.from("users").where("id", id).first()',
    '      } catch {',
    '        return null',
    '      }',
    '    }',
    '  }',
    '  return Promise.all(ids.map((id) => fetch(id)))',
    '}',
  ].join('\n')

  const signals = scanSourceSignals('src/sync.ts', sample)
  assert.equal(signals.booleanClusters.length, 1)
  assert.deepEqual(signals.booleanClusters[0].fields, ['isLoading', 'isError', 'hasData'])
  assert.equal(signals.bareClockCalls.length, 1)
  assert.equal(signals.queriesWithoutLimit.length, 3)
  assert.equal(signals.capabilityGates.length, 1)
  assert.equal(signals.awaitInLoops.length, 1)
  assert.equal(signals.catchBlocks.length, 1)
  assert.equal(signals.catchBlocks[0].bareCatch, true)
  assert.equal(signals.unboundedPromiseAll.length, 1)
})

test('createBraceScanner handles template interpolation ${id} without drifting depth, and single-line loops stay scoped', () => {
  const scanner = createBraceScanner()
  assert.equal(scanner.delta('const s = `hello ${id} world`'), 0)
  assert.equal(scanner.delta('const x = "{ not a brace }" // }'), 0)

  const sample = [
    'export async function loadBounded(db: any, items: any[]) {',
    '  const s = `prefix ${items.length} suffix`',
    '  for (const x of items) console.log(x)',
    '  await db.from("sessions").where((q: any) => {',
    '    q.whereNull("revoked_at")',
    '  }).limit(50)',
    '}',
  ].join('\n')
  const signals = scanSourceSignals('src/bounded.ts', sample)
  assert.equal(signals.queriesWithoutLimit.length, 0)
  assert.equal(signals.awaitInLoops.length, 0)
})

test('parseCli supports --flag=value and rejects unknown flags and missing values', () => {
  const parsed = parseCli(['--target=/tmp/repo', '--include=./examples, tmp'])
  assert.equal(parsed.target, '/tmp/repo')
  assert.deepEqual(parsed.include, ['examples', 'tmp'])
  assert.throws(() => parseCli(['--unknown']), /Unknown option/)
  assert.throws(() => parseCli(['--target']), /Missing value/)
})

test('isTestFile catches singular test/, e2e/, __tests__/, and tooling/', () => {
  assert.equal(isTestFile('src/test/helper.ts'), true)
  assert.equal(isTestFile('e2e/flow.ts'), true)
  assert.equal(isTestFile('src/__tests__/a.ts'), true)
  assert.equal(isTestFile('tooling/build.ts'), true)
  assert.equal(isTestFile('src/services/auth.ts'), false)
})

test('recommendedShardingForCount uses three tiers', () => {
  assert.equal(recommendedShardingForCount(25), 'single-agent')
  assert.equal(recommendedShardingForCount(120), 'small-batches')
  assert.equal(recommendedShardingForCount(500), 'subsystem-sharded')
})

test('prepareEmergentProperties computes gravity wells, respects --include, and detects merge co-changes', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'emergent-test-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })

    mkdirSync(path.join(dir, 'src/a'), { recursive: true })
    mkdirSync(path.join(dir, 'src/b'), { recursive: true })
    mkdirSync(path.join(dir, 'examples/app'), { recursive: true })

    writeFileSync(path.join(dir, 'src/hub.ts'), 'export const hub = 1\n')
    writeFileSync(path.join(dir, 'src/a/one.ts'), 'import { hub } from "../hub.js"\nexport const a = hub\n')
    writeFileSync(path.join(dir, 'src/a/two.ts'), 'import { hub } from "../hub.js"\nexport const b = hub\n')
    writeFileSync(path.join(dir, 'src/b/three.ts'), 'import { hub } from "../hub.js"\nexport const c = hub\n')
    writeFileSync(path.join(dir, 'src/b/four.ts'), 'import { hub } from "../hub.js"\nexport const d = hub\n')
    writeFileSync(path.join(dir, 'examples/app/demo.ts'), 'export const demo = Date.now()\n')

    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })

    for (let n = 1; n <= 3; n += 1) {
      execFileSync('git', ['checkout', '-b', `pr-${n}`], { cwd: dir, stdio: 'ignore' })
      writeFileSync(path.join(dir, 'src/a/one.ts'), `import { hub } from "../hub.js"\nexport const a = hub + ${n}\n`)
      writeFileSync(path.join(dir, 'src/b/three.ts'), `import { hub } from "../hub.js"\nexport const c = hub + ${n}\n`)
      execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
      execFileSync('git', ['commit', '-m', `feat ${n}`], { cwd: dir, stdio: 'ignore' })
      execFileSync('git', ['checkout', 'main'], { cwd: dir, stdio: 'ignore' })
      execFileSync('git', ['merge', '--no-ff', `pr-${n}`, '-m', `Merge PR #${n}`], {
        cwd: dir,
        stdio: 'ignore',
      })
    }

    const defaultRun = prepareEmergentProperties({ target: dir })
    assert.equal(defaultRun.summary.sourceFileCount, 5)
    assert.equal(defaultRun.gravityWells.length, 1)
    assert.equal(defaultRun.gravityWells[0].path, 'src/hub.ts')
    assert.equal(defaultRun.coChangeClusters.length, 1)
    assert.deepEqual(defaultRun.coChangeClusters[0].files, ['src/a/one.ts', 'src/b/three.ts'])
    assert.equal(defaultRun.coChangeClusters[0].coChanges, 4)

    const withExamples = prepareEmergentProperties({ target: dir, include: ['examples'] })
    assert.equal(withExamples.summary.sourceFileCount, 6)
    assert.equal(withExamples.signals.bareClockCalls.total, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
