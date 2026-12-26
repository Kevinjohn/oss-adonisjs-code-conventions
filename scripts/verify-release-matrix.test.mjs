import assert from 'node:assert/strict';
import test from 'node:test';
import { fleet } from './fleet.mjs';
import {
  executedTestCount,
  mergeShardResults,
  planMatrixShards,
  validateMatrix,
  starterArchives,
} from './release-matrix.mjs';

const packageEntries = fleet.filter((entry) => entry.kind === 'package');
const accountKit = '@kevinjohn/adonisjs-account-kit';
const accountAdmission = '@kevinjohn/adonisjs-account-admission';
const accessControl = '@kevinjohn/adonisjs-access-control';
const softDelete = '@kevinjohn/adonisjs-lucid-soft-delete';

test('executedTestCount parses Japa output with terminal colors and skipped cases', () => {
  assert.equal(executedTestCount('\u001b[2mTests\u001b[22m  116 passed, 26 skipped (142)'), 116);
});

function fixture() {
  const archives = packageEntries.map((entry, index) => ({
    name: entry.name,
    repository: entry.repository,
    version: '1.2.3',
    commit: `${index}`.padStart(40, '0'),
    sha256: '0123456789abcdef'[index].repeat(64),
    selected: entry.name === accountKit,
    dependencies: entry.name === accountAdmission ? [accountKit] : [],
    runtimeDependencies: entry.name === accountAdmission ? [accountKit] : [],
  }));
  const byName = new Map(archives.map((archive) => [archive.name, archive]));
  const starterTargets = Object.fromEntries(
    fleet
      .find((entry) => entry.kind === 'starters')
      .targets.map((target) => [target, target === 'apps/api' ? [accountKit] : []])
  );
  const results = [];
  for (const archive of archives.filter((item) => item.selected)) {
    const entry = packageEntries.find((item) => item.name === archive.name);
    for (const database of entry.databases.length ? entry.databases : ['none']) {
      results.push({
        target: `package:${entry.repository}:${database}`,
        status: 'passed',
        archives: { [archive.name]: archive.sha256 },
        tests: 2,
      });
    }
  }
  for (const entry of [
    packageEntries.find((item) => item.name === accountKit),
    packageEntries.find((item) => item.name === accountAdmission),
  ]) {
    const closure = entry.name === accountAdmission ? [accountAdmission, accountKit] : [accountKit];
    const digestMap = Object.fromEntries(closure.sort().map((name) => [name, byName.get(name).sha256]));
    for (const profile of ['floor', 'latest']) {
      for (const database of entry.databases.length ? entry.databases : [null]) {
        results.push({
          target: `consumer:${entry.repository}:${profile}:${database ?? 'none'}`,
          status: 'passed',
          archives: digestMap,
          tests: 2,
        });
      }
    }
  }
  for (const target of fleet.find((entry) => entry.kind === 'starters').targets) {
    const direct = starterTargets[target];
    const names = new Set(direct);
    for (const name of direct) for (const dependency of byName.get(name).runtimeDependencies) names.add(dependency);
    results.push({
      target: `starter:${target}`,
      status: 'passed',
      archives: Object.fromEntries([...names].sort().map((name) => [name, byName.get(name).sha256])),
      tests: 3,
    });
  }
  return { archives, starterTargets, results };
}

function developmentDependencyFixture(selectedName, dependentName) {
  const archives = packageEntries.map((entry, index) => ({
    name: entry.name,
    repository: entry.repository,
    version: '1.2.3',
    commit: `${index}`.padStart(40, '0'),
    sha256: '0123456789abcdef'[index].repeat(64),
    selected: entry.name === selectedName,
    dependencies: entry.name === dependentName ? [selectedName] : [],
    runtimeDependencies: [],
  }));
  const selected = archives.find((archive) => archive.name === selectedName);
  const selectedEntry = packageEntries.find((entry) => entry.name === selectedName);
  const dependentEntry = packageEntries.find((entry) => entry.name === dependentName);
  const starterTargets = Object.fromEntries(
    fleet.find((entry) => entry.kind === 'starters').targets.map((target) => [target, []])
  );
  const results = [];
  for (const entry of [selectedEntry, dependentEntry]) {
    const proven = { [selectedName]: selected.sha256 };
    for (const database of entry.databases.length ? entry.databases : ['none']) {
      results.push({
        target: `package:${entry.repository}:${database}`,
        status: 'passed',
        archives: proven,
        tests: 2,
      });
    }
  }
  for (const profile of ['floor', 'latest']) {
    for (const database of selectedEntry.databases.length ? selectedEntry.databases : [null]) {
      results.push({
        target: `consumer:${selectedEntry.repository}:${profile}:${database ?? 'none'}`,
        status: 'passed',
        archives: { [selectedName]: selected.sha256 },
      });
    }
  }
  for (const target of fleet.find((entry) => entry.kind === 'starters').targets) {
    results.push({ target: `starter:${target}`, status: 'passed', archives: {}, tests: 1 });
  }
  return { archives, starterTargets, results, dependentEntry };
}

test('validateMatrix accepts complete package, consumer, and starter evidence', () => {
  const { archives, starterTargets, results } = fixture();
  assert.equal(validateMatrix(results, archives, { starterTargets }), results);
});

test('validateMatrix rejects missing and skipped targets', () => {
  const { archives, starterTargets, results } = fixture();
  assert.throws(() => validateMatrix(results.slice(1), archives, { starterTargets }), /Missing matrix target/);
  const skipped = structuredClone(results);
  skipped[0].status = 'skipped';
  assert.throws(() => validateMatrix(skipped, archives, { starterTargets }), /missing, skipped, or failed/);
});

test('validateMatrix rejects substituted package and transitive dependency digests', () => {
  const { archives, starterTargets, results } = fixture();
  const substituted = structuredClone(results);
  const admission = substituted.find(
    (result) => result.target === 'consumer:oss-adonisjs-account-admission:floor:sqlite'
  );
  admission.archives[accountKit] = 'f'.repeat(64);
  assert.throws(() => validateMatrix(substituted, archives, { starterTargets }), /wrong archive digest/);
});

test('validateMatrix requires exact starter closure and a positive starter test count', () => {
  const { archives, starterTargets, results } = fixture();
  const invalid = structuredClone(results);
  const starter = invalid.find((result) => result.target === 'starter:apps/api');
  starter.tests = 0;
  assert.throws(() => validateMatrix(invalid, archives, { starterTargets }), /positive test count/);
  starter.tests = 3;
  starter.archives[accountAdmission] = archives.find((archive) => archive.name === accountAdmission).sha256;
  assert.throws(() => validateMatrix(invalid, archives, { starterTargets }), /digest set/);
});

test('starters receive the archives they install and no others', () => {
  const { archives } = fixture();
  const located = archives.map((archive) => ({ ...archive, path: `/tmp/${archive.repository}.tgz` }));
  const names = starterArchives({ 'apps/api': [accountAdmission], 'apps/hypermedia': [accountKit] }, located)
    .map(({ name }) => name)
    .sort();
  assert.deepEqual(names, [accountAdmission, accountKit].sort());
});

test('development-only dependants get package checks without unrelated consumer profiles', () => {
  for (const [selected, dependent] of [
    [accountAdmission, accessControl],
    [softDelete, accountKit],
  ]) {
    const { archives, starterTargets, results, dependentEntry } = developmentDependencyFixture(selected, dependent);
    assert.equal(validateMatrix(results, archives, { starterTargets }), results);
    const withoutPackageCheck = results.filter(
      (result) => !result.target.startsWith(`package:${dependentEntry.repository}:`)
    );
    assert.throws(
      () => validateMatrix(withoutPackageCheck, archives, { starterTargets }),
      new RegExp(`Missing matrix target: package:${dependentEntry.repository}:`)
    );
    const withUnrelatedConsumer = [
      ...results,
      {
        target: `consumer:${dependentEntry.repository}:floor:sqlite`,
        status: 'passed',
        archives: { [selected]: archives.find((archive) => archive.name === selected).sha256 },
      },
    ];
    assert.throws(
      () => validateMatrix(withUnrelatedConsumer, archives, { starterTargets }),
      /Unexpected matrix target/
    );
  }
});

function shardOutputsFixture() {
  const { archives, starterTargets, results } = fixture();
  const shards = planMatrixShards(archives, starterTargets);
  const manifestSha256 = 'c'.repeat(64);
  const byTarget = new Map(results.map((result) => [result.target, result]));
  const outputs = shards.map((shard) => ({
    schemaVersion: 1,
    shard: shard.id,
    status: 'passed',
    manifestSha256,
    results: shard.targets.map((target) => byTarget.get(target)),
    timings: shard.targets.map((target) => ({ target, durationMs: 1200 })),
    durationMs: 1200,
  }));
  return { archives, starterTargets, results, shards, manifestSha256, outputs };
}

test('planMatrixShards partitions all required targets with accurate PostgreSQL requirements', () => {
  const { archives, starterTargets, results, shards } = shardOutputsFixture();
  assert.deepEqual(
    shards.flatMap((shard) => shard.targets),
    results.map((result) => result.target)
  );
  assert.equal(shards.find((shard) => shard.id === 'package-oss-adonisjs-account-kit-sqlite')?.needsPostgres, false);
  assert.equal(shards.find((shard) => shard.id === 'package-oss-adonisjs-account-kit-pg')?.needsPostgres, true);
  assert.equal(shards.find((shard) => shard.id === 'consumer-oss-adonisjs-account-kit')?.needsPostgres, true);
  assert.equal(shards.find((shard) => shard.id === 'starters')?.needsPostgres, true);

  const originOnly = archives.map((archive) => ({
    ...archive,
    selected: archive.repository === 'oss-adonisjs-origin-guard',
  }));
  const originShards = planMatrixShards(originOnly, starterTargets);
  assert.equal(originShards.find((shard) => shard.id === 'package-oss-adonisjs-origin-guard-none')?.needsPostgres, false);
  assert.equal(originShards.find((shard) => shard.id === 'consumer-oss-adonisjs-origin-guard')?.needsPostgres, false);
});

test('mergeShardResults merges out-of-order shards in canonical order and rejects missing, failed, or tampered shards', () => {
  const { archives, starterTargets, results, shards, manifestSha256, outputs } = shardOutputsFixture();
  const merged = mergeShardResults([...outputs].reverse(), shards, archives, { starterTargets, manifestSha256 });
  assert.deepEqual(merged.targets, results);
  assert.equal(merged.timings.length, results.length);

  // Missing shard
  assert.throws(
    () => mergeShardResults(outputs.slice(1), shards, archives, { starterTargets, manifestSha256 }),
    /Missing matrix shard/
  );

  // Failed shard
  const failed = structuredClone(outputs);
  failed[0].status = 'failed';
  assert.throws(
    () => mergeShardResults(failed, shards, archives, { starterTargets, manifestSha256 }),
    /failed or did not pass/
  );

  // Duplicate shard
  assert.throws(
    () => mergeShardResults([...outputs, outputs[0]], shards, archives, { starterTargets, manifestSha256 }),
    /Duplicate matrix shard/
  );

  // Unexpected shard
  assert.throws(
    () =>
      mergeShardResults([...outputs, { ...outputs[0], shard: 'package-extra-none' }], shards, archives, {
        starterTargets,
        manifestSha256,
      }),
    /Unexpected matrix shard/
  );

  // Mismatched manifest digest
  const stale = structuredClone(outputs);
  stale[0].manifestSha256 = 'd'.repeat(64);
  assert.throws(
    () => mergeShardResults(stale, shards, archives, { starterTargets, manifestSha256 }),
    /manifest digest does not match/
  );

  // Cross-shard target mismatch
  const swapped = structuredClone(outputs);
  swapped[0].results = [outputs[1].results[0]];
  assert.throws(
    () => mergeShardResults(swapped, shards, archives, { starterTargets, manifestSha256 }),
    /shard targets do not match/
  );

  // Dropped shard in expected plan
  assert.throws(
    () => mergeShardResults(outputs.slice(1), shards.slice(1), archives, { starterTargets, manifestSha256 }),
    /shard plan does not match/
  );
});
