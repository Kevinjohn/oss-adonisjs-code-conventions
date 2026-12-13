import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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
    'build/type-definitions.d.mts': 'export {};\\n',
    'build/types-esm.mjs': 'export {}\\n',
    'build/types-cjs.cjs': 'module.exports = {}\\n',
    'build/types-cjs.d.cts': 'export {};\\n',
    'build/src/types/extra.js': 'export {}\\n',
    'build/src/types/extra.d.ts': 'export {};\\n',
    'build/commands/main.js': 'export {}\\n',
    'build/commands/commands.json': ${JSON.stringify(mode)} === 'bad-command-json' ? '{' : JSON.stringify({commands:[{ filePath: 'greet.js' }]}),
    'build/commands/greet.js': 'export {}',
    'build/chunk-abc.js': 'export {}',
    'build/examples/demo.d.ts': 'export {}',
    'build/src/types_commands.d.ts': 'export {};\\n',
    'build/main-C8xTE584.js': 'export {}\\n',
    'build/stubs/main.d.ts': 'export {};\\n',
    'build/sample.stub': 'sample\\n',
    'build/sub/sample.stub': 'sample\\n',
  }
  for (const [file, contents] of Object.entries(files)) {
    if (${JSON.stringify(mode)} === 'missing-declaration' && file === 'build/index.d.ts') continue
    if (${JSON.stringify(mode)} === 'missing-entry' && file === 'build/index.js') continue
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
  if (${JSON.stringify(mode)} === 'tooling-leak') {
    for (const file of ['scripts/tooling.js', 'build/example.spec.ts', 'eslint.config.js']) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '')
      files.push(file)
    }
  }
  const staging = path.join(path.dirname(archive), 'staging', 'package')
  for (const file of files) {
    const target = path.join(staging, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(file, target)
  }
  execFileSync('tar', ['-czf', archive, '-C', path.dirname(staging), 'package'])
  fs.copyFileSync(archive, 'packed-archive-reference.tgz')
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
  scripts: {
    build: 'pnpm compile',
    compile: 'tsdown && tsc --emitDeclarationOnly --declaration && adonis-kit index build/commands',
  },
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

test('retains the exact verified archive at an absolute destination', async (t) => {
  const root = fixture(t);
  const destination = path.join(root, 'retained.tgz');
  mkdirSync(path.join(root, 'build'));
  writeFileSync(path.join(root, 'build', 'stale.txt'), 'previous build output');
  assert.deepEqual(await checkArchive(root, profile, pkg, { destination }), []);

  const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  assert.equal(digest(destination), digest(path.join(root, 'packed-archive-reference.tgz')));
  assert.equal(readFileSync(path.join(root, 'build', 'stale.txt'), 'utf8'), 'previous build output');
});

test('does not overwrite an existing retained archive destination', async (t) => {
  const root = fixture(t);
  const destination = path.join(root, 'retained.tgz');
  writeFileSync(destination, 'keep existing archive');

  const problems = await checkArchive(root, profile, pkg, { destination });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /Could not retain the verified package archive/);
  assert.equal(readFileSync(destination, 'utf8'), 'keep existing archive');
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

test('reports leaked scripts, spec files, and root lint tooling', async (t) => {
  const root = fixture(t, 'tooling-leak');
  const problems = await checkArchive(root, profile, pkg);
  for (const file of ['scripts/tooling.js', 'build/example.spec.ts', 'eslint.config.js']) {
    assert.ok(
      problems.some((problem) => problem.path === file),
      `expected ${file} to be rejected`
    );
  }
});

test('does not let stale build output satisfy a failed fresh build and restores it afterward', async (t) => {
  const root = fixture(t, 'missing-entry');
  mkdirSync(path.join(root, 'build'), { recursive: true });
  writeFileSync(path.join(root, 'build/index.js'), 'stale export\n');
  const problems = await checkArchive(root, profile, pkg);
  assert.ok(problems.some((problem) => problem.message.includes('missing from the build output')));
  assert.equal(readFileSync(path.join(root, 'build/index.js'), 'utf8'), 'stale export\n');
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

test('requires the public types export', async (t) => {
  const root = fixture(t);
  for (const typeExport of [undefined, {}]) {
    const exports = { ...pkg.exports, './types': typeExport };
    if (typeExport === undefined) delete exports['./types'];
    const problems = await checkArchive(root, profile, { ...pkg, exports });
    assert.ok(problems.some((problem) => problem.message.includes('public export for "./types"')));
  }
});

test('checks unprefixed legacy entry paths and accepts declaration-only subpath exports', async (t) => {
  const root = fixture(t);
  const withLegacyPaths = { ...pkg, main: 'build/index.js', types: 'build/index.d.ts' };
  const withTypesOnlyExport = {
    ...withLegacyPaths,
    exports: { ...pkg.exports, './types-only': { types: './build/types.d.ts' } },
  };
  assert.deepEqual(await checkArchive(root, profile, withTypesOnlyExport), []);
});

test('requires command profiles to expose the generated command entry point', async (t) => {
  const root = fixture(t);
  for (const commands of [
    undefined,
    './build/commands/other.js',
    { import: './build/index.js', default: './build/commands/main.js' },
  ]) {
    const exports = { ...pkg.exports };
    if (commands === undefined) delete exports['./commands'];
    else exports['./commands'] = commands;
    const problems = await checkArchive(root, profile, { ...pkg, exports });
    assert.ok(problems.some((problem) => problem.message.includes('must export ./commands')));
  }
});

test('rejects JavaScript types conditions and declaration fallbacks', async (t) => {
  const root = fixture(t);
  for (const condition of ['import', 'require']) {
    const entry = { types: './build/index.d.ts', [condition]: './build/index.d.ts', default: './build/index.js' };
    const problems = await checkArchive(root, profile, { ...pkg, exports: { ...pkg.exports, '.': entry } });
    assert.ok(problems.some((problem) => problem.message.includes(condition + ' export target')));
  }
  const badTypesCondition = {
    ...pkg,
    exports: { ...pkg.exports, './bad-types': { types: './build/types.js', default: './build/types.js' } },
  };
  const badFallback = {
    ...pkg,
    exports: {
      ...pkg.exports,
      '.': { types: './build/index.d.ts', import: './build/index.js', default: './build/index.d.ts' },
    },
  };
  assert.ok(
    (await checkArchive(root, profile, badTypesCondition)).some((problem) =>
      problem.message.includes('Types condition target')
    )
  );
  assert.ok(
    (await checkArchive(root, profile, badFallback)).some((problem) =>
      problem.message.includes('Default export target')
    )
  );
});

test('supports conditional import types and declaration extension mappings', async (t) => {
  const root = fixture(t);
  const withConditionalTypes = {
    ...pkg,
    exports: {
      ...pkg.exports,
      './commands': { types: './build/src/types_commands.d.ts', import: './build/commands/main.js' },
      './esm-types': { types: './build/type-definitions.d.mts', import: './build/types-esm.mjs' },
      './cjs-types': './build/types-cjs.cjs',
    },
  };
  assert.deepEqual(await checkArchive(root, profile, withConditionalTypes), []);
});

test('reports malformed command indexes against commands.json', async (t) => {
  const root = fixture(t, 'bad-command-json');
  const problems = await checkArchive(root, profile, pkg);
  assert.ok(
    problems.some(
      (problem) => problem.path === 'build/commands/commands.json' && problem.message.includes('Could not read')
    )
  );
});

test('requires runtime, declaration, and command generation in compile scripts', async (t) => {
  const root = fixture(t);
  const missingBuildSteps = { ...pkg, scripts: { compile: 'rollup && tsc --noEmit' }, tsdown: pkg.tsdown };
  const problems = await checkArchive(root, profile, missingBuildSteps);
  assert.equal(problems.length, 4);
  assert.ok(problems.some((problem) => problem.message.includes('must run tsdown')));
  assert.ok(problems.some((problem) => problem.message.includes('--emitDeclarationOnly')));
  assert.ok(problems.some((problem) => problem.message.includes('adonis-kit')));
  assert.ok(problems.some((problem) => problem.message.includes('build script must invoke pnpm compile')));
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

test('rejects flattened package stubs even when their flattened output exists', async (t) => {
  const root = fixture(t);
  const flattened = { ...pkg, tsdown: { copy: [{ from: 'stubs/**/*.stub', to: 'build', flatten: true }] } };
  const problems = await checkArchive(root, profile, flattened);
  assert.ok(
    problems.some(
      (problem) => problem.path === 'stubs/sub/sample.stub' && problem.message.includes('flatten must be false')
    )
  );
});

test('returns an actionable pack failure and cleans the temporary destination', async (t) => {
  const root = fixture(t, 'pack-failure');
  const destination = path.join(root, 'retained.tgz');
  const problems = await checkArchive(root, profile, pkg, { destination });
  const attemptedPath = readFileSync(path.join(root, 'attempted-path'), 'utf8');
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /pnpm pack exited 8.*fixture pack failed/s);
  assert.equal(existsSync(path.dirname(attemptedPath)), false);
  assert.equal(existsSync(destination), false);
});
