import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fleet } from './fleet.mjs';
import { runChild, testCount } from './check-changed.mjs';
import { verifyInstalledDependency } from './release-candidates.mjs';

const PACKAGE_TIMEOUT_MS = 20 * 60_000;
const CONSUMER_TIMEOUT_MS = 20 * 60_000;
const STARTER_TIMEOUT_MS = 30 * 60_000;
const packageEntries = fleet.filter((entry) => entry.kind === 'package');
const packageByName = new Map(packageEntries.map((entry) => [entry.name, entry]));

function archiveByName(archives) {
  return new Map(archives.map((archive) => [archive.name, archive]));
}

function dependencyClosure(names, byName, dependencyField = 'dependencies') {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    const archive = byName.get(name);
    if (!archive) throw new Error(`Missing package archive for ${name}.`);
    seen.add(name);
    for (const dependency of archive[dependencyField] ?? []) visit(dependency);
  };
  for (const name of names) visit(name);
  return seen;
}

function archiveDigests(names, byName) {
  return Object.fromEntries([...names].sort().map((name) => [name, byName.get(name).sha256]));
}

function assertArchiveSet(archives) {
  if (!Array.isArray(archives) || !archives.length) throw new Error('Expected release archives.');
  const names = new Set();
  const repositories = new Set();
  for (const archive of archives) {
    if (!archive || typeof archive.name !== 'string' || !packageByName.has(archive.name)) {
      throw new Error(`Unknown release package: ${archive?.name}`);
    }
    if (names.has(archive.name) || repositories.has(archive.repository)) {
      throw new Error(`Duplicate release archive: ${archive.name}`);
    }
    names.add(archive.name);
    repositories.add(archive.repository);
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(archive.version ?? '')) {
      throw new Error(`${archive.name}: invalid version.`);
    }
    if (!/^[a-f0-9]{40}$/i.test(archive.commit ?? '')) throw new Error(`${archive.name}: invalid commit SHA.`);
    if (!/^[a-f0-9]{64}$/i.test(archive.sha256 ?? '')) throw new Error(`${archive.name}: invalid SHA-256 digest.`);
    if (archive.path !== undefined && (typeof archive.path !== 'string' || !isAbsolute(archive.path))) {
      throw new Error(`${archive.name}: expected an absolute archive path.`);
    }
    if (
      typeof archive.selected !== 'boolean' ||
      !Array.isArray(archive.dependencies) ||
      !Array.isArray(archive.runtimeDependencies)
    ) {
      throw new Error(`${archive.name}: missing release selection or dependency metadata.`);
    }
  }
  for (const archive of archives) {
    if (archive.repository !== packageByName.get(archive.name).repository) {
      throw new Error(`${archive.name}: repository does not match the fleet.`);
    }
    for (const dependency of archive.dependencies) {
      if (!names.has(dependency)) throw new Error(`${archive.name}: missing dependency archive ${dependency}.`);
    }
    for (const dependency of archive.runtimeDependencies) {
      if (!names.has(dependency)) throw new Error(`${archive.name}: missing runtime dependency archive ${dependency}.`);
    }
  }
  for (const entry of packageEntries) {
    if (!names.has(entry.name)) throw new Error(`Missing release archive for ${entry.name}.`);
  }
  if (!archives.some((archive) => archive.selected)) throw new Error('No release archive is selected.');
}

function packageDependencies(pkg) {
  const dependencies = new Set();
  for (const name of Object.keys(pkg.dependencies ?? {})) if (packageByName.has(name)) dependencies.add(name);
  return dependencies;
}

function packageConsumerPlan(archives) {
  const selected = new Set(archives.filter((archive) => archive.selected).map((archive) => archive.name));
  const byName = archiveByName(archives);
  return packageEntries
    .map((entry) => {
      const closure = dependencyClosure([entry.name], byName, 'runtimeDependencies');
      return { entry, closure, affected: selected.has(entry.name) || [...selected].some((name) => closure.has(name)) };
    })
    .filter((item) => item.affected);
}

function developmentPackagePlan(archives) {
  const selected = new Set(archives.filter((archive) => archive.selected).map((archive) => archive.name));
  return packageEntries
    .map((entry) => {
      const archive = archives.find((item) => item.name === entry.name);
      const dependencies = new Set(archive.dependencies);
      const runtime = new Set(archive.runtimeDependencies);
      const developmentDependencies = [...dependencies].filter((name) => selected.has(name) && !runtime.has(name));
      return { entry, archive, dependencies: developmentDependencies };
    })
    .filter(({ archive, dependencies }) => archive.selected || dependencies.length > 0);
}

function packageCheckPlan(archives) {
  const byName = archiveByName(archives);
  const checks = new Map();
  for (const archive of archives.filter((item) => item.selected)) {
    const proven = { [archive.name]: archive.sha256 };
    for (const dependency of archive.runtimeDependencies) {
      if (byName.get(dependency).selected) proven[dependency] = byName.get(dependency).sha256;
    }
    checks.set(archive.name, { entry: packageByName.get(archive.name), archives: proven });
  }
  for (const { entry, dependencies } of developmentPackagePlan(archives)) {
    const check = checks.get(entry.name) ?? { entry, archives: {} };
    for (const dependency of dependencies) check.archives[dependency] = byName.get(dependency).sha256;
    checks.set(entry.name, check);
  }
  return [...checks.values()];
}

function expectedConsumerDigests(consumer, byName) {
  return archiveDigests(dependencyClosure([consumer.name], byName, 'runtimeDependencies'), byName);
}

function assertCommandSuccess(result, label) {
  if (result.code !== 0 || result.timedOut || result.interruptedSignal || result.spawnError || result.cleanupError) {
    const detail =
      result.spawnError?.message ??
      result.cleanupError?.message ??
      (result.timedOut
        ? 'timed out'
        : result.interruptedSignal
          ? `interrupted by ${result.interruptedSignal}`
          : `exit ${result.code ?? result.signal ?? 'unknown'}`);
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
    throw new Error(`${label} failed: ${detail}${output ? `\n${output.slice(-4000)}` : ''}`);
  }
}

export function executedTestCount(output) {
  const normalized = String(output).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
  const japa = [...normalized.matchAll(/(?:^|\n)Tests\s+(\d+) passed(?:,\s+\d+ [\w ]+)?\s+\(\d+\)/g)].at(-1)?.[1];
  return japa === undefined ? testCount(normalized) : Number(japa);
}

async function readJson(path, label) {
  let value;
  try {
    value = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`${label}: missing or invalid evidence (${error.message}).`);
  }
  return value;
}

function verifyConsumerEvidence(evidence, candidate, profile, database, expectedDigests) {
  if (
    evidence?.name !== candidate.name ||
    evidence.version !== candidate.version ||
    evidence.sha256 !== candidate.sha256 ||
    evidence.profile !== profile ||
    evidence.database !== (database ?? 'none')
  ) {
    throw new Error(`${candidate.repository} consumer evidence does not match the candidate, profile, or database.`);
  }
  verifyDigestMap(evidence.archives, expectedDigests, `${candidate.repository} consumer`);
}

function verifyDigestMap(actual, expected, label) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
    throw new Error(`${label}: archive digest evidence is missing.`);
  }
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    throw new Error(`${label}: archive digest set does not match the required dependency closure.`);
  }
  for (const name of expectedKeys) {
    if (actual[name] !== expected[name]) throw new Error(`${label}: wrong archive digest for ${name}.`);
  }
}

function starterPlan(starterTargets, archives) {
  if (!starterTargets || typeof starterTargets !== 'object' || Array.isArray(starterTargets)) {
    throw new Error('Expected starter target dependencies.');
  }
  const configured = fleet.find((entry) => entry.kind === 'starters').targets;
  const keys = Object.keys(starterTargets).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...configured].sort())) {
    throw new Error('Starter target dependency plan does not match the fleet.');
  }
  const byName = archiveByName(archives);
  return configured.map((target) => {
    const direct = starterTargets[target];
    if (!Array.isArray(direct) || direct.some((name) => !byName.has(name))) {
      throw new Error(`${target}: invalid starter package dependencies.`);
    }
    const closure = dependencyClosure(direct, byName, 'runtimeDependencies');
    return { target, archives: archiveDigests(closure, byName) };
  });
}

/** The starters reject archives they do not install, so select only the ones their apps use. */
export function starterArchives(starterTargets, archives) {
  const used = dependencyClosure(Object.values(starterTargets).flat(), archiveByName(archives), 'runtimeDependencies');
  return archives
    .filter(({ name }) => used.has(name))
    .map((archive) => ({ ...archive, path: resolve(archive.path) }));
}

/** Return direct suite package dependencies for every starter target in the checked-out repository. */
export async function starterDependencies(root) {
  const starterRoot = join(root, 'oss-adonisjs-starter-examples');
  const entry = fleet.find((item) => item.kind === 'starters');
  const result = {};
  for (const target of entry.targets) {
    const manifest = JSON.parse(await readFile(join(starterRoot, target, 'package.json'), 'utf8'));
    result[target] = [...packageDependencies(manifest)].sort();
  }
  return result;
}

/** Reject missing, skipped, substituted, or malformed evidence for every required matrix check. */
export function validateMatrix(results, archives, { starterTargets } = {}) {
  assertArchiveSet(archives);
  if (!Array.isArray(results)) throw new Error('Expected matrix results.');
  const byName = archiveByName(archives);
  const expected = new Map();
  for (const { entry, archives: digests } of packageCheckPlan(archives)) {
    for (const database of entry.databases.length ? entry.databases : [null]) {
      expected.set(`package:${entry.repository}:${database ?? 'none'}`, { archives: digests, tests: true });
    }
  }
  for (const { entry, closure } of packageConsumerPlan(archives)) {
    const digests = expectedConsumerDigests(byName.get(entry.name), byName);
    const databases = entry.databases.length ? entry.databases : [null];
    for (const profile of ['floor', 'latest']) {
      for (const database of databases) {
        expected.set(`consumer:${entry.repository}:${profile}:${database ?? 'none'}`, { archives: digests });
      }
    }
  }
  for (const { target, archives: digests } of starterPlan(starterTargets, archives)) {
    expected.set(`starter:${target}`, { archives: digests, tests: true });
  }

  const seen = new Set();
  for (const result of results) {
    if (!result || typeof result.target !== 'string' || result.status !== 'passed') {
      throw new Error('Matrix contains a missing, skipped, or failed target.');
    }
    if (seen.has(result.target)) throw new Error(`Duplicate matrix target: ${result.target}`);
    seen.add(result.target);
    const requirement = expected.get(result.target);
    if (!requirement) throw new Error(`Unexpected matrix target: ${result.target}`);
    verifyDigestMap(result.archives, requirement.archives, result.target);
    if (requirement.tests && (!Number.isInteger(result.tests) || result.tests < 1)) {
      throw new Error(`${result.target}: expected a positive test count.`);
    }
    if (result.tests !== undefined && (!Number.isInteger(result.tests) || result.tests < 1)) {
      throw new Error(`${result.target}: test count must be positive when reported.`);
    }
  }
  for (const target of expected.keys()) if (!seen.has(target)) throw new Error(`Missing matrix target: ${target}`);
  return results;
}

/** Partition the required release matrix into deterministic, independent shards. */
export function planMatrixShards(archives, starterTargets) {
  assertArchiveSet(archives);
  const startersPlan = starterPlan(starterTargets, archives);
  const shards = [];
  for (const { entry } of packageCheckPlan(archives)) {
    for (const database of entry.databases.length ? entry.databases : [null]) {
      const db = database ?? 'none';
      shards.push({
        id: `package-${entry.repository}-${db}`,
        kind: 'package',
        repository: entry.repository,
        database: db,
        needsPostgres: database === 'pg',
        targets: [`package:${entry.repository}:${db}`],
      });
    }
  }
  for (const { entry } of packageConsumerPlan(archives)) {
    const databases = entry.databases.length ? entry.databases : [null];
    const targets = [];
    for (const profile of ['floor', 'latest']) {
      for (const database of databases) {
        targets.push(`consumer:${entry.repository}:${profile}:${database ?? 'none'}`);
      }
    }
    shards.push({
      id: `consumer-${entry.repository}`,
      kind: 'consumer',
      repository: entry.repository,
      needsPostgres: entry.databases.includes('pg'),
      targets,
    });
  }
  shards.push({
    id: 'starters',
    kind: 'starters',
    repository: 'oss-adonisjs-starter-examples',
    needsPostgres: true,
    targets: startersPlan.map(({ target }) => `starter:${target}`),
  });
  return shards;
}

/** Merge and strictly validate results produced by parallel matrix shards. */
export function mergeShardResults(shardOutputs, expectedShards, archives, { starterTargets, manifestSha256 } = {}) {
  assertArchiveSet(archives);
  const canonicalShards = planMatrixShards(archives, starterTargets);
  if (!isDeepStrictEqual(expectedShards, canonicalShards)) {
    throw new Error('Matrix shard plan does not match the required archive and starter targets.');
  }
  if (!Array.isArray(shardOutputs)) throw new Error('Expected matrix shard results.');
  const expectedById = new Map(canonicalShards.map((shard) => [shard.id, shard]));
  const seen = new Map();
  for (const output of shardOutputs) {
    if (!output || typeof output !== 'object' || Array.isArray(output) || typeof output.shard !== 'string') {
      throw new Error('Matrix contains a malformed shard result.');
    }
    if (!expectedById.has(output.shard)) throw new Error(`Unexpected matrix shard: ${output.shard}`);
    if (seen.has(output.shard)) throw new Error(`Duplicate matrix shard: ${output.shard}`);
    if (output.status !== 'passed') {
      throw new Error(`Matrix shard failed or did not pass: ${output.shard}`);
    }
    if (manifestSha256 !== undefined && output.manifestSha256 !== manifestSha256) {
      throw new Error(`${output.shard}: shard manifest digest does not match the prepared release.`);
    }
    if (!Array.isArray(output.results)) {
      throw new Error(`${output.shard}: shard results are missing.`);
    }
    const shard = expectedById.get(output.shard);
    const actualTargets = output.results.map((item) => item?.target).sort();
    const requiredTargets = [...shard.targets].sort();
    if (!isDeepStrictEqual(actualTargets, requiredTargets)) {
      throw new Error(`${output.shard}: shard targets do not match the expected shard plan.`);
    }
    seen.set(output.shard, output);
  }
  const merged = [];
  const timings = [];
  for (const shard of canonicalShards) {
    const output = seen.get(shard.id);
    if (!output) throw new Error(`Missing matrix shard: ${shard.id}`);
    const byTarget = new Map(output.results.map((item) => [item.target, item]));
    for (const target of shard.targets) merged.push(byTarget.get(target));
    if (Array.isArray(output.timings)) {
      for (const timing of output.timings) {
        if (timing && typeof timing.target === 'string' && Number.isFinite(timing.durationMs)) {
          timings.push({ target: timing.target, durationMs: timing.durationMs });
        }
      }
    }
  }
  validateMatrix(merged, archives, { starterTargets });
  return { targets: merged, timings };
}

async function executePackageTarget(absoluteRoot, archives, byName, entry, provenArchives, database, run) {
  const cwd = join(absoluteRoot, entry.repository);
  const env = { ...process.env };
  env.pnpm_config_verify_deps_before_run = 'false';
  delete env.PNPM_CONFIG_LOCKFILE;
  if (database === 'sqlite') env.DB_CLIENT = 'better-sqlite3';
  else if (database) env.DB_CLIENT = database;
  else delete env.DB_CLIENT;
  for (const [name, sha256] of Object.entries(provenArchives)) {
    if (name === entry.name && archives.find((archive) => archive.name === name).selected) continue;
    const dependency = byName.get(name);
    const proof = await verifyInstalledDependency(cwd, dependency);
    if (
      proof?.name !== dependency.name ||
      proof.version !== dependency.version ||
      proof.sha256 !== sha256 ||
      !Number.isInteger(proof.files) ||
      proof.files < 1
    ) {
      throw new Error(`${entry.repository}: installed dependency proof does not match ${name}.`);
    }
  }
  const label = `${entry.repository} ${database ?? 'none'} package tests`;
  const target = `package:${entry.repository}:${database ?? 'none'}`;
  console.log(`release matrix: running ${label}`);
  const startedAt = performance.now();
  const result = await run('pnpm', ['quick:test'], { cwd, env, timeoutMs: PACKAGE_TIMEOUT_MS });
  assertCommandSuccess(result, label);
  const durationMs = Math.round(performance.now() - startedAt);
  const tests = executedTestCount(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  if (!Number.isInteger(tests) || tests < 1)
    throw new Error(`${entry.repository} ${database ?? 'none'} package tests reported no passing tests.`);
  console.log(`release matrix: passed ${label} (${tests} tests, ${(durationMs / 1000).toFixed(1)}s)`);
  return {
    result: {
      target,
      status: 'passed',
      archives: provenArchives,
      tests,
    },
    timing: { target, durationMs },
  };
}

async function executeConsumerPackage(absoluteRoot, archivesPath, byName, entry, run) {
  const candidate = byName.get(entry.name);
  const expectedDigests = expectedConsumerDigests(candidate, byName);
  const databases = entry.databases.length ? entry.databases : [null];
  const results = [];
  const timings = [];
  for (const profile of ['floor', 'latest']) {
    for (const database of databases) {
      const tempDir = await mkdtemp(join(tmpdir(), 'suite-consumer-'));
      try {
        const evidencePath = join(tempDir, 'evidence.json');
        const env = {
          ...process.env,
          SUITE_CANDIDATE_TARBALL: resolve(candidate.path),
          SUITE_CANDIDATE_SHA256: candidate.sha256,
          SUITE_ARCHIVES: archivesPath,
          SUITE_CONSUMER_EVIDENCE: evidencePath,
          pnpm_config_verify_deps_before_run: 'false',
          TMPDIR: tempDir,
          TMP: tempDir,
          TEMP: tempDir,
        };
        delete env.PNPM_CONFIG_LOCKFILE;
        delete env.CONSUMER_EVIDENCE_PATH;
        if (database === 'sqlite') env.DB_CLIENT = 'better-sqlite3';
        else if (database) env.DB_CLIENT = database;
        else delete env.DB_CLIENT;
        if (database === 'pg') env.CONSUMER_PG_EXTERNAL = '1';
        const args = ['test:consumer', `--profile=${profile}`];
        if (database && entry.name !== '@kevinjohn/adonisjs-sqlite-backup') args.push(`--database=${database}`);
        const label = `${entry.repository} ${profile} ${database ?? 'none'} consumer tests`;
        const target = `consumer:${entry.repository}:${profile}:${database ?? 'none'}`;
        console.log(`release matrix: running ${label}`);
        const startedAt = performance.now();
        const command = await run('pnpm', args, {
          cwd: join(absoluteRoot, entry.repository),
          env,
          timeoutMs: CONSUMER_TIMEOUT_MS,
        });
        assertCommandSuccess(command, label);
        const durationMs = Math.round(performance.now() - startedAt);
        const evidence = await readJson(evidencePath, `${entry.repository} consumer evidence`);
        verifyConsumerEvidence(evidence, candidate, profile, database, expectedDigests);
        const tests = executedTestCount(`${command.stdout ?? ''}\n${command.stderr ?? ''}`);
        if (tests === 0) throw new Error(`${label} reported no passing tests.`);
        console.log(
          `release matrix: passed ${label} (${tests === null ? 'ok' : `${tests} tests`}, ${(durationMs / 1000).toFixed(1)}s)`
        );
        results.push({
          target,
          status: 'passed',
          archives: evidence.archives,
          ...(tests === null ? {} : { tests }),
        });
        timings.push({ target, durationMs });
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    }
  }
  return { results, timings };
}

async function executeStarterSuite(absoluteRoot, archives, dependencies, { installBrowsers = false, run = runChild }) {
  const starterRoot = join(absoluteRoot, 'oss-adonisjs-starter-examples');
  const manifestDir = await mkdtemp(join(tmpdir(), 'suite-starters-'));
  const results = [];
  try {
    const manifestPath = join(manifestDir, 'archives.json');
    const evidencePath = join(manifestDir, 'evidence.json');
    await writeFile(manifestPath, JSON.stringify({ archives: starterArchives(dependencies, archives) }));
    const args = ['test:rc', '--archives', manifestPath, '--evidence', evidencePath];
    if (installBrowsers) args.push('--install-browsers');
    console.log('release matrix: running starter release candidate tests');
    const starterEnv = { ...process.env, pnpm_config_verify_deps_before_run: 'false' };
    delete starterEnv.PNPM_CONFIG_LOCKFILE;
    const startedAt = performance.now();
    const command = await run('pnpm', args, {
      cwd: starterRoot,
      env: starterEnv,
      timeoutMs: STARTER_TIMEOUT_MS,
    });
    assertCommandSuccess(command, 'starter release candidate tests');
    const durationMs = Math.round(performance.now() - startedAt);
    const evidence = await readJson(evidencePath, 'starter evidence');
    const expectedStarters = starterPlan(dependencies, archives);
    if (!Array.isArray(evidence.targets) || evidence.targets.length !== expectedStarters.length) {
      throw new Error('Starter evidence has missing or unexpected targets.');
    }
    const targets = new Map(evidence.targets.map((item) => [item.target, item]));
    if (targets.size !== evidence.targets.length) throw new Error('Starter evidence contains duplicate targets.');
    for (const expectedTarget of expectedStarters) {
      const target = targets.get(expectedTarget.target);
      if (!target || target.status !== 'passed' || !Number.isInteger(target.tests) || target.tests < 1) {
        throw new Error(`${expectedTarget.target}: starter tests are missing, skipped, or failed.`);
      }
      verifyDigestMap(target.archives, expectedTarget.archives, expectedTarget.target);
      results.push({
        target: `starter:${target.target}`,
        status: 'passed',
        archives: target.archives,
        tests: target.tests,
      });
    }
    console.log(
      `release matrix: passed starter release candidate tests (${results.length} targets, ${(durationMs / 1000).toFixed(1)}s)`
    );
    return { results, timings: [{ target: `starters (${results.length} targets)`, durationMs }] };
  } finally {
    await rm(manifestDir, { recursive: true, force: true });
  }
}

/** Run one planned shard of the release matrix against verified prepared archives. */
export async function runMatrixShard(
  root,
  archives,
  shard,
  { starterTargets, installBrowsers = false, run = runChild } = {}
) {
  assertArchiveSet(archives);
  for (const archive of archives) {
    if (!isAbsolute(archive.path)) throw new Error(`${archive.name}: expected an absolute archive path.`);
  }
  const canonicalShards = planMatrixShards(archives, starterTargets);
  const expectedShard = canonicalShards.find((item) => item.id === shard?.id);
  if (!expectedShard || !isDeepStrictEqual(shard, expectedShard)) {
    throw new Error(`Unknown or mismatched matrix shard: ${shard?.id}`);
  }
  const absoluteRoot = resolve(root);
  const byName = archiveByName(archives);
  const startedAt = performance.now();

  if (expectedShard.kind === 'package') {
    const check = packageCheckPlan(archives).find((item) => item.entry.repository === expectedShard.repository);
    if (!check) throw new Error(`No package check planned for ${expectedShard.repository}.`);
    const database = expectedShard.database === 'none' ? null : expectedShard.database;
    const { result, timing } = await executePackageTarget(
      absoluteRoot,
      archives,
      byName,
      check.entry,
      check.archives,
      database,
      run
    );
    return {
      shard: expectedShard.id,
      status: 'passed',
      results: [result],
      timings: [timing],
      durationMs: Math.round(performance.now() - startedAt),
    };
  }

  if (expectedShard.kind === 'consumer') {
    const consumer = packageConsumerPlan(archives).find((item) => item.entry.repository === expectedShard.repository);
    if (!consumer) throw new Error(`No consumer check planned for ${expectedShard.repository}.`);
    const allArchives = JSON.stringify({
      archives: archives.map((archive) => ({ ...archive, path: resolve(archive.path) })),
    });
    const archivesDir = await mkdtemp(join(tmpdir(), 'suite-archives-'));
    const archivesPath = join(archivesDir, 'archives.json');
    try {
      await writeFile(archivesPath, allArchives);
      const { results, timings } = await executeConsumerPackage(
        absoluteRoot,
        archivesPath,
        byName,
        consumer.entry,
        run
      );
      return {
        shard: expectedShard.id,
        status: 'passed',
        results,
        timings,
        durationMs: Math.round(performance.now() - startedAt),
      };
    } finally {
      await rm(archivesDir, { recursive: true, force: true });
    }
  }

  const { results, timings } = await executeStarterSuite(absoluteRoot, archives, starterTargets, {
    installBrowsers,
    run,
  });
  return {
    shard: expectedShard.id,
    status: 'passed',
    results,
    timings,
    durationMs: Math.round(performance.now() - startedAt),
  };
}

/** Run release package tests, dependent consumer profiles, and the complete starter suite. */
export async function runMatrix(root, archives, { installBrowsers = false, run = runChild, timings } = {}) {
  assertArchiveSet(archives);
  for (const archive of archives) {
    if (!isAbsolute(archive.path)) throw new Error(`${archive.name}: expected an absolute archive path.`);
  }
  const absoluteRoot = resolve(root);
  const byName = archiveByName(archives);
  const allArchives = JSON.stringify({
    archives: archives.map((archive) => ({ ...archive, path: resolve(archive.path) })),
  });
  const archivesDir = await mkdtemp(join(tmpdir(), 'suite-archives-'));
  const archivesPath = join(archivesDir, 'archives.json');
  const results = [];

  try {
    await writeFile(archivesPath, allArchives);
    for (const { entry, archives: provenArchives } of packageCheckPlan(archives)) {
      for (const database of entry.databases.length ? entry.databases : [null]) {
        const { result, timing } = await executePackageTarget(
          absoluteRoot,
          archives,
          byName,
          entry,
          provenArchives,
          database,
          run
        );
        results.push(result);
        if (Array.isArray(timings)) timings.push(timing);
      }
    }

    for (const { entry } of packageConsumerPlan(archives)) {
      const consumer = await executeConsumerPackage(absoluteRoot, archivesPath, byName, entry, run);
      results.push(...consumer.results);
      if (Array.isArray(timings)) timings.push(...consumer.timings);
    }

    const dependencies = await starterDependencies(absoluteRoot);
    const starter = await executeStarterSuite(absoluteRoot, archives, dependencies, { installBrowsers, run });
    results.push(...starter.results);
    if (Array.isArray(timings)) timings.push(...starter.timings);

    return validateMatrix(results, archives, { starterTargets: dependencies });
  } finally {
    await rm(archivesDir, { recursive: true, force: true });
  }
}
