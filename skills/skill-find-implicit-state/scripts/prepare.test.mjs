import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { prepareImplicitState, scanImplicitStateSignals } from './prepare.mjs'

test('scanImplicitStateSignals detects field clusters, ambient state, class fields, hooks, branches, and storage keys', () => {
  const sample = [
    'let activeToken = null',
    'const cache = new Map()',
    'export interface AccountRow {',
    '  password: string | null',
    '  unverifiedEmail: string | null',
    '  confirmedAt: Date | null',
    '  isLocked: boolean',
    '}',
    'export class SessionGuard {',
    '  #state = { kind: "guest" }',
    '  #memo?: string',
    '  handle(session: any, mode: string, revisionKey: string) {',
    '    session.put("accountKitRevision", 1)',
    '    session.get(revisionKey)',
    '    if (mode === "a") return 1',
    '    if (mode === "b") return 2',
    '    if (mode === "c") return 3',
    '  }',
    '}',
    'export function Panel() {',
    '  const [a] = useState(false)',
    '  const [b] = useState(false)',
    '  const [c] = useState(null)',
    '  const r = useRef(null)',
    '  return [a, b, c, r]',
    '}',
  ].join('\n')

  const res = scanImplicitStateSignals('src/sample.tsx', sample)
  assert.equal(res.moduleMutableState.length, 2)
  assert.equal(res.stateFieldClusters.length, 1)
  assert.deepEqual(res.stateFieldClusters[0].fields, [
    'password',
    'unverifiedEmail',
    'confirmedAt',
    'isLocked',
  ])
  assert.equal(res.classStateFields.length, 2)
  assert.equal(res.storageKeys.length, 2)
  assert.deepEqual(
    res.storageKeys.map((k) => k.key),
    ['accountKitRevision', 'revisionKey']
  )
  assert.equal(res.uiStateCluster?.hookCount, 4)
  assert.equal(res.lifecycleComparison?.branchCount, 3)
})

test('prepareImplicitState scans a directory and skips test files', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'implicit-state-test-'))
  try {
    mkdirSync(path.join(dir, 'src'), { recursive: true })
    mkdirSync(path.join(dir, 'tests'), { recursive: true })
    writeFileSync(path.join(dir, 'src/cache.ts'), 'let shared = 0\nexport const get = () => shared\n')
    writeFileSync(path.join(dir, 'tests/cache.spec.ts'), 'let ignored = 0\n')

    const result = prepareImplicitState({ target: dir })
    assert.equal(result.summary.sourceFileCount, 1)
    assert.equal(result.signals.moduleMutableState.total, 1)
    assert.equal(result.signals.moduleMutableState.items[0].path, 'src/cache.ts')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
