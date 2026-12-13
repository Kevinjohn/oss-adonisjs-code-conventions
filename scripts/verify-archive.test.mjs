import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkArchive } from './verify-archive.mjs';

function fixture(t, mode = 'success') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'verify-archive-test-'));
  const binaries = path.join(root, 'fake-bin');
  mkdirSync(binaries);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'archive-fixture',
        version: '1.0.0',
        type: 'module',
        files: ['build'],
        main: './build/index.js',
        exports: {
          '.': './build/index.js',
          './types': { types: './build/types.d.ts', default: './build/types.js' },
          './types/*': './build/src/types/*.js',
          './commands': { types: './build/src/types_commands.d.ts', default: './build/commands/main.js' },
        },
        scripts: {
          build: 'pnpm compile',
          compile: 'tsdown && tsc --emitDeclarationOnly --declaration && adonis-kit index build/commands',
        },
        tsdown: { copy: [{ from: 'stubs/**/*.stub', to: 'build', flatten: false }] },
      },
      null,
      2
    ) + '\n'
  );
  mkdirSync(path.join(root, 'stubs'), { recursive: true });
  writeFileSync(path.join(root, 'stubs/main.ts'), 'export const stubRoot = true\n');
  mkdirSync(path.join(root, 'stubs/sub'), { recursive: true });
  writeFileSync(path.join(root, 'stubs/sub/sample.stub'), 'sample\n');
  const executable = `#!/usr/bin/env node
const fs = await import('node:fs')
const path = await import('node:path')
const { execFileSync } = await import('node:child_process')
const args = process.argv.slice(2)
if (args[0] === 'build') {
  if (${JSON.stringify(mode)} === 'build-failure') { console.error('fixture compiler failed'); process.exit(7) }
  const files = {
    'build/index.js': 'export const fixture = true\\n',
    'build/index.d.ts': 'export declare const fixture: boolean;\\n',
    'build/types.js': 'export {}\\n',
    'build/types.d.ts': 'export {};\\n',
    'build/src/types/extra.js': 'export {}\\n',
    'build/src/types/extra.d.ts': 'export {};\\n',
    'build/commands/main.js': 'export {}\\n',
    'build/commands/commands.json': JSON.stringify({commands:[{ filePath: 'greet.js' }]}),
    'build/commands/greet.js': 'export {}',
    'build/chunk-abc.js': 'export {}',
    'build/examples/demo.d.ts': 'export {}',
    'build/src/types_commands.d.ts': 'export {};\\n',
    'build/main-C8xTE584.js': 'export {}\\n',
    'build/stubs/main.d.ts': 'export {};\\n',
    'build/sub/sample.stub': 'sample\\n',
  }
  for (const [file, contents] of Object.entries(files)) {
    if (${JSON.stringify(mode)} === 'missing-declaration' && file === 'build/index.d.ts') continue
    const target = path.join(process.cwd(), file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, contents)
  }
  process.exit(0)
}
if (args[0] === 'pack') {
  if (${JSON.stringify(mode)} === 'pack-failure') {
    fs.writeFileSync('attempted-path', args[args.indexOf('--out') + 1])
    console.error('fixture pack failed')
    process.exit(8)
  }
  const archive = args[args.indexOf('--out') + 1]
  fs.mkdirSync(path.dirname(archive), { recursive: true })
  const list = (directory, prefix) => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = prefix + '/' + entry.name
    return entry.isDirectory() ? list(file, file) : [file]
  })
  const files = ['package.json', ...list('build', 'build')].filter((file) => !file.startsWith('build/examples/')).filter((file) =>
    ${JSON.stringify(mode)} !== 'incomplete' || !['build/commands/commands.json', 'build/commands/greet.js', 'build/chunk-abc.js'].includes(file)
  )
  if (${JSON.stringify(mode)} === 'leak') {
    fs.mkdirSync('build/tests', { recursive: true })
    fs.writeFileSync('build/tests/example.test.js', '')
    files.push('build/tests/example.test.js')
  }
  const staging = path.join(path.dirname(archive), 'staging', 'package')
  for (const file of files) {
    const target = path.join(staging, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(file, target)
  }
  execFileSync('tar', ['-czf', archive, '-C', path.dirname(staging), 'package'])
  process.stdout.write(JSON.stringify({ files: files.map((file) => ({ path: file })) }) + '\\n')
  process.exit(0)
}
process.exit(2)
`;
  const pnpm = path.join(binaries, 'pnpm');
  writeFileSync(pnpm, executable);
  chmodSync(pnpm, 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = `${binaries}:${originalPath}`;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  return root;
}

const profile = {
  repository: 'archive-fixture',
  kind: 'package',
  name: 'archive-fixture',
  databases: ['sqlite'],
  commands: true,
};
const pkg = {
  name: 'archive-fixture',
  main: './build/index.js',
  scripts: { compile: 'tsdown && tsc --emitDeclarationOnly --declaration && adonis-kit index build/commands' },
  tsdown: { copy: [{ from: 'stubs/**/*.stub', to: 'build', flatten: false }] },
  exports: {
    '.': './build/index.js',
    './types': { types: './build/types.d.ts', default: './build/types.js' },
    './types/*': './build/src/types/*.js',
    './commands': { types: './build/src/types_commands.d.ts', default: './build/commands/main.js' },
  },
};

test('builds and checks generated declarations, stubs, command entry points, and actual packed files', async (t) => {
  const root = fixture(t);
  assert.deepEqual(await checkArchive(root, profile, pkg), []);
});

test('returns an actionable build failure', async (t) => {
  const root = fixture(t, 'build-failure');
  assert.deepEqual(await checkArchive(root, profile, pkg), [
    {
      item: 'archive',
      path: 'package.json',
      line: 21,
      message: 'pnpm build exited 7. Build output:\nfixture compiler failed',
    },
  ]);
});

test('reports a missing inferred declaration', async (t) => {
  const root = fixture(t, 'missing-declaration');
  const problems = await checkArchive(root, profile, pkg);
  assert.ok(problems.some((problem) => problem.message.includes('no generated declaration at build/index.d.ts')));
});

test('reports files leaked into the actual archive', async (t) => {
  const root = fixture(t, 'leak');
  const problems = await checkArchive(root, profile, pkg);
  assert.ok(problems.some((problem) => problem.path === 'build/tests/example.test.js'));
});

test('requires packed chunks, command metadata and command modules', async (t) => {
  const root = fixture(t, 'incomplete');
  const problems = await checkArchive(root, profile, pkg);
  for (const file of ['commands.json', 'greet.js', 'chunk-abc.js']) {
    assert.ok(
      problems.some(({ message }) => message.includes('missing from the package archive') && message.includes(file))
    );
  }
});

test('reports malformed export targets', async (t) => {
  const root = fixture(t);
  const malformed = { ...pkg, exports: { './broken': 'build/does-not-exist.js' } };
  const problems = await checkArchive(root, profile, malformed);
  assert.ok(problems.some((problem) => problem.message.includes('must be a package-relative path')));
});

test('requires runtime, declaration, and command generation in compile scripts', async (t) => {
  const root = fixture(t);
  const missingBuildSteps = { ...pkg, scripts: { compile: 'rollup && tsc --noEmit' }, tsdown: pkg.tsdown };
  const problems = await checkArchive(root, profile, missingBuildSteps);
  assert.equal(problems.length, 3);
  assert.ok(problems.some((problem) => problem.message.includes('must run tsdown')));
  assert.ok(problems.some((problem) => problem.message.includes('--emitDeclarationOnly')));
  assert.ok(problems.some((problem) => problem.message.includes('adonis-kit')));
});

test('reports source stubs when the build no longer copies them', async (t) => {
  const root = fixture(t);
  const withoutCopy = { ...pkg, tsdown: { copy: [] } };
  const problems = await checkArchive(root, profile, withoutCopy);
  assert.ok(
    problems.some(
      (problem) =>
        problem.path === 'stubs/sub/sample.stub' && problem.message.includes('not covered by a tsdown.copy rule')
    )
  );
});

test('returns an actionable pack failure and cleans the temporary destination', async (t) => {
  const root = fixture(t, 'pack-failure');
  const problems = await checkArchive(root, profile, pkg);
  const attemptedPath = readFileSync(path.join(root, 'attempted-path'), 'utf8');
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /pnpm pack exited 8.*fixture pack failed/s);
  assert.equal(existsSync(path.dirname(attemptedPath)), false);
});
