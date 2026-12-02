#!/usr/bin/env node
/**
 * Reads the AdonisJS checklist, prepares a review run and builds its output.
 *
 *   report.mjs list [application|package|frontend]   sections that apply, one per line (the draft on stderr)
 *   report.mjs section <slug>               the section's text, as the checklist has it
 *   report.mjs item <id>                    an item, its cookbook entry and the items they cite
 *   report.mjs prepare <run-dir>            lists the files in scope and runs the mechanical checks
 *   report.mjs build <run-dir> [--previous <findings.json>]
 *
 * `prepare` writes `files.json` and `checks/<section>.json` into the run directory. `build` checks
 * every reviewer record against the checklist, the files in scope and the reviewed files, then
 * writes `findings.json`, `report.md`, `verify.json` and `unclear.md`. It writes nothing when a
 * record is wrong.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CHECKLIST_PATH = join(REPOSITORY, 'adonisjs/checklist.md');
const COOKBOOK_PATH = join(REPOSITORY, 'adonisjs/cookbook.md');
const MANIFEST_PATH = join(REPOSITORY, 'adonisjs/checks.json');
// An item that lint or a script decides is not given to a reviewer.
const NOT_REVIEWED = new Set(['lint', 'script']);
const PART_KINDS = { 1: ['application', 'package'], 2: ['application'], 3: ['package'] };
// A separate frontend package is not server code: the checklist covers it in these sections only.
const FRONTEND_SECTIONS = new Set([
  'every-change/vocabulary',
  'every-change/lint-format-and-typescript',
  'applications/the-frontend-api-client',
]);
const KINDS = ['application', 'package', 'frontend'];
const RESULTS = ['pass', 'fail', 'n/a', 'departure', 'unclear'];
const TIERS = ['Law', 'Rule', 'Guideline'];
// Example code and build or tool output are not reviewed unless the run includes them by path.
const EXCLUDED_FOLDERS = new Set([
  'example',
  'examples',
  'build',
  'dist',
  'coverage',
  'tmp',
  'node_modules',
  '.adonisjs',
  '.conventions-review',
]);
const EXAMPLE_FILE = /\.example\.[cm]?[jt]sx?$/;
// Prose is not code: Markdown and HTML are not reviewed, except the root README (PKG-45) and the
// root changelog (PKG-44).
const PROSE_FILE = /\.(?:mdx?|html?)$/i;
const REVIEWED_PROSE = new Set(['README.md', 'CHANGELOG.md']);
// The framework writes this file (LAY-4); no item covers a generated file.
const GENERATED_FILE = 'database/schema.ts';
// A package's documentation site is tooling that is not shipped.
const PACKAGE_DOCS = 'docs/';
const TEST_FILE = /(?:^|\/)tests?\/|\.(?:spec|test)\.[cm]?[jt]sx?$|^bin\/test\.[cm]?[jt]s$/;
// A check is run only when it is one read-only command the script knows.
const SEARCH = /^(grep|rg) /;
const SEARCH_PATHS = /^(\w+ [-\w]+ "[^"]*")((?: [\w./][\w./-]*(?= |$))+)(.*)$/;
const LISTING = /^ls ([\w./-]+)$/;
// The check of released migrations is run against the base of the review, when it has one.
const DIFF_CHECK = /^git diff --name-status origin\/main -- /;
// One revision: not an option and not a range.
const REVISION = /^(?!-)(?!.*\.\.)[\w./@^~-]+$/;
// A law is covered only by an entry marked Aligning that names an issue.
const ALIGNING = /^\*\*Aligning \([^)]*#\d+/;
const MAX_CHECK_LINES = 200;
const MAX_CHECK_DIAGNOSTIC = 1000;

const slugOf = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
const squash = (text) =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const cell = (text) => squash(text).replace(/\|/g, '\\|');
const hash = (content) => createHash('sha256').update(content).digest('hex');
const fileOf = (slug) => `${slug.replace('/', '--')}.json`;

function parseChecklist() {
  const lines = readFileSync(CHECKLIST_PATH, 'utf8').split('\n');
  const draft = lines.find((line) => line.startsWith('Draft '))?.match(/^Draft [^.]+/)?.[0] ?? '';
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const sections = [];
  let part = null;
  let section = null;
  for (const line of lines) {
    const partHeading = line.match(/^# (\d)\. (.+)$/);
    if (partHeading) {
      part = { number: Number(partHeading[1]), slug: slugOf(partHeading[2]) };
      section = null;
      continue;
    }
    if (line.startsWith('# ')) {
      part = null;
      section = null;
      continue;
    }
    if (!part) continue;
    const heading = line.match(/^## (.+)$/);
    if (heading) {
      section = {
        slug: `${part.slug}/${slugOf(heading[1])}`,
        name: heading[1],
        kinds: [],
        when: '',
        items: [],
        checked: [],
        checks: [],
        text: [],
      };
      section.kinds = FRONTEND_SECTIONS.has(section.slug)
        ? [...PART_KINDS[part.number], 'frontend']
        : PART_KINDS[part.number];
      sections.push(section);
    }
    if (!section) continue;
    const item = line.match(/^- \[ \] \*\*([A-Z]+-\d+)\*\* \((Law|Rule|Guideline)\) (.+)$/);
    if (item && NOT_REVIEWED.has(manifest[item[1]])) {
      section.checked.push({ id: item[1], tier: item[2], text: item[3] });
      continue;
    }
    if (line !== '---') section.text.push(line);
    const when = line.match(/^\*When:\* (.+)$/);
    if (when) section.when = when[1];
    if (item) section.items.push({ id: item[1], tier: item[2], text: item[3] });
    else if (line.startsWith('- [ ] ')) section.checks.push(parseCheck(line.slice(6)));
  }
  // A mechanical check for items no reviewer has is not run.
  for (const each of sections) {
    const reviewed = new Set(each.items.map((entry) => entry.id));
    const dropped = each.checks.filter(
      (check) => check.items.length > 0 && !check.items.some((id) => reviewed.has(id))
    );
    each.checks = each.checks.filter((check) => !dropped.includes(check));
    each.text = each.text.filter((line) => !dropped.some((check) => line === `- [ ] ${check.text}`));
    each.partly = each.items.filter((entry) => manifest[entry.id] === 'both').map((entry) => entry.id);
  }
  return { draft, sections };
}

/** The cookbook's entry for an item: its text up to the next entry, blank line or heading. */
function cookbookEntry(id) {
  const lines = readFileSync(COOKBOOK_PATH, 'utf8').split('\n');
  const start = lines.findIndex((line) => new RegExp(`^(?:- )?\\*\\*${id} \\(`).test(line));
  if (start === -1) return '';
  let end = start + 1;
  while (end < lines.length && lines[end] !== '' && !/^(?:- |#)/.test(lines[end])) end += 1;
  return squash(lines.slice(start, end).join(' '));
}

/** The other items an item's text and cookbook entry cite, in checklist order. */
function citedBy(item, sections) {
  const text = `${item.text} ${cookbookEntry(item.id)}`;
  return sections
    .flatMap((section) => [...section.items, ...section.checked])
    .filter((other) => other.id !== item.id && new RegExp(`\\b${other.id}\\b`).test(text));
}

/** Split a check line into its command, what it expects and the items it supports. */
function parseCheck(text) {
  const command = text.match(/^`([^`]+)`/)?.[1] ?? null;
  const items = text.match(/\(([A-Z]+-\d+(?:, [A-Z]+-\d+)*)\)$/)?.[1].split(', ') ?? [];
  return { text, command, items, expectsNothing: /prints (?:nothing|no )/.test(text) };
}

function fail(messages) {
  console.error(messages.join('\n'));
  process.exit(1);
}

function readJson(path, errors, expectedHash) {
  if (!existsSync(path)) {
    errors.push(`${path}: file is missing`);
    return null;
  }
  try {
    const contents = readFileSync(path);
    if (expectedHash !== undefined && hash(contents) !== expectedHash) {
      errors.push(`${path}: the check results do not match the prepared scope. Run "prepare" again.`);
      return null;
    }
    return JSON.parse(contents.toString('utf8'));
  } catch (error) {
    errors.push(`${path}: not valid JSON (${error.message})`);
    return null;
  }
}

function readRun(runDir) {
  const errors = [];
  const run = readJson(join(runDir, 'run.json'), errors);
  for (const field of ['root', 'kind', 'scope', 'sections']) {
    if (run && run[field] === undefined) errors.push(`run.json: "${field}" is missing`);
  }
  if (run && !['code', 'tests', 'both'].includes(run.scope)) {
    errors.push('run.json: "scope" is code, tests or both');
  }
  if (run && !KINDS.includes(run.kind)) errors.push(`run.json: "kind" is ${KINDS.join(', ')}`);
  if (run?.diff && !REVISION.test(run.diff)) errors.push('run.json: "diff" is a branch or a commit');
  if (errors.length > 0) fail(errors);
  if (run.sections === 'all') {
    // A code review has no test file, so the sections about tests have nothing to judge. A test
    // file is covered by the sections of part 1 and the section about tests, and by nothing else.
    run.sections = parseChecklist()
      .sections.filter((section) => section.kinds.includes(run.kind))
      .map((section) => section.slug)
      .filter((slug) => run.scope !== 'code' || !/\/tests$/.test(slug))
      .filter(
        (slug) =>
          run.scope !== 'tests' || /^every-change\/|\/tests(?:-and-release)?$/.test(slug)
      );
  }
  return run;
}

const git = (root, args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\n')
    .filter(Boolean);

function isExcluded(path, include, kind) {
  if (include.some((entry) => path.startsWith(entry))) return false;
  const folders = path.split('/').slice(0, -1);
  return (
    folders.some((folder) => EXCLUDED_FOLDERS.has(folder)) ||
    EXAMPLE_FILE.test(path) ||
    path === GENERATED_FILE ||
    (kind === 'package' && path.startsWith(PACKAGE_DOCS)) ||
    (PROSE_FILE.test(path) && !REVIEWED_PROSE.has(path))
  );
}

/** The commit a review's branch left its base at. */
function forkPoint(root, base) {
  try {
    const options = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
    return execFileSync('git', ['merge-base', base, 'HEAD'], options).trim();
  } catch {
    return fail([`run.json: "diff" is "${base}", which is not a branch or a commit of this repository`]);
  }
}

/**
 * The lines the working tree adds or changes since it left the base, as `[first, last]` ranges for
 * each file. A change that is not committed yet counts: the reviewer reads the files as they are.
 */
function changedRanges(root, fork) {
  const changed = {};
  let path = null;
  for (const line of git(root, ['diff', '-U0', '--relative', '--diff-filter=d', fork])) {
    const file = line.match(/^\+\+\+ b\/(.+)$/);
    if (file) {
      path = file[1];
      changed[path] = [];
      continue;
    }
    const hunk = line.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
    if (!hunk || !path) continue;
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count > 0) changed[path].push([Number(hunk[1]), Number(hunk[1]) + count - 1]);
  }
  return changed;
}

/** List the files a run reviews, and what it leaves out, from the run's own settings. */
function filesInScope(run, fork) {
  const folder = !run.folder || run.folder === '.' ? '' : `${run.folder.replace(/\/$/, '')}/`;
  const include = run.include ?? [];
  const index = execFileSync('git', ['ls-files', '--stage', '-z'], {
    cwd: run.root, encoding: 'utf8', maxBuffer: 1 << 28,
  }).split('\0').filter(Boolean);
  const tracked = index
    .filter((entry) => !entry.startsWith('160000 '))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1));
  const changed = fork ? changedRanges(run.root, fork) : null;
  const inScope = (path) =>
    run.scope === 'both' || (run.scope === 'tests') === TEST_FILE.test(path);
  const candidates = tracked.filter((path) => path.startsWith(folder) && (!changed || changed[path]));
  const files = [...new Set(candidates)].filter(
    (path) => !isExcluded(path, include, run.kind) && inScope(path) && !pathMissing(run.root, path)
  );
  return {
    files,
    excluded: candidates.filter((path) => isExcluded(path, include, run.kind)).length,
    changed: changed && Object.fromEntries(files.map((path) => [path, changed[path]])),
    tracked: new Set(tracked),
  };
}

function searchPaths(command) {
  return command.replace(/ 2>\/dev\/null$/, '').match(SEARCH_PATHS);
}

/** Snapshot the inputs commands can observe, including paths outside the review itself. */
function mechanicalInputs(run, sections, hashes, tracked) {
  const sources = new Set();
  const listings = new Set();
  for (const section of sections) {
    if (!run.sections.includes(section.slug)) continue;
    for (const { command } of section.checks) {
      if (!command) continue;
      const search = SEARCH.test(command) && searchPaths(command);
      if (search) search[2].trim().split(' ').forEach((path) => sources.add(path));
      const listing = command.match(LISTING)?.[1];
      if (listing) listings.add(listing);
    }
  }

  const entries = new Map();
  function inspect(path, directlyNamed = false) {
    if (!directlyNamed && entries.has(path)) return;
    const absolute = join(run.root, path);
    try {
      // Recursive grep follows a symbolic link only when it is a command-line operand.
      const info = directlyNamed ? statSync(absolute) : lstatSync(absolute);
      if (info.isDirectory()) {
        entries.set(path, 'directory');
        for (const name of readdirSync(absolute)) inspect(join(path, name));
      } else if (info.isFile()) {
        const digest = Object.hasOwn(hashes, path) ? hashes[path] : hash(readFileSync(absolute));
        entries.set(path, digest);
      } else {
        entries.set(path, 'non-file');
      }
    } catch (error) {
      if (!error.code) throw error;
      entries.set(path, error.code);
    }
  }
  for (const path of sources) inspect(path, true);

  const names = [...listings].map((path) => {
    try {
      const visible = readdirSync(join(run.root, path)).filter((name) => !name.startsWith('.')).sort();
      return [path, visible.map((name) => [name, tracked.has(join(path, name))])];
    } catch (error) {
      if (!error.code) throw error;
      return [path, error.code];
    }
  });
  const searched = [...entries].sort().map(([path, value]) => [path, value, tracked.has(path)]);
  return hash(JSON.stringify([searched, names]));
}

function scopeSnapshot(run, sections) {
  const [head] = git(run.root, ['rev-parse', 'HEAD']);
  const fork = run.diff ? forkPoint(run.root, run.diff) : null;
  const { tracked, ...scope } = filesInScope(run, fork);
  const review = hash(JSON.stringify([
    run.root, run.kind, run.folder ?? '.', run.scope, run.include ?? [], run.sections, fork,
  ]));
  const hashes = Object.fromEntries(scope.files.map((file) => {
    try {
      return [file, hash(readFileSync(join(run.root, file)))];
    } catch (error) {
      return fail([`files.json: cannot snapshot scoped file "${file}" (${error.message}).`]);
    }
  }));
  const inputs = mechanicalInputs(run, sections, hashes, tracked);
  return { tracked, fork, snapshot: { ...scope, head, hashes, review, inputs } };
}

function requireSnapshot(expected, actual) {
  const equal = (first, second) => JSON.stringify(first) === JSON.stringify(second);
  let reason;
  if (!expected.head || !expected.hashes) reason = 'it has no prepared HEAD and content hashes';
  else if (expected.head !== actual.head) reason = 'HEAD changed';
  else if (!equal(expected.files, actual.files)) reason = 'the files in scope changed';
  else if (!equal(expected.changed, actual.changed)) reason = 'the changed line ranges moved';
  else if (expected.review !== actual.review) reason = 'the review settings or diff base changed';
  else {
    const file = actual.files.find((path) => expected.hashes[path] !== actual.hashes[path]);
    if (file) reason = `"${file}" changed`;
    else if (expected.inputs !== actual.inputs) reason = 'the mechanical check inputs changed';
  }
  if (reason) fail([`files.json: stale scope (${reason}). Run "prepare" again before "build".`]);
}

function pathMissing(root, path) {
  try {
    return lstatSync(join(root, path), { throwIfNoEntry: false }) === undefined;
  } catch {
    // Let the check report failures to access a path.
    return false;
  }
}

/**
 * Run one check and keep the lines that are about a file in scope. A check that expects no line
 * gives `as stated` or `output`; one that expects only certain lines gives `listing`.
 */
function runCheck(check, run, scope, tracked, fork) {
  const base = { check: check.text, command: check.command, items: check.items };
  const skipped = (note) => ({ ...base, result: 'not run', note, lines: [] });
  const original = check.command ?? '';
  const search = original.match(SEARCH)?.[1];
  const listing = original.match(LISTING)?.[1];
  const onDiff = DIFF_CHECK.test(original);
  if (!(search || listing || (onDiff && fork))) {
    return skipped(onDiff ? 'needs a diff, and this review has none' : 'not a command the script runs');
  }
  if (listing && pathMissing(run.root, listing)) {
    return { ...base, result: 'listing', note: '', lines: [] };
  }
  let command = onDiff ? original.replace('origin/main', fork) : original;
  if (search) {
    // Optional source folders may be absent. Leave diagnostics enabled for actual check failures.
    command = command.replace(/ 2>\/dev\/null$/, '');
    const paths = searchPaths(command);
    if (paths) {
      const present = paths[2].trim().split(' ').filter((path) => !pathMissing(run.root, path));
      command = `${paths[1]} ${present.join(' ') || '/dev/null'}${paths[3]}`;
    }
    // Normalize only the search command's exit 1, including when it feeds a pipeline.
    command = `${search}() { command ${search} "$@"; local status=$?; ` +
      `if [[ $status == 1 ]]; then return 0; fi; return "$status"; }\n${command}`;
  }
  const done = spawnSync('bash', ['-o', 'pipefail', '-c', command], {
    cwd: run.root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 1 << 26,
    timeout: 60_000,
  });
  if (done.error || done.signal || done.status !== 0) {
    const status = done.error?.message ?? (done.signal ? `signal ${done.signal}` : `exit status ${done.status}`);
    const detail = squash(done.stderr?.slice(0, MAX_CHECK_DIAGNOSTIC));
    return skipped(detail ? `${status}: ${detail}` : status);
  }
  // `ls` prints names; with the folder in front, each is a path like any other line.
  const listed = listing?.replace(/\/$/, '');
  const inScope = new Set(scope.files);
  const lines = done.stdout
    .split('\n')
    .filter(squash)
    .map((line) => (listed ? `${listed}/${line}` : line))
    .filter((line) => {
      const path = line.match(/^([^:\s]+)/)?.[1];
      return !tracked.has(path) || inScope.has(path);
    });
  const output = check.expectsNothing ? 'output' : 'listing';
  const result = lines.length === 0 && check.expectsNothing ? 'as stated' : output;
  const note = lines.length > MAX_CHECK_LINES ? `first ${MAX_CHECK_LINES} of ${lines.length}` : '';
  return { ...base, result, note, lines: lines.slice(0, MAX_CHECK_LINES) };
}

function writePreparedFile(path, contents) {
  const temporary = `${path}.${randomUUID()}`;
  try {
    writeFileSync(temporary, contents);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function archiveReview(runDir) {
  const sections = join(runDir, 'sections');
  const reports = ['findings.json', 'report.md', 'verify.json', 'unclear.md'];
  const present = reports.filter((file) => existsSync(join(runDir, file)));
  const hasSections = existsSync(sections) && readdirSync(sections).length > 0;
  if (!hasSections && present.length === 0) return;
  const archive = join(runDir, 'previous-reviews', randomUUID());
  mkdirSync(archive, { recursive: true });
  if (hasSections) renameSync(sections, join(archive, 'sections'));
  for (const file of present) renameSync(join(runDir, file), join(archive, file));
  return archive;
}

function prepare(runDir) {
  const run = readRun(runDir);
  const { sections } = parseChecklist();
  const unknown = run.sections.filter((slug) => !sections.some((section) => section.slug === slug));
  if (unknown.length > 0) fail(unknown.map((slug) => `run.json: no section "${slug}"`));
  const { snapshot: scope, tracked, fork } = scopeSnapshot(run, sections);
  const results = new Map(run.sections.map((slug) => {
    const section = sections.find((candidate) => candidate.slug === slug);
    const checks = section.checks.map((check) => runCheck(check, run, scope, tracked, fork));
    return [fileOf(slug), `${JSON.stringify(checks, null, 2)}\n`];
  }));
  requireSnapshot(scope, scopeSnapshot(readRun(runDir), sections).snapshot);

  // The manifest is the last file published. It binds the checks even if another preparation
  // publishes at the same time or is interrupted partway through.
  const checks = Object.fromEntries([...results].map(([file, text]) => [file, hash(text)]));
  const filesPath = join(runDir, 'files.json');
  const snapshot = { ...scope, checks };
  const generation = hash(JSON.stringify(snapshot));
  const prepared = `${JSON.stringify({ ...snapshot, generation }, null, 2)}\n`;
  const changed = !existsSync(filesPath) || readFileSync(filesPath, 'utf8') !== prepared;
  const archive = changed && archiveReview(runDir);
  mkdirSync(join(runDir, 'checks'), { recursive: true });
  mkdirSync(join(runDir, 'sections'), { recursive: true });
  for (const [file, text] of results) writePreparedFile(join(runDir, 'checks', file), text);
  writePreparedFile(filesPath, prepared);
  if (archive) console.log(`Previous review saved at ${archive}.`);
  console.log(
    `${scope.files.length} file(s) in scope, ${scope.excluded} left out by default. ` +
      `Wrote ${filesPath} and ${run.sections.length} check file(s).`
  );
}

/** Locate each copy of a quote and fingerprint nearby preceding lines that can identify it. */
function quoteLocations(fileText, code, fileHash) {
  const quoted = code.split('\n').map(squash).filter(Boolean);
  if (quoted.length === 0) return [];
  const lines = fileText
    .split('\n')
    .map((text, index) => ({ text: squash(text), line: index + 1 }))
    .filter((entry) => entry.text);
  const hits = [];
  lines.forEach(({ line }, at) => {
    if (!quoted.every((part, offset) => lines[at + offset]?.text.includes(part))) return;
    const preceding = lines.slice(Math.max(0, at - 4), at)
      .filter((entry) => entry.line >= line - 4 && /\w/.test(entry.text));
    const anchors = [...new Set(preceding.map((entry) => hash(entry.text).slice(0, 12)))];
    hits.push({ line, context: { file: fileHash, anchors } });
  });
  for (const hit of hits) hit.context.copies = hits.length;
  return hits;
}

function nearestLocation(hits, line) {
  const wanted = Number.isInteger(line) ? line : hits[0]?.line;
  return hits.reduce(
    (best, hit) => (!best || Math.abs(hit.line - wanted) < Math.abs(best.line - wanted) ? hit : best),
    null
  );
}

/**
 * The item and quote digest keep a single finding's key across renames. A previous report can
 * reserve keys for repeated quotes, so a resolved copy never supplies a surviving copy's key.
 */
function assignKeys(entries, used = new Set()) {
  const next = new Map();
  for (const entry of entries) {
    if (entry.key) continue;
    const base = `${entry.item}:${hash(squash(entry.code) || squash(entry.observed)).slice(0, 8)}`;
    let count = next.get(base) ?? 1;
    let key;
    do {
      key = count === 1 ? base : `${base}:${count}`;
      count += 1;
    } while (used.has(key));
    next.set(base, count);
    used.add(key);
    entry.key = key;
  }
}

function contextScore(old, current) {
  if (!old.context || !current.context) return 0;
  if (old.context.file === current.context.file) return old.line === current.line ? 2 : 0;
  // Shared anchors are competing evidence. The number or proximity of matches cannot decide
  // which copy survived when more than one earlier location shares an anchor.
  const anchors = ({ context }) => context.anchors ?? [context.anchor ?? context.before?.[0]].filter(Boolean);
  return anchors(old).some((anchor) => anchors(current).includes(anchor)) ? 1 : 0;
}

/** Pair copies only when the evidence points uniquely to each other. */
function matchLocations(before, after) {
  if (before.length === 1 && after.length === 1 && (before[0].context?.copies ?? 1) === 1) {
    return new Map([[before[0], after[0]]]);
  }
  function bestMatch(entry, candidates, scoreFor) {
    let best;
    let highest = 0;
    for (const candidate of candidates) {
      const score = scoreFor(entry, candidate);
      if (score === highest) best = undefined;
      if (score > highest) {
        best = candidate;
        highest = score;
      }
    }
    return best;
  }
  const reverse = new Map(after.map((entry) => [
    entry, bestMatch(entry, before, (current, old) => contextScore(old, current)),
  ]));
  const matches = new Map();
  for (const old of before) {
    const current = bestMatch(old, after, contextScore);
    if (current && reverse.get(current) === old) matches.set(old, current);
  }
  return matches;
}

const findingSignature = (entry) =>
  JSON.stringify([entry.item, squash(entry.code), squash(entry.code) ? '' : squash(entry.observed)]);
const findingAtPath = (entry) => JSON.stringify([entry.path, findingSignature(entry)]);
const findingInSource = (entry) => JSON.stringify([entry.context?.file, entry.line, findingSignature(entry)]);

/** Git can identify a changed destination when the earlier finding read the committed source. */
function renamedPaths(run, previous, oldEntries) {
  const commit = previous?.commit;
  const paths = new Map();
  if (previous?.root !== run.root || !/^[0-9a-f]{7,64}$/.test(commit ?? '')) return paths;
  const options = { cwd: run.root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 };
  const diff = spawnSync('git', ['diff', '--name-status', '-z', '--relative', '-M', commit, '--'], options);
  if (diff.status !== 0) return paths;
  const candidates = Map.groupBy(oldEntries, (entry) => entry.path);
  const fields = diff.stdout.toString('utf8').split('\0');
  for (let at = 0; at < fields.length - 1;) {
    const status = fields[at++];
    const path = fields[at++];
    if (!/^[RC]/.test(status)) continue;
    const destination = fields[at++];
    if (!status.startsWith('R') || !candidates.has(path)) continue;
    const blob = spawnSync('git', ['show', `${commit}:./${path}`], options);
    if (blob.status !== 0) continue;
    const digest = hash(blob.stdout);
    if (candidates.get(path).every((entry) => entry.context?.file === digest)) paths.set(path, destination);
  }
  return paths;
}

function reconcileFindings(before, findings, run, scope, inScope, locations, previous) {
  const matched = new Set();
  const carried = new Set();
  const resolved = new Set();
  const folder = !run.folder || run.folder === '.' ? '' : `${run.folder.replace(/\/$/, '')}/`;
  const pathRemoved = (path) => path.startsWith(folder) && pathMissing(run.root, path);
  const keepKey = (old, current) => {
    current.key = old.key;
    carried.add(old);
    matched.add(current);
  };

  function pairFindings(oldEntries, current) {
    for (const old of oldEntries) {
      const exact = current.find((entry) => !matched.has(entry) && entry.item_text === old.item_text);
      if (exact) keepKey(old, exact);
    }
    const earlier = oldEntries.filter((entry) => !carried.has(entry));
    const later = current.filter((entry) => !matched.has(entry));
    if (earlier.length === 1 && later.length === 1) keepKey(earlier[0], later[0]);
  }

  // A unique unchanged file can move even if a different file now uses its old name.
  const bySource = Map.groupBy(before.filter((entry) => entry.context?.file), findingInSource);
  const currentSources = Map.groupBy(findings.filter((entry) => entry.context?.file), findingInSource);
  for (const [source, oldEntries] of bySource) {
    const current = currentSources.get(source) ?? [];
    const origins = new Set(oldEntries.map((entry) => entry.path));
    const paths = new Set(current.map((entry) => entry.path));
    if (origins.size !== 1 || paths.size !== 1) continue;
    const { path, context } = oldEntries[0];
    if (paths.has(path) || (!pathRemoved(path) && (!inScope.has(path) || scope.hashes[path] === context.file))) continue;
    pairFindings(oldEntries, current);
  }

  const removedFiles = [];
  const currentGroups = Map.groupBy(findings.filter((entry) => !matched.has(entry)), findingAtPath);
  for (const [group, oldEntries] of Map.groupBy(before.filter((entry) => !carried.has(entry)), findingAtPath)) {
    const { path, code } = oldEntries[0];
    if (!inScope.has(path)) {
      if (squash(code) && pathRemoved(path)) removedFiles.push(...oldEntries);
      continue;
    }
    const current = currentGroups.get(group) ?? [];
    if (!squash(code)) {
      pairFindings(oldEntries, current);
      for (const old of oldEntries) if (!carried.has(old)) resolved.add(old);
      continue;
    }
    const hits = locations(path, code);
    const oldByLine = Map.groupBy(oldEntries, (entry) => entry.line);
    const representatives = [...oldByLine.values()].map(([entry]) => entry);
    const pairs = matchLocations(representatives, hits);
    const currentByLine = Map.groupBy(current, (entry) => entry.line);
    for (const [old, hit] of pairs) {
      const past = oldByLine.get(old.line);
      const live = currentByLine.get(hit.line) ?? [];
      pairFindings(past, live);
      if (!scope.changed && live.every((entry) => matched.has(entry))) {
        for (const entry of past) if (!carried.has(entry)) resolved.add(entry);
      }
    }
    // A diff omits still-present quotes on unchanged lines. Only an absent copy is resolved.
    // If surviving hits cannot be assigned uniquely, keep their earlier findings unresolved.
    const allAccountedFor = scope.changed
      ? pairs.size === hits.length
      : current.every((entry) => matched.has(entry));
    if (allAccountedFor) {
      for (const old of representatives) {
        if (!pairs.has(old)) {
          for (const entry of oldByLine.get(old.line)) resolved.add(entry);
        }
      }
    }
  }

  const renames = removedFiles.length > 0 ? renamedPaths(run, previous, removedFiles) : new Map();
  // Earlier reports may lack source hashes. Preserve unique legacy matches for moved files.
  const unpaired = Map.groupBy(findings.filter((entry) => !matched.has(entry)), findingSignature);
  for (const [signature, oldEntries] of Map.groupBy(removedFiles, findingSignature)) {
    const current = unpaired.get(signature) ?? [];
    const old = oldEntries[0];
    const moved = current[0];
    const uniqueRename = oldEntries.length === 1 && current.length === 1
      && old.context?.copies === 1 && moved.context?.copies === 1 && renames.get(old.path) === moved.path;
    const legacy = oldEntries.every((entry) => !entry.context);
    const pairs = uniqueRename || legacy ? matchLocations(oldEntries, current) : new Map();
    for (const [old, entry] of pairs) keepKey(old, entry);
    if (pairs.size === current.length) {
      for (const old of oldEntries) {
        if (!pairs.has(old)) resolved.add(old);
      }
    }
  }

  return before.filter((entry) => resolved.has(entry));
}

function visibleMarkdownLines(text) {
  let fence = null;
  return text.split('\n').map((line) => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = null;
      }
      return '';
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1];
      return '';
    }
    return line;
  });
}

/**
 * Reads the departures list of a run. Returns a function that says what is wrong with a departure
 * number on a finding of an item, or '' when a numbered entry of the list covers it.
 */
function departureCheck(run) {
  let text = null;
  if (run.departures) {
    const [top] = git(run.root, ['rev-parse', '--show-toplevel']);
    const path = resolve(top, run.departures);
    if (existsSync(path)) text = readFileSync(path, 'utf8');
    // The repository's own configuration may say which heading of the file the list is under.
    const config = join(top, 'conventions.config.json');
    const named = existsSync(config) ? (JSON.parse(readFileSync(config, 'utf8')).departures ?? {}) : {};
    if (text !== null) {
      let lines = visibleMarkdownLines(text);
      if (named.heading && (named.file ?? 'DECISIONS.md') === run.departures) {
        const heading = (line) => line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/);
        const headingText = (match) => (match?.[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
        const start = lines.findIndex((line) => headingText(heading(line)) === named.heading);
        if (start !== -1) {
          const level = heading(lines[start])[1].length;
          const length = lines.slice(start + 1).findIndex((line) => heading(line)?.[1].length <= level);
          lines = lines.slice(start + 1, length === -1 ? undefined : start + 1 + length);
        }
      }
      text = lines.join('\n');
    }
  }
  return (number, item) => {
    if (!Number.isInteger(number)) return '"departure" is the number of an entry, as an integer, or null';
    if (!run.departures) return 'it carries a departure number, and run.json names no departures list';
    if (text === null) return `the departures list "${run.departures}" does not exist`;
    const entries = [...text.matchAll(new RegExp(`^${number}\\. (.*)$`, 'gm'))];
    if (entries.length === 0) return `"${run.departures}" has no entry numbered ${number}`;
    if (entries.length > 1) {
      return `"${run.departures}" has more than one entry numbered ${number}; set "departures.heading" in conventions.config.json`;
    }
    if (item.tier === 'Law' && !ALIGNING.test(entries[0][1])) {
      return `the item is a law, so entry ${number} must be marked **Aligning** and name an issue`;
    }
    return '';
  };
}

function build(runDir, previousPath) {
  const errors = [];
  const { draft, sections } = parseChecklist();
  const run = readRun(runDir);
  const filesPath = join(runDir, 'files.json');
  const scope = readJson(filesPath, errors);
  if (!scope) fail([...errors, 'Run "prepare" before "build".']);
  requireSnapshot(scope, scopeSnapshot(run, sections).snapshot);
  const { generation, ...snapshot } = scope;
  if (!scope.checks || generation !== hash(JSON.stringify(snapshot))) {
    fail(['files.json: no valid preparation generation. Run "prepare" again.']);
  }
  const inScope = new Set(scope.files);
  const departureProblem = departureCheck(run);
  const wholeRoot = run.scope === 'both' && !run.diff && (!run.folder || run.folder === '.');
  const cachedText = new Map();
  const locations = (path, code) => {
    if (!cachedText.has(path)) cachedText.set(path, readFileSync(join(run.root, path), 'utf8'));
    return quoteLocations(cachedText.get(path), code, scope.hashes[path]);
  };

  const findings = [];
  const rejected = [];
  const toVerify = [];
  const coverage = [];
  for (const slug of run.sections) {
    const section = sections.find((candidate) => candidate.slug === slug);
    if (!section) {
      errors.push(`run.json: no section "${slug}" in the checklist`);
      continue;
    }
    const file = join(runDir, 'sections', fileOf(slug));
    const record = readJson(file, errors);
    const checkFile = fileOf(slug);
    const checks = readJson(join(runDir, 'checks', checkFile), errors, scope.checks[checkFile] ?? null);
    if (!record || !checks) continue;
    const say = (message) => errors.push(`${file}: ${message}`);
    if (record.generation !== generation) {
      say('record generation does not match files.json. Review the current preparation again.');
      continue;
    }
    if (!squash(record.reviewer)) say('"reviewer" is missing: the name of the agent that wrote this');
    if (record.checks) say('"checks" is not yours to write: the script records the checks');
    const results = new Map((record.items ?? []).map((entry) => [entry.item, entry]));
    const live = new Map();
    const seen = new Set();
    const read = new Set(record.files_read ?? []);
    if (read.size === 0 && (record.items ?? []).some((entry) => entry.result !== 'n/a')) {
      say('"files_read" is empty although an item has a result other than n/a');
    }

    for (const entry of record.unclear ?? []) {
      const item = section.items.find((candidate) => candidate.id === entry.item);
      if (!item) {
        say(`unclear names ${entry.item}, which is not an item of this section`);
        continue;
      }
      if (!squash(entry.question).endsWith('?')) {
        say(`${entry.item}: an unclear case is one question, ending in "?", with no answer proposed`);
      }
      const missing = citedBy(item, sections).filter((cited) => !(entry.read ?? []).includes(cited.id));
      if (!Array.isArray(entry.read) || missing.length > 0) {
        say(
          `${entry.item}: "read" must list the items read before asking` +
            (missing.length > 0 ? `; it cites ${missing.map((cited) => cited.id).join(', ')}` : '') +
            `. Run "item ${entry.item}" to read them`
        );
      }
    }

    for (const [index, finding] of (record.findings ?? []).entries()) {
      const item = section.items.find((candidate) => candidate.id === finding.item);
      if (!item) {
        say(`finding names ${finding.item}, which is not an item of this section`);
        continue;
      }
      const where = `${finding.item} at ${finding.path}`;
      // A finding with no code is about something absent, which may be the file itself.
      const absent = !squash(finding.code);
      const known = inScope.has(finding.path);
      if (!finding.path) say(`${finding.item}: finding has no path`);
      else if ((known || !absent) && !read.has(finding.path)) say(`${where}: the file is not in "files_read"`);
      else if (!known && absent && existsSync(resolve(run.root, finding.path))) {
        say(`${where}: the file exists and is not in files.json, so it is not in this review`);
      } else if (!known && absent && !wholeRoot) {
        say(`${where}: a missing file is a finding only in a review of the whole root (scope both, folder ".", no diff)`);
      }
      if ((finding.departure ?? null) !== null) {
        const problem = departureProblem(finding.departure, item);
        if (problem) say(`${where}: ${problem}`);
      }
      if (!squash(finding.sentence) || !squash(item.text).includes(squash(finding.sentence))) {
        say(`${where}: "sentence" is not a quote from the item`);
      }
      let line = null;
      let context;
      if (!absent) {
        const path = resolve(run.root, finding.path ?? '');
        if (!inScope.has(finding.path)) {
          say(`${where}: the file is not in files.json, so it is not in this review`);
        } else if (!existsSync(path)) say(`${where}: the file does not exist under the root`);
        else {
          const hit = nearestLocation(locations(finding.path, finding.code), finding.line);
          line = hit?.line ?? null;
          context = hit?.context;
          const ranges = scope.changed?.[finding.path];
          if (line === null) say(`${where}: the first line of "code" is not in the file`);
          else if (ranges && !ranges.some(([first, last]) => line >= first && line <= last)) {
            say(`${where}: line ${line} is not a line the diff changed`);
          }
        }
      } else if (!squash(finding.observed)) {
        say(`${where}: a finding with no "code" needs "observed"`);
      }
      // The same sentence of the same item at the same place is one finding, however often it is written.
      const place = [item.id, finding.path, line ?? squash(finding.observed), squash(finding.sentence)].join('|');
      if (seen.has(place)) continue;
      seen.add(place);
      const judged = typeof finding.verified === 'boolean';
      if (judged && finding.verify_generation !== generation) {
        say(`${where}: verdict generation does not match files.json. Verify the current preparation again.`);
      }
      if (judged && (!squash(finding.verifier) || finding.verifier === record.reviewer)) {
        say(`${where}: "verifier" must name an agent other than the reviewer`);
      }
      if (judged && !squash(finding.verify_note)) {
        say(`${where}: a verdict needs "verify_note", the line that says what the code does`);
      }
      const entry = {
        item: item.id,
        tier: item.tier.toLowerCase(),
        section: slug,
        path: finding.path,
        line,
        item_text: squash(finding.sentence),
        code: finding.code ?? '',
        context,
        observed: squash(finding.observed),
        pattern: `adonisjs/cookbook.md, item ${item.id}`,
        verified: judged ? finding.verified : null,
        verify_note: squash(finding.verify_note),
        departure: finding.departure ?? null,
      };
      if (finding.verified === false) {
        rejected.push(entry);
        continue;
      }
      if (entry.departure === null && entry.verified === null) {
        toVerify.push({
          generation,
          section_file: file,
          index,
          item: item.id,
          item_full_text: item.text,
          sentence: entry.item_text,
          path: entry.path,
          line,
          code: entry.code,
          // What is absent cannot be quoted, so the verifier is told what to look for.
          ...(absent ? { observed: entry.observed } : {}),
        });
      }
      findings.push(entry);
      live.set(item.id, [...(live.get(item.id) ?? []), entry]);
    }

    for (const entry of record.items ?? []) {
      if (!section.items.some((item) => item.id === entry.item)) {
        say(`${entry.item} is not an item of this section`);
      }
    }
    const rows = [];
    for (const item of section.items) {
      const result = results.get(item.id);
      if (!result) {
        say(`${item.id} has no result`);
        continue;
      }
      if (!RESULTS.includes(result.result)) {
        say(`${item.id}: result must be one of ${RESULTS.join(', ')}`);
        continue;
      }
      const open = (live.get(item.id) ?? []).filter((entry) => entry.departure === null);
      const covered = (live.get(item.id) ?? []).filter((entry) => entry.departure !== null);
      const raised = (record.findings ?? []).filter((finding) => finding.item === item.id).length;
      let outcome = result.result;
      let reason = squash(result.reason);
      if (outcome === 'n/a' && !reason) say(`${item.id}: n/a needs a reason`);
      if (outcome === 'unclear' && !(record.unclear ?? []).some((entry) => entry.item === item.id)) {
        say(`${item.id}: an unclear result needs an unclear case for the item`);
      }
      if (['pass', 'n/a', 'unclear'].includes(outcome) && raised > 0) {
        say(`${item.id}: result is ${outcome} but it has findings`);
      }
      if (item.tier === 'Guideline' && raised > 1) {
        say(`${item.id}: a guideline is noted once; it has ${raised} findings`);
      }
      if (outcome === 'departure' && (covered.length === 0 || open.length > 0)) {
        say(`${item.id}: a departure result needs every finding to carry a departure number`);
      }
      if (outcome === 'fail' && raised === 0) say(`${item.id}: a fail needs at least one finding`);
      const printed = checks
        .filter((check) => check.items.includes(item.id) && check.result === 'output')
        .reduce((count, check) => count + check.lines.length, 0);
      if (outcome === 'pass' && printed > 0 && !reason) {
        say(`${item.id}: it passes while its check printed ${printed} line(s); give the reason`);
      }
      if (outcome === 'fail' && raised > 0 && open.length === 0) {
        outcome = covered.length > 0 ? 'departure' : 'pass';
        reason = covered.length > 0 ? reason : 'every finding was rejected in the second pass';
      }
      if (outcome === 'departure') {
        reason = `departure ${[...new Set(covered.map((entry) => entry.departure))].join(', ')}`;
      }
      rows.push({ item: item.id, tier: item.tier.toLowerCase(), result: outcome, reason });
    }
    coverage.push({
      section: slug,
      reviewer: record.reviewer,
      files_read: (record.files_read ?? []).filter((path) => inScope.has(path)),
      checks: checks.map(({ lines, ...check }) => ({ ...check, printed: lines.length })),
      unclear: record.unclear ?? [],
      items: rows,
    });
  }
  if (errors.length > 0) fail(errors);

  const previous = previousPath ? readJson(previousPath, errors) : null;
  if (errors.length > 0) fail(errors);
  const oldFindings = previous?.findings ?? [];
  const reviewed = new Set(coverage.flatMap((section) => section.items.map((row) => row.item)));
  const relevant = oldFindings.filter((entry) => run.sections.includes(entry.section) && reviewed.has(entry.item));
  const resolved = reconcileFindings(relevant, findings, run, scope, inScope, locations, previous?.run);
  assignKeys(findings, new Set(oldFindings.map((entry) => entry.key)));
  assignKeys(rejected);

  const open = findings.filter((entry) => entry.departure === null);
  const count = (tier) => open.filter((entry) => entry.tier === tier).length;
  const summary = {
    laws: count('law'),
    rules: count('rule'),
    guidelines: count('guideline'),
    items_failed: new Set(open.map((entry) => entry.item)).size,
    places: new Set(open.map((entry) => `${entry.path}:${entry.line ?? ''}`)).size,
    covered_by_departure: findings.length - open.length,
    rejected: rejected.length,
    not_verified: toVerify.length,
    resolved: resolved.length,
    files_in_scope: scope.files.length,
    files_left_out: scope.excluded,
  };
  const unclear = coverage.flatMap((section) => section.unclear);
  const output = { checklist: draft, run: { ...run, commit: scope.head }, summary, findings, rejected, resolved, coverage };
  requireSnapshot(scope, scopeSnapshot(readRun(runDir), sections).snapshot);
  const latest = readJson(filesPath, errors);
  if (errors.length > 0) fail(errors);
  if (JSON.stringify(scope) !== JSON.stringify(latest)) {
    fail(['files.json: the prepared scope changed during "build". Run "build" again.']);
  }
  writeFileSync(join(runDir, 'findings.json'), `${JSON.stringify(output, null, 2)}\n`);
  writeFileSync(join(runDir, 'report.md'), renderReport(output));
  writeOrRemove(join(runDir, 'verify.json'), toVerify, JSON.stringify(toVerify, null, 2));
  writeOrRemove(join(runDir, 'unclear.md'), unclear, renderUnclear(draft, unclear));
  console.log(
    `${summary.laws} law, ${summary.rules} rule, ${summary.guidelines} guideline findings; ` +
      `${summary.not_verified} not verified; ${unclear.length} unclear. ` +
      `Wrote ${join(runDir, 'report.md')}`
  );
}

function writeOrRemove(path, entries, text) {
  if (entries.length > 0) writeFileSync(path, `${text}\n`);
  else rmSync(path, { force: true });
}

/** The body of an issue that proposes the wording changes a review showed are needed. */
function renderUnclear(draft, unclear) {
  const out = [
    `A review against the checklist (${draft}) met cases the wording of these items does not decide.`,
    'Each needs one sentence added to the item, or a decision that the item does not cover the case.',
    '',
  ];
  for (const item of [...new Set(unclear.map((entry) => entry.item))]) {
    out.push(`## ${item}`, '');
    for (const entry of unclear.filter((candidate) => candidate.item === item)) {
      out.push(`- ${squash(entry.question)}${entry.path ? ` (seen in \`${entry.path}\`)` : ''}`);
    }
    out.push('');
  }
  return out.join('\n').trimEnd();
}

function renderReport({ checklist, run, summary, findings, resolved, coverage }) {
  const out = [
    '# AdonisJS conventions review',
    '',
    `- Checklist: ${checklist}`,
    `- Root: \`${run.root}\`${run.commit ? ` at \`${run.commit}\`` : ''}`,
    `- Folder: \`${run.folder ?? '.'}\`, scope: ${run.scope}, kind: ${run.kind}`,
    `- Reviewed: ${run.diff ? `the lines changed against \`${run.diff}\`` : 'every tracked file'}, ` +
      `${summary.files_in_scope} file(s); ${summary.files_left_out} left out by default`,
    `- Departures list: ${run.departures ? `\`${run.departures}\`` : 'none read'}`,
    `- Reviewer model: ${run.model ?? 'not stated'}`,
    `- Findings: ${summary.laws} law, ${summary.rules} rule, ${summary.guidelines} guideline; ` +
      `${summary.covered_by_departure} covered by a departure; ${summary.rejected} rejected in ` +
      `the second pass; ${summary.not_verified} not verified`,
    `- These are ${summary.items_failed} item(s) failing at ${summary.places} place(s). A place two ` +
      `items cover is one finding for each`,
    '- A tier says what a failed item does to a merge. It is not the severity of a defect',
    '',
  ];
  const open = findings.filter((entry) => entry.departure === null);
  for (const tier of TIERS) {
    const rows = open.filter((entry) => entry.tier === tier.toLowerCase());
    if (rows.length === 0) continue;
    out.push(`## ${tier} findings`, '', '| Item | Where | What was found |', '| --- | --- | --- |');
    for (const entry of rows) {
      const where = entry.line ? `${entry.path}:${entry.line}` : entry.path;
      const quote = entry.code.split('\n').find((line) => squash(line));
      const found = [quote ? `\`${cell(quote)}\`` : '', cell(entry.observed)]
        .filter(Boolean)
        .join(' ');
      out.push(
        `| ${entry.item} | \`${where}\` | ${found}${entry.verified === null ? ' (not verified)' : ''} |`
      );
    }
    out.push('');
  }
  if (open.length === 0) out.push('## Findings', '', 'None.', '');
  const covered = findings.filter((entry) => entry.departure !== null);
  if (covered.length > 0) {
    out.push('## Covered by a departure', '', '| Item | Where | Departure |', '| --- | --- | --- |');
    for (const entry of covered) {
      const where = entry.line ? `${entry.path}:${entry.line}` : entry.path;
      out.push(`| ${entry.item} | \`${where}\` | ${entry.departure} |`);
    }
    out.push('');
  }
  if (resolved.length > 0) {
    out.push('## Resolved since the previous run', '');
    for (const entry of resolved) {
      const where = entry.line ? `${entry.path}:${entry.line}` : entry.path;
      out.push(`- ${entry.item} \`${where}\``);
    }
    out.push('');
  }
  const unclear = coverage.flatMap((section) => section.unclear);
  if (unclear.length > 0) {
    out.push('## Items whose wording did not decide a case', '');
    for (const entry of unclear) {
      out.push(`- ${entry.item} \`${entry.path ?? ''}\`: ${squash(entry.question)}`);
    }
    out.push('');
  }
  out.push('## Coverage', '');
  for (const section of coverage) {
    out.push(`### ${section.section}`, '', `Files read: ${section.files_read.length}`, '');
    for (const check of section.checks) {
      const detail = ['output', 'listing'].includes(check.result) ? `, ${check.printed} line(s)` : '';
      const note = check.note ? ` (${cell(check.note)})` : '';
      out.push(`- Check ${cell(check.check)}: ${check.result}${detail}${note}`);
    }
    if (section.checks.length > 0) out.push('');
    out.push('| Item | Tier | Result | Reason |', '| --- | --- | --- | --- |');
    for (const row of section.items) {
      out.push(`| ${row.item} | ${row.tier} | ${row.result} | ${cell(row.reason)} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

const [command, ...args] = process.argv.slice(2);
if (command === 'list') {
  const { draft, sections } = parseChecklist();
  console.error(draft);
  for (const section of sections) {
    if (args[0] && !section.kinds.includes(args[0])) continue;
    console.log(`${section.slug}\t${section.items.length} items\t${section.when}`);
  }
} else if (command === 'section' && args[0]) {
  const section = parseChecklist().sections.find((candidate) => candidate.slug === args[0]);
  if (!section) fail([`No section "${args[0]}". Run "list" for the slugs.`]);
  // `prepare` ran the checks it can: a reviewer who reruns one does it from the wrong folder.
  const text = section.text.join('\n').trim();
  const heading =
    'Mechanical checks (the checks file has the output of each one the script ran, and marks the others `not run`; run none):';
  console.log(
    section.checks.length > 0
      ? text.replace(/^Mechanical checks:$/m, heading)
      : text.replace(/^Mechanical checks:\n+/m, '')
  );
  if (section.partly.length > 0) {
    console.log(
      `\nChecked in part by \`check-conventions\`: ${section.partly.join(', ')}. Report only what a script cannot see in the files.`
    );
  }
  if (section.checked.length > 0) {
    console.log(
      `\nNot reviewed here: ${section.checked.map((item) => item.id).join(', ')}. The \`lint\` script or \`check-conventions\` decides them.`
    );
  }
} else if (command === 'item' && args[0]) {
  const { sections } = parseChecklist();
  const item = sections.flatMap((section) => [...section.items, ...section.checked]).find((candidate) => candidate.id === args[0]);
  if (!item) fail([`No item "${args[0]}".`]);
  console.log(`${item.id} (${item.tier}) ${item.text}\n\nCookbook: ${cookbookEntry(item.id) || 'no entry'}`);
  for (const cited of citedBy(item, sections)) {
    console.log(`\nCited: ${cited.id} (${cited.tier}) ${cited.text}`);
  }
} else if (command === 'prepare' && args[0]) {
  prepare(resolve(args[0]));
} else if (command === 'build' && args[0]) {
  const flag = args.indexOf('--previous');
  build(resolve(args[0]), flag === -1 ? null : args[flag + 1]);
} else {
  fail([
    'Usage: report.mjs list [application|package|frontend] | section <slug> | item <id> | prepare <run-dir> | build <run-dir> [--previous <findings.json>]',
  ]);
}
