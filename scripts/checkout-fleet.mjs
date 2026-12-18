import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { selectProposals } from './release-proposals.mjs';
import { fileURLToPath } from 'node:url';
import { fleet } from './fleet.mjs';

/** A coordinated PR can use open, same-owner sibling PRs on the same branch. */
export function siblingRevision(repository, pull, list) {
  if (!pull || pull.head.repo?.full_name !== 'Kevinjohn/oss-adonisjs-code-conventions') return 'main';
  const fullName = 'Kevinjohn/' + repository;
  const matches = list(fullName, pull.head.ref).filter(
    (pr) =>
      pr.head.repo?.full_name === fullName &&
      pr.head.ref === pull.head.ref &&
      pr.base.ref === 'main' &&
      pr.state === 'open'
  );
  if (!matches.length) return 'main';
  if (matches.length !== 1 || !/^[a-f0-9]{40}$/.test(matches[0].head.sha)) {
    throw new Error(`Cannot identify a unique companion revision for ${repository}.`);
  }
  return matches[0].head.sha;
}

function openPulls(fullName, branch) {
  const args = [
    'api',
    '--method',
    'GET',
    'repos/' + fullName + '/pulls',
    '-f',
    'state=open',
    '-f',
    'base=main',
    '-f',
    'head=Kevinjohn:' + branch,
  ];
  return JSON.parse(execFileSync('gh', args, { encoding: 'utf8' }));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pull = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
  let proposals = {};
  if (process.argv[2] === '--release') {
    if (pull || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== 'refs/heads/main')
      throw new Error('Release checkout requires a manual dispatch on main.');
    proposals = selectProposals(process.env.PROPOSALS, (repo, path) =>
      JSON.parse(execFileSync('gh', ['api', 'repos/Kevinjohn/' + repo + '/' + path], { encoding: 'utf8' }))
    );
    writeFileSync(join(process.env.RUNNER_TEMP, 'proposals.json'), JSON.stringify(proposals));
  }
  for (const { repository, kind } of fleet) {
    if (kind === 'conventions') continue;
    const revision = proposals[repository]?.commit ?? siblingRevision(repository, pull, openPulls);
    const git = (...args) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' });
    execFileSync('git', ['init', '--quiet', repository]);
    git('fetch', '--quiet', '--depth=1', `https://github.com/Kevinjohn/${repository}.git`, revision);
    git('checkout', '--quiet', '--detach', 'FETCH_HEAD');
    console.log(repository, revision, git('rev-parse', 'HEAD').trim());
  }
}
