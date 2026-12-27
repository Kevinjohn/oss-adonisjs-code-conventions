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
    engines: { node: '>=24.11.1' },
    packageManager: 'pnpm@11.29.1',
    type: 'module',
    peerDependencies: {
      '@adonisjs/core': '^7.0.0',
      '@kevinjohn/adonisjs-account-kit': '0.17.4',
      luxon: '^3.0.0',
      typescript: '^5.9.3 || ^6.0.3',
    },
    peerDependenciesMeta: { typescript: { optional: true } },
    devDependencies: {
      '@adonisjs/core': '^7.0.1',
      '@poppinss/ts-exec': '^1.5.2',
      '@kevinjohn/adonisjs-account-kit':
        'https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/download/v0.17.4/account-kit-0.17.4.tgz',
      eslint: '^10.17.0',
      tsdown: '^0.23.10',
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

test('allows VitePress and Astro Starlight tooling during the site rollout, but keeps it out of runtime dependencies', () => {
  for (const name of ['vitepress', 'astro', '@astrojs/starlight', '@astrojs/markdown-remark', 'starlight-image-zoom']) {
    assert.deepEqual(
      checkMetadata('.', profile, manifest({ devDependencies: { ...manifest().devDependencies, [name]: '^1.0.0' } })),
      []
    );
    for (const group of ['dependencies', 'optionalDependencies']) {
      const pkg = manifest({ [group]: { [name]: '^1.0.0' } });
      assert.ok(
        checkMetadata('.', profile, pkg).some(
          ({ message }) => message.includes(name) && message.includes('Development tool')
        ),
        `${name} in ${group} should be rejected`
      );
    }
  }
});

test('requires the minimum Node patch release for the engine and the development runtime', () => {
  const messages = (overrides) => checkMetadata('.', profile, manifest(overrides)).map(({ message }) => message);
  const runtime = (version) => ({ devEngines: { runtime: { name: 'node', version, onFail: 'download' } } });
  for (const version of ['>=24', '>=24.0.0', '>=24.10.0', '^24.0.0']) {
    assert.deepEqual(messages({ engines: { node: version } }), [
      'The Node engine must require Node 24.11.1 or later.',
    ]);
    assert.deepEqual(messages(runtime(version)), ['The development runtime must require Node 24.11.1 or later.']);
  }
  for (const version of ['>=24.11.1', '^24.11.1', '>=24.12.0', '>=25.0.0', '>=24.11.1 || >=26.0.0']) {
    assert.deepEqual(messages({ engines: { node: version }, ...runtime(version) }), []);
  }
});

test('requires a release version, the pinned pnpm release, and a Node range that excludes older runtimes', () => {
  for (const [overrides, expected] of [
    [{ version: undefined }, /valid version/],
    [{ packageManager: 'pnpm@1.0.0' }, /pinned to `pnpm@11\.29\.1`/],
    [{ engines: { node: '>=24.11.1 || *' } }, /Node engine must require Node 24\.11\.1 or later/],
  ]) {
    assert.ok(checkMetadata('.', profile, manifest(overrides)).some(({ message }) => expected.test(message)));
  }
  assert.deepEqual(checkMetadata('.', profile, manifest({ engines: { node: '>=24.11.1 || >=25.0.0' } })), []);
});

test('requires the optional TypeScript peer and package tooling baseline', () => {
  const pkg = manifest({
    peerDependencies: { ...manifest().peerDependencies, typescript: '^5.9.3' },
    peerDependenciesMeta: { typescript: { optional: false } },
    devDependencies: { ...manifest().devDependencies, tsdown: undefined },
  });
  const findings = checkMetadata('.', profile, pkg).map(({ message }) => message);
  assert.ok(findings.some((message) => message.includes('optional TypeScript peer')));
  assert.ok(findings.some((message) => message.includes('tsdown') && message.includes('development dependency')));
  assert.deepEqual(checkMetadata('.', profile, manifest()), []);

  const obsoleteTsdown = manifest({
    devDependencies: { ...manifest().devDependencies, tsdown: '^0.1.0' },
  });
  assert.ok(
    checkMetadata('.', profile, obsoleteTsdown).some(
      ({ message }) => message.includes('tsdown') && message.includes('at least')
    )
  );
});

test('rejects a development range that does not intersect its framework peer range', () => {
  for (const version of ['^6.0.0', '^6', '6.x']) {
    const pkg = manifest({ devDependencies: { ...manifest().devDependencies, '@adonisjs/core': version } });
    assert.ok(
      checkMetadata('.', profile, pkg).some(
        ({ message }) =>
          message.includes('@adonisjs/core') && message.includes('does not accept the development version')
      )
    );
  }
  assert.deepEqual(
    checkMetadata(
      '.',
      profile,
      manifest({ devDependencies: { ...manifest().devDependencies, '@adonisjs/core': '^7.0.1' } })
    ),
    []
  );
  assert.deepEqual(
    checkMetadata(
      '.',
      profile,
      manifest({ devDependencies: { ...manifest().devDependencies, '@adonisjs/core': '7.1.0' } })
    ),
    []
  );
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
  assert.ok(findings.some((message) => message.includes('Node 24.11.1')));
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
  ];
  const starters = {
    name: 'oss-adonisjs-starter-examples',
    license: 'MIT',
    engines: { node: '>=24.11.1' },
    packageManager: 'pnpm@11.29.1',
    type: 'module',
    scripts: Object.fromEntries(starterScripts.map((name) => [name, 'node script'])),
  };
  assert.deepEqual(checkMetadata('/tmp/starters', startersProfile, starters), []);
  const startersWithPostgresProfile = { ...startersProfile, databases: ['sqlite', 'pg'] };
  assert.ok(
    checkMetadata('/tmp/starters', startersWithPostgresProfile, starters).some(({ message }) =>
      message.includes('test:pg')
    )
  );
  assert.deepEqual(
    checkMetadata('/tmp/starters', startersWithPostgresProfile, {
      ...starters,
      scripts: { ...starters.scripts, 'test:pg': 'node script' },
    }),
    []
  );

  const conventions = {
    name: '@kevinjohn/adonisjs-code-conventions',
    version: '0.1.0',
    private: true,
    engines: { node: '>=24.11.1' },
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

test('accepts compatible first-party caret releases within stable and pre-1.0 peer ranges', () => {
  for (const [peer, release] of [
    ['^1.0.0', '1.0.1'],
    ['^0.5.0', '0.5.1'],
  ]) {
    const pkg = manifest({
      peerDependencies: { ...manifest().peerDependencies, '@kevinjohn/adonisjs-account-kit': peer },
      devDependencies: {
        ...manifest().devDependencies,
        '@kevinjohn/adonisjs-account-kit': `https://example.invalid/releases/download/v${release}/account-kit.tgz`,
      },
    });
    assert.deepEqual(checkMetadata('.', profile, pkg), []);
  }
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
