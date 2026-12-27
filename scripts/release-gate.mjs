#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { fleet, readIndex } from './fleet.mjs';
import { advances, indexRepository, starters, verifier } from './release-plan.mjs';
import { validateReport, validateSource, candidateFor } from './release-report.mjs';
import { checkPublishedPins } from './release-candidates.mjs';
import { checkProposals } from './release-proposals.mjs';
import { evidenceBundleName, fetchVerifiedEvidence, packEvidenceBundle } from './release-evidence.mjs';

function github(repository, resource) {
  return JSON.parse(
    execFileSync('gh', ['api', 'repos/Kevinjohn/' + repository + '/' + resource], { encoding: 'utf8', timeout: 30000 })
  );
}
function contents(get, repo, path, ref) {
  const file = get(repo, 'contents/' + path + '?ref=' + ref);
  if (file.encoding !== 'base64' || file.type !== 'file') throw new Error(repo + ': cannot read ' + path);
  return Buffer.from(file.content, 'base64').toString('utf8');
}

export function verifyPublished(archive, get = github) {
  const { repository, version, commit, file, sha256 } = archive;
  const tag = 'v' + version;
  let ref = get(repository, 'git/ref/tags/' + tag).object;
  if (ref.type === 'tag') ref = get(repository, 'git/tags/' + ref.sha).object;
  if (ref.type !== 'commit' || ref.sha !== commit)
    throw new Error(repository + ': ' + tag + ' does not point at ' + commit);
  const release = get(repository, 'releases/tags/' + tag);
  if (
    release.tag_name !== tag ||
    release.draft !== false ||
    !release.assets.some(
      (asset) => asset.name === file && asset.state === 'uploaded' && asset.digest === 'sha256:' + sha256
    )
  )
    throw new Error(repository + ': expected published asset ' + file + ' with SHA-256 ' + sha256);
}

/** Compare the actual tag, release asset and current index after manual publication. */
export function reconcile(report, get = github) {
  const index = readIndex(contents(get, indexRepository, 'README.md', 'main'));
  const errors = index.findings.map((f) => f.message);
  for (const archive of report.archives.filter((a) => a.selected)) {
    try {
      verifyPublished(archive, get);
    } catch (error) {
      errors.push(error.message);
    }
  }
  for (const [repo, version] of Object.entries(report.index.proposed)) {
    const listed = index.versions.get(repo);
    if (listed === version) continue;
    // The starters are released after the packages, so the index may list a newer starters release
    // than this evidence. Their release has no archive to compare, only a tag to find.
    if (repo === starters.repository && listed && advances(version, listed)) {
      try {
        const release = get(repo, 'releases/tags/v' + listed);
        if (release.tag_name === 'v' + listed && release.draft === false) continue;
        errors.push(repo + ': index lists ' + listed + ', which is not published');
      } catch (error) {
        errors.push(repo + ': index lists ' + listed + ', but its release cannot be read. ' + error.message);
      }
      continue;
    }
    errors.push(repo + ': index lists ' + listed + ', expected ' + version);
  }
  if (errors.length) throw new Error(errors.join('\n'));
}

function checkGraph(report, get) {
  const suiteNames = (manifest, groups) =>
    [
      ...new Set(
        groups
          .flatMap((group) => Object.keys(manifest[group] ?? {}))
          .filter((n) => n.startsWith('@kevinjohn/adonisjs-'))
      ),
    ].sort();
  const runtime = ['dependencies', 'peerDependencies', 'optionalDependencies'];
  for (const archive of report.archives) {
    const manifest = JSON.parse(contents(get, archive.repository, 'package.json', archive.commit));
    if (
      manifest.name !== archive.name ||
      manifest.version !== archive.version ||
      !isDeepStrictEqual(suiteNames(manifest, runtime), [...archive.runtimeDependencies].sort()) ||
      !isDeepStrictEqual(suiteNames(manifest, [...runtime, 'devDependencies']), [...archive.dependencies].sort())
    )
      throw new Error(archive.repository + ': reported manifest or dependency graph does not match source');
  }
  for (const target of starters.targets) {
    const manifest = JSON.parse(
      contents(get, starters.repository, target + '/package.json', report.revisions[starters.repository])
    );
    if (!isDeepStrictEqual(suiteNames(manifest, ['dependencies']), report.starterTargets[target]))
      throw new Error(target + ': unexpected starter dependencies');
  }
  const published = readIndex(contents(get, indexRepository, 'README.md', report.revisions[indexRepository]));
  if (published.findings.length || !isDeepStrictEqual(Object.fromEntries(published.versions), report.index.before))
    throw new Error('Version index differs from recorded baseline.');
}

export function authorize(report, runId, repository, commit, get = github) {
  if (!/^[1-9]\d*$/.test(runId)) throw new Error('A readiness workflow run ID is required.');
  const archive = candidateFor(report, repository, commit);
  const run = get(verifier, 'actions/runs/' + runId);
  const heads = Object.fromEntries(fleet.map(({ repository: repo }) => [repo, get(repo, 'commits/main').sha]));
  checkProposals(report, repository, heads, get);
  validateSource(run, runId, report, heads);
  checkGraph(report, get);
  checkPublishedPins(
    report.archives,
    new Map(Object.entries(report.index.proposed)),
    new Map(Object.entries(report.index.before)),
    (repo, tag) =>
      get(repo, 'git/matching-refs/tags/v').length
        ? JSON.parse(contents(get, repo, 'package.json', tag))
        : undefined
  );
  for (const dep of report.archives.filter((a) => a.selected && archive.dependencies.includes(a.name)))
    verifyPublished(dep, get);
  return archive;
}

export function gate(args, env = process.env) {
  const [command, folder, outputFolder] = args;
  if (command === 'pack') {
    if (args.length !== 3) throw new Error('Provide the evidence directory and bundle output directory.');
    const root = resolve(folder);
    validateReport(JSON.parse(readFileSync(join(root, 'report.json'), 'utf8')), root);
    const bundleName = evidenceBundleName(env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT);
    const destination = resolve(outputFolder);
    mkdirSync(destination, { recursive: true });
    const { sha256 } = packEvidenceBundle(root, join(destination, bundleName));
    if (env.GITHUB_OUTPUT) {
      appendFileSync(env.GITHUB_OUTPUT, ['bundle_name=' + bundleName, 'bundle_sha256=' + sha256, ''].join('\n'));
    }
    console.log('Packed', bundleName, sha256);
    return;
  }
  if (command === 'fetch') {
    if (args.length !== 2) throw new Error('Provide the evidence destination directory.');
    if (
      env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      env.GITHUB_REF !== 'refs/heads/main' ||
      !env.GITHUB_REPOSITORY?.startsWith('Kevinjohn/')
    )
      throw new Error('Release authorization requires a manual dispatch on main.');
    const fetched = fetchVerifiedEvidence(env.READINESS_RUN, resolve(folder), { get: github });
    console.log('Verified attested evidence bundle', fetched.bundleName);
    return;
  }
  if (args.length !== 2 || !['reconcile', 'authorize'].includes(command))
    throw new Error('Provide the release evidence directory.');
  const root = resolve(folder);
  const report = validateReport(JSON.parse(readFileSync(join(root, 'report.json'), 'utf8')), root);
  if (command === 'reconcile') {
    reconcile(report);
    console.log('All selected tags, asset digests and index entries match.');
    return;
  }
  if (
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    !env.GITHUB_REPOSITORY?.startsWith('Kevinjohn/')
  )
    throw new Error('Release authorization requires a manual dispatch on main.');
  const archive = authorize(report, env.READINESS_RUN, env.GITHUB_REPOSITORY.split('/')[1], env.GITHUB_SHA);
  const destination = join(env.RUNNER_TEMP, 'verified-candidate');
  mkdirSync(destination);
  copyFileSync(join(root, archive.file), join(destination, archive.file));
  appendFileSync(
    env.GITHUB_OUTPUT,
    [
      'commit=' + archive.commit,
      'version=' + archive.version,
      'tarball=' + archive.file,
      'sha256=' + archive.sha256,
      '',
    ].join('\n')
  );
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    gate(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
