import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { prepareEmergentProperties, scanSourceSignals } from './prepare.mjs'

test('scanSourceSignals extracts boolean clusters, catches, await-in-loop, queries, clocks, and gates', () => {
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
    '  if (config.enabled.includes("social")) {',
    '    for (const id of ids) {',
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
  assert.equal(signals.queriesWithoutLimit.length, 1)
  assert.equal(signals.capabilityGates.length, 1)
  assert.equal(signals.awaitInLoops.length, 1)
  assert.equal(signals.catchBlocks.length, 1)
  assert.equal(signals.catchBlocks[0].bareCatch, true)
  assert.equal(signals.unboundedPromiseAll.length, 1)
})

test('prepareEmergentProperties computes gravity wells and sharding recommendation', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'emergent-test-'))
  try {
    mkdirSync(path.join(dir, 'src/a'), { recursive: true })
    mkdirSync(path.join(dir, 'src/b'), { recursive: true })
    writeFileSync(path.join(dir, 'src/hub.ts'), 'export const hub = 1\n')
    writeFileSync(path.join(dir, 'src/a/one.ts'), 'import { hub } from "../hub.js"\nexport const a = hub\n')
    writeFileSync(path.join(dir, 'src/a/two.ts'), 'import { hub } from "../hub.js"\nexport const b = hub\n')
    writeFileSync(path.join(dir, 'src/b/three.ts'), 'import { hub } from "../hub.js"\nexport const c = hub\n')
    writeFileSync(path.join(dir, 'src/b/four.ts'), 'import { hub } from "../hub.js"\nexport const d = hub\n')

    const result = prepareEmergentProperties({ target: dir })
    assert.equal(result.summary.sourceFileCount, 5)
    assert.equal(result.summary.recommendedSharding, 'single-agent')
    assert.equal(result.gravityWells.length, 1)
    assert.equal(result.gravityWells[0].path, 'src/hub.ts')
    assert.equal(result.gravityWells[0].importerCount, 4)
    assert.equal(result.gravityWells[0].distinctFolders, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
