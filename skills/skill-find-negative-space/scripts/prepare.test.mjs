import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  extractAddedEnvKeys,
  extractSymbolsFromPatch,
  isPrReference,
  isTestPath,
  parseCli,
  prepareNegativeSpace,
} from './prepare.mjs'

test('extractSymbolsFromPatch captures deleted exports after markdown files and skips tests/builtins', () => {
  const patch = [
    '--- a/docs/guide.md',
    '+++ b/docs/guide.md',
    '+Some docs change',
    '--- a/src/removed.ts',
    '+++ /dev/null',
    '-export function legacyRemoveMe() {}',
    '--- a/src/user_rows.ts',
    '+++ b/src/user_rows.ts',
    '@@ -25,3 +25,4 @@ export async function pruneExpiredTokens(trx: any) {',
    '+  rmSync(tmpPath)',
    '+export async function deleteUserRows(userId: number) {',
    '+export const MAX_RETRIES = 3',
    '--- a/src/test/user_rows.ts',
    '+++ b/src/test/user_rows.ts',
    '+export function helperInSingularTestDir() {}',
  ].join('\n')

  const symbols = extractSymbolsFromPatch(patch)
  assert.deepEqual(symbols, ['legacyRemoveMe', 'pruneExpiredTokens', 'deleteUserRows', 'MAX_RETRIES'])
})

test('parseCli supports --flag=value and rejects unknown flags and missing values', () => {
  const parsed = parseCli(['--target=/tmp/repo', '--diff=main', '--include=./examples, tmp'])
  assert.equal(parsed.target, '/tmp/repo')
  assert.equal(parsed.diff, 'main')
  assert.deepEqual(parsed.include, ['examples', 'tmp'])

  assert.throws(() => parseCli(['--bogus']), /Unknown option/)
  assert.throws(() => parseCli(['--diff']), /Missing value/)
})

test('isTestPath catches singular test/, e2e/, __tests__/, and tooling/', () => {
  assert.equal(isTestPath('src/test/helpers.ts'), true)
  assert.equal(isTestPath('e2e/login.ts'), true)
  assert.equal(isTestPath('apps/web/__tests__/panel.tsx'), true)
  assert.equal(isTestPath('tooling/check.ts'), true)
  assert.equal(isTestPath('src/services/auth.ts'), false)
})

test('isPrReference detects numeric PR numbers (up to 6 digits) and GitHub PR URLs', () => {
  assert.equal(isPrReference('143'), true)
  assert.equal(isPrReference('https://github.com/org/repo/pull/143'), true)
  assert.equal(isPrReference('1234567'), false)
  assert.equal(isPrReference('main'), false)
  assert.equal(isPrReference('HEAD~1..HEAD'), false)
})

test('extractAddedEnvKeys preserves originating path and finds env.get / process.env keys', () => {
  const patch = [
    '+++ b/apps/api/src/config.ts',
    '-const old = env.get("OLD_KEY")',
    '+const a = env.get("NEW_API_KEY")',
    '+const b = process.env.WEBHOOK_SECRET',
  ].join('\n')

  assert.deepEqual(extractAddedEnvKeys(patch), [
    { key: 'NEW_API_KEY', path: 'apps/api/src/config.ts' },
    { key: 'WEBHOOK_SECRET', path: 'apps/api/src/config.ts' },
  ])
})

test('prepareNegativeSpace ignores untracked files, checks closest .env.example, reports commit, and fails loudly on bad ref', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neg-space-test-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })

    mkdirSync(path.join(dir, 'apps/backend/src'), { recursive: true })
    mkdirSync(path.join(dir, 'docs'), { recursive: true })

    writeFileSync(path.join(dir, 'apps/backend/.env.example'), 'EXISTING_KEY=\n')
    writeFileSync(path.join(dir, 'apps/backend/src/delete_user.ts'), 'export function deleteUserRows() {}\n')
    writeFileSync(path.join(dir, 'apps/backend/src/caller.ts'), 'import { deleteUserRows } from "./delete_user.js"\ndeleteUserRows()\n')
    writeFileSync(path.join(dir, 'apps/backend/src/sibling.ts'), 'export function archiveUserRows() {}\n')
    writeFileSync(path.join(dir, 'docs/guide.md'), 'Call `deleteUserRows` to remove a user.\n')

    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })

    writeFileSync(
      path.join(dir, 'apps/backend/src/delete_user.ts'),
      'export function deleteUserRows(force: boolean) {\n  return env.get("MISSING_ENV_KEY")\n}\n'
    )
    execFileSync('git', ['add', 'apps/backend/src/delete_user.ts'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'update deleteUserRows'], { cwd: dir, stdio: 'ignore' })

    // Untracked folder must NOT hide HEAD~1..HEAD diff.
    mkdirSync(path.join(dir, 'graphify-out'), { recursive: true })
    writeFileSync(path.join(dir, 'graphify-out/graph.json'), '{}')

    const result = prepareNegativeSpace({ target: dir })
    assert.equal(result.empty, false)
    assert.ok(result.commit)
    // Changing an exported symbol elevates triage to full even on 1 file.
    assert.equal(result.triage, 'full')
    assert.deepEqual(result.changedSymbols, ['deleteUserRows'])
    assert.deepEqual(result.envExampleFiles, ['apps/backend/.env.example'])
    assert.equal(result.missingEnvKeys.length, 1)
    assert.equal(result.missingEnvKeys[0].key, 'MISSING_ENV_KEY')

    const ref = result.outsideReferences.find((r) => r.symbol === 'deleteUserRows')
    assert.ok(ref)
    assert.equal(ref.codeHits[0].path, 'apps/backend/src/caller.ts')
    assert.equal(ref.docHits[0].path, 'docs/guide.md')

    // Invalid ref must fail loudly mentioning git diff and the bad ref.
    assert.throws(
      () => prepareNegativeSpace({ target: dir, diff: 'nonexistent-ref-xyz' }),
      /git diff.*nonexistent-ref-xyz/
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extractDocSignalsFromPatch validates start/end anchor bounds, skips external URLs, and handles docs-only triage', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neg-space-docs-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })

    mkdirSync(path.join(dir, 'src'), { recursive: true })
    mkdirSync(path.join(dir, 'docs'), { recursive: true })
    writeFileSync(path.join(dir, 'src/auth.ts'), 'export const E_TOKEN_EXPIRED = "E_TOKEN_EXPIRED"\n')
    writeFileSync(path.join(dir, 'docs/a.md'), 'old\n')

    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })

    writeFileSync(
      path.join(dir, 'docs/a.md'),
      'See src/auth.ts#L0, src/auth.ts#L1-L99, https://github.com/org/repo/blob/main/src/auth.ts#L999, and `E_TOKEN_EXPIRED`.\n'
    )

    const result = prepareNegativeSpace({ target: dir, diff: 'working-tree' })
    assert.equal(result.triage, 'docs-only')
    assert.equal(result.docSignals.brokenAnchors.length, 2)
    assert.ok(result.docSignals.identifiers.includes('E_TOKEN_EXPIRED'))
    assert.ok(result.outsideReferences.some((r) => r.symbol === 'E_TOKEN_EXPIRED'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
