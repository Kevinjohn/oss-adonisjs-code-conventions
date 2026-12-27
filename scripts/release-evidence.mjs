import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { shaPattern, verifier } from './release-plan.mjs';
import { digest } from './release-report.mjs';

export const EVIDENCE_RELEASE_TAG = 'release-evidence';
export const EVIDENCE_RETENTION_DAYS = 7;

const allowedEntryPattern = /^(?:report\.json|proposed-README\.md|[a-z0-9][a-z0-9._-]*\.tgz)$/;
const positiveIntegerPattern = /^[1-9]\d*$/;
const githubRepo = 'Kevinjohn/' + verifier;

export function evidenceBundleName(runId, attempt) {
  if (!positiveIntegerPattern.test(String(runId)) || !positiveIntegerPattern.test(String(attempt))) {
    throw new Error('Evidence bundle requires numeric run ID and attempt.');
  }
  return `release-evidence-${runId}-${attempt}.tar.gz`;
}

export function validateRunForFetch(run, expectedRun) {
  if (!positiveIntegerPattern.test(String(expectedRun))) {
    throw new Error('A readiness workflow run ID is required.');
  }
  const valid =
    run?.id === Number(expectedRun) &&
    run.head_repository?.full_name === githubRepo &&
    run.path === '.github/workflows/release-readiness.yml' &&
    run.event === 'workflow_dispatch' &&
    run.head_branch === 'main' &&
    run.status === 'completed' &&
    run.conclusion === 'success' &&
    typeof run.head_sha === 'string' &&
    shaPattern.test(run.head_sha) &&
    Number.isInteger(run.run_attempt) &&
    run.run_attempt >= 1;
  if (!valid) {
    throw new Error(
      'Invalid release evidence: expected a successful release-readiness dispatch on main at the recorded attempt'
    );
  }
  return {
    runId: String(run.id),
    attempt: String(run.run_attempt),
    headSha: run.head_sha,
  };
}

export function verifyAttestationResult(attestations, { runId, attempt, headSha }) {
  if (!Array.isArray(attestations) || !attestations.length) {
    throw new Error('Invalid release evidence: missing verified build provenance attestation.');
  }
  const expectedInvocationUri = `https://github.com/${githubRepo}/actions/runs/${runId}/attempts/${attempt}`;
  const matched = attestations.some((entry) => {
    const cert = entry?.verificationResult?.signature?.certificate;
    return (
      cert &&
      cert.buildTrigger === 'workflow_dispatch' &&
      cert.runInvocationURI === expectedInvocationUri &&
      cert.sourceRepositoryRef === 'refs/heads/main' &&
      cert.sourceRepositoryDigest === headSha
    );
  });
  if (!matched) {
    throw new Error(
      'Invalid release evidence: build provenance attestation does not match the readiness run on main.'
    );
  }
}

function validateEntryNames(names) {
  if (!names.length) throw new Error('Invalid release evidence: empty evidence bundle.');
  const seen = new Set();
  for (const name of names) {
    if (!allowedEntryPattern.test(name) || seen.has(name)) {
      throw new Error('Invalid release evidence: unexpected bundle entry ' + name);
    }
    seen.add(name);
  }
  if (!seen.has('report.json')) {
    throw new Error('Invalid release evidence: bundle is missing report.json.');
  }
  return names;
}

/** Pack a verified evidence directory into a flat gzip tarball of regular files. */
export function packEvidenceBundle(evidenceDir, outputFile, exec = execFileSync) {
  const source = resolve(evidenceDir);
  const entries = readdirSync(source, { withFileTypes: true });
  const names = [];
  for (const entry of entries) {
    if (!entry.isFile()) {
      throw new Error('Invalid release evidence: non-file entry in evidence directory: ' + entry.name);
    }
    names.push(entry.name);
  }
  names.sort();
  validateEntryNames(names);
  exec('tar', ['-czf', resolve(outputFile), '-C', source, '--', ...names], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  return { file: resolve(outputFile), sha256: digest(outputFile), entries: names };
}

/** Inspect a gzip tarball and reject directories, links, nested paths or unexpected files. */
export function listBundleEntries(bundlePath, exec = execFileSync) {
  const archive = resolve(bundlePath);
  const rawNames = exec('tar', ['-tzf', archive], { encoding: 'utf8', timeout: 30000 });
  const rawVerbose = exec('tar', ['-tzvf', archive], { encoding: 'utf8', timeout: 30000 });
  const names = rawNames
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const verbose = rawVerbose
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!names.length || names.length !== verbose.length) {
    throw new Error('Invalid release evidence: could not verify bundle archive entries.');
  }
  for (const line of verbose) {
    if (!line.startsWith('-')) {
      throw new Error('Invalid release evidence: bundle contains a non-regular entry.');
    }
  }
  return validateEntryNames(names);
}

/** Safely extract a verified evidence tarball into an empty destination directory. */
export function extractEvidenceBundle(bundlePath, targetDir, exec = execFileSync) {
  const archive = resolve(bundlePath);
  const destination = resolve(targetDir);
  const names = listBundleEntries(archive, exec);
  mkdirSync(destination, { recursive: true });
  if (readdirSync(destination).length) {
    throw new Error('Evidence destination directory must be empty: ' + destination);
  }
  exec('tar', ['-xzf', archive, '--no-same-owner', '--no-same-permissions', '-C', destination], {
    encoding: 'utf8',
    timeout: 60000,
  });
  const extracted = readdirSync(destination, { withFileTypes: true });
  const actual = [];
  for (const entry of extracted) {
    if (!entry.isFile()) {
      throw new Error('Invalid release evidence: extracted non-file entry ' + entry.name);
    }
    actual.push(entry.name);
  }
  if (actual.length !== names.length || !actual.every((name) => names.includes(name))) {
    throw new Error('Invalid release evidence: extracted files do not match bundle manifest.');
  }
  return names;
}

/** Download the public evidence bundle, verify its GitHub build provenance attestation and extract it. */
export function fetchVerifiedEvidence(runId, targetDir, { get, exec = execFileSync } = {}) {
  if (typeof get !== 'function') throw new Error('A GitHub API reader is required.');
  const run = get(verifier, 'actions/runs/' + runId);
  const meta = validateRunForFetch(run, runId);
  const bundleName = evidenceBundleName(meta.runId, meta.attempt);
  const downloadDir = mkdtempSync(join(tmpdir(), 'release-evidence-download-'));
  try {
    exec(
      'gh',
      [
        'release',
        'download',
        EVIDENCE_RELEASE_TAG,
        '--repo',
        githubRepo,
        '--pattern',
        bundleName,
        '--dir',
        downloadDir,
      ],
      { encoding: 'utf8', timeout: 60000 }
    );
    const bundlePath = join(downloadDir, bundleName);
    if (!lstatSync(bundlePath).isFile()) {
      throw new Error('Invalid release evidence: downloaded bundle is missing.');
    }
    const raw = exec(
      'gh',
      [
        'attestation',
        'verify',
        bundlePath,
        '--repo',
        githubRepo,
        '--signer-workflow',
        githubRepo + '/.github/workflows/release-readiness.yml',
        '--source-ref',
        'refs/heads/main',
        '--source-digest',
        meta.headSha,
        '--cert-oidc-issuer',
        'https://token.actions.githubusercontent.com',
        '--deny-self-hosted-runners',
        '--format',
        'json',
      ],
      { encoding: 'utf8', timeout: 60000 }
    );
    verifyAttestationResult(JSON.parse(raw), meta);
    const entries = extractEvidenceBundle(bundlePath, targetDir, exec);
    return { ...meta, bundleName, entries };
  } finally {
    rmSync(downloadDir, { recursive: true, force: true });
  }
}
