import assert from 'node:assert/strict';
import test from 'node:test';
import { checkMetadata } from './verify-metadata.mjs';
import { CHECKS } from './check-conventions.mjs';

const profile = {
  repository: 'oss-adonisjs-example',
  kind: 'package',
  name: '@kevinjohn/adonisjs-example',
  databases: ['sqlite', 'pg'],
  commands: true,
};

function manifest(overrides = {}) {
  return {
    name: profile.name,
    version: '0.5.0',
    license: 'MIT',
    repository: {
      type: 'git',
      url: 'git+https://github.com/Kevinjohn/oss-adonisjs-example.git',
    },
    engines: { node: '>=24.0.0' },
    packageManager: 'pnpm@11.23.0',
    type: 'module',
    peerDependencies: {
      '@adonisjs/core': '^7.0.0',
      '@kevinjohn/adonisjs-account-kit': '0.17.4',
      luxon: '^3.0.0',
    },
    devDependencies: {
      '@adonisjs/core': '^7.0.1',
      '@kevinjohn/adonisjs-account-kit':
        'https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/download/v0.17.4/account-kit-0.17.4.tgz',
    },
    dependencies: { luxon: '^3.0.0' },
    scripts: Object.fromEntries(
      [
        'typecheck',
        'lint',
        'format',
        'format:check',
        'quick:test',
        'test',
        'test:built-exports',
        'test:consumer',
        'docs:build',
        'compile',
        'build',
        'check',
        'test:pg',
      ].map((name) => [name, name === 'compile' ? 'tsdown && adonis-kit index build/commands' : 'node script'])
    ),
    ...overrides,
  };
}

test('accepts a package manifest with suite metadata, matching first-party releases, and required scripts', () => {
  assert.deepEqual(checkMetadata('/tmp/example', profile, manifest()), []);
});

test('reports bad identity, runtime metadata, peer placement and script requirements', () => {
  const pkg = manifest({
    name: 'wrong-name',
    license: 'ISC',
    engines: { node: '>=18' },
    packageManager: 'npm@10.0.0',
    type: 'commonjs',
    peerDependencies: {
      external: '1.2.3',
      '@adonisjs/core': '^6.0.0',
      '@kevinjohn/adonisjs-account-kit': '0.17.4',
    },
    devDependencies: {},
    dependencies: {
      eslint: '^10.0.0',
      '@types/node': '^24.0.0',
      '@japa/assert': '^4.0.0',
      '@adonisjs/core': '^7.0.0',
    },
    optionalDependencies: {
      prettier: '^3.0.0',
      '@adonisjs/lucid': '^22.0.0',
    },
    scripts: {},
  });
  const findings = checkMetadata('/tmp/example', profile, pkg).map(({ message }) => message);
  assert.ok(findings.some((message) => message.includes('package name')));
  assert.ok(findings.some((message) => message.includes('license')));
  assert.ok(findings.some((message) => message.includes('Node 24')));
  assert.ok(findings.some((message) => message.includes('package manager')));
  assert.ok(findings.some((message) => message.includes('type')));
  assert.ok(
    findings.some((message) => message.includes('@adonisjs/core') && message.includes('below the agreed minimum'))
  );
  assert.ok(findings.some((message) => message.includes('also be a devDependency')));
  assert.ok(findings.some((message) => message.includes('eslint')));
  assert.ok(findings.some((message) => message.includes('@types/node')));
  assert.ok(findings.some((message) => message.includes('@japa/assert')));
  assert.ok(findings.some((message) => message.includes('@adonisjs/core')));
  assert.ok(findings.some((message) => message.includes('prettier') && message.includes('optional dependency')));
  assert.ok(findings.some((message) => message.includes('@adonisjs/lucid') && message.includes('optional dependency')));
  assert.ok(findings.some((message) => message.includes('test:pg')));
  assert.ok(findings.some((message) => message.includes('docs:build')));
});

test('requires PostgreSQL test scripts only for profiles that include PostgreSQL', () => {
  const sqliteProfile = { ...profile, databases: ['sqlite'], commands: false };
  const pkg = manifest({
    scripts: { ...manifest().scripts, 'test:pg': undefined },
  });
  assert.deepEqual(checkMetadata('/tmp/example', sqliteProfile, pkg), []);
});

test('checks starter and private conventions repository script profiles', () => {
  const startersProfile = {
    repository: 'oss-adonisjs-starter-examples',
    kind: 'starters',
    databases: ['sqlite'],
    commands: false,
  };
  const starterScripts = [
    'test:app',
    'test:starter',
    'test:e2e:all',
    'test',
    'lint',
    'typecheck',
    'format',
    'format:check',
    'check',
    'check:changed',
    'test:rc',
    'test:pg',
  ];
  const starters = {
    name: 'oss-adonisjs-starter-examples',
    license: 'MIT',
    engines: { node: '>=24.0.0' },
    packageManager: 'pnpm@11.23.0',
    type: 'module',
    scripts: Object.fromEntries(starterScripts.map((name) => [name, 'node script'])),
  };
  assert.deepEqual(checkMetadata('/tmp/starters', startersProfile, starters), []);

  const conventions = {
    name: '@kevinjohn/adonisjs-code-conventions',
    private: true,
    engines: { node: '>=22' },
    type: 'module',
    scripts: {
      test: 'node --test',
      'test:files': 'node --test',
      verify: 'node scripts/verify.mjs',
      'verify:all': 'node scripts/verify.mjs --all',
      'check:changed': 'node scripts/check-changed.mjs',
    },
  };
  assert.deepEqual(
    checkMetadata(
      '/tmp/conventions',
      {
        repository: 'oss-adonisjs-code-conventions',
        kind: 'conventions',
        name: '@kevinjohn/adonisjs-code-conventions',
        databases: [],
        commands: false,
      },
      conventions
    ),
    []
  );
});

test('rejects obsolete build dependencies and checks floors by major regardless of order', () => {
  const pkg = manifest({ devDependencies: { ...manifest().devDependencies, copyfiles: '^2.0.0' } });
  assert.match(checkMetadata('.', profile, pkg)[0].message, /copyfiles from devDependencies/);
  for (const [typescript, fails] of [
    ['^6.0.3 || ^5.9.3', false],
    ['^6.0.1', true],
    ['^5.9.2 || ^6.0.3', true],
  ]) {
    const peers = { ...manifest().peerDependencies, typescript };
    const issues = checkMetadata('.', profile, manifest({ peerDependencies: peers }));
    assert.equal(
      issues.some(({ message }) => message.includes('typescript')),
      fails
    );
  }
});

test('checks every branch against its matching peer floor', () => {
  const packageProfile = { ...profile, commands: false, databases: ['sqlite'] };
  const coreTooLow = manifest({
    peerDependencies: {
      ...manifest().peerDependencies,
      '@adonisjs/core': '^6.0.0 || ^7.0.0',
    },
  });
  assert.ok(
    checkMetadata('/tmp/example', packageProfile, coreTooLow).some(
      ({ message }) => message.includes('core') && message.includes('below the agreed minimum')
    )
  );

  const typescriptTooLow = manifest({
    peerDependencies: {
      ...manifest().peerDependencies,
      typescript: '^5.0.0 || ^6.0.3',
    },
  });
  assert.ok(
    checkMetadata('/tmp/example', packageProfile, typescriptTooLow).some(
      ({ message }) => message.includes('typescript') && message.includes('below the agreed minimum')
    )
  );
});

test('rejects exact first-party peers whose development URL has no release version', () => {
  const pkg = manifest({
    devDependencies: {
      ...manifest().devDependencies,
      '@kevinjohn/adonisjs-account-kit': 'https://example.invalid/archive.tgz',
    },
  });
  assert.ok(
    checkMetadata('/tmp/example', profile, pkg).some(({ message }) =>
      message.includes('must identify a release version')
    )
  );
});

test('PKG-7 allows exact pre-1.0 suite peers but rejects exact stable or third-party peers', () => {
  const rootFor = (peerDependencies) => ({
    json: () => ({ peerDependencies }),
  });
  assert.deepEqual(CHECKS['PKG-7'].run(rootFor({ '@kevinjohn/adonisjs-example': '0.9.3' })), []);
  assert.equal(CHECKS['PKG-7'].run(rootFor({ '@kevinjohn/adonisjs-example': '1.0.0' })).length, 1);
  assert.equal(CHECKS['PKG-7'].run(rootFor({ luxon: '3.0.0' })).length, 1);
  assert.deepEqual(CHECKS['PKG-7'].run(rootFor({ luxon: '^3.0.0 || ^4.0.0' })), []);
});
