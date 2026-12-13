import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export function validateFleet(entries) {
  if (!Array.isArray(entries) || !entries.length) throw new Error('Expected a non-empty fleet.');
  const repos = new Set();
  const names = new Set();
  const kinds = new Set();
  for (const entry of entries) {
    const { repository, kind, name, databases, commands, targets } = entry;
    if (!/^oss-adonisjs-[a-z0-9-]+$/.test(repository) || repos.has(repository)) {
      throw new Error(`Invalid or duplicate repository: ${repository}`);
    }
    repos.add(repository);
    if (!['package', 'conventions', 'starters', 'index'].includes(kind) || (kind !== 'package' && kinds.has(kind)))
      throw new Error(`${repository}: invalid or duplicate kind ${kind}`);
    kinds.add(kind);
    if (kind === 'package' || kind === 'conventions') {
      if (!/^@kevinjohn\/adonisjs-[a-z0-9-]+$/.test(name) || names.has(name)) {
        throw new Error(`${repository}: invalid or duplicate package name ${name}`);
      }
      names.add(name);
    }
    if (
      kind === 'package' &&
      (typeof commands !== 'boolean' ||
        !Array.isArray(databases) ||
        !['', 'sqlite', 'sqlite,pg'].includes(databases.join(',')) ||
        databases.some((db) => !db))
    ) {
      throw new Error(`${repository}: expected a command flag and supported database list`);
    }
    if (
      kind === 'starters' &&
      (!Array.isArray(targets) ||
        !targets.length ||
        new Set(targets).size !== targets.length ||
        targets.some((path) => !/^(apps|starters)\/[a-z0-9-]+$/.test(path)))
    ) {
      throw new Error(`${repository}: invalid starter targets`);
    }
  }
  for (const kind of ['package', 'conventions', 'starters', 'index']) {
    if (!kinds.has(kind)) throw new Error(`Missing repository kind: ${kind}`);
  }
  return entries;
}

export const fleet = validateFleet(JSON.parse(readFileSync(new URL('../fleet.json', import.meta.url), 'utf8')));

export function identify(root) {
  const named = fleet.find((entry) => entry.repository === basename(root));
  if (named) return named;
  if (existsSync(join(root, 'package.json'))) {
    const { name } = readManifest(root);
    const match = fleet.find((entry) => name === (entry.name ?? entry.repository));
    if (match) return match;
  }
  throw new Error(`No fleet profile for ${root}. Use the repository name as the checkout directory.`);
}

export function readManifest(root) {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
}

const finding = (path, message) => ({ item: 'FLEET', path, message });

/** The index records shipped versions. Candidate versions are checked separately at release time. */
export function readIndex(text, entries = fleet) {
  const versions = new Map();
  const findings = [];
  for (const [, repository, version] of text.matchAll(
    /\]\(https:\/\/github\.com\/Kevinjohn\/(oss-adonisjs-[\w-]+)\)\s+`v(\d+\.\d+\.\d+)`/g
  )) {
    if (
      versions.has(repository) ||
      !entries.some((entry) => entry.repository === repository && entry.kind !== 'index')
    ) {
      findings.push(finding('README.md', `Duplicate or unrecognised index entry for ${repository}.`));
    }
    versions.set(repository, version);
  }
  for (const { repository, kind } of entries) {
    if (kind !== 'index' && !versions.has(repository)) {
      findings.push(finding('README.md', `Missing link and release version for ${repository}.`));
    }
  }
  return { versions, findings };
}

/** Verify archive identity locally. A full run also compares pins with the published index. */
export function checkReferences(pkg, path, versions) {
  const found = [];
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, spec] of Object.entries(pkg[group] ?? {})) {
      if (!name.startsWith('@kevinjohn/adonisjs-')) continue;
      const target = fleet.find((entry) => entry.kind === 'package' && entry.name === name);
      if (!target) {
        found.push(finding(path, `Unknown suite dependency ${name} in ${group}.`));
        continue;
      }
      if (group === 'peerDependencies' && !versions) continue;
      const version =
        versions?.get(target.repository) ?? String(spec).match(/\/releases\/download\/v(\d+\.\d+\.\d+)\//)?.[1];
      if (!version) {
        found.push(finding(path, `Expected a GitHub release archive for ${name}, found ${spec}.`));
        continue;
      }
      const expected =
        group === 'peerDependencies'
          ? version
          : `https://github.com/Kevinjohn/${target.repository}/releases/download/v${version}/${name.slice(1).replace('/', '-')}-${version}.tgz`;
      if (spec !== expected) found.push(finding(path, `${group}.${name}: expected ${expected}, found ${spec}.`));
    }
  }
  return found;
}
