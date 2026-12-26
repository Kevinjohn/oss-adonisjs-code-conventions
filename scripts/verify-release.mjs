#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve, basename } from 'node:path';
import { readFileSync, realpathSync, renameSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fleet, readIndex } from './fleet.mjs';
import { runChild } from './check-changed.mjs';
import { verify } from './verify.mjs';
import { checkPublishedPins, planCandidates, prepareArchives } from './release-candidates.mjs';
import { runMatrix, starterDependencies } from './release-matrix.mjs';
import { validateReport } from './release-report.mjs';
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

export function parseRelease(args) {
  const { values } = parseArgs({
    args,
    options: {
      candidate: { type: 'string', multiple: true },
      revision: { type: 'string', multiple: true },
      root: { type: 'string' },
      output: { type: 'string' },
      'proposed-index': { type: 'string' },
      'install-browsers': { type: 'boolean' },
    },
  });
  const candidates = values.candidate?.flatMap((arg) => arg.split(',').map((v) => v.trim())) ?? [];
  if (!candidates.length || candidates.some((value) => !value))
    throw new Error(
      'Usage: pnpm verify:release --candidate <package> [--candidate <companion>] [--revision repository=commit] [--root directory] [--output new-directory] [--proposed-index README.md] [--install-browsers]'
    );
  const base = resolve(values.root ?? '..');
  return {
    base,
    candidates,
    overrides: values.revision,
    expectedText: values['proposed-index'] ? readFileSync(values['proposed-index'], 'utf8') : undefined,
    installBrowsers: values['install-browsers'] ?? false,
    output: resolve(values.output ?? join(base, 'release-evidence-' + randomUUID())),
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

export async function verifyRelease(options) {
  const { base, candidates, overrides, expectedText, installBrowsers } = options;
  // The conventions repository has no lockfile. Its local setting must not disable package locks.
  delete process.env.PNPM_CONFIG_LOCKFILE;
  delete process.env.pnpm_config_lockfile;
  const revisions = resolveRevisions(base, overrides);
  const directory = outputDirectory(base, options.output);
  const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (
    resolveRevisions(dirname(source), [], [{ repository: basename(source) }])[basename(source)] !== revisions[verifier]
  )
    throw new Error('Run the verifier from the selected Code Conventions revision.');
  if (
    execFileSync('git', ['status', '--porcelain', '--', 'scripts', 'package.json', 'fleet.json'], {
      cwd: source,
      encoding: 'utf8',
    }).trim()
  )
    throw new Error('Commit verifier changes before producing release evidence.');
  return withCheckouts(base, revisions, async (root) => {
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
      const archives = await prepareArchives(root, plan, stage);
      const install = await runChild('pnpm', ['install', '--frozen-lockfile'], {
        cwd: join(root, starters.repository),
        timeoutMs: 600000,
      });
      if (install.code !== 0 || install.timedOut || install.interruptedSignal || install.cleanupError)
        throw new Error(
          starters.repository +
            ' install failed: ' +
            (install.spawnError?.message ??
              install.cleanupError?.message ??
              (install.stdout + install.stderr).slice(-1500))
        );
      const targets = await runMatrix(root, archives, { installBrowsers });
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
