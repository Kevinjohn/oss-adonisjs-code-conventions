import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkArchive } from './verify-archive.mjs';
import { siblingRevision } from './checkout-fleet.mjs';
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
  assert.equal(packages.length, 14);
  assert.equal(new Set(fleet.map((entry) => entry.repository)).size, 17);
  assert.deepEqual(fleet.find((entry) => entry.kind === 'starters').targets, [
    'apps/api',
    'apps/hypermedia',
    'apps/inertia-react',
    'apps/inertia-vue',
    'starters/inertia-react',
  ]);
  assert.deepEqual(packages.find(({ repository }) => repository.endsWith('sqlite-backup')).databases, ['sqlite']);
  assert.deepEqual(packages.find(({ repository }) => repository.endsWith('origin-guard')).databases, []);
  assert.deepEqual(packages.find(({ repository }) => repository.endsWith('simple-spreadsheet')).databases, []);
  assert.deepEqual(packages.find(({ repository }) => repository.endsWith('upload-guard')).databases, ['sqlite', 'pg']);
  assert.deepEqual(
    packages.find(({ repository }) => repository.endsWith('lucid-scoped-models')).databases,
    ['sqlite', 'pg']
  );
});

test('invalid capabilities, omitted kinds and duplicate identities fail before discovery', () => {
  assert.throws(() => validateFleet([...fleet, fleet[0]]), /duplicate repository/);
  assert.throws(
    () => validateFleet(fleet.map((entry) => (entry.kind === 'starters' ? { ...entry, databases: ['other'] } : entry))),
    /database list/
  );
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
  assert.match(problems[1].message, /expected 0\.2\.3 to satisfy the peer range, found 0\.1\.0/);
  assert.equal(readIndex(inventory + '\n' + inventory.split('\n')[0]).findings.length, 1);
  assert.equal(readIndex(inventory.split('\n').slice(1).join('\n')).findings.length, 1);
});

test('suite peers admit compatible published versions and keep pre-1.0 pins exact', () => {
  const { name, repository } = packages[0];
  for (const [spec, version, allowed] of [
    ['^1.0.0', '1.2.0', true],
    ['^1.0.0', '2.0.0', false],
    ['^1.1.0', '1.0.0', false],
    ['1.0.0', '1.0.0', false],
    ['0.8.1', '0.8.1', true],
    ['0.8.1', '0.8.2', false],
    ['^0.8.1', '0.9.0', false],
    ['^0.0.1', '0.0.2', false],
  ]) {
    const issues = checkReferences(
      { peerDependencies: { [name]: spec } },
      'package.json',
      new Map([[repository, version]])
    );
    assert.equal(issues.length === 0, allowed, spec + ' on ' + version);
  }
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
    [3, 4, 5, 7]
  );
});

test('relative imports must resolve in the packed file list, even when a local file exists', (t) => {
  const { root } = exampleIndex(t);
  mkdirSync(join(root, 'build/src'), { recursive: true });
  writeFileSync(join(root, 'build/src/index.js'), "export * from '../chunk.js';");
  writeFileSync(join(root, 'build/chunk.js'), 'export const value = 1;');
  const files = ['build/src/index.js'];
  assert.match(runtimeImports(root, {}, files)[0].message, /missing from the archive/);
  assert.deepEqual(runtimeImports(root, {}, [...files, 'build/chunk.js']), []);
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
  assert.match(result.stdout, /1\/17 repositories passed/);
  assert.match(result.stderr, /oss-adonisjs-account-kit +ERROR/);
  assert.match(result.stderr, /oss-adonisjs-starter-examples +ERROR/);
});

test(
  'an archive deadline stops descendants holding the build pipes in the package directory',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { root } = exampleIndex(t);
    writeFileSync(join(root, 'package.json'), '{}');
    const worker =
      "require('node:fs').writeFileSync('ready', 'ok'); setTimeout(() => console.error('escaped deadline'), 8000)";
    writeFileSync(
      join(root, 'pnpm'),
      `#!/usr/bin/env node
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(worker)}], {stdio:'inherit'});
  `,
      { mode: 0o755 }
    );
    const originalPath = process.env.PATH;
    process.env.PATH = root + ':' + originalPath;
    t.after(() => {
      process.env.PATH = originalPath;
    });
    const realTimeout = setTimeout;
    let trigger;
    t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
      if (ms === 300000) {
        trigger = callback;
        return realTimeout(callback, 10000);
      }
      return realTimeout(callback, ms, ...args);
    });
    const ready = new Promise((resolve) => {
      const watcher = watch(root, () => {
        if (existsSync(join(root, 'ready'))) resolve();
      });
      t.after(() => watcher.close());
    });
    const pending = checkArchive(root, { kind: 'package' }, {});
    await Promise.race([ready, pending.then(() => assert.fail('Build exited before the worker started'))]);
    trigger();
    const [failure] = await pending;
    assert.match(failure.message, /pnpm build timed out/);
    assert.doesNotMatch(failure.message, /escaped deadline/);
  }
);

test('only same-owner coordinated pull requests select open companion commits', () => {
  const repo = 'oss-adonisjs-account-kit';
  const head = { ref: 'feature/example', repo: { full_name: 'Kevinjohn/oss-adonisjs-code-conventions' } };
  const candidate = {
    state: 'open',
    base: { ref: 'main' },
    head: { ref: head.ref, repo: { full_name: 'Kevinjohn/' + repo }, sha: 'a'.repeat(40) },
  };
  const unexpected = () => assert.fail('Main and fork jobs must not look up companion PRs');
  assert.equal(siblingRevision(repo, undefined, unexpected), 'main');
  assert.equal(siblingRevision(repo, { head: { ...head, repo: null } }, unexpected), 'main');
  assert.equal(
    siblingRevision(repo, { head }, () => []),
    'main'
  );
  assert.equal(
    siblingRevision(repo, { head }, () => [{ ...candidate, state: 'closed' }]),
    'main'
  );
  assert.equal(
    siblingRevision(repo, { head }, () => [{ ...candidate, head: { ...head, repo: { full_name: 'fork/' + repo } } }]),
    'main'
  );
  assert.equal(
    siblingRevision(repo, { head }, () => [candidate]),
    candidate.head.sha
  );
  assert.throws(
    () =>
      siblingRevision(repo, { head }, () => {
        throw new Error('lookup failed');
      }),
    /lookup failed/
  );
});

test('CI verifies the caller with the called workflow revision and runs the full inventory on changes and schedules', () => {
  const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
  const single = workflow('verify');
  const all = workflow('fleet');
  assert.match(single, /workflow_call:/);
  assert.ok(single.includes('ref: ${{ job.workflow_sha }}'));
  assert.match(single, /^\s*run: node oss-adonisjs-code-conventions\/scripts\/verify\.mjs "\$TARGET"$/m);
  assert.match(all, /^\s*run: PNPM_CONFIG_LOCKFILE=false pnpm verify:all$/m);
  for (const trigger of ['pull_request:', 'schedule:', 'workflow_dispatch:', 'pnpm verify:all'])
    assert.ok(all.includes(trigger));
  for (const source of [single, all]) {
    assert.match(source, /contents: read/);
    assert.doesNotMatch(source, /continue-on-error: true|contents: write/);
  }
});
