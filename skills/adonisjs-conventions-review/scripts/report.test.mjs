import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./report.mjs', import.meta.url));
const runReport = (args, env = process.env) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });
const report = (...args) => runReport(args);
const SECTION = 'applications/controllers';
const CONTROLLER = 'app/controllers/posts_controller.ts';
const ITEMS = ['CTL-1', 'CTL-2', 'CTL-3', 'CTL-6', 'CTL-7', 'CTL-8', 'CTL-9', 'CTL-10'];
const SENTENCE = 'A controller does not catch an exception to answer with an error';

/** A scratch application, committed, with a run folder beside it. */
function scratch(run = {}) {
  const root = mkdtempSync(join(tmpdir(), 'review-'));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write(CONTROLLER, 'export default class PostsController {\n  try {\n    return ctx\n  }\n}\n');
  write('examples/app/controllers/demo_controller.ts', '  try {}\n');
  write('build/app/controllers/built_controller.ts', '  try {}\n');
  write('user-stories/sign_in.md', 'try {\n');
  write('public/index.html', '<p>try {</p>\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  const runDir = mkdtempSync(join(tmpdir(), 'review-run-'));
  const settings = { root, folder: '.', kind: 'application', scope: 'both', sections: [SECTION], ...run };
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(settings));
  return { root, runDir, write, git, clean: () => [root, runDir].forEach((dir) => rmSync(dir, { recursive: true })) };
}

/** A record that fails CTL-6 on the scratch controller and passes the rest. */
function record(overrides = {}) {
  return {
    reviewer: 'reviewer-a',
    files_read: [CONTROLLER],
    items: ITEMS.map((item) => ({ item, result: item === 'CTL-6' ? 'fail' : 'pass' })),
    findings: [{ item: 'CTL-6', path: CONTROLLER, line: 9, sentence: SENTENCE, code: '  try {' }],
    ...overrides,
  };
}

const writeRecord = (runDir, value) => {
  const { generation } = readOut(runDir, 'files.json');
  const findings = value.findings.map((entry) => typeof entry.verified === 'boolean'
    ? { verify_generation: generation, ...entry }
    : entry);
  writeFileSync(join(runDir, 'sections', 'applications--controllers.json'), JSON.stringify({ generation, ...value, findings }));
};
const readOut = (runDir, name) => JSON.parse(readFileSync(join(runDir, name), 'utf8'));
function assertSnapshot(run, files, excluded, changed = null) {
  const snapshot = readOut(run.runDir, 'files.json');
  assert.deepEqual(Object.keys(snapshot.hashes), files);
  for (const file of files) {
    assert.equal(snapshot.hashes[file], createHash('sha256').update(readFileSync(join(run.root, file))).digest('hex'));
  }
  assert.deepEqual(snapshot.files, files);
  assert.equal(snapshot.excluded, excluded);
  assert.deepEqual(snapshot.changed, changed);
  assert.equal(snapshot.head, run.git('rev-parse', 'HEAD').toString().trim());
  assert.match(snapshot.review, /^[0-9a-f]{64}$/);
}

test('prepare leaves example and output folders out, and takes them back by name', () => {
  const run = scratch();
  try {
    assert.equal(report('prepare', run.runDir).status, 0);
    assertSnapshot(run, [CONTROLLER], 4);
    const [check] = readOut(run.runDir, 'checks/applications--controllers.json');
    assert.deepEqual(check.items, ['CTL-6']);
    assert.equal(check.result, 'output');
    assert.deepEqual(check.lines, [`${CONTROLLER}:2:  try {`]);
    writeFileSync(join(run.runDir, 'run.json'), JSON.stringify({ ...readOut(run.runDir, 'run.json'), include: ['examples/'] }));
    report('prepare', run.runDir);
    assert.equal(readOut(run.runDir, 'files.json').files.length, 2);
  } finally {
    run.clean();
  }
});

test('build corrects the line, asks for verification and then counts a verified finding', () => {
  const run = scratch();
  try {
    report('prepare', run.runDir);
    writeRecord(run.runDir, record());
    const first = report('build', run.runDir);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /1 law, 0 rule, 0 guideline findings; 1 not verified/);
    const [entry] = readOut(run.runDir, 'verify.json');
    assert.equal(entry.line, 2);
    assert.equal(entry.observed, undefined);
    const verified = record();
    Object.assign(verified.findings[0], { verified: true, verifier: 'verifier-b', verify_note: 'takes ctx whole' });
    writeRecord(run.runDir, verified);
    assert.match(report('build', run.runDir).stdout, /0 not verified/);
    assert.match(readFileSync(join(run.runDir, 'report.md'), 'utf8'), /1 item\(s\) failing at 1 place\(s\)/);
    assert.equal(existsSync(join(run.runDir, 'verify.json')), false);
    assert.equal(readOut(run.runDir, 'findings.json').findings[0].line, 2);
    assert.match(readOut(run.runDir, 'findings.json').findings[0].key, /^CTL-6:[0-9a-f]{8}$/);
  } finally {
    run.clean();
  }
});

test('build refuses records that break a rule of the review', () => {
  const run = scratch();
  const refused = (value, pattern) => {
    writeRecord(run.runDir, value);
    const result = report('build', run.runDir);
    assert.equal(result.status, 1, `expected a refusal matching ${pattern}`);
    assert.match(result.stderr, pattern);
  };
  try {
    report('prepare', run.runDir);
    const finding = record().findings[0];
    refused(record({ reviewer: '' }), /"reviewer" is missing/);
    refused(record({ checks: [] }), /the script records the checks/);
    refused(record({ items: record().items.slice(1) }), /CTL-1 has no result/);
    refused(record({ findings: [] }), /CTL-6: a fail needs at least one finding/);
    refused(record({ findings: [{ ...finding, sentence: 'made up' }] }), /not a quote from the item/);
    refused(record({ findings: [{ ...finding, code: 'not there' }] }), /is not in the file/);
    refused(
      record({ findings: [{ ...finding, code: `${finding.code}\n    return nothing` }] }),
      /is not in the file/
    );
    refused(record({ files_read: [] }), /"files_read" is empty/);
    refused(record({ files_read: ['other.ts'] }), /the file is not in "files_read"/);
    refused(
      record({ findings: [{ ...finding, path: 'examples/app/controllers/demo_controller.ts' }] }),
      /not in files\.json/
    );
    refused(
      record({ findings: [{ ...finding, verified: true, verifier: 'reviewer-a' }] }),
      /"verifier" must name an agent other than the reviewer/
    );
    refused(
      record({ findings: [{ ...finding, verified: true, verifier: 'verifier-b' }] }),
      /a verdict needs "verify_note"/
    );
    refused(
      record({ items: ITEMS.map((item) => ({ item, result: 'pass' })), findings: [] }),
      /CTL-6: it passes while its check printed 1 line/
    );
    const twice = { item: 'CTL-1', path: CONTROLLER, sentence: 'A controller maps HTTP to the application', code: 'return ctx' };
    refused(
      record({
        items: ITEMS.map((item) => ({ item, result: ['CTL-1', 'CTL-6'].includes(item) ? 'fail' : 'pass' })),
        findings: [finding, twice, twice],
      }),
      /CTL-1: a guideline is noted once/
    );
  } finally {
    run.clean();
  }
});

test('with a diff, only changed files are in scope and a finding must be on a changed line', () => {
  const run = scratch({ diff: 'HEAD~1' });
  try {
    run.write('app/controllers/tags_controller.ts', 'export default class TagsController {\n  try {}\n}\n');
    run.git('add', '-A');
    run.git('commit', '-q', '-m', 'second');
    report('prepare', run.runDir);
    const tags = 'app/controllers/tags_controller.ts';
    assertSnapshot(run, [tags], 0, { [tags]: [[1, 3]] });
    writeRecord(run.runDir, record());
    assert.match(report('build', run.runDir).stderr, /not in files\.json/);
    const changed = record();
    changed.findings[0].path = tags;
    changed.files_read = [tags];
    writeRecord(run.runDir, changed);
    assert.equal(report('build', run.runDir).status, 0);
  } finally {
    run.clean();
  }
});

test('unclear cases become an issue body and a previous run lists what is resolved', () => {
  const run = scratch();
  try {
    report('prepare', run.runDir);
    writeRecord(run.runDir, record());
    report('build', run.runDir);
    const previous = join(run.runDir, 'previous.json');
    writeFileSync(previous, readFileSync(join(run.runDir, 'findings.json')));
    writeRecord(
      run.runDir,
      record({
        items: ITEMS.map((item) => ({ item, result: 'pass', reason: item === 'CTL-6' ? 'checked by hand' : '' })),
        findings: [],
        unclear: [{ item: 'CTL-7', path: CONTROLLER, question: 'Does this count?', read: [] }],
      })
    );
    const result = report('build', run.runDir, '--previous', previous);
    assert.match(result.stdout, /0 law.*1 unclear/);
    assert.match(readFileSync(join(run.runDir, 'unclear.md'), 'utf8'), /## CTL-7\n\n- Does this count\? \(seen in/);
    assert.equal(readOut(run.runDir, 'findings.json').resolved.length, 1);
  } finally {
    run.clean();
  }
});

test('item prints the cookbook entry and the items cited, and an unclear case must have read them', () => {
  const printed = report('item', 'CTL-8').stdout;
  assert.match(printed, /^CTL-8 \(Law\)/);
  assert.match(printed, /Cookbook: - \*\*CTL-8 \(F\)\*\*/);
  assert.match(printed, /Cited: IMP-6 \(Rule\)/);
  const run = scratch();
  try {
    report('prepare', run.runDir);
    const asked = (unclear) => {
      writeRecord(run.runDir, record({ unclear: [{ item: 'CTL-8', path: CONTROLLER, ...unclear }] }));
      return report('build', run.runDir);
    };
    assert.match(asked({ question: 'Is a singleton a service?', read: [] }).stderr, /it cites IMP-6/);
    assert.match(asked({ question: 'Treat it as injected.', read: ['IMP-6'] }).stderr, /one question, ending in "\?"/);
    assert.equal(asked({ question: 'Is a singleton a service?', read: ['IMP-6'] }).status, 0);
  } finally {
    run.clean();
  }
});

test('list prints slugs only, "all" leaves the tests section out of a code review', () => {
  const listed = report('list', 'application');
  assert.match(listed.stderr, /^Draft /);
  assert.ok(listed.stdout.split('\n').filter(Boolean).every((line) => /^[a-z-]+\/[a-z-]+\t/.test(line)));
  assert.deepEqual(
    report('list', 'frontend').stdout.split('\n').filter(Boolean).map((line) => line.split('\t')[0]),
    ['every-change/vocabulary', 'every-change/lint-format-and-typescript', 'applications/the-frontend-api-client']
  );
  const run = scratch({ sections: 'all', scope: 'code' });
  try {
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.ok(existsSync(join(run.runDir, 'checks', 'applications--controllers.json')));
    assert.ok(!existsSync(join(run.runDir, 'checks', 'applications--tests.json')));
  } finally {
    run.clean();
  }
});

test('a section tells the reviewer which checks were run, and has no heading when none is left', () => {
  const printed = report('section', 'applications/controllers').stdout;
  assert.match(printed, /^Mechanical checks \(the checks file has the output .* run none\):$/m);
  assert.doesNotMatch(printed, /^Mechanical checks:$/m);
  const vocabulary = report('section', 'every-change/vocabulary').stdout;
  assert.doesNotMatch(vocabulary, /Mechanical checks|check-terminology/);
  assert.match(vocabulary, /Not reviewed here: VOC-2\./);
});

test('a review of tests runs the sections of part 1 and the section about tests only', () => {
  const run = scratch({ sections: 'all', scope: 'tests' });
  try {
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.ok(existsSync(join(run.runDir, 'checks', 'every-change--vocabulary.json')));
    assert.ok(existsSync(join(run.runDir, 'checks', 'applications--tests.json')));
    assert.ok(!existsSync(join(run.runDir, 'checks', 'applications--controllers.json')));
  } finally {
    run.clean();
  }
});

test('a repeated finding is counted once, and an unclear result needs an unclear case', () => {
  const run = scratch();
  try {
    report('prepare', run.runDir);
    const base = record();
    writeRecord(run.runDir, { ...base, findings: [base.findings[0], { ...base.findings[0], line: 2 }] });
    assert.equal(report('build', run.runDir).status, 0);
    assert.equal(readOut(run.runDir, 'findings.json').findings.length, 1);
    const items = base.items.map((entry) => (entry.item === 'CTL-7' ? { ...entry, result: 'unclear' } : entry));
    writeRecord(run.runDir, { ...base, items });
    const refused = report('build', run.runDir);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /CTL-7: an unclear result needs an unclear case/);
    const unclear = [{ item: 'CTL-7', path: CONTROLLER, question: 'Does a status set through a variable count?', read: [] }];
    writeRecord(run.runDir, { ...base, items, unclear });
    assert.equal(report('build', run.runDir).status, 0);
  } finally {
    run.clean();
  }
});

test('the record in SKILL.md names only items a reviewer is given', () => {
  const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  const example = JSON.parse(skill.match(/```json\n(\{\n  "reviewer"[\s\S]*?)\n```/)[1]);
  const run = scratch();
  try {
    report('prepare', run.runDir);
    const named = example.items.map((entry) => entry.item);
    const rest = ITEMS.filter((item) => !named.includes(item)).map((item) => ({ item, result: 'pass' }));
    const [finding] = example.findings;
    writeRecord(run.runDir, {
      ...example,
      generation: readOut(run.runDir, 'files.json').generation,
      files_read: [CONTROLLER],
      items: [...example.items, ...rest],
      findings: [{ ...finding, path: CONTROLLER, code: '  try {' }],
      unclear: example.unclear.map((entry) => ({ ...entry, path: CONTROLLER })),
    });
    const built = report('build', run.runDir);
    assert.equal(built.status, 0, built.stderr);
  } finally {
    run.clean();
  }
});

test('a previous finding in a file this review did not hold is not resolved', () => {
  const run = scratch();
  const admin = 'app/controllers/admin/users_controller.ts';
  try {
    run.write(admin, 'export default class UsersController {\n  try {\n    return 1\n  }\n}\n');
    run.git('add', '-A');
    run.git('commit', '-q', '-m', 'second');
    report('prepare', run.runDir);
    const second = { ...record().findings[0], path: admin, code: '    return 1', sentence: 'The exception reaches the exception handler' };
    writeRecord(run.runDir, record({ files_read: [CONTROLLER, admin], findings: [record().findings[0], second] }));
    assert.equal(report('build', run.runDir).status, 0);
    const previous = join(run.runDir, 'previous.json');
    writeFileSync(previous, readFileSync(join(run.runDir, 'findings.json')));
    const narrowed = { ...readOut(run.runDir, 'run.json'), folder: 'app/controllers/admin' };
    writeFileSync(join(run.runDir, 'run.json'), JSON.stringify(narrowed));
    report('prepare', run.runDir);
    const clean = { files_read: [admin], items: ITEMS.map((item) => ({ item, result: 'pass', reason: 'fixed' })), findings: [] };
    writeRecord(run.runDir, record(clean));
    const built = report('build', run.runDir, '--previous', previous);
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(readOut(run.runDir, 'findings.json').resolved.map((entry) => entry.path), [admin]);
  } finally {
    run.clean();
  }
});

test('a finding about a missing file needs no read, reaches the verifier with what is absent, and a rejected finding takes no key number', () => {
  const run = scratch();
  try {
    report('prepare', run.runDir);
    const [finding] = record().findings;
    const absent = { item: 'CTL-6', path: 'app/exceptions/handler.ts', line: null, sentence: SENTENCE, code: '', observed: 'no handler file under app/exceptions' };
    writeRecord(run.runDir, record({ findings: [finding, absent] }));
    const built = report('build', run.runDir);
    assert.equal(built.status, 0, built.stderr);
    const verify = readOut(run.runDir, 'verify.json');
    assert.deepEqual(verify.map((entry) => [entry.index, entry.observed]), [[0, undefined], [1, absent.observed]]);
    writeRecord(run.runDir, record({ findings: [{ ...absent, path: 'public/index.html' }] }));
    assert.match(report('build', run.runDir).stderr, /the file exists and is not in files\.json/);
    const rejected = { ...finding, verified: false, verifier: 'verifier-b', verify_note: 'recovers and answers' };
    writeRecord(run.runDir, record({ findings: [rejected, { ...finding, code: '  try {', line: 2, sentence: 'The exception reaches the exception handler' }] }));
    assert.equal(report('build', run.runDir).status, 0);
    const out = readOut(run.runDir, 'findings.json');
    assert.match(out.findings[0].key, /^CTL-6:[0-9a-f]{8}$/);
    assert.equal(out.rejected.length, 1);
  } finally {
    run.clean();
  }
});

test('a departure number must be an entry of the departures list, marked Aligning for a law', () => {
  const run = scratch();
  const withDeparture = (departure) =>
    record({
      items: ITEMS.map((item) => ({ item, result: item === 'CTL-6' ? 'departure' : 'pass' })),
      findings: [{ ...record().findings[0], departure }],
    });
  const built = (departure, departures) => {
    writeFileSync(join(run.runDir, 'run.json'), JSON.stringify({ ...readOut(run.runDir, 'run.json'), departures }));
    writeRecord(run.runDir, withDeparture(departure));
    return report('build', run.runDir);
  };
  try {
    run.write('DECISIONS.md', '# Framework departures\n\n1. Controllers catch in one place.\n2. **Aligning (#12)** Controllers catch.\n');
    report('prepare', run.runDir);
    assert.match(built(2, null).stderr, /run\.json names no departures list/);
    assert.match(built(2, 'MISSING.md').stderr, /does not exist/);
    assert.match(built('2', 'DECISIONS.md').stderr, /as an integer/);
    assert.match(built(7, 'DECISIONS.md').stderr, /has no entry numbered 7/);
    assert.match(built(1, 'DECISIONS.md').stderr, /must be marked \*\*Aligning\*\*/);
    run.write('conventions.config.json', JSON.stringify({ departures: { file: 'DECISIONS.md', heading: 'Framework departures' } }));
    run.write('DECISIONS.md', '# Product\n\n2. **Aligning (#3)** Another list.\n\n# Framework departures\n\n1. Controllers catch in one place.\n2. **Aligning (#12)** Controllers catch.\n\n# Later\n\n7. **Aligning (#4)** Not a departure.\n');
    assert.match(built(7, 'DECISIONS.md').stderr, /has no entry numbered 7/);
    const covered = built(2, 'DECISIONS.md');
    assert.equal(covered.status, 0, covered.stderr);
    assert.equal(existsSync(join(run.runDir, 'verify.json')), false);
  } finally {
    run.clean();
  }
});

test('a check on a folder the repository lacks prints nothing, and a listing asks for no reason', () => {
  const run = scratch({ sections: ['applications/exceptions', 'applications/configuration-and-environment'] });
  try {
    run.write('app/exceptions/handler.ts', 'export default class HttpExceptionHandler {}\n');
    run.git('add', '-A');
    run.git('commit', '-q', '-m', 'second');
    assert.equal(report('prepare', run.runDir).status, 0);
    const configuration = readOut(run.runDir, 'checks/applications--configuration-and-environment.json');
    const onConfig = configuration.find((check) => check.items.includes('CFG-4'));
    assert.deepEqual([onConfig.result, onConfig.lines], ['as stated', []]);
    const listing = readOut(run.runDir, 'checks/applications--exceptions.json').find((check) => /^ls /.test(check.command));
    assert.deepEqual([listing.result, listing.lines], ['listing', ['app/exceptions/handler.ts']]);
  } finally {
    run.clean();
  }
});

test('run.json with an unknown kind is refused, and a diff holds work that is not committed', () => {
  const run = scratch({ kind: 'aplication' });
  try {
    assert.match(report('prepare', run.runDir).stderr, /"kind" is application, package, frontend/);
    writeFileSync(join(run.runDir, 'run.json'), JSON.stringify({ ...readOut(run.runDir, 'run.json'), kind: 'application', diff: 'HEAD' }));
    run.write(CONTROLLER, 'export default class PostsController {\n  try {\n    return ctx\n  }\n  index() {}\n}\n');
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.deepEqual(readOut(run.runDir, 'files.json').changed, { [CONTROLLER]: [[5, 5]] });
    writeRecord(run.runDir, record());
    report('build', run.runDir);
    const absent = { item: 'CTL-6', path: 'app/exceptions/handler.ts', line: null, sentence: SENTENCE, code: '', observed: 'no handler' };
    writeRecord(run.runDir, record({ findings: [absent] }));
    assert.match(report('build', run.runDir).stderr, /only in a review of the whole root/);
    const previous = join(run.runDir, 'previous.json');
    writeFileSync(previous, JSON.stringify({ findings: [{ key: 'CTL-6:old', item: 'CTL-6', section: SECTION, path: CONTROLLER, line: 2, code: '  try {' }, { key: 'CTL-6:gone', item: 'CTL-6', section: SECTION, path: CONTROLLER, line: 3, code: 'return removed' }] }));
    writeRecord(run.runDir, record({ items: ITEMS.map((item) => ({ item, result: 'pass', reason: 'not on a changed line' })), findings: [] }));
    const built = report('build', run.runDir, '--previous', previous);
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(readOut(run.runDir, 'findings.json').resolved.map((entry) => entry.key), ['CTL-6:gone']);
    for (const diff of ['main...HEAD', '--cached', 'no-such-branch']) {
      writeFileSync(join(run.runDir, 'run.json'), JSON.stringify({ ...readOut(run.runDir, 'run.json'), diff }));
      assert.match(report('prepare', run.runDir).stderr, /^run\.json: "diff" is /);
    }
  } finally {
    run.clean();
  }
});

test('a package review leaves its docs folder and the generated schema out, and keeps the changelog', () => {
  const run = scratch({ kind: 'package', sections: ['packages/tests-and-release'] });
  try {
    run.write('docs/.vitepress/config.ts', 'export default {}\n');
    run.write('database/schema.ts', 'export {}\n');
    run.write('CHANGELOG.md', '# Changelog\n');
    run.write('bin/test.ts', 'export {}\n');
    run.git('add', '-A');
    run.git('commit', '-q', '-m', 'second');
    report('prepare', run.runDir);
    assert.deepEqual(readOut(run.runDir, 'files.json').files, ['CHANGELOG.md', CONTROLLER, 'bin/test.ts']);
    writeFileSync(join(run.runDir, 'run.json'), JSON.stringify({ ...readOut(run.runDir, 'run.json'), scope: 'tests' }));
    report('prepare', run.runDir);
    assert.deepEqual(readOut(run.runDir, 'files.json').files, ['bin/test.ts']);
  } finally {
    run.clean();
  }
});

test('prepare distinguishes a search with no matches from a failed or killed check', () => {
  const run = scratch();
  const controllerCheck = () => readOut(run.runDir, 'checks/applications--controllers.json')[0];
  const bin = join(run.runDir, 'bin');
  const usingCommand = (command, body) => {
    mkdirSync(bin, { recursive: true });
    const executable = join(bin, command);
    writeFileSync(executable, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    try {
      const prepared = runReport(['prepare', run.runDir], { ...process.env, PATH: `${bin}:${process.env.PATH}` });
      assert.equal(prepared.status, 0, prepared.stderr);
      return controllerCheck();
    } finally {
      rmSync(executable);
    }
  };
  try {
    const terminated = usingCommand('bash', 'kill -TERM "$$"');
    assert.equal(terminated.result, 'not run');
    assert.match(terminated.note, /signal SIGTERM/);
    assert.equal(usingCommand('grep', 'exit 1').result, 'as stated');
    for (const [body, note] of [
      ['exit 2', /exit (?:status |code )?2/],
      ['exit 127', /exit (?:status |code )?127/],
      ['kill -TERM "$$"', /SIGTERM|exit (?:status |code )?143/],
      ['printf "incomplete match\\n"; printf "search failed\\n" >&2; exit 2', /search failed/],
      ['printf "search failed %04096d" 0 >&2; exit 2', /search failed/],
    ]) {
      const check = usingCommand('grep', body);
      assert.equal(check.result, 'not run', JSON.stringify(check));
      assert.deepEqual(check.lines, []);
      assert.match(check.note, note);
      assert.ok(check.note.length <= 2048);
    }
    writeRecord(run.runDir, record({ items: ITEMS.map((item) => ({ item, result: 'pass' })), findings: [] }));
    const built = report('build', run.runDir);
    assert.equal(built.status, 0, built.stderr);
    assert.match(readFileSync(join(run.runDir, 'report.md'), 'utf8'), /not run \(.*search failed/);
  } finally {
    run.clean();
  }
});

test('build refuses changes to the prepared HEAD, content, and file membership', () => {
  const run = scratch();
  const original = readFileSync(join(run.root, CONTROLLER), 'utf8');
  function refused(pattern) {
    const built = report('build', run.runDir);
    assert.equal(built.status, 1, built.stdout);
    assert.match(built.stderr, pattern);
    assert.equal(existsSync(join(run.runDir, 'findings.json')), false);
  }
  try {
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record());
    run.write(CONTROLLER, `\n${original}`);
    refused(/stale.*posts_controller\.ts/i);
    run.write(CONTROLLER, original);
    rmSync(join(run.root, CONTROLLER));
    refused(/stale.*files in scope/i);
    run.write(CONTROLLER, original);
    const added = 'app/controllers/tag list.ts';
    run.write(added, 'export default class TagsController {}\n');
    run.git('add', added);
    refused(/stale.*files in scope/i);
    run.git('commit', '-q', '--allow-empty', '-m', 'second');
    refused(/stale.*HEAD/i);
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.match(report('build', run.runDir).stderr, /sections.*file is missing/);
    writeRecord(run.runDir, record());
    const built = report('build', run.runDir);
    assert.equal(built.status, 0, built.stderr);
  } finally {
    run.clean();
  }
});

for (const oldShow of ['get', 'list']) {
  test(`a later diff keeps the surviving repeated quote when its original body called ${oldShow}`, () => {
    const run = scratch({ diff: 'HEAD' });
    const first = 'function index() {\n  try {\n    return list()\n  }\n}';
    const second = `function show() {\n  try {\n    return ${oldShow}()\n  }\n}`;
    try {
      run.write(CONTROLLER, 'export default class PostsController {}\n');
      run.git('add', CONTROLLER);
      run.git('commit', '-q', '-m', 'without either occurrence');
      // Both runs review a working-tree diff.
      run.write(CONTROLLER, `${first}\n\n${second}\n`);
      assert.equal(report('prepare', run.runDir).status, 0);
      const template = record().findings[0];
      writeRecord(run.runDir, record({ findings: [{ ...template, line: 2 }, { ...template, line: 8 }] }));
      const initial = report('build', run.runDir);
      assert.equal(initial.status, 0, initial.stderr);
      const [oldFirst, oldSecond] = readOut(run.runDir, 'findings.json').findings;
      const previous = join(run.runDir, 'previous.json');
      writeFileSync(previous, readFileSync(join(run.runDir, 'findings.json')));

      run.write(CONTROLLER, `${first.replace('  try {', '  if (ready) {')}\n\n// Additional context\n${second.replace(oldShow + '()', 'list()')}\n`);
      assert.equal(report('prepare', run.runDir).status, 0);
      writeRecord(run.runDir, record({ findings: [{ ...template, line: 9 }] }));
      const built = report('build', run.runDir, '--previous', previous);
      assert.equal(built.status, 0, built.stderr);
      const { findings, resolved } = readOut(run.runDir, 'findings.json');
      assert.deepEqual(findings.map(({ key, line }) => [key, line]), [[oldSecond.key, 9]]);
      assert.deepEqual(resolved.map(({ key, line }) => [key, line]), [[oldFirst.key, 2]]);
      assert.ok(readFileSync(join(run.runDir, 'report.md'), 'utf8').includes(`- CTL-6 \`${CONTROLLER}:2\``));
    } finally {
      run.clean();
    }
  });

}

test('departure headings and numbered entries inside fences are ignored', () => {
  const run = scratch({ departures: 'DECISIONS.md' });
  try {
    run.write('conventions.config.json', JSON.stringify({ departures: { file: 'DECISIONS.md', heading: 'Framework departures' } }));
    run.write('DECISIONS.md', [
      '~~~markdown', '# Framework departures', '2. Fake entry', '~~~', '',
      '# Framework departures', '',
      '   ````bash', '# Example comment', '```', '2. Fake entry', '````', '',
      '2. **Aligning (#12)** Controllers catch.', '',
      '# Later', '', '7. **Aligning (#4)** Not a departure.',
    ].join('\n'));
    assert.equal(report('prepare', run.runDir).status, 0);
    const withDeparture = (departure) => record({
      items: ITEMS.map((item) => ({ item, result: item === 'CTL-6' ? 'departure' : 'pass' })),
      findings: [{ ...record().findings[0], departure }],
    });
    writeRecord(run.runDir, withDeparture(2));
    const covered = report('build', run.runDir);
    assert.equal(covered.status, 0, covered.stderr);
    assert.equal(readOut(run.runDir, 'findings.json').summary.covered_by_departure, 1);
    writeRecord(run.runDir, withDeparture(7));
    assert.match(report('build', run.runDir).stderr, /has no entry numbered 7/);
  } finally {
    run.clean();
  }
});

test('a later diff leaves the surviving copy open when its line is unchanged from the base', () => {
  const run = scratch();
  const added = 'function index() {\n  try {\n    return list()\n  }\n}';
  const base = 'function show() {\n  try {\n    return get()\n  }\n}';
  try {
    run.write(CONTROLLER, `${base}\n`);
    run.git('add', CONTROLLER);
    run.git('commit', '-q', '-m', 'with one occurrence');
    run.write(CONTROLLER, `${added}\n\n${base}\n`);
    assert.equal(report('prepare', run.runDir).status, 0);
    const template = record().findings[0];
    writeRecord(run.runDir, record({ findings: [{ ...template, line: 2 }, { ...template, line: 8 }] }));
    assert.equal(report('build', run.runDir).status, 0);
    const previous = join(run.runDir, 'previous.json');
    writeFileSync(previous, readFileSync(join(run.runDir, 'findings.json')));
    const [oldFirst] = readOut(run.runDir, 'previous.json').findings;

    writeFileSync(join(run.runDir, 'run.json'), JSON.stringify({ ...readOut(run.runDir, 'run.json'), diff: 'HEAD' }));
    run.write(CONTROLLER, `${added.replace('  try {', '  if (ready) {')}\n\n${base}\n`);
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.deepEqual(readOut(run.runDir, 'files.json').changed, { [CONTROLLER]: [[1, 6]] });
    writeRecord(run.runDir, record({
      items: ITEMS.map((item) => ({ item, result: 'pass', reason: 'checked changed lines' })),
      findings: [],
    }));
    const built = report('build', run.runDir, '--previous', previous);
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(readOut(run.runDir, 'findings.json').resolved.map((entry) => entry.key), [oldFirst.key]);
  } finally {
    run.clean();
  }
});

test('preparing a new revision requires fresh records and reports its prepared HEAD', () => {
  const run = scratch();
  try {
    const initial = run.git('rev-parse', '--short', 'HEAD').toString().trim();
    writeFileSync(join(run.runDir, 'run.json'), JSON.stringify({ ...readOut(run.runDir, 'run.json'), commit: initial }));
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record());
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.equal(report('build', run.runDir).status, 0, 'unchanged preparation preserves records');

    run.write(CONTROLLER, '\n' + readFileSync(join(run.root, CONTROLLER), 'utf8'));
    run.git('commit', '-qam', 'move the reviewed quote');
    assert.equal(report('prepare', run.runDir).status, 0);
    const stale = report('build', run.runDir);
    assert.equal(stale.status, 1, stale.stdout);
    assert.match(stale.stderr, /sections.*file is missing/);
    assert.equal(existsSync(join(run.runDir, 'report.md')), false);
    assert.equal(existsSync(join(run.runDir, 'findings.json')), false);
    const archive = join(run.runDir, 'previous-reviews');
    const [saved] = readdirSync(archive);
    assert.equal(readOut(join(archive, saved), 'findings.json').run.commit.startsWith(initial), true);
    assert.equal(readOut(join(archive, saved), 'sections/applications--controllers.json').reviewer, 'reviewer-a');
    writeRecord(run.runDir, record());
    const built = report('build', run.runDir);
    assert.equal(built.status, 0, built.stderr);
    const head = run.git('rev-parse', 'HEAD').toString().trim();
    assert.equal(readOut(run.runDir, 'findings.json').run.commit, head);
    assert.ok(readFileSync(join(run.runDir, 'report.md'), 'utf8').includes(head));
  } finally {
    run.clean();
  }
});

test('a failed overlapping prepare leaves the successful checks intact', { timeout: 15_000 }, async () => {
  const run = scratch();
  const bin = join(run.runDir, 'bin');
  mkdirSync(bin);
  const ready = join(run.runDir, 'ready');
  const release = join(run.runDir, 'release');
  execFileSync('mkfifo', [ready, release]);
  writeFileSync(join(bin, 'grep'), '#!/bin/bash\n'
    + '[[ "$*" == "-rn try { app/controllers" ]] || exec /usr/bin/grep "$@"\n'
    + 'printf ready > "$FIXTURE_READY"\n'
    + 'read -r _ < "$FIXTURE_RELEASE"\n'
    + 'exit 1\n', { mode: 0o755 });
  const slow = spawn(process.execPath, [script, 'prepare', run.runDir], {
    env: {
      ...process.env, BASH_ENV: '', PATH: `${bin}:${process.env.PATH}`,
      FIXTURE_READY: ready, FIXTURE_RELEASE: release,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const complete = once(slow, 'close');
  let stderr = '';
  slow.stderr.on('data', (data) => { stderr += data; });
  try {
    assert.equal(await readFile(ready, 'utf8'), 'ready');
    run.write(CONTROLLER, '\n' + readFileSync(join(run.root, CONTROLLER), 'utf8'));
    run.git('commit', '-qam', 'prepare new checkout');
    const fresh = report('prepare', run.runDir);
    assert.equal(fresh.status, 0, fresh.stderr);
    await writeFile(release, 'continue\n');
    assert.deepEqual(await complete, [1, null]);
    assert.match(stderr, /stale scope.*HEAD/);
    const check = readOut(run.runDir, 'checks/applications--controllers.json')[0];
    assert.equal(check.result, 'output');
    assert.deepEqual(check.lines, [`${CONTROLLER}:3:  try {`]);
    writeRecord(run.runDir, record());
    assert.equal(report('build', run.runDir).status, 0);

    writeFileSync(join(run.runDir, 'checks/applications--controllers.json'), JSON.stringify([
      { ...check, result: 'as stated', lines: [] },
    ]));
    const mismatched = report('build', run.runDir);
    assert.equal(mismatched.status, 1, mismatched.stdout);
    assert.match(mismatched.stderr, /checks.*prepared scope/);
  } finally {
    slow.kill();
    run.clean();
  }
});

test('a checked-out Git submodule is outside reviewable file scope', () => {
  const run = scratch();
  try {
    const head = run.git('rev-parse', 'HEAD').toString().trim();
    mkdirSync(join(run.root, 'subproject'));
    run.git('update-index', '--add', '--cacheinfo', '160000', head, 'subproject');
    run.git('commit', '-qm', 'track a submodule');
    const prepared = report('prepare', run.runDir);
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.deepEqual(readOut(run.runDir, 'files.json').files, [CONTROLLER]);
  } finally {
    run.clean();
  }
});

test('a new untracked search input invalidates the prepared check results', () => {
  const run = scratch();
  try {
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record());
    run.write('app/controllers/untracked_controller.ts', 'try {}\n');
    const stale = report('build', run.runDir);
    assert.equal(stale.status, 1, stale.stdout);
    assert.match(stale.stderr, /stale scope.*mechanical check inputs/);
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.ok(readOut(run.runDir, 'checks/applications--controllers.json')[0].lines.includes('app/controllers/untracked_controller.ts:1:try {}'));
  } finally {
    run.clean();
  }
});

test('an alternate valid wording excerpt keeps the finding key', () => {
  const run = scratch();
  try {
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record());
    assert.equal(report('build', run.runDir).status, 0);
    const previous = join(run.runDir, 'previous.json');
    writeFileSync(previous, readFileSync(join(run.runDir, 'findings.json')));
    const [old] = readOut(run.runDir, 'previous.json').findings;
    const updated = record();
    updated.findings[0].sentence = 'does not catch an exception';
    writeRecord(run.runDir, updated);
    assert.equal(report('build', run.runDir, '--previous', previous).status, 0);
    const { findings, resolved } = readOut(run.runDir, 'findings.json');
    assert.equal(findings[0].key, old.key);
    assert.deepEqual(resolved, []);
  } finally {
    run.clean();
  }
});

test('a renamed file keeps its finding when the old path has a clean replacement', () => {
  const run = scratch();
  try {
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record());
    assert.equal(report('build', run.runDir).status, 0);
    const previous = join(run.runDir, 'previous.json');
    writeFileSync(previous, readFileSync(join(run.runDir, 'findings.json')));
    const [old] = readOut(run.runDir, 'previous.json').findings;
    const moved = 'app/controllers/archive_controller.ts';
    run.git('mv', CONTROLLER, moved);
    run.write(CONTROLLER, 'export default class PostsController {}\n');
    run.git('add', CONTROLLER);
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record({
      files_read: [moved, CONTROLLER],
      findings: [{ ...record().findings[0], path: moved }],
    }));
    assert.equal(report('build', run.runDir, '--previous', previous).status, 0);
    const { findings, resolved } = readOut(run.runDir, 'findings.json');
    assert.equal(findings[0].key, old.key);
    assert.deepEqual(resolved, []);
  } finally {
    run.clean();
  }
});

test('late reviewer records and verifier verdicts must carry the active preparation generation', () => {
  const run = scratch();
  try {
    assert.equal(report('prepare', run.runDir).status, 0);
    const original = readOut(run.runDir, 'files.json').generation;
    writeRecord(run.runDir, record());
    assert.equal(report('build', run.runDir).status, 0);
    const [oldVerification] = readOut(run.runDir, 'verify.json');
    assert.equal(oldVerification.generation, original);
    run.write(CONTROLLER, '\n' + readFileSync(join(run.root, CONTROLLER), 'utf8'));
    assert.equal(report('prepare', run.runDir).status, 0);
    const current = readOut(run.runDir, 'files.json').generation;
    const pass = ITEMS.map((item) => ({ item, result: 'pass', reason: 'checked' }));
    for (const generation of [original, undefined]) {
      writeRecord(run.runDir, record({ generation, items: pass, findings: [] }));
      const stale = report('build', run.runDir);
      assert.equal(stale.status, 1, stale.stdout);
      assert.match(stale.stderr, /record.*generation|generation.*prepare/i);
    }
    const reviewed = record();
    Object.assign(reviewed.findings[0], {
      verified: true, verifier: 'verifier-b', verify_note: 'reads the request', verify_generation: oldVerification.generation,
    });
    writeRecord(run.runDir, reviewed);
    assert.match(report('build', run.runDir).stderr, /verdict.*generation/i);
    assert.notEqual(current, original);
    assert.match(current, /^[0-9a-f]{64}$/);
    reviewed.findings[0].verify_generation = current;
    writeRecord(run.runDir, reviewed);
    assert.equal(report('build', run.runDir).status, 0);
  } finally {
    run.clean();
  }
});

test('competing preceding anchors cannot resolve the surviving copy', () => {
  const run = scratch();
  const first = 'function index() {\n  auditIndex()\n  try {\n    return list()\n  }\n}';
  const second = 'function show() {\n  auditShow()\n  try {\n    return get()\n  }\n}';
  try {
    run.write(CONTROLLER, `${first}\n\n${second}\n`);
    assert.equal(report('prepare', run.runDir).status, 0);
    const template = record().findings[0];
    writeRecord(run.runDir, record({ findings: [{ ...template, line: 3 }, { ...template, line: 10 }] }));
    assert.equal(report('build', run.runDir).status, 0);
    const previous = join(run.runDir, 'previous.json');
    writeFileSync(previous, readFileSync(join(run.runDir, 'findings.json')));
    const [oldFirst, oldSecond] = readOut(run.runDir, 'previous.json').findings;
    run.write(CONTROLLER, `${first.replace('  try {', '  if (ready) {')}\n\n${second.replace('  try {', '  auditIndex()\n  try {')}\n`);
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record({ findings: [{ ...template, line: 11 }] }));
    assert.equal(report('build', run.runDir, '--previous', previous).status, 0);
    const { findings, resolved } = readOut(run.runDir, 'findings.json');
    assert.notEqual(findings[0].key, oldFirst.key);
    assert.ok(!resolved.some((entry) => entry.key === oldSecond.key));
  } finally {
    run.clean();
  }
});

test('mechanical check inputs track out-of-scope index membership', () => {
  const admin = 'app/controllers/admin/users_controller.ts';
  const run = scratch({ folder: 'app/controllers/admin' });
  try {
    run.write(admin, 'export default class UsersController {}\n');
    run.git('add', admin);
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.equal(readOut(run.runDir, 'checks/applications--controllers.json')[0].result, 'as stated');
    writeRecord(run.runDir, record({
      files_read: [admin], items: ITEMS.map((item) => ({ item, result: 'pass' })), findings: [],
    }));
    run.git('rm', '--cached', CONTROLLER);
    assert.ok(existsSync(join(run.root, CONTROLLER)));
    const stale = report('build', run.runDir);
    assert.equal(stale.status, 1, stale.stdout);
    assert.match(stale.stderr, /stale scope.*mechanical check inputs/);
    assert.equal(report('prepare', run.runDir).status, 0);
    assert.equal(readOut(run.runDir, 'checks/applications--controllers.json')[0].result, 'output');
  } finally {
    run.clean();
  }
});

test('a unique Git-recognized rename keeps the finding after a nearby edit', () => {
  const run = scratch();
  try {
    const source = `export default class PostsController {\n${'  // Reviewed context for the posts controller\n'.repeat(7)}  index() {\n    try {\n      return ctx\n    }\n  }\n}\n`;
    run.write(CONTROLLER, source);
    run.git('commit', '-qam', 'extend the controller');
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record());
    assert.equal(report('build', run.runDir).status, 0);
    const previous = join(run.runDir, 'previous.json');
    writeFileSync(previous, readFileSync(join(run.runDir, 'findings.json')));
    const [old] = readOut(run.runDir, 'previous.json').findings;
    const moved = 'app/controllers/moved_controller.ts';
    run.git('mv', CONTROLLER, moved);
    run.write(moved, source.replace('    try {', '    // New tracing context\n    try {'));
    run.git('add', moved);
    assert.match(run.git('diff', '--cached', '--name-status', '-M').toString(), /^R\d+\t/);
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record({
      files_read: [moved], findings: [{ ...record().findings[0], path: moved }],
    }));
    assert.equal(report('build', run.runDir, '--previous', previous).status, 0);
    const { findings, resolved } = readOut(run.runDir, 'findings.json');
    assert.equal(findings[0].key, old.key);
    assert.deepEqual(resolved, []);

    const copy = 'app/controllers/copy_controller.ts';
    run.write(copy, readFileSync(join(run.root, moved), 'utf8'));
    run.git('add', copy);
    assert.equal(report('prepare', run.runDir).status, 0);
    writeRecord(run.runDir, record({
      files_read: [moved, copy],
      findings: [moved, copy].map((path) => ({ ...record().findings[0], path })),
    }));
    assert.equal(report('build', run.runDir, '--previous', previous).status, 0);
    const ambiguous = readOut(run.runDir, 'findings.json');
    assert.ok(ambiguous.findings.every((entry) => entry.key !== old.key));
    assert.deepEqual(ambiguous.resolved, []);
  } finally {
    run.clean();
  }
});
