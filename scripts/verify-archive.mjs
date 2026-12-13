import { spawn } from 'node:child_process';
import { runtimeImports } from './runtime-imports.mjs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OUTPUT_LIMIT = 1024 * 1024;

function collectFiles(directory, relative = '') {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(directory, entry.name);
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    return entry.isDirectory() ? collectFiles(child, childRelative) : [childRelative];
  });
}

function targets(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(targets);
  if (value && typeof value === 'object') return Object.values(value).flatMap(targets);
  return [];
}

function exportTargets(pkg) {
  const values = [...targets(pkg.main), ...targets(pkg.module), ...targets(pkg.types), ...targets(pkg.typings)];
  for (const value of Object.values(pkg.exports ?? {})) values.push(...targets(value));
  return [...new Set(values.filter((value) => value.startsWith('./')))];
}

function explicitTypeTargets(pkg) {
  const found = new Set();
  const visit = (value) => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.types === 'string' && typeof value.default === 'string') found.add(value.default);
    for (const nested of Object.values(value)) visit(nested);
  };
  visit(pkg.exports);
  return found;
}

function lineForJsonKey(root, key) {
  const contents = readFileSync(path.join(root, 'package.json'), 'utf8');
  const index = contents.indexOf(`"${key}"`);
  return index < 0 ? undefined : contents.slice(0, index).split('\n').length;
}

function compileProblems(root, profile, pkg) {
  const problems = [];
  const compile = pkg.scripts?.compile ?? '';
  const compileLine = lineForJsonKey(root, 'compile');
  if (!/\btsdown\b/.test(compile))
    problems.push(item('package.json', 'The compile script must run tsdown to generate runtime exports.', compileLine));
  const tsc = compile.match(/\btsc\b([^;&]*)/);
  if (!tsc || !tsc[1].includes('--emitDeclarationOnly') || !tsc[1].includes('--declaration')) {
    problems.push(
      item('package.json', 'The compile script must run tsc with --emitDeclarationOnly and --declaration.', compileLine)
    );
  }
  if (profile.commands && !/\badonis-kit\s+index\s+build\/commands\b/.test(compile)) {
    problems.push(item('package.json', 'The compile script must index build/commands with adonis-kit.', compileLine));
  }
  return problems;
}

function item(filePath, message, line) {
  return { item: 'archive', path: filePath, ...(line ? { line } : {}), message };
}

function command(bin, args, root, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 1_000).unref();
    }, timeoutMs);
    const append = (current, chunk) => `${current}${chunk}`.slice(-OUTPUT_LIMIT);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = append(stderr, chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ error: error.message, stdout, stderr });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, timedOut, stdout, stderr });
    });
  });
}

function expandTarget(target, files) {
  if (!target.includes('*')) return [target];
  const expression = new RegExp(`^${target.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]+')}$`);
  return files.filter((file) => expression.test(`./${file}`));
}

function copiedAssets(root, pkg) {
  const files = [];
  for (const { from, to = 'build', flatten } of pkg.tsdown?.copy ?? []) {
    if (typeof from !== 'string') continue;
    const wildcard = from.search(/[?*[{]/);
    const base = wildcard < 0 ? path.posix.dirname(from) : from.slice(0, from.lastIndexOf('/', wildcard));
    const candidates = wildcard < 0 ? [from] : collectFiles(path.join(root, base), base);
    for (const source of candidates) {
      if (!path.posix.matchesGlob(source, from)) continue;
      const target = flatten ? path.posix.basename(source) : path.posix.relative(base, source);
      files.push({ source, destination: path.posix.join(to, target) });
    }
  }
  return files;
}

function packedFilePaths(output) {
  const result = JSON.parse(output);
  const pack = Array.isArray(result) ? result[0] : result;
  if (!Array.isArray(pack?.files)) throw new Error('pnpm pack did not return its file listing');
  return pack.files.map((file) => file.path).filter((file) => typeof file === 'string');
}

async function archiveFilePaths(archive, root) {
  const listing = await command('tar', ['-tzf', archive], root, 30_000);
  if (listing.error || listing.code !== 0 || listing.timedOut) {
    throw new Error(
      `tar could not read the package archive: ${listing.error ?? listing.stderr.trim() ?? `exit ${listing.code}`}`
    );
  }
  return listing.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((file) => file.replace(/^package\//, '').replace(/\/$/, ''));
}

function analyzeArchive(root, profile, pkg, packedFiles) {
  const problems = compileProblems(root, profile, pkg);
  problems.push(...runtimeImports(root, pkg, packedFiles));
  const listed = new Set(packedFiles);
  const buildFiles = collectFiles(path.join(root, 'build'), 'build');
  // Chunks and generated command metadata are runtime dependencies even without public subpaths.
  const mustPack = new Set(
    buildFiles.filter(
      (file) => !/^build\/(?:tests|bin|examples)\//.test(file) && /\.(?:[cm]?js|json|d\.ts)$/.test(file)
    )
  );
  const exportsLine = lineForJsonKey(root, 'exports');
  const explicitlyTypedRuntimes = explicitTypeTargets(pkg);
  if (!pkg.exports?.['.'] || !targets(pkg.exports['.']).some((entry) => /\.[cm]?js$/.test(entry))) {
    problems.push(item('package.json', 'Expected a public runtime export for ".".', exportsLine));
  }

  for (const target of Object.values(pkg.exports ?? {}).flatMap(targets)) {
    if (!target.startsWith('./'))
      problems.push(
        item('package.json', `Export target ${target} must be a package-relative path beginning with ./.`, exportsLine)
      );
  }

  for (const target of exportTargets(pkg)) {
    const expanded = expandTarget(target, buildFiles);
    if (expanded.length === 0) {
      problems.push(item('package.json', `Export target ${target} does not resolve to a built file.`, exportsLine));
      continue;
    }
    for (const destination of expanded) {
      const relative = destination.replace(/^\.\//, '');
      mustPack.add(relative);
      if (!buildFiles.includes(relative)) {
        problems.push(item('package.json', `Export target ${target} is missing from the build output.`, exportsLine));
      }
      if (relative.endsWith('.js')) {
        if (!explicitlyTypedRuntimes.has(target)) {
          const declaration = relative.replace(/\.js$/, '.d.ts');
          mustPack.add(declaration);
          if (!buildFiles.includes(declaration)) {
            problems.push(
              item(
                'package.json',
                `Export target ${target} has no generated declaration at ${declaration}.`,
                exportsLine
              )
            );
          }
        }
      }
      if (relative.endsWith('.d.ts')) mustPack.add(relative);
    }
  }

  if (profile.commands) {
    const index = 'build/commands/commands.json';
    if (!buildFiles.includes('build/commands/main.js') || !buildFiles.includes(index)) {
      problems.push(item('build/commands', 'Command indexing must produce main.js and commands.json.'));
    } else {
      const { commands } = JSON.parse(readFileSync(path.join(root, index), 'utf8'));
      if (!Array.isArray(commands) || !commands.length) problems.push(item(index, 'Expected indexed Ace commands.'));
      else
        for (const command of commands) {
          if (!command.filePath || !buildFiles.includes('build/commands/' + command.filePath)) {
            problems.push(item(index, `Missing indexed command file: ${command.filePath}.`));
          }
        }
    }
  }

  for (const buildFile of buildFiles.filter((file) => file.startsWith('build/stubs/'))) mustPack.add(buildFile);
  if (existsSync(path.join(root, 'stubs/main.ts'))) {
    const stubModule = buildFiles.find((file) => /^build\/(?:stubs\/)?main(?:-[\w-]+)?\.js$/.test(file));
    if (!stubModule)
      problems.push(item('stubs/main.ts', 'The stub module did not produce a built JavaScript entry point.'));
    else mustPack.add(stubModule);
  }
  const copied = copiedAssets(root, pkg);
  const copiedSources = new Set(copied.map(({ source }) => source));
  const sourceStubs = collectFiles(path.join(root, 'stubs'), 'stubs').filter((file) => file.endsWith('.stub'));
  for (const source of sourceStubs) {
    if (!copiedSources.has(source)) problems.push(item(source, 'Package stub is not covered by a tsdown.copy rule.'));
  }
  for (const { source, destination } of copied) {
    mustPack.add(destination);
    if (!buildFiles.includes(destination)) {
      problems.push(item(source, `Configured package asset is not copied into the build at ${destination}.`));
    }
  }

  for (const required of mustPack) {
    if (!listed.has(required))
      problems.push(item('package.json', `Required built file is missing from the package archive: ${required}.`));
  }

  for (const packed of packedFiles) {
    if (
      /(?:^|\/)(?:tests?|bin|examples|__tests__)(?:\/|$)/i.test(packed) ||
      /(?:^|\/)(?:tsconfig[^/]*\.json|[^/]*\.test\.[cm]?js)$/i.test(packed)
    ) {
      problems.push(item(packed, 'Development tooling, examples, or tests should not ship in the package archive.'));
    }
  }

  return problems;
}

export async function checkArchive(root, profile, pkg) {
  if (profile.kind !== 'package') return [];
  const problems = [];
  const build = await command('pnpm', ['build'], root, 5 * 60_000);
  if (build.error || build.code !== 0 || build.timedOut) {
    const reason = build.error ?? (build.timedOut ? 'timed out' : `exited ${build.code ?? build.signal}`);
    const detail = `${build.stdout}${build.stderr}`.trim().split('\n').slice(-12).join('\n');
    problems.push(
      item(
        'package.json',
        `pnpm build ${reason}.${detail ? ` Build output:\n${detail}` : ''}`,
        lineForJsonKey(root, 'scripts')
      )
    );
    return problems;
  }

  const temporary = mkdtempSync(path.join(os.tmpdir(), 'verify-archive-'));
  try {
    const archive = path.join(temporary, `${pkg.name?.replaceAll('/', '-') ?? 'package'}.tgz`);
    const pack = await command(
      'pnpm',
      ['pack', '--config.ignore-scripts=true', '--json', '--out', archive],
      root,
      60_000
    );
    if (pack.error || pack.code !== 0 || pack.timedOut) {
      const reason = pack.error ?? (pack.timedOut ? 'timed out' : `exited ${pack.code ?? pack.signal}`);
      const detail = `${pack.stdout}${pack.stderr}`.trim().split('\n').slice(-12).join('\n');
      problems.push(
        item(
          'package.json',
          `pnpm pack ${reason}.${detail ? ` Pack output:\n${detail}` : ''}`,
          lineForJsonKey(root, 'files')
        )
      );
      return problems;
    }
    let reportedFiles;
    try {
      reportedFiles = packedFilePaths(pack.stdout);
    } catch (error) {
      problems.push(
        item(
          'package.json',
          `Could not read pnpm pack archive listing: ${error.message}`,
          lineForJsonKey(root, 'files')
        )
      );
      return problems;
    }
    let packed;
    try {
      packed = await archiveFilePaths(archive, root);
    } catch (error) {
      problems.push(
        item('package.json', `Could not inspect the package archive: ${error.message}`, lineForJsonKey(root, 'files'))
      );
      return problems;
    }
    if (reportedFiles.length && reportedFiles.some((file) => !packed.includes(file))) {
      problems.push(
        item(
          'package.json',
          'pnpm pack file metadata does not match the archive contents.',
          lineForJsonKey(root, 'files')
        )
      );
      return problems;
    }
    return analyzeArchive(root, profile, pkg, packed);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
