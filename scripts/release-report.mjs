import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fleet } from './fleet.mjs';
import { shaPattern, starters, verifier } from './release-plan.mjs';
import { validateMatrix } from './release-matrix.mjs';

const profiles = fleet.filter((entry) => entry.kind === 'package');
export const filename = ({ name, version }) => name.slice(1).replace('/', '-') + '-' + version + '.tgz';
export const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function sameKeys(object, keys) {
  return object && isDeepStrictEqual(Object.keys(object).sort(), [...keys].sort());
}
function requireEvidence(valid, detail) {
  if (!valid) throw new Error('Invalid release evidence: ' + detail);
}

/** Validate a portable receipt using the fleet, never the number of tests claimed by a caller. */
export function validateReport(report, directory) {
  requireEvidence(report?.schemaVersion === 1 && report.status === 'passed', 'missing or failed report');
  const { archives, revisions, index, starterTargets, targets } = report;
  requireEvidence(
    sameKeys(
      revisions,
      fleet.map((r) => r.repository)
    ) && Object.values(revisions).every((sha) => typeof sha === 'string' && shaPattern.test(sha)),
    'repository commits'
  );
  requireEvidence(
    isDeepStrictEqual(
      report.fleet,
      fleet.map((p) => p.repository)
    ),
    'fleet coverage'
  );
  requireEvidence(
    Array.isArray(archives) && archives.length === profiles.length && archives.some((a) => a.selected === true),
    'archive set'
  );
  const seen = new Set();
  for (const archive of archives) {
    const { name, repository, version, commit, selected, dependencies, sha256 } = archive;
    requireEvidence(
      profiles.some((p) => p.name === name && p.repository === repository) && !seen.has(name),
      'unknown or repeated package ' + name
    );
    requireEvidence(
      typeof version === 'string' &&
        /^\d+\.\d+\.\d+$/.test(version) &&
        typeof selected === 'boolean' &&
        commit === revisions[repository],
      repository + ' version or revision'
    );
    requireEvidence(
      Array.isArray(dependencies) &&
        new Set(dependencies).size === dependencies.length &&
        dependencies.every((dep) => seen.has(dep)),
      repository + ' dependency order'
    );
    requireEvidence(
      Array.isArray(archive.runtimeDependencies) &&
        archive.runtimeDependencies.every((dep) => dependencies.includes(dep)),
      repository + ' runtime dependencies'
    );
    requireEvidence(
      typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256) && archive.file === filename(archive),
      repository + ' archive identity'
    );
    const path = join(directory, archive.file);
    requireEvidence(lstatSync(path).isFile() && digest(path) === sha256, repository + ' archive checksum');
    seen.add(name);
  }
  const indexed = fleet.filter((p) => p.kind !== 'index').map((p) => p.repository);
  for (const versions of [index?.before, index?.proposed])
    requireEvidence(
      sameKeys(versions, indexed) &&
        Object.values(versions).every((v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v)),
      'index versions'
    );
  for (const repo of indexed) {
    const archive = archives.find((a) => a.repository === repo);
    requireEvidence(!archive || archive.version === index.proposed[repo], repo + ' proposed version');
    if (index.before[repo] !== index.proposed[repo]) {
      const prior = index.before[repo].split('.').map(Number);
      const delta = index.proposed[repo]
        .split('.')
        .map((v, i) => Number(v) - prior[i])
        .find((n) => n !== 0);
      requireEvidence(archive?.selected && delta > 0, repo + ' unexpected index change');
    }
  }
  requireEvidence(
    sameKeys(starterTargets, starters.targets) &&
      Object.values(starterTargets).every(
        (deps) => Array.isArray(deps) && deps.length && deps.every((name) => seen.has(name))
      ),
    'starter dependencies'
  );
  validateMatrix(targets, archives, { starterTargets });
  return report;
}

export function candidateFor(report, repository, commit) {
  const archive = report.archives.find((a) => a.repository === repository && a.selected);
  requireEvidence(
    archive && archive.commit === commit && report.revisions[repository] === commit,
    repository + ' is not selected at this revision'
  );
  requireEvidence(
    report.index.before[repository] !== archive.version,
    repository + ' is already indexed at ' + archive.version
  );
  return archive;
}

export function validateSource(run, expectedRun, report, heads) {
  requireEvidence(
    run.id === Number(expectedRun) &&
      run.head_repository?.full_name === 'Kevinjohn/' + verifier &&
      run.path === '.github/workflows/release-readiness.yml' &&
      run.event === 'workflow_dispatch' &&
      run.head_branch === 'main' &&
      run.status === 'completed' &&
      run.conclusion === 'success' &&
      run.head_sha === report.revisions[verifier] &&
      report.source?.run === String(run.id) &&
      report.source.attempt === String(run.run_attempt),
    'expected a successful release-readiness dispatch on main at the recorded attempt'
  );
  for (const { repository } of fleet)
    requireEvidence(
      heads[repository] === report.revisions[repository],
      repository + ' main has changed since verification'
    );
}
