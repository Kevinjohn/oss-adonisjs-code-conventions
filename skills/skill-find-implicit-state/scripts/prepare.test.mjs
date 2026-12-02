import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  prepareImplicitState,
  scanImplicitStateSignals,
  scanMigrationGuards,
} from './prepare.mjs'

test('scanImplicitStateSignals detects field clusters, ambient state, class fields, hooks, branches, and cookie/cache/storage keys', () => {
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
    '  handle(session: any, request: any, response: any, cache: any, mode: string, revisionKey: string) {',
    '    session.put("accountKitRevision", 1)',
    '    session.get(revisionKey)',
    '    response.cookie("last_method", "github")',
    '    request.plainCookie("csrf_hint")',
    '    cache.set("tenant_flags", true)',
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
  assert.deepEqual(
    res.storageKeys.map((k) => k.key),
    ['accountKitRevision', 'revisionKey', 'last_method', 'csrf_hint', 'tenant_flags']
  )
  assert.equal(res.uiStateCluster?.hookCount, 4)
  assert.equal(res.lifecycleComparison?.branchCount, 3)
})

test('scanMigrationGuards extracts nullable columns, unique, FK, and CHECK constraints per table', () => {
  const migration = [
    'export default class extends BaseSchema {',
    '  protected tableName = "social_identities"',
    '  async up() {',
    '    this.schema.createTable(this.tableName, (table) => {',
    '      table.increments("id")',
    '      table.integer("user_id").notNullable().references("id").inTable("users")',
    '      table.timestamp("confirmed_at").nullable()',
    '      table',
    '        .string("unverified_email")',
    '        .nullable()',
    '      table.unique(["provider", "provider_user_id"])',
    '      table.checkRaw("confirmed_at IS NOT NULL OR unverified_email IS NOT NULL")',
    '    })',
    '  }',
    '}',
  ].join('\n')

  const guards = scanMigrationGuards('database/migrations/001_social.ts', migration)
  assert.equal(guards.length, 1)
  assert.equal(guards[0].table, 'social_identities')
  assert.deepEqual(guards[0].nullableColumns, ['confirmed_at', 'unverified_email'])
  assert.equal(guards[0].uniqueConstraints.length, 1)
  assert.equal(guards[0].foreignKeys.length, 1)
  assert.equal(guards[0].checkConstraints.length, 1)
})

test('prepareImplicitState indexes migrations, respects --include, and skips singular test/ folders', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'implicit-state-test-'))
  try {
    mkdirSync(path.join(dir, 'src/test'), { recursive: true })
    mkdirSync(path.join(dir, 'examples/app'), { recursive: true })
    mkdirSync(path.join(dir, 'database/migrations'), { recursive: true })
    writeFileSync(path.join(dir, 'src/cache.ts'), 'let shared = 0\nexport const get = () => shared\n')
    writeFileSync(path.join(dir, 'src/test/cache.ts'), 'let ignored = 0\n')
    writeFileSync(path.join(dir, 'examples/app/demo.ts'), 'let demoState = 0\n')
    writeFileSync(
      path.join(dir, 'database/migrations/001_users.ts'),
      'this.schema.createTable("users", (table) => { table.string("email").nullable().unique() })\n'
    )

    const result = prepareImplicitState({ target: dir })
    assert.equal(result.summary.sourceFileCount, 2)
    assert.equal(result.summary.migrationFileCount, 1)
    assert.equal(result.schemaGuards.length, 1)
    assert.equal(result.schemaGuards[0].table, 'users')
    assert.equal(result.signals.moduleMutableState.total, 1)

    const withExamples = prepareImplicitState({ target: dir, include: ['examples'] })
    assert.equal(withExamples.signals.moduleMutableState.total, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
