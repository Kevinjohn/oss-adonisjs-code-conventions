import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, test } from 'node:test';
import { fleet } from './fleet.mjs';
import {
  extractArchiveBuild,
  planCandidates,
  prepareArchives,
  verifyInstalledDependency,
} from './release-candidates.mjs';

const roots = [];
const releaseUrl = (repository, name, version = '1.0.0') =>
  `https://github.com/Kevinjohn/${repository}/releases/download/v${version}/${name.slice(1).replace('/', '-')}-${version}.tgz`;

function makeFleet() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'candidate-fleet-'));
  roots.push(root);
  const byRepository = new Map(fleet.map((entry) => [entry.repository, entry]));
  const accountKit = byRepository.get('oss-adonisjs-account-kit');
  const admission = byRepository.get('oss-adonisjs-account-admission');

  for (const entry of fleet) {
    const checkout = path.join(root, entry.repository);
    mkdirSync(checkout, { recursive: true });
    if (entry.kind === 'package') {
      const pkg = {
        name: entry.name,
        version: '1.0.0',
        repository: `https://github.com/Kevinjohn/${entry.repository}.git`,
      };
      writeFileSync(path.join(checkout, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    }
    if (entry.kind === 'starters') {
      for (const target of entry.targets) {
        const app = path.join(checkout, target);
        mkdirSync(app, { recursive: true });
        writeFileSync(
          path.join(app, 'package.json'),
          JSON.stringify({
            name: target.replaceAll('/', '-'),
            version: '1.0.0',
          }) + '\n'
        );
      }
    }
    if (entry.kind === 'index') {
      const rows = fleet
        .filter((profile) => profile.kind !== 'index')
        .map((profile) => `- [${profile.repository}](https://github.com/Kevinjohn/${profile.repository}) \`v1.0.0\``);
      writeFileSync(path.join(checkout, 'README.md'), rows.join('\n') + '\n');
    }
    if (entry.kind === 'package') {
      execFileSync('git', ['init', '-q'], { cwd: checkout });
      execFileSync('git', ['add', 'package.json'], { cwd: checkout });
      execFileSync(
        'git',
        ['-c', 'user.name=Release Fixture', '-c', 'user.email=release@example.invalid', 'commit', '-qm', 'fixture'],
        { cwd: checkout }
      );
    }
  }

  const kitManifest = JSON.parse(readFileSync(path.join(root, accountKit.repository, 'package.json'), 'utf8'));
  kitManifest.dependencies = {
    [admission.name]: releaseUrl(admission.repository, admission.name),
  };
  writeFileSync(path.join(root, accountKit.repository, 'package.json'), JSON.stringify(kitManifest, null, 2) + '\n');
  // Refresh the fixture commit after adding the suite dependency.
  execFileSync('git', ['add', 'package.json'], {
    cwd: path.join(root, accountKit.repository),
  });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Release Fixture',
      '-c',
      'user.email=release@example.invalid',
      'commit',
      '-qm',
      'fixture dependency',
    ],
    { cwd: path.join(root, accountKit.repository) }
  );
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('plans an Account Kit coordinated release in dependency order and accepts package aliases', () => {
  const root = makeFleet();
  const admission = fleet.find(({ repository }) => repository === 'oss-adonisjs-account-admission');
  const kit = fleet.find(({ repository }) => repository === 'oss-adonisjs-account-kit');
  const admissionManifest = JSON.parse(readFileSync(path.join(root, admission.repository, 'package.json'), 'utf8'));
  admissionManifest.version = '1.1.0';
  writeFileSync(
    path.join(root, admission.repository, 'package.json'),
    JSON.stringify(admissionManifest, null, 2) + '\n'
  );
  const kitManifest = JSON.parse(readFileSync(path.join(root, kit.repository, 'package.json'), 'utf8'));
  kitManifest.version = '1.0.1';
  kitManifest.dependencies[admission.name] = releaseUrl(admission.repository, admission.name, '1.1.0');
  writeFileSync(path.join(root, kit.repository, 'package.json'), JSON.stringify(kitManifest, null, 2) + '\n');
  // Candidate fixtures need only provide the planned source HEAD; git commit identity is stable.
  for (const repo of [admission.repository, kit.repository]) {
    execFileSync('git', ['add', 'package.json'], {
      cwd: path.join(root, repo),
    });
    execFileSync(
      'git',
      ['-c', 'user.name=Release Fixture', '-c', 'user.email=release@example.invalid', 'commit', '-qm', 'candidate'],
      { cwd: path.join(root, repo) }
    );
  }

  assert.throws(
    () => planCandidates(root, ['account-kit']),
    /coordinated release.*account-admission.*include it explicitly/i
  );
  const plan = planCandidates(root, [kit.name, 'oss-adonisjs-account-admission']);
  assert.equal(plan.length, 14);
  assert.ok(plan.findIndex(({ name }) => name === admission.name) < plan.findIndex(({ name }) => name === kit.name));
  assert.equal(plan.find(({ name }) => name === kit.name).selected, true);
  assert.deepEqual(plan.find(({ name }) => name === kit.name).dependencies, [admission.name]);
  assert.deepEqual(plan.find(({ name }) => name === kit.name).runtimeDependencies, [admission.name]);
  assert.equal(plan.find(({ name }) => name === admission.name).selected, true);
});

test('requires a version-bumped dependent when its runtime reference advances', () => {
  const root = makeFleet();
  const kit = fleet.find(({ repository }) => repository === 'oss-adonisjs-account-kit');
  const access = fleet.find(({ repository }) => repository === 'oss-adonisjs-access-control');
  const kitPath = path.join(root, kit.repository, 'package.json');
  const kitManifest = JSON.parse(readFileSync(kitPath, 'utf8'));
  kitManifest.version = '1.1.0';
  writeFileSync(kitPath, JSON.stringify(kitManifest, null, 2) + '\n');
  const accessPath = path.join(root, access.repository, 'package.json');
  const accessManifest = JSON.parse(readFileSync(accessPath, 'utf8'));
  accessManifest.peerDependencies = { [kit.name]: '^1.1.0' };
  accessManifest.devDependencies = {
    [kit.name]: releaseUrl(kit.repository, kit.name, '1.1.0'),
  };
  writeFileSync(accessPath, JSON.stringify(accessManifest, null, 2) + '\n');

  assert.throws(
    () => planCandidates(root, ['account-kit']),
    /access-control changed its runtime reference.*select it and bump its version/i
  );

  accessManifest.version = '1.0.1';
  writeFileSync(accessPath, JSON.stringify(accessManifest, null, 2) + '\n');
  const plan = planCandidates(root, ['account-kit', 'access-control']);
  assert.equal(plan.find(({ name }) => name === access.name).selected, true);
});

test('allows a compatible peer range and a current development-only pin', () => {
  const root = makeFleet();
  const kit = fleet.find(({ repository }) => repository === 'oss-adonisjs-account-kit');
  const access = fleet.find(({ repository }) => repository === 'oss-adonisjs-access-control');
  const kitPath = path.join(root, kit.repository, 'package.json');
  const kitManifest = JSON.parse(readFileSync(kitPath, 'utf8'));
  kitManifest.version = '1.0.1';
  writeFileSync(kitPath, JSON.stringify(kitManifest, null, 2) + '\n');
  const accessPath = path.join(root, access.repository, 'package.json');
  const accessManifest = JSON.parse(readFileSync(accessPath, 'utf8'));
  accessManifest.peerDependencies = { [kit.name]: '^1.0.0' };
  accessManifest.devDependencies = {
    [kit.name]: releaseUrl(kit.repository, kit.name, '1.0.0'),
  };
  writeFileSync(accessPath, JSON.stringify(accessManifest, null, 2) + '\n');

  const plan = planCandidates(root, ['account-kit']);
  assert.equal(plan.find(({ name }) => name === access.name).selected, false);
});

test('plans an independent package without selecting companions', () => {
  const root = makeFleet();
  const plan = planCandidates(root, ['origin-guard']);
  assert.equal(plan.length, 14);
  assert.deepEqual(
    plan.filter(({ selected }) => selected).map(({ repository }) => repository),
    ['oss-adonisjs-origin-guard']
  );
  assert.ok(plan.every(({ commit }) => /^[a-f0-9]{40}$/.test(commit)));
});

test('rejects unknown candidates, duplicate aliases, and suite pins in all five starters', () => {
  const root = makeFleet();
  assert.throws(() => planCandidates(root, ['made-up']), /Unknown package candidate/);
  assert.throws(() => planCandidates(root, ['origin-guard', 'oss-adonisjs-origin-guard']), /duplicates/);

  const starter = fleet.find(({ kind }) => kind === 'starters');
  const appManifest = path.join(root, starter.repository, starter.targets[0], 'package.json');
  const app = JSON.parse(readFileSync(appManifest, 'utf8'));
  const admission = fleet.find(({ repository }) => repository === 'oss-adonisjs-account-admission');
  app.dependencies = {
    [admission.name]: releaseUrl(admission.repository, admission.name, '0.9.0'),
  };
  writeFileSync(appManifest, JSON.stringify(app, null, 2));
  assert.throws(
    () => planCandidates(root, ['origin-guard']),
    (error) => error.message.includes(`${starter.targets[0]}/package.json`) && error.message.includes('expected')
  );
});

test('restores disposable checkout metadata and removes partial archives when installation fails', async () => {
  const root = makeFleet();
  const plan = planCandidates(root, ['origin-guard']);
  const output = path.join(root, 'archives');
  const binaryDirectory = path.join(root, 'bin');
  mkdirSync(binaryDirectory);
  const pnpm = path.join(binaryDirectory, 'pnpm');
  writeFileSync(pnpm, '#!/bin/sh\necho fixture install failure >&2\nexit 9\n');
  chmodSync(pnpm, 0o755);
  const checkout = path.join(root, plan[0].repository);
  const packageJson = path.join(checkout, 'package.json');
  const lock = path.join(checkout, 'pnpm-lock.yaml');
  writeFileSync(lock, 'lockfileVersion: fixture\n');
  const beforePackage = readFileSync(packageJson);
  const beforeLock = readFileSync(lock);
  const priorPath = process.env.PATH;
  process.env.PATH = `${binaryDirectory}${path.delimiter}${priorPath}`;
  try {
    await assert.rejects(prepareArchives(root, plan, output), /pnpm install.*failed/);
  } finally {
    process.env.PATH = priorPath;
  }
  assert.deepEqual(readFileSync(packageJson), beforePackage);
  assert.deepEqual(readFileSync(lock), beforeLock);
  assert.equal(existsSync(output), true);
  assert.deepEqual(readdirSync(output), []);
});

test('verifies installed package files and archive digest', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'installed-package-'));
  roots.push(base);
  const root = path.join(base, 'consumer');
  const name = '@kevinjohn/adonisjs-origin-guard';
  const installed = path.join(root, 'node_modules', ...name.split('/'));
  const packedRoot = path.join(base, 'packed', 'package');
  mkdirSync(path.join(installed, 'build'), { recursive: true });
  mkdirSync(path.join(installed, 'node_modules', 'nested'), {
    recursive: true,
  });
  mkdirSync(path.join(packedRoot, 'build'), { recursive: true });
  writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name, version: '1.2.3' }) + '\n');
  writeFileSync(path.join(packedRoot, 'package.json'), JSON.stringify({ name, version: '1.2.3' }) + '\n');
  writeFileSync(path.join(installed, 'build', 'index.js'), 'export const ok = true;\n');
  writeFileSync(path.join(packedRoot, 'build', 'index.js'), 'export const ok = true;\n');
  writeFileSync(path.join(installed, 'node_modules', 'nested', 'index.js'), 'ignored\n');
  const archivePath = path.join(base, 'origin-guard.tgz');
  execFileSync('tar', ['-czf', archivePath, '-C', path.join(base, 'packed'), 'package']);
  const sha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex');
  const archive = { name, version: '1.2.3', sha256, path: archivePath };

  assert.deepEqual(verifyInstalledDependency(root, archive), {
    name,
    version: '1.2.3',
    sha256,
    files: 2,
  });
  writeFileSync(path.join(installed, 'build', 'index.js'), 'different\n');
  assert.throws(() => verifyInstalledDependency(root, archive), /installed file build\/index\.js differs/);
});

test('extractArchiveBuild restores build output from a verified archive and rejects tampered bytes', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'extract-build-'));
  roots.push(base);
  const name = '@kevinjohn/adonisjs-origin-guard';
  const packedRoot = path.join(base, 'packed', 'package');
  mkdirSync(path.join(packedRoot, 'build', 'src'), { recursive: true });
  writeFileSync(path.join(packedRoot, 'package.json'), JSON.stringify({ name, version: '1.2.3' }) + '\n');
  writeFileSync(path.join(packedRoot, 'build', 'index.js'), 'export const built = 1;\n');
  writeFileSync(path.join(packedRoot, 'build', 'src', 'a.d.ts'), 'export declare const built: number;\n');
  const archivePath = path.join(base, 'origin-guard.tgz');
  execFileSync('tar', ['-czf', archivePath, '-C', path.join(base, 'packed'), 'package']);
  const sha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex');

  const work = path.join(base, 'checkout');
  mkdirSync(work, { recursive: true });
  extractArchiveBuild(work, { name, sha256, path: archivePath });
  assert.equal(readFileSync(path.join(work, 'build', 'index.js'), 'utf8'), 'export const built = 1;\n');
  assert.equal(readFileSync(path.join(work, 'build', 'src', 'a.d.ts'), 'utf8'), 'export declare const built: number;\n');

  assert.throws(
    () => extractArchiveBuild(work, { name, sha256: '0'.repeat(64), path: archivePath }),
    /archive SHA-256 differs/
  );
});
