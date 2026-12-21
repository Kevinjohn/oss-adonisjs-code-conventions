import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkDocs } from './verify-docs.mjs';

function repository(files, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'verify-docs-'));
  for (const [path, contents] of Object.entries(files)) {
    const absolute = join(root, path);
    mkdirSync(join(absolute, '..'), { recursive: true });
    writeFileSync(absolute, contents);
  }
  const pkg = {
    name: '@example/widget',
    version: '1.2.3',
    scripts: { test: 'node --test', build: 'node build.js' },
    ...overrides,
  };
  return {
    root,
    pkg,
    check: (
      profile = { repository: 'example', kind: 'package', name: pkg.name, databases: ['sqlite'], commands: true }
    ) => checkDocs(root, profile, pkg),
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('accepts root scripts and current package install and changelog versions', () => {
  const repo = repository({
    'AGENTS.md': 'Run `pnpm test` from the repository root.\n',
    'README.md': 'Install with `pnpm add https://example.test/releases/download/v1.2.3/example-widget-1.2.3.tgz`.\n',
    'CHANGELOG.md': '# Changelog\n\n## 1.2.3\n\nRelease.\n',
  });
  try {
    assert.deepEqual(repo.check(), []);
  } finally {
    repo.clean();
  }
});

test('reports missing documented scripts and stale install/changelog pins with paths and lines', () => {
  const repo = repository({
    'AGENTS.md': 'Run `pnpm missing-check` from the repository root.\n',
    'README.md': 'Install with `pnpm add @example/widget@1.1.0`.\n',
    'CHANGELOG.md': '# Changelog\n\n## 1.1.0\n',
  });
  try {
    assert.deepEqual(
      repo.check().map(({ item, path, line }) => [item, path, line]),
      [
        ['DOC-1', 'AGENTS.md', 1],
        ['DOC-2', 'CHANGELOG.md', 3],
        ['DOC-2', 'README.md', 1],
      ]
    );
  } finally {
    repo.clean();
  }
});

test('does not interpret package-manager versions or app-local scripts as root scripts', () => {
  const repo = repository({
    'AGENTS.md': 'Use pnpm 11.23.0.\n',
    'README.md': '## Run an app\n\n```sh\ncd apps/web\npnpm dev\n```\n',
    'CONTRIBUTING.md':
      'Node 24 and pnpm on POSIX; pinned pnpm version: 11.23.0.\n```sh\ncd examples/api\npnpm test:session\n```\n',
  });
  try {
    assert.deepEqual(repo.check(), []);
  } finally {
    repo.clean();
  }
});

test('checks documented root scripts in CONTRIBUTING.md and ignores nested package commands', () => {
  const repo = repository({
    'CONTRIBUTING.md':
      'From the repository root, run `pnpm missing-check`.\n\n```sh\ncd examples/api\npnpm test:session\ncd .\npnpm test\n```\n',
  });
  try {
    assert.deepEqual(
      repo.check().map(({ item, path, line }) => [item, path, line]),
      [['DOC-1', 'CONTRIBUTING.md', 1]]
    );
  } finally {
    repo.clean();
  }
});

test('checks documented root scripts in .github/CONTRIBUTING.md', () => {
  const repo = repository({
    '.github/CONTRIBUTING.md': 'Run `pnpm test` and `pnpm missing-check`.\n',
  });
  try {
    assert.deepEqual(
      repo.check().map(({ item, path, line }) => [item, path, line]),
      [['DOC-1', '.github/CONTRIBUTING.md', 1]]
    );
  } finally {
    repo.clean();
  }
});

test('checks scripts against each fenced working directory in command order', () => {
  const repo = repository({
    'CONTRIBUTING.md':
      '```sh\npnpm test && cd apps/web && pnpm missing-web && pnpm dev\ncd ../../examples/api\npnpm missing-api\ncd .\npnpm missing-dot\ncd ..\ncd ..\npnpm build\ncd $REPO_ROOT && pnpm missing-root\n```\n',
    'apps/web/package.json': JSON.stringify({ scripts: { dev: 'vite' } }),
    'examples/api/package.json': JSON.stringify({ scripts: { 'test:api': 'node test.js' } }),
  });
  try {
    assert.deepEqual(
      repo.check().map(({ item, path, line }) => [item, path, line]),
      [
        ['DOC-1', 'CONTRIBUTING.md', 2],
        ['DOC-1', 'CONTRIBUTING.md', 4],
        ['DOC-1', 'CONTRIBUTING.md', 6],
        ['DOC-1', 'CONTRIBUTING.md', 10],
      ]
    );
  } finally {
    repo.clean();
  }
});

test('skips unknown external and symlink working directories without escaping the repository', () => {
  const repo = repository({
    'CONTRIBUTING.md':
      '```sh\ncd /tmp/external\npnpm absent\n```\n```sh\ncd ../../../../\npnpm missing-root\n```\n```sh\ncd apps/link\npnpm absent\n```\n```sh\ncd ..\npnpm absent\ncd $REPO_ROOT && pnpm missing-root\n```\n',
  });
  const external = mkdtempSync(join(tmpdir(), 'verify-docs-external-'));
  try {
    mkdirSync(join(repo.root, 'apps'), { recursive: true });
    symlinkSync(external, join(repo.root, 'apps/link'), 'dir');
    assert.deepEqual(
      repo.check().map(({ item, path, line }) => [item, path, line]),
      [['DOC-1', 'CONTRIBUTING.md', 16]]
    );
  } finally {
    repo.clean();
    rmSync(external, { recursive: true, force: true });
  }
});

test('ignores pnpm built-ins and version mentions without skipping root commands on the same line', () => {
  const repo = repository({
    'CONTRIBUTING.md': 'Use pnpm pack and pnpm 11.23.0, then run pnpm missing-check.\n',
  });
  try {
    assert.deepEqual(
      repo.check().map(({ item, path, line }) => [item, path, line]),
      [['DOC-1', 'CONTRIBUTING.md', 1]]
    );
  } finally {
    repo.clean();
  }
});

test('detects an exact inline unknown cast duplicated in a shared test helper', () => {
  const repo = repository({
    'tests/helpers/stubs.ts':
      'export const makeStub = () => ({ id: 3, email: "hero@example.test" }) as unknown as Actor\n',
    'tests/actor.spec.ts': 'const actor = { id: 3, email: "hero@example.test" } as unknown as Actor\n',
  });
  try {
    assert.deepEqual(
      repo.check().map(({ item, path, line, message }) => ({
        item,
        path,
        line,
        helper: message.includes('tests/helpers/stubs.ts'),
      })),
      [{ item: 'DOUBLE-1', path: 'tests/actor.spec.ts', line: 1, helper: true }]
    );
  } finally {
    repo.clean();
  }
});

test('matches single-file helpers only with tests from the same suite', () => {
  const cast = '{ id: 3, email: "hero@example.test" } as unknown as Actor\n';
  const repo = repository({
    'tests/helpers.ts': `export const makeStub = () => ${cast}`,
    'tests/actor.spec.ts': `const actor = ${cast}`,
    'examples/api/tests/actor.spec.ts': `const actor = ${cast}`,
  });
  try {
    assert.deepEqual(
      repo.check().map(({ item, path }) => [item, path]),
      [['DOUBLE-1', 'tests/actor.spec.ts']]
    );
  } finally {
    repo.clean();
  }
});

test('does not flag unique inline fixture values or unrelated casts', () => {
  const repo = repository({
    'tests/helpers/stubs.ts':
      'export const makeStub = () => ({ id: 3, email: "hero@example.test" }) as unknown as Actor\n',
    'tests/actor.spec.ts':
      'const actor = { id: 4, email: "villain@example.test" } as unknown as Actor\nconst other = { id: 3, email: "hero@example.test" } as unknown as OtherActor\n',
  });
  try {
    assert.deepEqual(repo.check(), []);
  } finally {
    repo.clean();
  }
});

test('command checks run for profiles regardless of the Ace command metadata', () => {
  const repo = repository({ 'README.md': 'Run `pnpm missing-check` from repository root.\n' });
  try {
    assert.deepEqual(
      repo.check({ repository: 'index', kind: 'index', databases: [], commands: false }).map(({ item }) => item),
      ['DOC-1']
    );
  } finally {
    repo.clean();
  }
});

test('checks all profiles for root scripts and ignores commented or quoted test-double syntax', () => {
  const repo = repository({
    'README.md': '## Root validation\nRun `pnpm missing-check` from the root.\n',
    'tests/helpers/stubs.ts': '// { id: 3, email: "hero@example.test" } as unknown as Actor\n',
    'tests/actor.spec.ts': 'const docs = "{ id: 3, email: \\"hero@example.test\\" } as unknown as Actor"\n',
  });
  try {
    assert.deepEqual(
      repo
        .check({ repository: 'index', kind: 'index', databases: [], commands: false })
        .map(({ item, path }) => [item, path]),
      [['DOC-1', 'README.md']]
    );
  } finally {
    repo.clean();
  }
});

test('checks the first versioned changelog heading after Unreleased', () => {
  const repo = repository({
    'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n## 1.2.3 - 2026-12-13\n\nRelease.\n',
  });
  try {
    assert.deepEqual(repo.check(), []);
  } finally {
    repo.clean();
  }
});

test('reports a package changelog without a versioned heading', () => {
  const repo = repository({ 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\nWork in progress.\n' });
  try {
    assert.deepEqual(
      repo.check().map(({ item, path, line }) => [item, path, line]),
      [['DOC-2', 'CHANGELOG.md', 1]]
    );
  } finally {
    repo.clean();
  }
});

test('matches package slugs with spaces in changelog headings', () => {
  const repo = repository(
    {
      'README.md': '# Request Deduplication\n',
      'CHANGELOG.md': '# Changelog\n\n## Request Deduplication 1.1.0 and 1.0.0\n',
    },
    { name: '@example/request-deduplication', version: '1.2.3' }
  );
  try {
    assert.deepEqual(
      repo
        .check({ repository: 'different-repository-name', kind: 'package', name: '@example/request-deduplication' })
        .map(({ item, path, line }) => [item, path, line]),
      [['DOC-2', 'CHANGELOG.md', 3]]
    );
  } finally {
    repo.clean();
  }
});

test('does not share test-double matches across nested application suites', () => {
  const repo = repository({
    'tests/helpers/stubs.ts':
      'export const makeStub = () => ({ id: 3, email: "hero@example.test" }) as unknown as Actor\n',
    'examples/api/tests/actor.spec.ts': 'const actor = { id: 3, email: "hero@example.test" } as unknown as Actor\n',
  });
  try {
    assert.deepEqual(repo.check(), []);
  } finally {
    repo.clean();
  }
});

test('does not mistake runtime versions for package pins or rewrite marked historical recipes', () => {
  const repo = repository({
    'docs/maintainers/verification.md': 'Install used Node v24.21.0 and pnpm 11.23.0.\n',
    'docs/recipes/historical.md':
      '# Recipe\n\n> Historical recipe for @example/widget 0.1.0.\n\nInstall with `pnpm add @example/widget@0.1.0`.\n',
  });
  try {
    assert.deepEqual(repo.check(), []);
  } finally {
    repo.clean();
  }
});

test('checks package pre-release banners using the repository slug and manifest version', () => {
  const requestDeduplication = repository(
    {
      'README.md':
        '# Request Deduplication\n\n> Pre-release (`0.11.1`). Package name: `@kevinjohn/adonisjs-request-deduplication`.\n',
      'CHANGELOG.md': '# Changelog\n\n## 0.11.2\n',
    },
    { name: '@kevinjohn/adonisjs-request-deduplication', version: '0.11.2' }
  );
  try {
    assert.deepEqual(
      requestDeduplication
        .check({
          repository: 'oss-adonisjs-duplicate-request-guard',
          kind: 'package',
          name: '@kevinjohn/adonisjs-request-deduplication',
          databases: ['sqlite'],
          commands: false,
        })
        .map(({ item, path, line }) => [item, path, line]),
      [['DOC-2', 'README.md', 3]]
    );
  } finally {
    requestDeduplication.clean();
  }

  const sqliteBackup = repository(
    {
      'README.md':
        '# SQLite Backup\n\n> Latest pre-release: [v0.11.1](https://github.com/Kevinjohn/oss-adonisjs-sqlite-backup/tree/v0.11.1).\n',
      'CHANGELOG.md': '# Changelog\n\n## 0.11.2\n',
    },
    { name: '@kevinjohn/adonisjs-sqlite-backup', version: '0.11.2' }
  );
  try {
    assert.deepEqual(
      sqliteBackup
        .check({
          repository: 'oss-adonisjs-sqlite-backup',
          kind: 'package',
          name: '@kevinjohn/adonisjs-sqlite-backup',
          databases: ['sqlite'],
          commands: false,
        })
        .map(({ item, path, line }) => [item, path, line]),
      [['DOC-2', 'README.md', 3]]
    );
  } finally {
    sqliteBackup.clean();
  }
});

test('uses the repository slug for GitHub install URLs whose package name differs', () => {
  const repo = repository(
    {
      'README.md':
        'Install with `pnpm add https://github.com/Kevinjohn/oss-adonisjs-duplicate-request-guard/releases/download/v0.11.1/package.tgz`.\n',
      'CHANGELOG.md': '# Changelog\n\n## 0.11.2\n',
    },
    { name: '@kevinjohn/adonisjs-request-deduplication', version: '0.11.2' }
  );
  try {
    assert.deepEqual(
      repo
        .check({
          repository: 'oss-adonisjs-duplicate-request-guard',
          kind: 'package',
          name: '@kevinjohn/adonisjs-request-deduplication',
          databases: ['sqlite'],
          commands: false,
        })
        .map(({ item, path, line }) => [item, path, line]),
      [['DOC-2', 'README.md', 1]]
    );
  } finally {
    repo.clean();
  }
});

test('checks release archive names from the package name when its repository slug differs', () => {
  const repo = repository(
    {
      'README.md':
        'Install with `pnpm add https://github.com/Kevinjohn/oss-adonisjs-duplicate-request-guard/releases/download/v0.11.2/kevinjohn-adonisjs-request-deduplication-0.11.2.tgz`.\n',
      'CHANGELOG.md': '# Changelog\n\n## 0.11.2\n',
    },
    { name: '@kevinjohn/adonisjs-request-deduplication', version: '0.11.2' }
  );
  try {
    const profile = {
      repository: 'oss-adonisjs-duplicate-request-guard',
      kind: 'package',
      name: '@kevinjohn/adonisjs-request-deduplication',
      databases: ['sqlite'],
      commands: false,
    };
    assert.deepEqual(repo.check(profile), []);

    writeFileSync(
      join(repo.root, 'README.md'),
      'Install with `pnpm add https://github.com/Kevinjohn/oss-adonisjs-duplicate-request-guard/releases/download/v0.11.2/wrong-package-0.11.2.tgz`.\n'
    );
    assert.deepEqual(
      repo.check(profile).map(({ item, path, line }) => [item, path, line]),
      [['DOC-2', 'README.md', 1]]
    );
  } finally {
    repo.clean();
  }
});

test('uses the installed package manifest name for a release archive', () => {
  const repo = repository(
    {
      'README.md':
        'Install with `pnpm add https://github.com/Kevinjohn/oss-adonisjs-lucid-soft-delete/releases/download/v0.1.2-alpha/kevinjohn-lucid-soft-deletes-0.1.2-alpha.tgz`.\n',
      'CHANGELOG.md': '# Changelog\n\n## 0.1.2-alpha\n',
    },
    { name: '@kevinjohn/lucid-soft-deletes', version: '0.1.2-alpha' }
  );
  try {
    assert.deepEqual(
      repo.check({
        repository: 'oss-adonisjs-lucid-soft-delete',
        kind: 'package',
        name: '@kevinjohn/adonisjs-lucid-soft-delete',
        databases: ['sqlite'],
        commands: true,
      }),
      []
    );
  } finally {
    repo.clean();
  }
});

test('does not follow documentation symlinks', () => {
  const repo = repository({ 'README-source.md': 'Run pnpm missing-check from the root.\n' });
  try {
    symlinkSync(join(repo.root, 'README-source.md'), join(repo.root, 'README.md'));
    assert.deepEqual(repo.check(), []);
  } finally {
    repo.clean();
  }
});
