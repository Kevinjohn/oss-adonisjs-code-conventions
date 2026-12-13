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
    'README.md': 'Install with `pnpm add https://example.test/releases/download/v1.2.3/widget-1.2.3.tgz`.\n',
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
  });
  try {
    assert.deepEqual(repo.check(), []);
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
      repo
        .check()
        .map(({ item, path, line, message }) => ({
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

test('does not follow documentation symlinks', () => {
  const repo = repository({ 'README-source.md': 'Run pnpm missing-check from the root.\n' });
  try {
    symlinkSync(join(repo.root, 'README-source.md'), join(repo.root, 'README.md'));
    assert.deepEqual(repo.check(), []);
  } finally {
    repo.clean();
  }
});
