import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  extractAddedEnvKeys,
  extractSymbolsFromPatch,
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
    '+++ b/tests/user_rows.spec.ts',
    '+export function helperInTest() {}',
  ].join('\n')

  const symbols = extractSymbolsFromPatch(patch)
  assert.deepEqual(symbols, ['pruneExpiredTokens', 'deleteUserRows', 'MAX_RETRIES'])
})

test('extractAddedEnvKeys finds env.get and process.env keys only on added lines', () => {
  const patch = [
    '-const old = env.get("OLD_KEY")',
    '+const a = env.get("NEW_API_KEY")',
    '+const b = process.env.WEBHOOK_SECRET',
  ].join('\n')

  assert.deepEqual(extractAddedEnvKeys(patch), ['NEW_API_KEY', 'WEBHOOK_SECRET'])
})

test('prepareNegativeSpace finds outside-diff code/doc hits, siblings, and missing env keys', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neg-space-test-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })

    mkdirSync(path.join(dir, 'src'), { recursive: true })
    mkdirSync(path.join(dir, 'docs'), { recursive: true })

    writeFileSync(path.join(dir, '.env.example'), 'EXISTING_KEY=\n')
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

    const result = prepareNegativeSpace({ target: dir, diff: 'working-tree' })
    assert.equal(result.empty, false)
    assert.equal(result.triage, 'small')
    assert.deepEqual(result.changedSymbols, ['deleteUserRows'])
    assert.deepEqual(result.missingEnvKeys, ['MISSING_ENV_KEY'])

    const ref = result.outsideReferences.find((r) => r.symbol === 'deleteUserRows')
    assert.ok(ref)
    assert.equal(ref.codeHits[0].path, 'src/caller.ts')
    assert.equal(ref.docHits[0].path, 'docs/guide.md')

    const srcSiblings = result.siblingFiles.find((s) => s.dir === 'src')
    assert.ok(srcSiblings)
    assert.ok(srcSiblings.files.includes('src/sibling.ts'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
