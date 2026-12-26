#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve, basename } from 'node:path';
import {
  appendFileSync,
  copyFileSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fleet, readIndex } from './fleet.mjs';
import { runChild } from './check-changed.mjs';
import { verify } from './verify.mjs';
import {
  checkPublishedPins,
  extractArchiveBuild,
  installPackageDependencies,
  planCandidates,
  prepareArchives,
} from './release-candidates.mjs';
import {
  mergeShardResults,
  planMatrixShards,
  runMatrix,
  runMatrixShard,
  starterDependencies,
} from './release-matrix.mjs';
import { digest, filename as archiveFilename, validateReport } from './release-report.mjs';
import {
  resolveRevisions,
  withCheckouts,
  outputDirectory,
  proposedIndex,
  checkChangelog,
  indexRepository,
  starters,
  verifier,
} from './release-plan.mjs';

const USAGE =
  'Usage: pnpm verify:release --candidate <package> [--candidate <companion>] [--revision repository=commit] [--root directory] [--output new-directory] [--proposed-index README.md] [--install-browsers] [--phase prepare|shard|finalize] [--prepared directory] [--manifest-sha256 sha256] [--shard id] [--results directory] [--github-output file] [--summary file]';

export function parseRelease(args) {
  const { values } = parseArgs({
    args,
    options: {
      phase: { type: 'string' },
      candidate: { type: 'string', multiple: true },
      revision: { type: 'string', multiple: true },
      root: { type: 'string' },
      output: { type: 'string' },
      'proposed-index': { type: 'string' },
      'install-browsers': { type: 'boolean' },
      prepared: { type: 'string' },
      'manifest-sha256': { type: 'string' },
      shard: { type: 'string' },
      results: { type: 'string' },
      'github-output': { type: 'string' },
      summary: { type: 'string' },
    },
  });
  const phase = values.phase ?? 'full';
  if (!['full', 'prepare', 'shard', 'finalize'].includes(phase)) throw new Error(USAGE);
  const base = resolve(values.root ?? '..');
  if (phase === 'shard') {
    if (!values.prepared || !values.shard || !values.output) throw new Error(USAGE);
    if (values.candidate?.length || values.revision?.length || values.results || values['proposed-index']) {
      throw new Error(USAGE);
    }
    return {
      phase,
      base,
      prepared: resolve(values.prepared),
      expectedManifestSha256: values['manifest-sha256']?.trim(),
      shard: values.shard.trim(),
      installBrowsers: values['install-browsers'] ?? false,
      output: resolve(values.output),
    };
  }
  if (phase === 'finalize') {
    if (!values.prepared || !values.results || !values.output) throw new Error(USAGE);
    if (values.candidate?.length || values.revision?.length || values.shard || values['proposed-index']) {
      throw new Error(USAGE);
    }
    return {
      phase,
      base,
      prepared: resolve(values.prepared),
      expectedManifestSha256: values['manifest-sha256']?.trim(),
      results: resolve(values.results),
      output: resolve(values.output),
      summary: values.summary ? resolve(values.summary) : undefined,
    };
  }
  const candidates = values.candidate?.flatMap((arg) => arg.split(',').map((v) => v.trim())) ?? [];
  if (!candidates.length || candidates.some((value) => !value)) throw new Error(USAGE);
  if (values.prepared || values['manifest-sha256'] || values.shard || values.results) throw new Error(USAGE);
  if (phase === 'prepare' && !values.output) throw new Error(USAGE);
  return {
    phase,
    base,
    candidates,
    overrides: values.revision,
    expectedText: values['proposed-index'] ? readFileSync(values['proposed-index'], 'utf8') : undefined,
    installBrowsers: values['install-browsers'] ?? false,
    output: resolve(values.output ?? join(base, 'release-evidence-' + randomUUID())),
    githubOutput: values['github-output'] ? resolve(values['github-output']) : undefined,
    summary: values.summary ? resolve(values.summary) : undefined,
  };
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 120000 });

/** Read a published manifest, or undefined when the repository has no version tag at all. */
export function readPublishedManifest(local, scratch, repository, tag, run = git) {
  const ref = 'refs/tags/' + tag;
  if (run(local, 'tag', '--list', tag).trim() === tag) return JSON.parse(run(local, 'show', ref + ':package.json'));
  // Shallow clones may omit the published tag. Fetch only into the disposable checkout.
  const remote = 'https://github.com/Kevinjohn/' + repository + '.git';
  if (!run(scratch, 'ls-remote', '--tags', remote, 'refs/tags/v*').trim()) return undefined;
  run(scratch, 'fetch', '--quiet', '--no-tags', '--depth=1', remote, ref);
  return JSON.parse(run(scratch, 'show', 'FETCH_HEAD:package.json'));
}

function verifierSource() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

function assertCleanVerifier(expectedRevision) {
  const source = verifierSource();
  if (
    resolveRevisions(dirname(source), [], [{ repository: basename(source) }])[basename(source)] !== expectedRevision
  ) {
    throw new Error('Run the verifier from the selected Code Conventions revision.');
  }
  if (
    execFileSync('git', ['status', '--porcelain', '--', 'scripts', 'package.json', 'fleet.json'], {
      cwd: source,
      encoding: 'utf8',
    }).trim()
  ) {
    throw new Error('Commit verifier changes before producing release evidence.');
  }
}

async function installStarters(root) {
  const install = await runChild('pnpm', ['install', '--frozen-lockfile'], {
    cwd: join(root, starters.repository),
    timeoutMs: 600000,
  });
  if (install.code !== 0 || install.timedOut || install.interruptedSignal || install.cleanupError) {
    throw new Error(
      starters.repository +
        ' install failed: ' +
        (install.spawnError?.message ??
          install.cleanupError?.message ??
          (install.stdout + install.stderr).slice(-1500))
    );
  }
}

function formatDuration(ms) {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = (seconds - minutes * 60).toFixed(1);
  return `${minutes}m ${remainder}s`;
}

function reportTimings(prepareTimings, targetTimings, summaryPath) {
  const lines = [];
  if (prepareTimings?.prepareMs !== undefined) {
    lines.push(`Prepare total: ${formatDuration(prepareTimings.prepareMs)}`);
  }
  if (Array.isArray(prepareTimings?.archives) && prepareTimings.archives.length) {
    const sortedArchives = [...prepareTimings.archives].sort((a, b) => b.durationMs - a.durationMs);
    lines.push('Archive build and pack durations:');
    for (const item of sortedArchives) {
      lines.push(`  - ${item.repository}@${item.version}: ${formatDuration(item.durationMs)}`);
    }
  }
  if (Array.isArray(targetTimings) && targetTimings.length) {
    const sortedTargets = [...targetTimings].sort((a, b) => b.durationMs - a.durationMs);
    const totalMs = sortedTargets.reduce((sum, item) => sum + item.durationMs, 0);
    lines.push(`Matrix target durations (cumulative ${formatDuration(totalMs)}):`);
    for (const item of sortedTargets) {
      lines.push(`  - ${item.target}: ${formatDuration(item.durationMs)}`);
    }
  }
  for (const line of lines) console.log(line);
  if (summaryPath && (prepareTimings?.archives?.length || targetTimings?.length)) {
    const md = ['## Release readiness timings', ''];
    if (prepareTimings?.prepareMs !== undefined) {
      md.push(`- **Prepare**: ${formatDuration(prepareTimings.prepareMs)}`);
    }
    if (targetTimings?.length) {
      const totalMs = targetTimings.reduce((sum, item) => sum + item.durationMs, 0);
      const longest = [...targetTimings].sort((a, b) => b.durationMs - a.durationMs)[0];
      md.push(`- **Matrix cumulative**: ${formatDuration(totalMs)}`);
      md.push(`- **Slowest matrix target**: \`${longest.target}\` (${formatDuration(longest.durationMs)})`);
      md.push('', '| Target | Duration |', '| --- | ---: |');
      for (const item of [...targetTimings].sort((a, b) => b.durationMs - a.durationMs)) {
        md.push(`| \`${item.target}\` | ${formatDuration(item.durationMs)} |`);
      }
    }
    md.push('');
    appendFileSync(summaryPath, md.join('\n'));
  }
}

/** Load and verify a prepared release manifest and every archive digest inside preparedDir. */
export function loadPreparedManifest(preparedDir, expectedManifestSha256) {
  const manifestPath = join(preparedDir, 'manifest.json');
  if (!lstatSync(manifestPath).isFile()) throw new Error('Missing prepared release manifest.');
  const manifestSha256 = digest(manifestPath);
  if (expectedManifestSha256 !== undefined && manifestSha256 !== expectedManifestSha256) {
    throw new Error('Prepared release manifest SHA-256 does not match the prepare job output.');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.archives) || !Array.isArray(manifest.shards)) {
    throw new Error('Invalid prepared release manifest.');
  }
  const locatedArchives = manifest.archives.map((entry) => {
    const expectedFile = archiveFilename(entry);
    if (entry.file !== expectedFile) throw new Error(`${entry.repository}: unexpected prepared archive filename.`);
    const filePath = join(preparedDir, entry.file);
    if (!lstatSync(filePath).isFile() || digest(filePath) !== entry.sha256) {
      throw new Error(`${entry.repository}: prepared archive checksum mismatch.`);
    }
    return { ...entry, path: resolve(filePath) };
  });
  return { manifest, manifestSha256, locatedArchives };
}

/** Build and pack all archives once and emit the shard plan for parallel execution. */
export async function prepareRelease(options) {
  const { base, candidates, overrides, expectedText, githubOutput } = options;
  delete process.env.PNPM_CONFIG_LOCKFILE;
  delete process.env.pnpm_config_lockfile;
  const revisions = resolveRevisions(base, overrides);
  const directory = outputDirectory(base, options.output);
  assertCleanVerifier(revisions[verifier]);
  return withCheckouts(base, revisions, async (root) => {
    const startedAt = performance.now();
    const plan = planCandidates(root, candidates);
    const text = readFileSync(join(root, indexRepository, 'README.md'), 'utf8');
    const { versions, proposed } = proposedIndex(text, plan, expectedText);
    const before = readIndex(text).versions;
    checkPublishedPins(plan, versions, before, (repository, tag) =>
      readPublishedManifest(join(base, repository), join(root, repository), repository, tag)
    );
    for (const entry of plan.filter((item) => item.selected)) {
      checkChangelog(readFileSync(join(root, entry.repository, 'CHANGELOG.md'), 'utf8'), entry);
      console.log('Candidate', entry.name, entry.version, entry.commit);
    }
    if ((await verify(['--all', root], versions)) !== 0) throw new Error('Fleet checks failed before packaging.');
    const starterTargets = await starterDependencies(root);
    const stage = mkdtempSync(join(dirname(directory), '.release-prepared-'));
    try {
      const archiveTimings = [];
      const archives = await prepareArchives(root, plan, stage, { timings: archiveTimings });
      const shards = planMatrixShards(archives, starterTargets);
      const manifest = {
        schemaVersion: 1,
        revisions,
        fleet: fleet.map((p) => p.repository),
        proposals: process.env.RELEASE_PROPOSALS ? JSON.parse(readFileSync(process.env.RELEASE_PROPOSALS, 'utf8')) : {},
        index: { before: Object.fromEntries(before), proposed: Object.fromEntries(versions) },
        archives: archives.map(({ path, ...entry }) => ({ ...entry, file: basename(path) })),
        starterTargets,
        shards,
        timings: {
          prepareMs: Math.round(performance.now() - startedAt),
          archives: archiveTimings,
        },
      };
      writeFileSync(join(stage, 'proposed-README.md'), proposed);
      const manifestPath = join(stage, 'manifest.json');
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      const manifestSha256 = digest(manifestPath);
      renameSync(stage, directory);
      const prepareAttempt = process.env.GITHUB_RUN_ATTEMPT ?? '1';
      const manifestId = `a${prepareAttempt}-${manifestSha256.slice(0, 12)}`;
      if (githubOutput) {
        const packageShards = shards
          .filter((shard) => shard.kind === 'package')
          .map(({ id, repository, database, needsPostgres }) => ({ id, repository, database, needsPostgres }));
        const consumerShards = shards
          .filter((shard) => shard.kind === 'consumer')
          .map(({ id, repository, needsPostgres }) => ({ id, repository, needsPostgres }));
        appendFileSync(
          githubOutput,
          [
            `manifest_sha256=${manifestSha256}`,
            `manifest_id=${manifestId}`,
            `prepare_attempt=${prepareAttempt}`,
            `package_shards=${JSON.stringify(packageShards)}`,
            `consumer_shards=${JSON.stringify(consumerShards)}`,
            '',
          ].join('\n')
        );
      }
      console.log(
        `Prepared ${archives.length} archives and ${shards.length} matrix shards in ${formatDuration(manifest.timings.prepareMs)}.`
      );
      return { manifest, manifestSha256, directory };
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  });
}

/** Execute a single prepared matrix shard in a disposable checkout recreated from the verified archives. */
export async function runReleaseShard(options) {
  const { base, prepared, expectedManifestSha256, shard: shardId, installBrowsers } = options;
  delete process.env.PNPM_CONFIG_LOCKFILE;
  delete process.env.pnpm_config_lockfile;
  const { manifest, manifestSha256, locatedArchives } = loadPreparedManifest(prepared, expectedManifestSha256);
  assertCleanVerifier(manifest.revisions[verifier]);
  const shard = manifest.shards.find((item) => item.id === shardId);
  if (!shard) throw new Error(`Unknown release matrix shard: ${shardId}`);
  const targetEntry = fleet.find((item) => item.repository === shard.repository);
  if (!targetEntry) throw new Error(`Unknown release repository for shard: ${shard.repository}`);
  const resolved = resolveRevisions(base, [], [targetEntry]);
  if (resolved[shard.repository] !== manifest.revisions[shard.repository]) {
    throw new Error(
      `${shard.repository}: checkout is at ${resolved[shard.repository]}, expected ${manifest.revisions[shard.repository]}.`
    );
  }
  const source = verifierSource();
  outputDirectory(dirname(source), options.output, [{ repository: basename(source) }]);
  const directory = outputDirectory(base, options.output, [targetEntry]);
  return withCheckouts(base, { [shard.repository]: manifest.revisions[shard.repository] }, async (root) => {
    if (shard.kind === 'package' || shard.kind === 'consumer') {
      const entry = locatedArchives.find((archive) => archive.repository === shard.repository);
      if (!entry) throw new Error(`${shard.repository}: missing archive metadata.`);
      const archivesByName = new Map(locatedArchives.map((archive) => [archive.name, archive]));
      const proposedVersions = new Map(Object.entries(manifest.index.proposed));
      const work = join(root, shard.repository);
      installPackageDependencies(work, entry, archivesByName, proposedVersions);
      extractArchiveBuild(work, entry);
    } else if (shard.kind === 'starters') {
      await installStarters(root);
    } else {
      throw new Error(`Unsupported shard kind: ${shard.kind}`);
    }
    const result = await runMatrixShard(root, locatedArchives, shard, {
      starterTargets: manifest.starterTargets,
      installBrowsers,
    });
    const payload = {
      schemaVersion: 1,
      ...result,
      manifestSha256,
    };
    const stage = mkdtempSync(join(dirname(directory), '.release-shard-'));
    try {
      writeFileSync(join(stage, `${shard.id}.json`), JSON.stringify(payload, null, 2) + '\n');
      renameSync(stage, directory);
      return payload;
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  });
}

/** Merge parallel shard outputs, verify report integrity, and emit the single release-evidence bundle. */
export function finalizeRelease(options, { skipVerifierCheck = false } = {}) {
  const { prepared, expectedManifestSha256, results: resultsDir, summary } = options;
  const { manifest, manifestSha256, locatedArchives } = loadPreparedManifest(prepared, expectedManifestSha256);
  if (!skipVerifierCheck) assertCleanVerifier(manifest.revisions[verifier]);
  const source = verifierSource();
  const directory = outputDirectory(dirname(source), options.output, [{ repository: basename(source) }]);
  const entries = readdirSync(resultsDir, { withFileTypes: true });
  const shardOutputs = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      throw new Error(`Unexpected file in shard results directory: ${entry.name}`);
    }
    const parsed = JSON.parse(readFileSync(join(resultsDir, entry.name), 'utf8'));
    if (parsed?.schemaVersion !== 1 || entry.name !== `${parsed.shard}.json`) {
      throw new Error(`Invalid shard result file: ${entry.name}`);
    }
    shardOutputs.push(parsed);
  }
  const { targets, timings } = mergeShardResults(shardOutputs, manifest.shards, manifest.archives, {
    starterTargets: manifest.starterTargets,
    manifestSha256,
  });
  const proposedPath = join(prepared, 'proposed-README.md');
  if (!lstatSync(proposedPath).isFile()) throw new Error('Missing prepared proposed-README.md.');
  const stage = mkdtempSync(join(dirname(directory), '.release-evidence-'));
  try {
    for (const archive of locatedArchives) {
      copyFileSync(archive.path, join(stage, archive.file));
    }
    copyFileSync(proposedPath, join(stage, 'proposed-README.md'));
    const report = {
      schemaVersion: 1,
      status: 'passed',
      revisions: manifest.revisions,
      fleet: manifest.fleet,
      proposals: manifest.proposals ?? {},
      ...(process.env.GITHUB_RUN_ID
        ? { source: { run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT } }
        : {}),
      index: manifest.index,
      archives: manifest.archives,
      starterTargets: manifest.starterTargets,
      targets,
    };
    validateReport(report, stage);
    writeFileSync(join(stage, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    renameSync(stage, directory);
    reportTimings(manifest.timings, timings, summary);
    console.log('Verified', targets.length, 'targets. Report:', join(directory, 'report.json'));
    const changes = Object.entries(manifest.index.proposed).filter(
      ([repo, version]) => manifest.index.before[repo] !== version
    );
    for (const [repo, to] of changes) console.log(repo, manifest.index.before[repo], '->', to);
    if (!changes.length) console.log('Baseline verification only. No candidate advances the version index.');
    return report;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function verifyRelease(options) {
  if (options.phase === 'prepare') return prepareRelease(options);
  if (options.phase === 'shard') return runReleaseShard(options);
  if (options.phase === 'finalize') return finalizeRelease(options);

  const { base, candidates, overrides, expectedText, installBrowsers, summary } = options;
  // The conventions repository has no lockfile. Its local setting must not disable package locks.
  delete process.env.PNPM_CONFIG_LOCKFILE;
  delete process.env.pnpm_config_lockfile;
  const revisions = resolveRevisions(base, overrides);
  const directory = outputDirectory(base, options.output);
  assertCleanVerifier(revisions[verifier]);
  return withCheckouts(base, revisions, async (root) => {
    const startedAt = performance.now();
    const plan = planCandidates(root, candidates);
    const text = readFileSync(join(root, indexRepository, 'README.md'), 'utf8');
    const { versions, proposed, changes } = proposedIndex(text, plan, expectedText);
    const before = readIndex(text).versions;
    checkPublishedPins(plan, versions, before, (repository, tag) =>
      readPublishedManifest(join(base, repository), join(root, repository), repository, tag)
    );
    for (const entry of plan.filter((item) => item.selected)) {
      checkChangelog(readFileSync(join(root, entry.repository, 'CHANGELOG.md'), 'utf8'), entry);
      console.log('Candidate', entry.name, entry.version, entry.commit);
    }
    if ((await verify(['--all', root], versions)) !== 0) throw new Error('Fleet checks failed before packaging.');
    const starterTargets = await starterDependencies(root);
    const stage = mkdtempSync(join(dirname(directory), '.release-evidence-'));
    try {
      const archiveTimings = [];
      const archives = await prepareArchives(root, plan, stage, { timings: archiveTimings });
      await installStarters(root);
      const prepareMs = Math.round(performance.now() - startedAt);
      const targetTimings = [];
      const targets = await runMatrix(root, archives, { installBrowsers, timings: targetTimings });
      const report = {
        schemaVersion: 1,
        status: 'passed',
        revisions,
        fleet: fleet.map((p) => p.repository),
        proposals: process.env.RELEASE_PROPOSALS ? JSON.parse(readFileSync(process.env.RELEASE_PROPOSALS, 'utf8')) : {},
        ...(process.env.GITHUB_RUN_ID
          ? { source: { run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT } }
          : {}),
        index: { before: Object.fromEntries(before), proposed: Object.fromEntries(versions) },
        archives: archives.map(({ path, ...entry }) => ({ ...entry, file: basename(path) })),
        starterTargets,
        targets,
      };
      validateReport(report, stage);
      writeFileSync(join(stage, 'proposed-README.md'), proposed);
      writeFileSync(join(stage, 'report.json'), JSON.stringify(report, null, 2) + '\n');
      renameSync(stage, directory);
      reportTimings({ prepareMs, archives: archiveTimings }, targetTimings, summary);
      console.log('Verified', targets.length, 'targets. Report:', join(directory, 'report.json'));
      for (const change of changes) console.log(change.repository, change.from, '->', change.to);
      if (!changes.length) console.log('Baseline verification only. No candidate advances the version index.');
      return report;
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await verifyRelease(parseRelease(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
