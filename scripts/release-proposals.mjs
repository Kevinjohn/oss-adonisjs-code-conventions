import { fleet } from './fleet.mjs';
import { shaPattern } from './release-plan.mjs';

function companion(repository, number, commit, get) {
  if (
    !fleet.some((entry) => entry.repository === repository && ['package', 'starters'].includes(entry.kind)) ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    !shaPattern.test(commit)
  )
    throw new Error('Invalid release proposal for ' + repository);
  const pr = get(repository, 'pulls/' + number);
  const name = 'Kevinjohn/' + repository;
  if (
    pr.state !== 'open' ||
    pr.draft !== false ||
    pr.base.repo.full_name !== name ||
    pr.base.ref !== 'main' ||
    pr.head.repo?.full_name !== name ||
    pr.head.sha !== commit ||
    !shaPattern.test(pr.base.sha)
  )
    throw new Error(repository + ': expected an open, same-repository companion pull request at ' + commit);
  return { number, commit, base: pr.base.sha };
}

export function selectProposals(input, get) {
  const proposals = {};
  if (!input?.trim()) return proposals;
  for (const part of input.split(',')) {
    const match = part.trim().match(/^(oss-adonisjs-[a-z0-9-]+)=([1-9]\d*)@([a-f0-9]{40})$/);
    if (!match || Object.hasOwn(proposals, match[1]))
      throw new Error('Expected a unique repository=PR@commit proposal.');
    const [, repository, number, commit] = match;
    proposals[repository] = companion(repository, Number(number), commit, get);
  }
  return proposals;
}

/** A consumer can point at an unpublished archive. The package being published must already be on main. */
export function checkProposals(report, publishing, heads, get) {
  for (const [repository, pin] of Object.entries(report.proposals ?? {})) {
    if (repository === publishing) throw new Error(repository + ': cannot publish from a companion pull request');
    const live = companion(repository, pin.number, pin.commit, get);
    if (live.base !== pin.base || heads[repository] !== pin.base || pin.commit !== report.revisions[repository])
      throw new Error(repository + ': companion changed since verification');
    heads[repository] = pin.commit;
  }
}
