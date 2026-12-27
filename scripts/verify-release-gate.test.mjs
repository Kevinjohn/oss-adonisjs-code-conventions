import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fleet } from './fleet.mjs';
import { verifier, starters, indexRepository } from './release-plan.mjs';
import { validateReport, digest, filename } from './release-report.mjs';
import { planMatrixShards } from './release-matrix.mjs';
import { finalizeRelease } from './verify-release.mjs';
import { authorize, reconcile } from './release-gate.mjs';
import {
  evidenceBundleName,
  extractEvidenceBundle,
  fetchVerifiedEvidence,
  listBundleEntries,
  packEvidenceBundle,
  validateRunForFetch,
  verifyAttestationResult,
} from './release-evidence.mjs';
import { selectProposals } from './release-proposals.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'report-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const candidate = 'oss-adonisjs-origin-guard';
  const revisions = Object.fromEntries(fleet.map((p, i) => [p.repository, String(i + 1).padStart(40, 'a')]));
  const archives = fleet
    .filter((p) => p.kind === 'package')
    .map(({ name, repository }) => {
      const selected = repository === candidate;
      const version = selected ? '0.1.1' : '0.1.0';
      const file = filename({ name, version });
      writeFileSync(join(root, file), 'fixture ' + name);
      return {
        name,
        repository,
        file,
        commit: revisions[repository],
        version,
        sha256: digest(join(root, file)),
        selected,
        dependencies: [],
        runtimeDependencies: [],
      };
    });
  const item = archives.find((a) => a.selected);
  const before = Object.fromEntries(fleet.filter((p) => p.kind !== 'index').map((p) => [p.repository, '0.1.0']));
  const proposed = { ...before, [candidate]: item.version };
  const starterTargets = Object.fromEntries(
    starters.targets.map((target) => [target, archives.map((a) => a.name).sort()])
  );
  const target = (target, list) => ({
    target,
    status: 'passed',
    tests: 1,
    archives: Object.fromEntries(list.map((a) => [a.name, a.sha256])),
  });
  const targets = [
    target('package:' + candidate + ':none', [item]),
    ...['floor', 'latest'].map((profile) => target('consumer:' + candidate + ':' + profile + ':none', [item])),
    ...starters.targets.map((path) => target('starter:' + path, archives)),
  ];
  const report = {
    schemaVersion: 1,
    status: 'passed',
    revisions,
    archives,
    targets,
    starterTargets,
    index: { before, proposed },
    fleet: fleet.map((p) => p.repository),
    source: { run: '47', attempt: '2' },
  };
  const run = {
    id: 47,
    run_attempt: 2,
    path: '.github/workflows/release-readiness.yml',
    head_repository: { full_name: 'Kevinjohn/' + verifier },
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'main',
    head_sha: revisions[verifier],
  };
  const encode = (value) => ({ encoding: 'base64', type: 'file', content: Buffer.from(value).toString('base64') });
  const get = (repo, path) => {
    if (path === 'commits/main') return { sha: revisions[repo] };
    if (repo === verifier && path === 'actions/runs/47') return run;
    if (repo === indexRepository)
      return encode(
        Object.entries(path.endsWith('=main') ? proposed : before)
          .map(([name, v]) => '[link](https://github.com/Kevinjohn/' + name + ') `v' + v + '`')
          .join('\n')
      );
    if (repo === starters.repository)
      return encode(JSON.stringify({ dependencies: Object.fromEntries(archives.map((a) => [a.name, 'fixture'])) }));
    if (path.startsWith('contents/package.json'))
      return encode(JSON.stringify(archives.find((a) => a.repository === repo)));
    if (path === 'git/matching-refs/tags/v') return [{ ref: 'refs/tags/v0.1.0' }];
    if (path === 'git/ref/tags/v0.1.1') return { object: { type: 'commit', sha: item.commit } };
    if (path === 'releases/tags/v0.1.1')
      return {
        draft: false,
        tag_name: 'v0.1.1',
        assets: [{ name: item.file, state: 'uploaded', digest: 'sha256:' + item.sha256 }],
      };
    throw new Error('Unexpected GitHub read: ' + repo + ' ' + path);
  };
  const gate = (evidence = report, read = get) =>
    authorize(validateReport(evidence, root), '47', candidate, item.commit, read);
  return { report, root, item, gate, run, get };
}

test('a widened peer in a proposal cannot replace a published exact peer without a companion release', (t) => {
  const { report, item, gate, get } = fixture(t);
  const dependent = report.archives.find((a) => !a.selected);
  const readPublished = (range) => (repo, path) => {
    const file = get(repo, path);
    if (repo !== dependent.repository || path !== 'contents/package.json?ref=v0.1.0') return file;
    const manifest = { name: dependent.name, version: dependent.version, peerDependencies: { [item.name]: range } };
    return { ...file, content: Buffer.from(JSON.stringify(manifest)).toString('base64') };
  };
  assert.throws(() => gate(report, readPublished('0.1.0')), /requires a coordinated release.*0\.1\.1/);
  assert.deepEqual(gate(report, readPublished('^0.1.0')), item);
});

test('only an indexed package that has never been released may lack its published tag', (t) => {
  const { report, item, gate, get } = fixture(t);
  const unreleased = report.archives.find((a) => !a.selected);
  const read = (tags) => (repo, path) => {
    if (repo !== unreleased.repository) return get(repo, path);
    if (path === 'git/matching-refs/tags/v') return tags;
    if (path === 'contents/package.json?ref=v0.1.0') throw new Error('No tag v0.1.0');
    return get(repo, path);
  };
  assert.deepEqual(gate(report, read([])), item);
  assert.throws(() => gate(report, read([{ ref: 'refs/tags/v0.0.9' }])), /No tag v0\.1\.0/);
});

test('a complete trusted run selects only the matching archive before any write', (t) => {
  const { item, gate } = fixture(t);
  assert.deepEqual(gate(), item);
});
test('a pending downstream pin may come from a named companion PR, never the publishing repository', (t) => {
  const { report, gate, get, item } = fixture(t);
  const repo = starters.repository;
  const head = report.revisions[repo];
  const base = 'd'.repeat(40);
  const identity = { full_name: 'Kevinjohn/' + repo };
  const pr = {
    state: 'open',
    draft: false,
    base: { ref: 'main', repo: identity, sha: base },
    head: { repo: identity, sha: head },
  };
  const read = (name, path) => {
    if (name === repo && path === 'pulls/7') return pr;
    if (name === repo && path === 'commits/main') return { sha: base };
    return get(name, path);
  };
  const selection = repo + '=7@' + head;
  const proposals = selectProposals(selection, read);
  assert.throws(() => selectProposals(selection + ',' + selection, read), /unique/);
  assert.throws(
    () => selectProposals(selection, () => ({ ...pr, head: { ...pr.head, repo: { full_name: 'other/fork' } } })),
    /same-repository/
  );
  assert.deepEqual(gate({ ...report, proposals }, read), item);
  assert.throws(() => gate({ ...report, proposals: { [item.repository]: proposals[repo] } }, read), /cannot publish/);
  assert.throws(() => gate({ ...report, proposals: { [repo]: { ...proposals[repo], base: head } } }, read), /changed/);
  pr.head.sha = 'e'.repeat(40);
  assert.throws(() => gate({ ...report, proposals }, read), /same-repository/);
});
test('missing, failed, stale and substituted evidence fails closed', (t) => {
  const { report, root, item, gate, get } = fixture(t);
  assert.throws(() => gate(null), /failed report/);
  assert.throws(() => gate({ ...report, status: 'failed' }), /failed report/);
  assert.throws(() => gate({ ...report, targets: report.targets.slice(1) }), /Missing matrix target/);
  assert.throws(() => gate({ ...report, archives: report.archives.slice(1) }), /archive set/);
  assert.throws(() => gate({ ...report, source: { run: '47', attempt: '1' } }), /recorded attempt/);
  assert.throws(
    () =>
      gate(report, (repo, path) =>
        path === 'commits/main' && repo === starters.repository ? { sha: 'b'.repeat(40) } : get(repo, path)
      ),
    /main has changed/
  );
  const skipped = structuredClone(report);
  skipped.targets.at(-1).status = 'skipped';
  assert.throws(() => gate(skipped), /skipped/);
  const wrong = structuredClone(report);
  wrong.targets.at(-1).archives[item.name] = 'f'.repeat(64);
  assert.throws(() => gate(wrong), /digest/);
  writeFileSync(join(root, item.file), 'different');
  assert.throws(() => gate(), /checksum/);
});
test('an unrelated or failed run cannot authorize release, including a retry with old evidence', (t) => {
  const { report, gate, get, run } = fixture(t);
  for (const override of [
    { conclusion: 'failure' },
    { path: '.github/workflows/check.yml' },
    { head_branch: 'other' },
    { event: 'pull_request' },
    { run_attempt: 3 },
    { head_sha: 'f'.repeat(40) },
  ]) {
    assert.throws(
      () => gate(report, (repo, path) => (path === 'actions/runs/47' ? { ...run, ...override } : get(repo, path))),
      /successful release-readiness/
    );
  }
});
test('post-publication audit checks the actual tag, uploaded asset digest and live index', (t) => {
  const { report, get } = fixture(t);
  reconcile(report, get);
  assert.throws(
    () =>
      reconcile(report, (repo, path) =>
        path.startsWith('git/ref/') ? { object: { type: 'commit', sha: '0'.repeat(40) } } : get(repo, path)
      ),
    /does not point/
  );
  assert.throws(
    () =>
      reconcile(report, (repo, path) =>
        path.startsWith('releases/') ? { ...get(repo, path), assets: [] } : get(repo, path)
      ),
    /published asset/
  );
  assert.throws(() => reconcile(report, (repo, path) => get(repo, path.replace('=main', '=previous'))), /index lists/);
});
test('post-publication audit accepts only a newer, published starters release', (t) => {
  const { report, get } = fixture(t);
  const listing = (repository, version, release) => (repo, path) => {
    if (repo === repository && path === 'releases/tags/v' + version) return release();
    const file = get(repo, path);
    if (repo !== indexRepository || !path.endsWith('=main')) return file;
    const text = Buffer.from(file.content, 'base64')
      .toString()
      .split('\n')
      .map((line) => (line.includes('/' + repository + ')') ? line.replace(/`v.+`/, '`v' + version + '`') : line))
      .join('\n');
    return { ...file, content: Buffer.from(text).toString('base64') };
  };
  const release = (version, draft = false) => () => ({ tag_name: 'v' + version, draft, assets: [] });
  const missing = () => {
    throw new Error('HTTP 404');
  };
  reconcile(report, listing(starters.repository, '0.2.0', release('0.2.0')));
  assert.throws(
    () => reconcile(report, listing(starters.repository, '0.2.0', release('0.2.0', true))),
    /is not published/
  );
  assert.throws(() => reconcile(report, listing(starters.repository, '0.2.0', missing)), /cannot be read.*404/);
  assert.throws(
    () => reconcile(report, listing(starters.repository, '0.0.9', release('0.0.9'))),
    /lists 0\.0\.9, expected/
  );
  const other = report.archives.find((a) => !a.selected).repository;
  assert.throws(() => reconcile(report, listing(other, '0.2.0', release('0.2.0'))), /lists 0\.2\.0, expected/);
});
test('finalizeRelease assembles schemaVersion 1 evidence accepted by release-gate and rejects missing or failed shards', (t) => {
  const { report, root, item, get } = fixture(t);
  const work = mkdtempSync(join(tmpdir(), 'finalize-fixture-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const prepared = join(work, 'prepared');
  const resultsDir = join(work, 'results');
  mkdirSync(prepared, { recursive: true });
  mkdirSync(resultsDir, { recursive: true });

  for (const archive of report.archives) {
    writeFileSync(join(prepared, archive.file), readFileSync(join(root, archive.file)));
  }
  writeFileSync(join(prepared, 'proposed-README.md'), '# Proposed\n');
  const shards = planMatrixShards(report.archives, report.starterTargets);
  const manifest = {
    schemaVersion: 1,
    revisions: report.revisions,
    fleet: report.fleet,
    proposals: {},
    index: report.index,
    archives: report.archives,
    starterTargets: report.starterTargets,
    shards,
    timings: { prepareMs: 5000, archives: [] },
  };
  const manifestPath = join(prepared, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const manifestSha256 = digest(manifestPath);

  const byTarget = new Map(report.targets.map((entry) => [entry.target, entry]));
  for (const shard of shards) {
    writeFileSync(
      join(resultsDir, `${shard.id}.json`),
      JSON.stringify(
        {
          schemaVersion: 1,
          shard: shard.id,
          status: 'passed',
          manifestSha256,
          results: shard.targets.map((target) => byTarget.get(target)),
          timings: shard.targets.map((target) => ({ target, durationMs: 250 })),
          durationMs: 250,
        },
        null,
        2
      ) + '\n'
    );
  }

  const prevRun = process.env.GITHUB_RUN_ID;
  const prevAttempt = process.env.GITHUB_RUN_ATTEMPT;
  process.env.GITHUB_RUN_ID = '47';
  process.env.GITHUB_RUN_ATTEMPT = '2';
  const evidenceOut = join(work, 'evidence');
  const summaryPath = join(work, 'summary.md');
  try {
    const assembled = finalizeRelease(
      { prepared, expectedManifestSha256: manifestSha256, results: resultsDir, output: evidenceOut, summary: summaryPath },
      { skipVerifierCheck: true }
    );
    assert.equal(assembled.schemaVersion, 1);
    assert.deepEqual(Object.keys(assembled).sort(), [
      'archives',
      'fleet',
      'index',
      'proposals',
      'revisions',
      'schemaVersion',
      'source',
      'starterTargets',
      'status',
      'targets',
    ]);
    const written = JSON.parse(readFileSync(join(evidenceOut, 'report.json'), 'utf8'));
    assert.deepEqual(authorize(validateReport(written, evidenceOut), '47', item.repository, item.commit, get), item);
    assert.match(readFileSync(summaryPath, 'utf8'), /Release readiness timings/);

    // Reject mismatched prepare manifest digest
    assert.throws(
      () =>
        finalizeRelease(
          { prepared, expectedManifestSha256: '0'.repeat(64), results: resultsDir, output: join(work, 'bad-manifest') },
          { skipVerifierCheck: true }
        ),
      /manifest SHA-256 does not match/
    );

    // Reject a failed shard result
    const failedFile = join(resultsDir, `${shards[0].id}.json`);
    const originalShard = readFileSync(failedFile, 'utf8');
    writeFileSync(failedFile, JSON.stringify({ ...JSON.parse(originalShard), status: 'failed' }));
    assert.throws(
      () =>
        finalizeRelease(
          { prepared, expectedManifestSha256: manifestSha256, results: resultsDir, output: join(work, 'failed-shard') },
          { skipVerifierCheck: true }
        ),
      /failed or did not pass/
    );

    // Reject a missing shard result
    rmSync(failedFile);
    assert.throws(
      () =>
        finalizeRelease(
          { prepared, expectedManifestSha256: manifestSha256, results: resultsDir, output: join(work, 'missing-shard') },
          { skipVerifierCheck: true }
        ),
      /Missing matrix shard/
    );
    writeFileSync(failedFile, originalShard);

    // Reject tampered archive bytes in prepared bundle
    writeFileSync(join(prepared, item.file), 'tampered');
    assert.throws(
      () =>
        finalizeRelease(
          { prepared, expectedManifestSha256: manifestSha256, results: resultsDir, output: join(work, 'tampered') },
          { skipVerifierCheck: true }
        ),
      /checksum mismatch/
    );
  } finally {
    if (prevRun === undefined) delete process.env.GITHUB_RUN_ID;
    else process.env.GITHUB_RUN_ID = prevRun;
    if (prevAttempt === undefined) delete process.env.GITHUB_RUN_ATTEMPT;
    else process.env.GITHUB_RUN_ATTEMPT = prevAttempt;
  }
});

test('evidence bundle packing, safe extraction and attestation verification enforce strict bounds', (t) => {
  const { report, root, run, get } = fixture(t);
  writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(root, 'proposed-README.md'), '# Proposed\n');

  const work = mkdtempSync(join(tmpdir(), 'evidence-bundle-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const bundleName = evidenceBundleName('47', '2');
  assert.equal(bundleName, 'release-evidence-47-2.tar.gz');
  assert.throws(() => evidenceBundleName('0', '1'), /numeric run ID/);

  const bundlePath = join(work, bundleName);
  const packed = packEvidenceBundle(root, bundlePath);
  assert.match(packed.sha256, /^[0-9a-f]{64}$/);
  assert.ok(packed.entries.includes('report.json'));
  assert.deepEqual(listBundleEntries(bundlePath), packed.entries);

  // Reject symlink or unexpected file in tarball
  const maliciousDir = join(work, 'malicious');
  mkdirSync(join(maliciousDir, 'nested'), { recursive: true });
  writeFileSync(join(maliciousDir, 'report.json'), '{}');
  symlinkSync('/etc/hosts', join(maliciousDir, 'leak.tgz'));
  const symlinkTar = join(work, 'symlink.tar.gz');
  execFileSync('tar', ['-czf', symlinkTar, '-C', maliciousDir, 'report.json', 'leak.tgz'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  assert.throws(() => extractEvidenceBundle(symlinkTar, join(work, 'out-symlink')), /non-regular entry/);

  const nestedTar = join(work, 'nested.tar.gz');
  writeFileSync(join(maliciousDir, 'nested/evil.tgz'), 'x');
  execFileSync('tar', ['-czf', nestedTar, '-C', maliciousDir, 'report.json', 'nested/evil.tgz'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  assert.throws(() => extractEvidenceBundle(nestedTar, join(work, 'out-nested')), /unexpected bundle entry/);

  // Validate run metadata and OIDC attestation claims
  const meta = validateRunForFetch(run, '47');
  assert.deepEqual(meta, { runId: '47', attempt: '2', headSha: run.head_sha });
  assert.throws(() => validateRunForFetch({ ...run, conclusion: 'failure' }, '47'), /successful release-readiness/);

  const validAttestation = [
    {
      verificationResult: {
        signature: {
          certificate: {
            buildTrigger: 'workflow_dispatch',
            runInvocationURI: `https://github.com/Kevinjohn/${verifier}/actions/runs/47/attempts/2`,
            sourceRepositoryRef: 'refs/heads/main',
            sourceRepositoryDigest: run.head_sha,
          },
        },
      },
    },
  ];
  verifyAttestationResult(validAttestation, meta);
  assert.throws(() => verifyAttestationResult([], meta), /missing verified build provenance/);
  assert.throws(
    () =>
      verifyAttestationResult(
        [
          {
            verificationResult: {
              signature: {
                certificate: {
                  ...validAttestation[0].verificationResult.signature.certificate,
                  runInvocationURI: `https://github.com/Kevinjohn/${verifier}/actions/runs/47/attempts/1`,
                },
              },
            },
          },
        ],
        meta
      ),
    /does not match/
  );

  // Full fetchVerifiedEvidence flow with stubbed gh commands
  const extractedDir = join(work, 'extracted');
  const calls = [];
  const fetched = fetchVerifiedEvidence('47', extractedDir, {
    get,
    exec: (cmd, args, opts) => {
      if (cmd === 'tar') return execFileSync(cmd, args, opts);
      calls.push([cmd, ...args]);
      if (args[0] === 'release' && args[1] === 'download') {
        const dirIndex = args.indexOf('--dir');
        writeFileSync(join(args[dirIndex + 1], bundleName), readFileSync(bundlePath));
        return '';
      }
      if (args[0] === 'attestation' && args[1] === 'verify') {
        assert.ok(args.includes('--deny-self-hosted-runners'));
        assert.ok(args.includes(`Kevinjohn/${verifier}/.github/workflows/release-readiness.yml`));
        assert.ok(args.includes(run.head_sha));
        return JSON.stringify(validAttestation);
      }
      throw new Error('Unexpected exec: ' + cmd + ' ' + args.join(' '));
    },
  });
  assert.equal(fetched.bundleName, bundleName);
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(readFileSync(join(extractedDir, 'report.json'), 'utf8')), report);
});

test('release preparation is manual, only publish can write evidence, and the gate needs no secret', () => {
  const workflow = (name) => readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8');
  const dispatch = workflow('release-readiness');
  const gate = workflow('release-gate');
  assert.match(dispatch, /workflow_dispatch:/);
  assert.match(dispatch, /verify-release\.mjs --candidate "\$CANDIDATES" --phase prepare/);
  assert.match(dispatch, /verify-release\.mjs --phase shard/);
  assert.match(dispatch, /verify-release\.mjs --phase finalize/);
  assert.match(dispatch, /needs: \[prepare, starters, packages, consumers\]/);
  assert.equal([...dispatch.matchAll(/name: release-evidence$/gm)].length, 1);
  assert.equal([...dispatch.matchAll(/name: release-evidence-bundle$/gm)].length, 2);
  assert.doesNotMatch(dispatch, /continue-on-error/);

  // Split release-readiness.yml into before and inside the isolated publish job
  const publishStart = dispatch.indexOf('\n  publish:\n');
  assert.ok(publishStart > 0, 'release-readiness.yml must define an isolated publish job');
  const readOnlyPart = dispatch.slice(0, publishStart);
  const publishPart = dispatch.slice(publishStart);
  assert.doesNotMatch(readOnlyPart, /contents: write|attestations: write|id-token: write|gh release create/);
  assert.match(publishPart, /needs: \[finalize\]/);
  assert.match(publishPart, /actions\/attest-build-provenance@[0-9a-f]{40}/);
  assert.match(publishPart, /gh release upload release-evidence/);
  assert.doesNotMatch(publishPart, /actions\/checkout|pnpm|verify-release\.mjs/);

  assert.match(gate, /workflow_call:/);
  assert.match(gate, /release-gate\.mjs fetch/);
  assert.match(gate, /release-gate\.mjs authorize/);
  assert.match(gate, /verified-candidate\/\*\.tgz/);
  assert.doesNotMatch(
    gate,
    /secrets:|readiness_token|RELEASE_EVIDENCE_READ|contents: write|continue-on-error|gh release create/
  );
});
