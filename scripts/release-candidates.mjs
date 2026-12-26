import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { checkArchive } from './verify-archive.mjs';
import { acceptsRelease, checkReferences, fleet, readIndex } from './fleet.mjs';

const packages = fleet.filter(({ kind }) => kind === 'package');
const starters = fleet.find(({ kind }) => kind === 'starters');
const index = fleet.find(({ kind }) => kind === 'index');
const suitePrefix = '@kevinjohn/adonisjs-';

function manifestAt(root, repository) {
  const filename = path.join(root, repository, 'package.json');
  if (!existsSync(filename)) throw new Error(`Missing checkout manifest: ${repository}/package.json`);
  return JSON.parse(readFileSync(filename, 'utf8'));
}

function commitAt(root, repository) {
  return execFileSync('git', ['-C', path.join(root, repository), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

function candidateName(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Invalid candidate: ${String(value)}`);
  const normalized = value
    .trim()
    .replace(/^https:\/\/github\.com\/Kevinjohn\//i, '')
    .replace(/\.git$/i, '');
  const match = packages.find(({ name, repository }) => {
    const slug = repository.replace(/^oss-adonisjs-/, '');
    return normalized === name || normalized === repository || normalized === slug;
  });
  if (!match) throw new Error(`Unknown package candidate: ${value}`);
  return match;
}

function packageDependencies(pkg) {
  return [
    ...new Set(
      ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
        .flatMap((group) => Object.keys(pkg[group] ?? {}))
        .filter((name) => name.startsWith(suitePrefix))
    ),
  ].toSorted();
}

function runtimeDependencies(pkg) {
  return [
    ...new Set(
      ['dependencies', 'optionalDependencies', 'peerDependencies']
        .flatMap((group) => Object.keys(pkg[group] ?? {}))
        .filter((name) => name.startsWith(suitePrefix))
    ),
  ].toSorted();
}

function advancesVersion(candidate, current) {
  const candidateParts = String(candidate).split('.').map(Number);
  const currentParts = String(current).split('.').map(Number);
  if (
    candidateParts.length !== 3 ||
    currentParts.length !== 3 ||
    [...candidateParts, ...currentParts].some((part) => !Number.isInteger(part))
  )
    return false;
  for (let index = 0; index < 3; index++) {
    if (candidateParts[index] !== currentParts[index]) return candidateParts[index] > currentParts[index];
  }
  return false;
}

function requireDependentRelease(dependent, target, manifests, indexedVersions, explicit) {
  const priorVersion = indexedVersions.get(dependent.repository);
  const sourceVersion = manifests.get(dependent.name).version;
  if (!explicit.has(dependent.repository) || !advancesVersion(sourceVersion, priorVersion)) {
    throw new Error(
      `${dependent.name} changed its runtime reference to ${target.name}; select it and bump its version above ${priorVersion}.`
    );
  }
}

function checkPins(rows, candidateVersions, indexedVersions) {
  const errors = [];
  for (const { path: filename, pkg } of rows) {
    const runtimeManifest = { ...pkg };
    delete runtimeManifest.devDependencies;
    errors.push(...checkReferences(runtimeManifest, filename, candidateVersions));
    for (const [name, spec] of Object.entries(pkg.devDependencies ?? {})) {
      if (!name.startsWith(suitePrefix)) continue;
      const reference = { devDependencies: { [name]: spec } };
      const findings = [candidateVersions, indexedVersions].map((versions) =>
        checkReferences(reference, filename, versions)
      );
      if (findings.every((items) => items.length)) errors.push(...findings[0]);
    }
  }
  return errors;
}

function starterManifests(root) {
  return starters.targets.map((target) => {
    const filename = path.join(root, starters.repository, target, 'package.json');
    if (!existsSync(filename))
      throw new Error(`Missing starter manifest: ${starters.repository}/${target}/package.json`);
    return {
      path: `${target}/package.json`,
      pkg: JSON.parse(readFileSync(filename, 'utf8')),
    };
  });
}

function readVersions(root, candidates) {
  const readme = path.join(root, index.repository, 'README.md');
  if (!existsSync(readme)) throw new Error(`Missing version index: ${index.repository}/README.md`);
  const indexed = readIndex(readFileSync(readme, 'utf8'));
  if (indexed.findings.length) throw new Error(indexed.findings.map(({ message }) => message).join('\n'));
  const versions = new Map(indexed.versions);
  for (const entry of candidates) {
    const pkg = manifestAt(root, entry.repository);
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?(?:\+[0-9A-Za-z][0-9A-Za-z.-]*)?$/.test(pkg.version ?? '')) {
      throw new Error(`${entry.repository}: invalid candidate version ${pkg.version}`);
    }
    versions.set(entry.repository, pkg.version);
  }
  return versions;
}

/**
 * Resolve the selected package set, validate every suite pin, and order the complete package matrix.
 * @param {string} root Absolute parent directory containing the disposable fleet checkouts.
 * @param {string[]} candidates Package names, repository names, or short repository slugs.
 * @returns {{name:string,repository:string,version:string,commit:string,selected:boolean,dependencies:string[],runtimeDependencies:string[]}[]}
 */
export function planCandidates(root, candidates) {
  if (!path.isAbsolute(root)) throw new Error('Fleet root must be an absolute path.');
  if (!Array.isArray(candidates) || candidates.length === 0) throw new Error('Select at least one package candidate.');
  const resolved = candidates.map(candidateName);
  const explicit = new Set(resolved.map(({ repository }) => repository));
  if (explicit.size !== resolved.length) throw new Error('Candidate set contains duplicates.');

  // Read all manifests and refs before any install override can be applied.
  const manifests = new Map(packages.map((entry) => [entry.name, manifestAt(root, entry.repository)]));
  const starterRefs = starterManifests(root);
  const versions = readVersions(root, resolved);
  const indexedVersions = readIndex(readFileSync(path.join(root, index.repository, 'README.md'), 'utf8')).versions;
  const byName = new Map(packages.map((entry) => [entry.name, entry]));
  const deps = new Map(packages.map(({ name }) => [name, packageDependencies(manifests.get(name))]));
  for (const [name, dependencies] of deps) {
    for (const dependency of dependencies) {
      if (!byName.has(dependency)) throw new Error(`${name}: unknown suite dependency ${dependency}.`);
    }
  }

  // Detect an unpublished dependency release before requiring its archive URL in a manifest.
  const checked = new Set();
  const checkCompanions = (repository, active = new Set()) => {
    if (active.has(repository)) throw new Error(`Suite package dependency cycle at ${repository}.`);
    if (checked.has(repository)) return;
    active.add(repository);
    const entry = packages.find((item) => item.repository === repository);
    for (const dependencyName of runtimeDependencies(manifests.get(entry.name))) {
      const dependency = byName.get(dependencyName);
      const sourceVersion = manifests.get(dependencyName).version;
      if (sourceVersion !== indexedVersions.get(dependency.repository) && !explicit.has(dependency.repository)) {
        throw new Error(
          `${entry.name} requires coordinated release of ${dependency.name} ${sourceVersion}; include it explicitly.`
        );
      }
      checkCompanions(dependency.repository, active);
    }
    active.delete(repository);
    checked.add(repository);
  };
  for (const repository of explicit) checkCompanions(repository);

  for (const target of packages.filter(({ repository }) => explicit.has(repository))) {
    const currentVersion = indexedVersions.get(target.repository);
    const candidateVersion = manifests.get(target.name).version;
    if (!advancesVersion(candidateVersion, currentVersion)) continue;
    for (const dependent of packages) {
      if (dependent.name === target.name) continue;
      const pkg = manifests.get(dependent.name);
      const hasDirectRuntimeReference = ['dependencies', 'optionalDependencies'].some(
        (group) => pkg[group]?.[target.name] !== undefined
      );
      const peerRange = pkg.peerDependencies?.[target.name];
      const peerCompatibilityChanged =
        peerRange !== undefined &&
        acceptsRelease(peerRange, candidateVersion) !== acceptsRelease(peerRange, currentVersion);
      if (hasDirectRuntimeReference || peerCompatibilityChanged) {
        requireDependentRelease(dependent, target, manifests, indexedVersions, explicit);
      }
    }
  }

  const allRefs = [
    ...packages.map(({ repository, name }) => ({
      path: `${repository}/package.json`,
      pkg: manifests.get(name),
    })),
    ...starterRefs,
  ];
  const errors = allRefs.flatMap(({ path: filename, pkg }) =>
    checkPins([{ path: filename, pkg }], versions, indexedVersions)
  );
  if (errors.length)
    throw new Error(
      `Suite dependency pins are invalid:\n${errors.map(({ path: file, message }) => `${file}: ${message}`).join('\n')}`
    );

  const ordered = [];
  const visiting = new Set();
  const visited = new Set();
  const visit = (entry) => {
    if (visited.has(entry.name)) return;
    if (visiting.has(entry.name)) throw new Error(`Suite package dependency cycle at ${entry.name}.`);
    visiting.add(entry.name);
    for (const name of deps.get(entry.name)) visit(byName.get(name));
    visiting.delete(entry.name);
    visited.add(entry.name);
    ordered.push(entry);
  };
  for (const entry of packages) visit(entry);

  return ordered.map((entry) => ({
    name: entry.name,
    repository: entry.repository,
    version: manifests.get(entry.name).version,
    commit: commitAt(root, entry.repository),
    selected: explicit.has(entry.repository),
    dependencies: deps.get(entry.name),
    runtimeDependencies: runtimeDependencies(manifests.get(entry.name)),
  }));
}

/** A proposed range cannot change what an already published companion accepts. */
export function checkPublishedPins(plan, versions, before, readPublished) {
  if (!plan.some((entry) => entry.version !== before.get(entry.repository))) return;
  for (const { name, repository, version } of plan) {
    if (before.get(repository) !== version) continue;
    const tag = 'v' + version;
    const published = readPublished(repository, tag);
    // A package that has never been released has no published pins to break.
    if (!published) continue;
    if (published.name !== name || published.version !== version)
      throw new Error(repository + ': unexpected package identity at ' + tag);
    const { dependencies, optionalDependencies, peerDependencies } = published;
    const findings = checkReferences({ dependencies, optionalDependencies, peerDependencies }, repository, versions);
    if (findings.length)
      throw new Error(
        repository + ' at ' + tag + ' requires a coordinated release. ' + findings.map((f) => f.message).join(' ')
      );
  }
}

function command(bin, args, cwd, env = process.env) {
  try {
    execFileSync(bin, args, {
      cwd,
      env,
      stdio: 'pipe',
      encoding: 'utf8',
      timeout: 10 * 60_000,
    });
  } catch (error) {
    const detail = [error.stdout, error.stderr].filter(Boolean).join('\n').trim().split('\n').slice(-15).join('\n');
    throw new Error(
      `${bin} ${args.join(' ')} failed${error.status == null ? '' : ` (exit ${error.status})`}.${detail ? `\n${detail}` : ''}`,
      { cause: error }
    );
  }
}

function installedFiles(directory, relative = '') {
  return readdirSync(path.join(directory, relative), { withFileTypes: true })
    .filter((entry) => entry.name !== 'node_modules')
    .flatMap((entry) => {
      const child = path.join(relative, entry.name);
      return entry.isDirectory() ? installedFiles(directory, child) : [child.split(path.sep).join('/')];
    });
}

/**
 * Verify that an installed dependency is byte-identical to its retained archive.
 * @param {string} root Absolute directory of the dependent package.
 * @param {{name:string,version:string,sha256:string,path:string}} archive Prepared package archive entry.
 * @returns {{name:string,version:string,sha256:string,files:number}} Verified installed package identity and evidence.
 */
export function verifyInstalledDependency(root, archive) {
  if (!path.isAbsolute(root) || !path.isAbsolute(archive?.path)) {
    throw new Error('Dependent and archive paths must be absolute.');
  }
  if (!packages.some(({ name }) => name === archive.name)) {
    throw new Error(`Unknown release package: ${archive.name}.`);
  }
  const digest = createHash('sha256').update(readFileSync(archive.path)).digest('hex');
  if (digest !== archive.sha256) {
    throw new Error(`${archive.name}: archive SHA-256 differs from the prepared digest.`);
  }
  const packagePath = path.join(root, 'node_modules', ...archive.name.split('/'));
  if (!existsSync(packagePath)) {
    throw new Error(`${archive.name}: package is not installed under ${root}/node_modules.`);
  }
  const installedPath = realpathSync(packagePath);
  if (!statSync(installedPath).isDirectory()) {
    throw new Error(`${archive.name}: installed package path is not a directory.`);
  }

  const listing = execFileSync('tar', ['-tzf', archive.path], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const expectedFiles = listing
    .split('\n')
    .filter((file) => file && !file.endsWith('/'))
    .map((file) => {
      if (!file.startsWith('package/')) {
        throw new Error(`${archive.name}: unexpected archive path ${file}.`);
      }
      const relative = file.slice('package/'.length);
      const normalized = path.posix.normalize(relative);
      if (
        !normalized ||
        normalized === '.' ||
        normalized === '..' ||
        normalized.startsWith('../') ||
        path.posix.isAbsolute(normalized)
      ) {
        throw new Error(`${archive.name}: unsafe archive path ${file}.`);
      }
      return normalized;
    })
    .filter((file) => !file.split('/').includes('node_modules'))
    .toSorted();
  const actualFiles = installedFiles(installedPath).toSorted();
  if (!isDeepStrictEqual(actualFiles, expectedFiles)) {
    throw new Error(`${archive.name}: installed file list differs from its prepared archive.`);
  }
  for (const relative of expectedFiles) {
    const expected = execFileSync('tar', ['-xOf', archive.path, `package/${relative}`], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const actual = readFileSync(path.join(installedPath, ...relative.split('/')));
    if (!actual.equals(expected)) {
      throw new Error(`${archive.name}: installed file ${relative} differs from the prepared archive.`);
    }
  }
  const manifest = JSON.parse(readFileSync(path.join(installedPath, 'package.json'), 'utf8'));
  if (manifest.name !== archive.name || manifest.version !== archive.version) {
    throw new Error(`${archive.name}: installed manifest identity does not match the prepared archive.`);
  }
  return {
    name: archive.name,
    version: archive.version,
    sha256: digest,
    files: expectedFiles.length,
  };
}

function packedManifestMatches(packedText, originalText) {
  const packed = JSON.parse(packedText);
  const original = JSON.parse(originalText);
  const packedDevelopmentDependencies = { ...(packed.devDependencies ?? {}) };
  const originalDevelopmentDependencies = {
    ...(original.devDependencies ?? {}),
  };
  const runtimeVersion = original.devEngines?.runtime?.version;
  if (
    runtimeVersion &&
    originalDevelopmentDependencies.node === undefined &&
    packedDevelopmentDependencies.node === `runtime:${runtimeVersion}`
  ) {
    delete packedDevelopmentDependencies.node;
  }
  return (
    packed.name === original.name &&
    packed.version === original.version &&
    isDeepStrictEqual(packed.dependencies ?? {}, original.dependencies ?? {}) &&
    isDeepStrictEqual(packedDevelopmentDependencies, originalDevelopmentDependencies) &&
    isDeepStrictEqual(packed.optionalDependencies ?? {}, original.optionalDependencies ?? {}) &&
    isDeepStrictEqual(packed.peerDependencies ?? {}, original.peerDependencies ?? {}) &&
    isDeepStrictEqual(packed.peerDependenciesMeta ?? {}, original.peerDependenciesMeta ?? {})
  );
}

/**
 * Install a package checkout's dependencies using prepared local suite archives and restore tracked files.
 * @param {string} work Absolute path to the disposable package checkout.
 * @param {{name:string,repository:string,version:string,dependencies:string[]}} entry Planned package entry.
 * @param {Map<string, {version:string,path:string}>} archives Prepared archives keyed by package name.
 * @param {Map<string, string>} proposedVersions Proposed suite versions keyed by repository name.
 * @returns {string} Original package.json text of the checkout.
 */
export function installPackageDependencies(work, entry, archives, proposedVersions) {
  if (!path.isAbsolute(work)) throw new Error('Package checkout path must be absolute.');
  const pkgPath = path.join(work, 'package.json');
  const originalManifestText = readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(originalManifestText);
  if (pkg.name !== entry.name || pkg.version !== entry.version) {
    throw new Error(`${entry.repository}: checkout changed after planning.`);
  }
  const originals = new Map();
  const filesToRestore = ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'];
  for (const filename of filesToRestore) {
    const absolute = path.join(work, filename);
    originals.set(absolute, existsSync(absolute) ? readFileSync(absolute) : null);
  }
  try {
    const overrides = {};
    for (const name of entry.dependencies) {
      const archive = archives.get(name);
      if (!archive) throw new Error(`${entry.name}: dependency ${name} was not built before its consumer.`);
      const dependency = packages.find((item) => item.name === name);
      const expectedVersion = proposedVersions.get(dependency.repository);
      if (archive.version !== expectedVersion) continue;
      overrides[name] = `file:${archive.path}`;
    }
    if (Object.keys(overrides).length) {
      for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        for (const name of Object.keys(pkg[group] ?? {})) if (overrides[name]) pkg[group][name] = overrides[name];
      }
      writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    }
    const env = {
      ...process.env,
      pnpm_config_verify_deps_before_run: 'false',
    };
    command(
      'pnpm',
      [
        'install',
        '--ignore-scripts',
        ...(Object.keys(overrides).length ? ['--no-frozen-lockfile'] : ['--frozen-lockfile']),
      ],
      work,
      env
    );
    const originalLock = originals.get(path.join(work, 'pnpm-lock.yaml'));
    if (originalLock?.includes('better-sqlite3')) command('pnpm', ['rebuild', 'better-sqlite3'], work, env);
    return originalManifestText;
  } finally {
    for (const [filename, contents] of originals) {
      if (contents === null) rmSync(filename, { force: true });
      else writeFileSync(filename, contents);
    }
  }
}

/**
 * Restore a package checkout's build/ directory directly from its SHA-256-verified archive without rebuilding.
 * @param {string} work Absolute path to the disposable package checkout.
 * @param {{name:string,sha256:string,path:string}} archive Prepared package archive entry.
 */
export function extractArchiveBuild(work, archive) {
  if (!path.isAbsolute(work) || !path.isAbsolute(archive?.path)) {
    throw new Error('Checkout and archive paths must be absolute.');
  }
  if (!packages.some(({ name }) => name === archive.name)) {
    throw new Error(`Unknown release package: ${archive.name}.`);
  }
  const digest = createHash('sha256').update(readFileSync(archive.path)).digest('hex');
  if (digest !== archive.sha256) {
    throw new Error(`${archive.name}: archive SHA-256 differs from the prepared digest.`);
  }
  const listing = execFileSync('tar', ['-tzf', archive.path], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  let hasBuild = false;
  for (const file of listing.split('\n')) {
    if (!file || file.endsWith('/')) continue;
    if (!file.startsWith('package/')) {
      throw new Error(`${archive.name}: unexpected archive path ${file}.`);
    }
    const relative = file.slice('package/'.length);
    const normalized = path.posix.normalize(relative);
    if (
      !normalized ||
      normalized === '.' ||
      normalized === '..' ||
      normalized.startsWith('../') ||
      path.posix.isAbsolute(normalized)
    ) {
      throw new Error(`${archive.name}: unsafe archive path ${file}.`);
    }
    if (normalized.startsWith('build/')) hasBuild = true;
  }
  if (!hasBuild) return;
  const staging = mkdtempSync(path.join(os.tmpdir(), 'suite-build-'));
  try {
    execFileSync('tar', ['-xzf', archive.path, '-C', staging], { maxBuffer: 16 * 1024 * 1024 });
    const extractedBuild = path.join(staging, 'package', 'build');
    if (existsSync(extractedBuild)) {
      const targetBuild = path.join(work, 'build');
      rmSync(targetBuild, { recursive: true, force: true });
      cpSync(extractedBuild, targetBuild, { recursive: true });
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * Build and pack every package in plan order inside the disposable fleet checkouts.
 * @param {string} root Absolute parent directory containing the disposable fleet checkouts.
 * @param {ReturnType<typeof planCandidates>} plan Dependency-ordered package plan.
 * @param {string} output Absolute directory for package archives and scratch builds.
 * @param {{timings?: Array<{repository:string,name:string,version:string,durationMs:number}>}} [options]
 * @returns {Promise<({name:string,repository:string,version:string,commit:string,selected:boolean,dependencies:string[],runtimeDependencies:string[]}&{sha256:string,path:string})[]>}
 */
export async function prepareArchives(root, plan, output, { timings } = {}) {
  if (!path.isAbsolute(root) || !path.isAbsolute(output)) throw new Error('Fleet and archive paths must be absolute.');
  if (!Array.isArray(plan) || plan.length !== packages.length)
    throw new Error(`Expected a complete ${packages.length}-package plan.`);
  const selected = plan.filter(({ selected: isSelected }) => isSelected).map(({ name }) => name);
  const currentPlan = planCandidates(root, selected);
  if (
    currentPlan.some(
      (entry, index) =>
        entry.name !== plan[index]?.name ||
        entry.commit !== plan[index]?.commit ||
        entry.version !== plan[index]?.version
    )
  ) {
    throw new Error('Fleet checkouts changed after candidate planning.');
  }
  mkdirSync(output, { recursive: true });
  const candidateVersions = new Map(
    readIndex(readFileSync(path.join(root, index.repository, 'README.md'), 'utf8')).versions
  );
  for (const candidate of plan.filter(({ selected: isSelected }) => isSelected)) {
    candidateVersions.set(candidate.repository, candidate.version);
  }
  const archives = new Map();
  const results = [];
  const createdArchives = new Set();
  try {
    for (const entry of plan) {
      const startedAt = performance.now();
      const work = path.join(root, entry.repository);
      const originalManifestText = installPackageDependencies(work, entry, archives, candidateVersions);
      const archiveName = `${entry.name.slice(1).replace('/', '-')}-${entry.version}.tgz`;
      const destination = path.join(output, archiveName);
      const profile = fleet.find((item) => item.repository === entry.repository);
      const priorVerificationConfig = process.env.pnpm_config_verify_deps_before_run;
      process.env.pnpm_config_verify_deps_before_run = 'false';
      let findings;
      try {
        findings = await checkArchive(work, profile, JSON.parse(originalManifestText), { destination });
      } finally {
        if (priorVerificationConfig === undefined) delete process.env.pnpm_config_verify_deps_before_run;
        else process.env.pnpm_config_verify_deps_before_run = priorVerificationConfig;
      }
      if (findings.length)
        throw new Error(
          `${entry.repository}: archive verification failed:\n${findings.map(({ message }) => message).join('\n')}`
        );
      if (!existsSync(destination))
        throw new Error(`${entry.repository}: archive verifier did not create ${destination}.`);
      createdArchives.add(destination);
      const packedManifest = execFileSync('tar', ['-xOf', destination, 'package/package.json'], { encoding: 'utf8' });
      if (!packedManifestMatches(packedManifest, originalManifestText)) {
        throw new Error(
          `${entry.repository}: packed identity or dependency declarations differ from the original manifest.`
        );
      }
      const sha256 = createHash('sha256').update(readFileSync(destination)).digest('hex');
      const result = { ...entry, sha256, path: destination };
      archives.set(entry.name, result);
      results.push(result);
      const durationMs = Math.round(performance.now() - startedAt);
      console.log(`release prepare: packed ${entry.repository}@${entry.version} (${(durationMs / 1000).toFixed(1)}s)`);
      if (Array.isArray(timings)) {
        timings.push({ repository: entry.repository, name: entry.name, version: entry.version, durationMs });
      }
    }
    return results;
  } catch (error) {
    for (const destination of createdArchives) rmSync(destination, { force: true });
    throw error;
  }
}
