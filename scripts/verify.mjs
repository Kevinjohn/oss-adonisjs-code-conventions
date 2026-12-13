#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRepository } from './check-conventions.mjs';
import { createChecker, loadConfig } from './check-terminology.mjs';
import { checkReferences, fleet, identify, readIndex, readManifest } from './fleet.mjs';
import { checkArchive } from './verify-archive.mjs';
import { checkDocs } from './verify-docs.mjs';
import { checkMetadata } from './verify-metadata.mjs';

function terminology(root) {
  const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0');
  const tracked = paths.filter((path) => path && existsSync(join(root, path)));
  return createChecker(loadConfig(root))
    .findViolations(tracked, (path) => readFileSync(join(root, path), 'utf8'))
    .map((message) => ({ item: 'TERMINOLOGY', path: '', message }));
}

async function inspect(root, profile, versions, proposal) {
  const result = checkRepository(root);
  const findings = [
    ...result.open,
    ...result.errors.map((message) => ({ item: 'DEPARTURE', path: 'conventions.config.json', message })),
    ...terminology(root),
  ];
  if (profile.kind === 'index') {
    const index = readIndex(readFileSync(join(root, 'README.md'), 'utf8'));
    return { findings: [...findings, ...index.findings, ...checkDocs(root, profile, {})], versions: index.versions };
  }

  const pkg = readManifest(root);
  findings.push(...checkMetadata(root, profile, pkg), ...checkDocs(root, profile, pkg));
  if (profile.kind === 'package') {
    for (const path of ['README.md', 'CHANGELOG.md']) {
      if (!existsSync(join(root, path)))
        findings.push({ item: 'DOC-2', path, message: 'Missing package documentation.' });
    }
  }
  if (profile.kind === 'package' && !result.roots.some(({ folder, kind }) => folder === '.' && kind === 'package')) {
    findings.push({
      item: 'FLEET',
      path: 'package.json',
      message: 'Expected an AdonisJS package root declaring @adonisjs/core.',
    });
    return { findings };
  }
  // The release planner checks package pins against both published and proposed versions
  // before installing anything. Keep dev-only references to a compatible published release.
  if (!proposal || profile.kind !== 'package') findings.push(...checkReferences(pkg, 'package.json', versions));
  if (profile.kind === 'starters') {
    for (const target of profile.targets) {
      const path = target + '/package.json';
      if (!existsSync(join(root, path)) || !existsSync(join(root, target, 'adonisrc.ts'))) {
        findings.push({
          item: 'FLEET',
          path: target,
          message: 'Expected an application with package.json and adonisrc.ts.',
        });
        continue;
      }
      const app = readManifest(join(root, target));
      findings.push(...checkReferences(app, path, versions));
    }
  }
  // Release preparation runs this check once on the exact archives the matrix will install.
  if (profile.kind === 'package' && !proposal) findings.push(...(await checkArchive(root, profile, pkg)));
  return { findings };
}

export async function verify(args, proposal) {
  const all = args[0] === '--all';
  if ((!all && args.length !== 1) || (all && args.length > 2) || (!all && args[0].startsWith('-'))) {
    throw new Error('Usage: pnpm verify <checkout> or pnpm verify:all [parent-directory]');
  }
  const base = resolve(all ? (args[1] ?? '..') : args[0]);
  // Read the version index before the package and starter references that depend on it.
  const profiles = all
    ? fleet.toSorted((a, b) => Number(b.kind === 'index') - Number(a.kind === 'index'))
    : [identify(base)];
  let versions;
  let failed = 0;
  for (const profile of profiles) {
    const { repository } = profile;
    const root = all ? join(base, repository) : base;
    try {
      const result = await inspect(root, profile, versions, proposal);
      if (result.versions) versions = proposal ?? result.versions;
      for (const { item, path, line, message } of result.findings) {
        console.error(`${repository} ${item} ${path}${line ? ':' + line : ''} ${message}`);
      }
      if (result.findings.length) failed++;
      console.log(`${repository}  ${result.findings.length ? 'FAIL' : 'PASS'}`);
    } catch (error) {
      if (error.signal === 'SIGINT' || error.signal === 'SIGTERM') {
        console.error(`${repository}  INTERRUPTED  ${error.message}`);
        return error.signal === 'SIGINT' ? 130 : 143;
      }
      failed++;
      console.error(`${repository}  ERROR  ${error.message}`);
    }
  }
  console.log(`${profiles.length - failed}/${profiles.length} repositories passed.`);
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await verify(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
