import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  extractAddedEnvKeys,
  extractDocSignalsFromPatch,
  extractSymbolsFromPatch,
  isPrReference,
  isTestPath,
  prepareNegativeSpace,
} from './prepare.mjs'

test('extractSymbolsFromPatch pulls exported, hunk-header enclosing names, and skips tests and noisy builtins', () => {
  const patch = [
    '+++ b/src/user_rows.ts',
    '@@ -25,3 +25,4 @@ export async function pruneExpiredTokens(trx: any) {',
    '+  rmSync(tmpPath)',
    '+export async function deleteUserRows(userId: number) {',
    '+  if (true) { return null }',
    '+export const MAX_RETRIES = 3',
    '+++ b/src/test/user_rows.ts',
    '+export function helperInSingularTestDir() {}',
    '+++ b/tests/user_rows.spec.ts',
    '+export function helperInTest() {}',
  ].join('\n')

  const symbols = extractSymbolsFromPatch(patch)
  assert.deepEqual(symbols, ['pruneExpiredTokens', 'deleteUserRows', 'MAX_RETRIES'])
})

test('isTestPath catches singular test/, e2e/, __tests__/, and tooling/', () => {
  assert.equal(isTestPath('src/test/helpers.ts'), true)
  assert.equal(isTestPath('e2e/login.ts'), true)
  assert.equal(isTestPath('apps/web/__tests__/panel.tsx'), true)
  assert.equal(isTestPath('tooling/check.ts'), true)
  assert.equal(isTestPath('src/services/auth.ts'), false)
})

test('isPrReference detects numeric PR numbers and GitHub PR URLs', () => {
  assert.equal(isPrReference('143'), true)
  assert.equal(isPrReference('https://github.com/org/repo/pull/143'), true)
  assert.equal(isPrReference('main'), false)
  assert.equal(isPrReference('HEAD~1..HEAD'), false)
})

test('extractAddedEnvKeys finds env.get and process.env keys only on added lines', () => {
  const patch = [
    '-const old = env.get("OLD_KEY")',
    '+const a = env.get("NEW_API_KEY")',
    '+const b = process.env.WEBHOOK_SECRET',
  ].join('\n')

  assert.deepEqual(extractAddedEnvKeys(patch), ['NEW_API_KEY', 'WEBHOOK_SECRET'])
})

test('prepareNegativeSpace ignores untracked files, checks nested .env.example, and fails loudly on bad ref', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neg-space-test-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })

    mkdirSync(path.join(dir, 'apps/backend'), { recursive: true })
    mkdirSync(path.join(dir, 'src'), { recursive: true })
    mkdirSync(path.join(dir, 'docs'), { recursive: true })

    writeFileSync(path.join(dir, 'apps/backend/.env.example'), 'EXISTING_KEY=\n')
    writeFileSync(path.join(dir, 'src/delete_user.ts'), 'export function deleteUserRows() {}\n')
    writeFileSync(path.join(dir, 'src/caller.ts'), 'import { deleteUserRows } from "./delete_user.js"\ndeleteUserRows()\n')
    writeFileSync(path.join(dir, 'src/sibling.ts'), 'export function archiveUserRows() {}\n')
    writeFileSync(path.join(dir, 'docs/guide.md'), 'Call `deleteUserRows` to remove a user.\n')

    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })

    writeFileSync(
      path.join(dir, 'src/delete_user.ts'),
      'export function deleteUserRows(force: boolean) {\n  return env.get("MISSING_ENV_KEY")\n}\n'
    )
    execFileSync('git', ['add', 'src/delete_user.ts'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'update deleteUserRows'], { cwd: dir, stdio: 'ignore' })

    // Create an untracked directory (like graphify-out/) — must NOT hide HEAD~1..HEAD diff.
    mkdirSync(path.join(dir, 'graphify-out'), { recursive: true })
    writeFileSync(path.join(dir, 'graphify-out/graph.json'), '{}')

    const result = prepareNegativeSpace({ target: dir })
    assert.equal(result.empty, false)
    assert.equal(result.triage, 'small')
    assert.deepEqual(result.changedSymbols, ['deleteUserRows'])
    assert.deepEqual(result.envExampleFiles, ['apps/backend/.env.example'])
    assert.deepEqual(result.missingEnvKeys, ['MISSING_ENV_KEY'])

    const ref = result.outsideReferences.find((r) => r.symbol === 'deleteUserRows')
    assert.ok(ref)
    assert.equal(ref.codeHits[0].path, 'src/caller.ts')
    assert.equal(ref.docHits[0].path, 'docs/guide.md')

    // Invalid ref must fail loudly rather than returning empty: true.
    assert.throws(() => prepareNegativeSpace({ target: dir, diff: 'nonexistent-ref-xyz' }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extractDocSignalsFromPatch and docs-only triage surface stale anchors and doc identifiers', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neg-space-docs-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })

    mkdirSync(path.join(dir, 'src'), { recursive: true })
    mkdirSync(path.join(dir, 'docs'), { recursive: true })
    writeFileSync(path.join(dir, 'src/auth.ts'), 'export const E_TOKEN_EXPIRED = "E_TOKEN_EXPIRED"\n')
    writeFileSync(path.join(dir, 'docs/a.md'), 'old\n')
    writeFileSync(path.join(dir, 'docs/b.md'), 'old\n')
    writeFileSync(path.join(dir, 'docs/c.md'), 'old\n')
    writeFileSync(path.join(dir, 'docs/d.md'), 'old\n')

    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })

    writeFileSync(
      path.join(dir, 'docs/a.md'),
      'See src/auth.ts#L55, https://github.com/org/repo/blob/main/src/auth.ts#L999, and `E_TOKEN_EXPIRED`.\n'
    )
    writeFileSync(path.join(dir, 'docs/b.md'), 'updated\n')
    writeFileSync(path.join(dir, 'docs/c.md'), 'updated\n')
    writeFileSync(path.join(dir, 'docs/d.md'), 'updated\n')

    const result = prepareNegativeSpace({ target: dir, diff: 'working-tree' })
    assert.equal(result.triage, 'docs-only')
    assert.equal(result.docSignals.brokenAnchors.length, 1)
    assert.equal(result.docSignals.brokenAnchors[0].status, 'out-of-range')
    assert.ok(result.docSignals.identifiers.includes('E_TOKEN_EXPIRED'))
    assert.ok(result.outsideReferences.some((r) => r.symbol === 'E_TOKEN_EXPIRED'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
