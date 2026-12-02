import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  parseCli,
  prepareImplicitState,
  scanImplicitStateSignals,
  scanMigrationGuards,
} from './prepare.mjs'

test('scanImplicitStateSignals detects field clusters, ambient state after template interpolation, class fields, hooks, branches, and cookie/cache/storage keys', () => {
  const sample = [
    'const msg = `hello ${userId}`',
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
    '  useEffect(() => {}, [a])',
    '  const r = useRef(null)',
    '  return [a, b, r]',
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

test('scanMigrationGuards reads only up(), handles arbitrary column types, and skips down() constraints', () => {
  const migration = [
    'export default class extends BaseSchema {',
    '  protected tableName = "social_identities"',
    '  async up() {',
    '    this.schema.createTable(this.tableName, (table) => {',
    '      table.increments("id")',
    '      table.integer("user_id").notNullable().references("id").inTable("users")',
    '      table.string("bio")',
    '      table.binary("photo").nullable()',
    '      table',
    '        .string("unverified_email")',
    '        .nullable()',
    '      table.unique(["provider", "provider_user_id"])',
    '      table.checkRaw("photo IS NOT NULL OR unverified_email IS NOT NULL")',
    '    })',
    '  }',
    '  async down() {',
    '    this.schema.alterTable(this.tableName, (table) => {',
    '      table.unique(["rollback_only_col"])',
    '    })',
    '  }',
    '}',
  ].join('\n')

  const guards = scanMigrationGuards('database/migrations/001_social.ts', migration)
  assert.equal(guards.length, 1)
  assert.equal(guards[0].table, 'social_identities')
  assert.equal(guards[0].direction, 'up')
  assert.deepEqual(guards[0].nullableColumns, ['photo', 'unverified_email'])
  assert.equal(guards[0].uniqueConstraints.length, 1)
  assert.equal(guards[0].foreignKeys.length, 1)
  assert.equal(guards[0].checkConstraints.length, 1)
})

test('parseCli supports --flag=value and rejects unknown flags and missing values', () => {
  const parsed = parseCli(['--target=/tmp/repo', '--include=./examples, tmp'])
  assert.equal(parsed.target, '/tmp/repo')
  assert.deepEqual(parsed.include, ['examples', 'tmp'])
  assert.throws(() => parseCli(['--bad-flag']), /Unknown option/)
  assert.throws(() => parseCli(['--out']), /Missing value/)
})

test('prepareImplicitState keeps per-file schema provenance, respects --include, and skips singular test/ folders', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'implicit-state-test-'))
  try {
    mkdirSync(path.join(dir, 'src/test'), { recursive: true })
    mkdirSync(path.join(dir, 'examples/app'), { recursive: true })
    mkdirSync(path.join(dir, 'apps/a/database/migrations'), { recursive: true })
    mkdirSync(path.join(dir, 'apps/b/database/migrations'), { recursive: true })
    writeFileSync(path.join(dir, 'src/cache.ts'), 'let shared = 0\nexport const get = () => shared\n')
    writeFileSync(path.join(dir, 'src/test/cache.ts'), 'let ignored = 0\n')
    writeFileSync(path.join(dir, 'examples/app/demo.ts'), 'let demoState = 0\n')
    writeFileSync(
      path.join(dir, 'apps/a/database/migrations/001_users.ts'),
      'this.schema.createTable("users", (table) => { table.string("email").nullable().unique() })\n'
    )
    writeFileSync(
      path.join(dir, 'apps/b/database/migrations/001_users.ts'),
      'this.schema.createTable("users", (table) => { table.string("email").nullable() })\n'
    )

    const result = prepareImplicitState({ target: dir })
    assert.equal(result.summary.migrationFileCount, 2)
    assert.equal(result.schemaGuards.total, 2)
    assert.equal(result.schemaGuards.items[0].path, 'apps/a/database/migrations/001_users.ts')
    assert.equal(result.schemaGuards.items[1].path, 'apps/b/database/migrations/001_users.ts')
    assert.equal(result.signals.moduleMutableState.total, 1)

    const withExamples = prepareImplicitState({ target: dir, include: ['examples'] })
    assert.equal(withExamples.signals.moduleMutableState.total, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
