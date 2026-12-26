import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep, dirname, basename } from 'node:path';
import { fleet, readIndex } from './fleet.mjs';

export const indexRepository = fleet.find((r) => r.kind === 'index').repository;
export const verifier = fleet.find((r) => r.kind === 'conventions').repository;
export const starters = fleet.find((r) => r.kind === 'starters');
export const shaPattern = /^[a-f0-9]{40}$/;
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export function resolveRevisions(base, overrides = [], entries = fleet) {
  const pins = new Map();
  for (const input of overrides) {
    const [repo, commit, ...rest] = input.split('=');
    if (!entries.some((r) => r.repository === repo) || !shaPattern.test(commit) || rest.length || pins.has(repo)) {
      throw new Error('Expected a unique repository=40-character-commit revision, got ' + input);
    }
    pins.set(repo, commit);
  }
  return Object.fromEntries(
    entries.map(({ repository }) => {
      const source = join(base, repository);
      try {
        if (realpathSync(git(source, 'rev-parse', '--show-toplevel')) !== realpathSync(source))
          throw new Error('not a repository root');
        const ref = pins.get(repository) ?? 'HEAD';
        const sha = git(source, 'rev-parse', '--verify', ref + '^{commit}');
        if (!shaPattern.test(sha) || (ref !== 'HEAD' && sha !== ref)) throw new Error('Expected a commit, got ' + ref);
        return [repository, sha];
      } catch (error) {
        throw new Error(repository + ': cannot resolve revision. ' + error.message);
      }
    })
  );
}

/** Fetch only committed objects. No checkout, lockfile or tag in the supplied fleet is changed. */
export async function withCheckouts(base, revisions, action) {
  const root = mkdtempSync(join(tmpdir(), 'suite-release-'));
  try {
    for (const [repo, sha] of Object.entries(revisions)) {
      const dir = join(root, repo);
      try {
        git(root, 'init', '-q', repo);
        git(dir, 'fetch', '--no-tags', '--depth=1', '--quiet', resolve(base, repo), sha);
        git(dir, 'checkout', '--quiet', '--detach', sha);
        if (git(dir, 'rev-parse', 'HEAD') !== sha) throw new Error('unexpected revision');
      } catch (error) {
        throw new Error(repo + ': cannot check out ' + sha + '. ' + error.message);
      }
    }
    return await action(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function outputDirectory(base, output, entries = fleet) {
  const dest = join(realpathSync(dirname(output)), basename(output));
  if (existsSync(dest)) throw new Error('Choose a new evidence directory: ' + dest);
  for (const { repository } of entries) {
    const source = realpathSync(join(base, repository));
    if (dest === source || dest.startsWith(source + sep))
      throw new Error('Keep release evidence outside the source checkouts.');
  }
  return dest;
}

export function advances(from, to) {
  const oldParts = from.split('.').map(Number);
  const delta = to
    .split('.')
    .map((part, i) => Number(part) - oldParts[i])
    .find((n) => n !== 0);
  return delta > 0;
}

export function proposedIndex(text, plan, expectedText, entries = fleet) {
  const published = readIndex(text, entries);
  if (published.findings.length)
    throw new Error(indexRepository + ': ' + published.findings.map((x) => x.message).join('\n'));
  const versions = new Map(published.versions);
  const changes = [];
  let proposed = text;
  for (const { repository, version, selected } of plan) {
    const current = versions.get(repository);
    if (!/^\d+\.\d+\.\d+$/.test(version) || !current)
      throw new Error(repository + ': invalid index version ' + version);
    if (version === current) continue;
    if (!selected)
      throw new Error(
        repository +
          ': index lists ' +
          current +
          ' but manifest is ' +
          version +
          '. Include it in --candidate or select a matching revision.'
      );
    if (!advances(current, version)) throw new Error(repository + ': candidate ' + version + ' must advance ' + current);
    changes.push({ repository, from: current, to: version });
    versions.set(repository, version);
    proposed = proposed
      .split('\n')
      .map((line) =>
        line.includes('/Kevinjohn/' + repository + ')')
          ? line.replace('`v' + current + '`', '`v' + version + '`')
          : line
      )
      .join('\n');
  }
  const supplied = readIndex(expectedText ?? proposed, entries);
  if (supplied.findings.length)
    throw new Error(indexRepository + ': ' + supplied.findings.map((x) => x.message).join('\n'));
  for (const [repo, version] of versions) {
    if (supplied.versions.get(repo) !== version)
      throw new Error(repo + ': proposed index lists ' + supplied.versions.get(repo) + ', expected ' + version);
  }
  return { versions, changes, proposed };
}

export function checkChangelog(text, { repository, version }) {
  const headings = [...text.matchAll(/^## (.+)$/gm)];
  const first = headings[0]?.[1] === 'Unreleased' ? 1 : 0;
  const entry = headings[first];
  if (!entry || !/^\d+\.\d+\.\d+ - \d{4}-\d{2}-\d{2}$/.test(entry[1]) || entry[1].split(' ')[0] !== version)
    throw new Error(
      repository + ': expected latest CHANGELOG.md heading for ' + version + ', found ' + (entry?.[1] ?? 'none')
    );
  if (first && text.slice(headings[0].index + headings[0][0].length, entry.index).trim())
    throw new Error(repository + ': move Unreleased entries into ' + version + ' before publication.');
  if (!text.slice(entry.index + entry[0].length, headings[first + 1]?.index).trim())
    throw new Error(repository + ': empty changelog entry for ' + version);
}
