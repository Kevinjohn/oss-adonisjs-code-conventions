import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveRevisions, withCheckouts, proposedIndex, checkChangelog, outputDirectory } from './release-plan.mjs';
import { parseRelease, readPublishedManifest } from './verify-release.mjs';

const repo = 'oss-adonisjs-account-kit';
const entries = [{ repository: repo, kind: 'package' }];
const entry = { repository: repo, version: '0.18.0', selected: true };
const before = '[Account Kit](https://github.com/Kevinjohn/' + repo + ') `v0.17.4`\n';

test('the release command accepts explicit sets and scoped revisions only', () => {
  assert.throws(() => parseRelease([]), /Usage/);
  assert.throws(() => parseRelease(['--candidate', 'a,']), /Usage/);
  assert.throws(() => parseRelease(['--skip-checks']), /Unknown option/);
  assert.deepEqual(parseRelease(['--candidate', 'account-kit,access-control', '--candidate', 'audit-log']).candidates, [
    'account-kit',
    'access-control',
    'audit-log',
  ]);
  assert.throws(() => resolveRevisions('.', ['other=' + 'a'.repeat(40)], entries), /unique/);
  assert.throws(() => resolveRevisions('.', [repo + '=HEAD'], entries), /unique/);
});

test('disposable snapshots select the exact commit and clean up on success and failure', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'suite-snapshot-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', repo);
  const path = join(root, repo, 'package.json');
  const commit = () => {
    git('-C', repo, 'add', 'package.json');
    git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'fixture');
  };
  writeFileSync(path, '1');
  commit();
  const sha = git('-C', repo, 'rev-parse', 'HEAD');
  writeFileSync(path, '2');
  commit();
  writeFileSync(path, '3');
  const revisions = resolveRevisions(root, [repo + '=' + sha], entries);
  assert.equal(revisions[repo], sha);
  assert.throws(() => resolveRevisions(root, [repo + '=' + sha, repo + '=' + sha], entries), /unique/);
  assert.throws(() => resolveRevisions(root, [repo + '=' + '0'.repeat(40)], entries), /cannot resolve/);
  let checkout;
  for (const fail of [false, true]) {
    const task = withCheckouts(root, revisions, async (dir) => {
      checkout = dir;
      assert.equal(readFileSync(join(dir, repo, 'package.json'), 'utf8'), '1');
      writeFileSync(join(dir, repo, 'package.json'), 'overrides');
      if (fail) throw new Error('pack failed');
    });
    if (fail) await assert.rejects(task, /pack failed/);
    else await task;
    assert.equal(existsSync(checkout), false);
    assert.equal(readFileSync(path, 'utf8'), '3');
    assert.equal(git('-C', repo, 'tag'), '');
  }
  assert.throws(() => outputDirectory(root, root), /new evidence/);
});

test('compare proposed index and changelog without resolving unpublished tags', () => {
  const next = before.replace('0.17.4', '0.18.0');
  const { proposed, versions, changes } = proposedIndex(before, [entry], next, entries);
  assert.equal(proposed, next);
  assert.equal(versions.get(repo), entry.version);
  assert.deepEqual(changes, [{ repository: repo, from: '0.17.4', to: '0.18.0' }]);
  assert.throws(() => proposedIndex(before, [entry], before, entries), /expected 0.18.0/);
  assert.throws(() => proposedIndex(before, [{ ...entry, selected: false }], next, entries), /Include it/);
  assert.throws(() => proposedIndex(next, [{ ...entry, version: '0.17.4' }], before, entries), /advance/);
  const release = '## 0.18.0 - 2026-12-12\n\n- Changes\n';
  checkChangelog('## Unreleased\n\n' + release, entry);
  assert.throws(() => checkChangelog('## Unreleased\nPending\n' + release, entry), /move Unreleased/);
  assert.throws(() => checkChangelog(release.replace('0.18.0', '0.17.4'), entry), /expected latest/);
  assert.throws(() => checkChangelog('## 0.18.0 - 2026-12-12\n', entry), /empty/);
});

test('a missing published tag is accepted only when the repository has no version tags', () => {
  const read = (tags) =>
    readPublishedManifest('local', 'scratch', 'oss-adonisjs-example', 'v0.1.0', (cwd, command) => {
      if (command === 'ls-remote') return tags;
      if (command === 'fetch') throw new Error('No remote tag v0.1.0');
      return '';
    });
  assert.equal(read(''), undefined);
  assert.throws(() => read('abc\trefs/tags/v0.0.9\n'), /No remote tag v0\.1\.0/);
});
