import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runtimeImports } from './runtime-imports.mjs';
import { checkReferences, fleet, readIndex, validateFleet } from './fleet.mjs';

const cli = fileURLToPath(new URL('./verify.mjs', import.meta.url));
const index = fleet.find((entry) => entry.kind === 'index');
const packages = fleet.filter((entry) => entry.kind === 'package');
const inventory = fleet
  .filter((entry) => entry !== index)
  .map(({ repository }) => `[Link](https://github.com/Kevinjohn/${repository}) \`v0.2.3\``)
  .join('\n');

function run(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function exampleIndex(t) {
  const base = mkdtempSync(join(tmpdir(), 'verify-fleet-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, index.repository);
  mkdirSync(root);
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'README.md'), inventory);
  execFileSync('git', ['add', 'README.md'], { cwd: root });
  return { base, root };
}

test('the published fleet includes every package and all five starter targets', () => {
  assert.equal(packages.length, 11);
  assert.equal(new Set(fleet.map((entry) => entry.repository)).size, 14);
  assert.deepEqual(fleet.find((entry) => entry.kind === 'starters').targets, [
    'apps/api',
    'apps/hypermedia',
    'apps/inertia-react',
    'apps/inertia-vue',
    'starters/inertia-react',
  ]);
  assert.deepEqual(packages.find(({ repository }) => repository.endsWith('sqlite-backup')).databases, ['sqlite']);
  assert.deepEqual(packages.find(({ repository }) => repository.endsWith('origin-guard')).databases, []);
});

test('invalid capabilities, omitted kinds and duplicate identities fail before discovery', () => {
  assert.throws(() => validateFleet([...fleet, fleet[0]]), /duplicate repository/);
  assert.throws(
    () => validateFleet([...fleet, { ...packages[0], repository: 'oss-adonisjs-example' }]),
    /duplicate package/
  );
  assert.throws(() => validateFleet(fleet.filter((entry) => entry !== index)), /Missing repository kind: index/);
  for (const invalid of [{ repository: '../outside' }, { commands: 1 }, { databases: ['other'] }]) {
    assert.throws(() => validateFleet([{ ...packages[0], ...invalid }, ...fleet.slice(1)]), /repository|command flag/);
  }
});

test('the published index resolves renamed packages and detects conflicting or missing entries', () => {
  const { versions, findings } = readIndex(inventory);
  assert.deepEqual(findings, []);
  const name = '@kevinjohn/adonisjs-request-deduplication';
  const url =
    'https://github.com/Kevinjohn/oss-adonisjs-duplicate-request-guard/releases/download/v0.2.3/kevinjohn-adonisjs-request-deduplication-0.2.3.tgz';
  const pkg = { dependencies: { [name]: url }, peerDependencies: { [name]: '0.2.3' } };
  assert.deepEqual(checkReferences(pkg, 'apps/api/package.json', versions), []);
  pkg.dependencies[name] = url.replace('duplicate-request-guard', 'request-deduplication');
  assert.equal(checkReferences(pkg, 'package.json').length, 1);
  pkg.dependencies[name] = url.replace('v0.2.3', 'v0.2.2');
  pkg.peerDependencies[name] = '0.1.0';
  const problems = checkReferences(pkg, 'apps/api/package.json', versions);
  assert.equal(problems.length, 2);
  assert.match(problems[0].message, /expected .*v0\.2\.3.*found .*v0\.2\.2/);
  assert.match(problems[1].message, /expected 0\.2\.3, found 0\.1\.0/);
  assert.equal(readIndex(inventory + '\n' + inventory.split('\n')[0]).findings.length, 1);
  assert.equal(readIndex(inventory.split('\n').slice(1).join('\n')).findings.length, 1);
});

test('shipped JavaScript cannot load a development-only package', (t) => {
  const { root } = exampleIndex(t);
  mkdirSync(join(root, 'build'));
  writeFileSync(
    join(root, 'build/index.js'),
    [
      "// import { test } from '@japa/runner'",
      "import db from '@adonisjs/lucid/services/db'",
      "await import('@japa/runner/types')",
      "export { format } from 'prettier'",
      "import 'missing-package'",
      "import fs from 'node:fs'",
      "import '../local.js'",
      "import '#private/module'",
    ].join('\n')
  );
  const pkg = {
    devDependencies: { '@japa/runner': '^5', '@adonisjs/lucid': '^22', prettier: '^3' },
    peerDependencies: { '@adonisjs/lucid': '^22' },
  };
  const findings = runtimeImports(root, pkg, ['build/index.js']);
  assert.deepEqual(
    findings.map(({ line }) => line),
    [3, 4, 5]
  );
});

test('single-checkout CLI reports actual failure, recovery and unsupported checkouts', (t) => {
  const { root, base } = exampleIndex(t);
  const pass = run(root);
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /1\/1 repositories passed/);
  writeFileSync(join(root, 'README.md'), inventory.split('\n').slice(1).join('\n'));
  const failure = run(root);
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /oss-adonisjs-repos FLEET README.md Missing link/);
  writeFileSync(join(root, 'README.md'), inventory + '\nRun `pnpm missing-command`.');
  const badCommand = run(root);
  assert.equal(badCommand.status, 1);
  assert.match(badCommand.stderr, /DOC-1 README.md.*missing-command/);
  assert.match(run(base).stderr, /No fleet profile/);
  assert.match(run().stderr, /Usage:/);
});

test('a package cannot bypass checks by dropping its framework dependency', (t) => {
  const { base } = exampleIndex(t);
  const root = join(base, packages[0].repository);
  mkdirSync(root);
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: packages[0].name }));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FLEET package.json Expected an AdonisJS package root/);
  assert.match(result.stderr, /DOC-2 CHANGELOG.md Missing package documentation/);
});

test('fleet CLI continues after missing checkouts and counts only verified repositories', (t) => {
  const { base } = exampleIndex(t);
  const result = run('--all', base);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /1\/14 repositories passed/);
  assert.match(result.stderr, /oss-adonisjs-account-kit +ERROR/);
  assert.match(result.stderr, /oss-adonisjs-starter-examples +ERROR/);
});

test('CI verifies the caller with the called workflow revision and runs the full inventory on changes and schedules', () => {
  const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
  const single = workflow('verify');
  const all = workflow('fleet');
  assert.match(single, /workflow_call:/);
  assert.ok(single.includes('ref: ${{ job.workflow_sha }}'));
  assert.ok(single.includes('node oss-adonisjs-code-conventions/scripts/verify.mjs "$TARGET"'));
  for (const trigger of ['pull_request:', 'schedule:', 'workflow_dispatch:', 'pnpm verify:all'])
    assert.ok(all.includes(trigger));
  for (const source of [single, all]) {
    assert.match(source, /contents: read/);
    assert.doesNotMatch(source, /continue-on-error: true|contents: write/);
  }
});
