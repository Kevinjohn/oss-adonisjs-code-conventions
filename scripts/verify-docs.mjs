import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listFiles } from './check-conventions.mjs';
import { lexSource } from './conventions-lexer.mjs';

const semverPattern = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g;
const nonScriptCommands = new Set([
  'add',
  'audit',
  'create',
  'dlx',
  'exec',
  'import',
  'init',
  'install',
  'link',
  'on',
  'pack',
  'remove',
  'run',
  'store',
  'uninstall',
  'update',
  'version',
  'why',
]);

function filesUnder(root) {
  return listFiles(root).filter((path) => {
    if (path.split('/').some((part) => ['tmp', '.tmp', 'temp'].includes(part))) return false;
    return lstatSync(join(root, path)).isFile();
  });
}

const linesOf = (path) => readFileSync(path, 'utf8').split(/\r?\n/);
const semversIn = (text) => [...text.matchAll(semverPattern)].map((match) => match[1]);
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function commandFindings(root, files, pkg) {
  const findings = [];
  const manifests = new Map([['', pkg.scripts ?? {}]]);
  const scriptsFor = (directory) => {
    if (directory === null) return null;
    if (manifests.has(directory)) return manifests.get(directory);
    const manifestPath = [directory, 'package.json'].filter(Boolean).join('/');
    if (!files.includes(manifestPath)) {
      manifests.set(directory, null);
      return null;
    }
    const manifest = join(root, manifestPath);
    let stat;
    try {
      stat = lstatSync(manifest);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      manifests.set(directory, null);
      return null;
    }
    if (!stat.isFile()) {
      manifests.set(directory, null);
      return null;
    }
    const scripts = JSON.parse(readFileSync(manifest, 'utf8')).scripts ?? {};
    manifests.set(directory, scripts);
    return scripts;
  };
  const changeDirectory = (current, destination) => {
    if (destination === '$REPO_ROOT') return '';
    if (current === null) return null;
    if (destination === '$PWD') return current;
    if (destination.startsWith('/') || destination.startsWith('~')) return null;
    const parts = current ? current.split('/') : [];
    for (const part of destination.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (parts.length === 0) return null;
        parts.pop();
      } else parts.push(part);
    }
    let checked = '';
    for (const part of parts) {
      checked = checked ? `${checked}/${part}` : part;
      try {
        const stat = lstatSync(join(root, checked));
        if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        return null;
      }
    }
    return checked;
  };
  const findCommands = (line, directory, path, lineNumber) => {
    if (/dependency checkout/i.test(line)) return;
    for (const match of line.matchAll(/\bpnpm\s+(?:run\s+)?([a-zA-Z0-9][\w:-]*)/g)) {
      const command = match[1].replace(/:$/, '');
      if (nonScriptCommands.has(command) || command.startsWith('--') || /^\d/.test(command)) continue;
      const scripts = scriptsFor(directory);
      if (scripts && !(command in scripts))
        findings.push({
          item: 'DOC-1',
          path,
          line: lineNumber,
          message:
            'documented ' +
            (directory ? 'command in ' + directory : 'root command') +
            ' "pnpm ' +
            command +
            '" has no package.json script',
        });
    }
  };
  for (const path of ['AGENTS.md', 'CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'README.md', 'README-AGENTS.md']) {
    if (!files.includes(path)) continue;
    const lines = linesOf(join(root, path));
    let inFence = false;
    let workingDirectory = '';
    lines.forEach((line, index) => {
      if (/^\s*\x60{3}/.test(line)) {
        inFence = !inFence;
        if (!inFence) workingDirectory = '';
        return;
      }
      if (inFence) {
        for (const segment of line.split(/\s*(?:&&|\|\||;)\s*/)) {
          const directoryChange = segment.match(/(?:^|\s)cd\s+(['"]?)([^'"\s;&|]+)\1(?:\s|$)/);
          if (directoryChange) {
            workingDirectory = changeDirectory(workingDirectory, directoryChange[2]);
            continue;
          }
          findCommands(segment, workingDirectory, path, index + 1);
        }
        return;
      }
      findCommands(line, '', path, index + 1);
    });
  }
  return findings;
}

function docsVersionFindings(root, files, profile, pkg) {
  const findings = [];
  const expected = String(pkg.version ?? '').replace(/^v/, '');
  if (!expected) return findings;
  const name = profile.name ?? pkg.name;
  const slug = name?.replace(/^@[^/]+\//, '').replace(/^adonisjs-/, '');
  const packagePattern = name ? new RegExp(escapeRegExp(name), 'i') : null;
  const slugPattern = slug ? new RegExp(escapeRegExp(slug).replaceAll('-', '[- _]?'), 'i') : null;
  const changelog = files.find((path) => path.toLowerCase() === 'changelog.md');
  const readme = files.find((path) => path.toLowerCase() === 'readme.md');
  if (readme) {
    linesOf(join(root, readme)).forEach((line, index) => {
      if (!/^\s*>\s*(?:Latest\s+)?Pre-release\b/i.test(line)) return;
      const version = semversIn(line)[0];
      if (version && version !== expected) {
        findings.push({
          item: 'DOC-2',
          path: readme,
          line: index + 1,
          message: 'pre-release header documents ' + version + '; package.json declares ' + expected,
        });
      }
    });
  }

  if (changelog && expected) {
    const lines = linesOf(join(root, changelog));
    const heading = lines.findIndex((line) => /^##\s+/.test(line) && semversIn(line).length > 0);
    if (heading < 0) {
      findings.push({
        item: 'DOC-2',
        path: changelog,
        line: 1,
        message: 'changelog has no versioned heading; package.json declares ' + expected,
      });
    } else {
      const versions = semversIn(lines[heading]);
      const namesRelease = Boolean(packagePattern?.test(lines[heading]) || slugPattern?.test(lines[heading]));
      if (!versions.includes(expected) && (namesRelease || versions.length === 1)) {
        findings.push({
          item: 'DOC-2',
          path: changelog,
          line: heading + 1,
          message: 'latest changelog heading documents ' + versions.join(', ') + '; package.json declares ' + expected,
        });
      }
    }
  }

  const installPattern =
    /\b(?:pnpm\s+(?:add|i)\b|npm\s+(?:install|i)\b|yarn\s+add\b|releases\/download\/|github:[^\s)]+)/i;
  const repositorySlug = profile.repository;
  const archiveName = (pkg.name ?? name)?.replace(/^@/, '').replace('/', '-');
  const versionSource = '(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?)';
  const packageVersion = name ? new RegExp(escapeRegExp(name) + '@v?' + versionSource, 'i') : null;
  const releaseVersion = repositorySlug
    ? new RegExp(escapeRegExp(repositorySlug) + '[^\\s)]*?/releases/download/v?' + versionSource, 'i')
    : null;
  const githubVersion = repositorySlug
    ? new RegExp(escapeRegExp(repositorySlug) + '[^\\s)]*#v?' + versionSource, 'i')
    : null;
  for (const path of files.filter((candidate) => /\.mdx?$/i.test(candidate))) {
    if (path.toLowerCase() === 'changelog.md') continue;
    const docLines = linesOf(join(root, path));
    const firstSection = docLines.findIndex((line) => /^##\s/.test(line));
    const historicalDocument = docLines
      .slice(0, firstSection < 0 ? docLines.length : firstSection)
      .some((line) => /^\s*>\s*Historical\b/i.test(line));
    let historicalSection = false;
    docLines.forEach((line, index) => {
      if (/^#{1,6}\s/.test(line)) historicalSection = /historical/i.test(line);
      if (/^\s*>\s*Historical\b/i.test(line)) historicalSection = true;
      if (historicalDocument || historicalSection || !installPattern.test(line)) return;
      const version =
        packageVersion?.exec(line)?.[1] ?? releaseVersion?.exec(line)?.[1] ?? githubVersion?.exec(line)?.[1];
      const releaseArchive = repositorySlug
        ? new RegExp(escapeRegExp(repositorySlug) + '[^\\s)]*?/releases/download/[^\\s)]*/([^/\\s)]+\\.tgz)', 'i').exec(
            line
          )?.[1]
        : null;
      const staleVersion = version && version !== expected;
      const staleArchive = releaseArchive && archiveName && releaseArchive !== `${archiveName}-${expected}.tgz`;
      if (staleVersion || staleArchive) {
        findings.push({
          item: 'DOC-2',
          path,
          line: index + 1,
          message: staleArchive
            ? 'installation reference documents archive ' +
              releaseArchive +
              '; package.json expects ' +
              `${archiveName}-${expected}.tgz`
            : 'installation reference documents ' + version + '; package.json declares ' + expected,
        });
      }
    });
  }
  return findings;
}

function objectBounds(source, end) {
  let cursor = end;
  while (cursor >= 0 && /\s/.test(source[cursor])) cursor--;
  while (cursor >= 0 && source[cursor] === ')') {
    cursor--;
    while (cursor >= 0 && /\s/.test(source[cursor])) cursor--;
  }
  if (cursor < 0 || source[cursor] !== '}') return null;
  let depth = 0;
  let start = -1;
  for (let index = cursor; index >= 0; index--) {
    if (source[index] === '}') depth++;
    else if (source[index] === '{' && --depth === 0) {
      start = index;
      break;
    }
  }
  return start < 0 ? null : { start, end: cursor };
}

function unknownCasts(source) {
  const { bare, code } = lexSource(source, true);
  const casts = [];
  const pattern = /\bas\s+unknown\s+as\s+([A-Za-z_$][\w.$<>[\]| &]*)/g;
  for (const match of bare.matchAll(pattern)) {
    const bounds = objectBounds(bare, match.index - 1);
    if (!bounds) continue;
    const literal = code.slice(bounds.start, bounds.end + 1);
    if (!literal.includes(':')) continue;
    // Preserve whitespace inside quoted fixture values when comparing inline copies.
    const signature = literal.replace(/"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|\s+/g, (part) =>
      part.trim() ? part : ''
    );
    casts.push({ type: match[1].trim(), signature, index: match.index });
  }
  return casts;
}

function doubleFindings(root, files) {
  const helpers = new Map();
  const findings = [];
  const tests = files.filter((path) => /(?:^|\/)(?:tests?|__tests__)\/.*\.[jt]sx?$/.test(path));
  const isHelper = (path) =>
    /(?:^|\/)(?:helpers?|fixtures?)\//.test(path) ||
    /(?:^|\/)(?:tests?|__tests__)\/(?:helpers?|fixtures?)\.[jt]sx?$/.test(path);
  const key = (path, cast) => {
    const suite = path.match(/^(.*?)(?:tests?|__tests__)\//)[0];
    return `${suite}:${cast.type}:${cast.signature}`;
  };
  for (const path of tests.filter(isHelper)) {
    for (const cast of unknownCasts(readFileSync(join(root, path), 'utf8'))) helpers.set(key(path, cast), path);
  }
  for (const path of tests.filter((path) => !isHelper(path) && /\.(?:spec|test)\.[jt]sx?$/.test(path))) {
    const source = readFileSync(join(root, path), 'utf8');
    for (const cast of unknownCasts(source)) {
      const helper = helpers.get(key(path, cast));
      if (helper)
        findings.push({
          item: 'DOUBLE-1',
          path,
          line: source.slice(0, cast.index).split(/\r?\n/).length,
          message: `Inline ${cast.type} stub duplicates ${helper}. Use the shared helper.`,
        });
    }
  }
  return findings;
}

/** Check mechanically verifiable documentation and shared test-double conventions. */
export function checkDocs(root, profile, pkg) {
  const files = filesUnder(root);
  const findings = [];
  findings.push(...commandFindings(root, files, pkg));
  findings.push(...docsVersionFindings(root, files, profile, pkg));
  findings.push(...doubleFindings(root, files));
  return findings.sort(
    (left, right) =>
      left.path.localeCompare(right.path) || (left.line ?? 0) - (right.line ?? 0) || left.item.localeCompare(right.item)
  );
}
