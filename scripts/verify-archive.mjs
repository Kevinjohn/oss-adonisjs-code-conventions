import { runChild } from './check-changed.mjs';
import { runtimeImports } from './runtime-imports.mjs';
import {
  copyFileSync,
  constants,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

function runtimeTargets(value) {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([condition, target]) => (condition === 'types' ? [] : runtimeTargets(target)));
}

function exportTargets(pkg) {
  const legacy = [...targets(pkg.main), ...targets(pkg.module), ...targets(pkg.types), ...targets(pkg.typings)]
    .filter(Boolean)
    .map((value) => (value.startsWith('./') ? value : `./${value}`));
  const exports = Object.values(pkg.exports ?? {})
    .flatMap(targets)
    .filter((value) => value.startsWith('./'));
  return [...new Set([...legacy, ...exports])];
}

function explicitTypeTargets(pkg) {
  const found = new Set();
  const visit = (value) => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.types === 'string' && /\.d\.(?:ts|mts|cts)$/.test(value.types)) {
      for (const [condition, target] of Object.entries(value)) {
        if (condition !== 'types' && typeof target === 'string' && /\.[cm]?js$/.test(target)) found.add(target);
      }
    }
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
  const build = pkg.scripts?.build ?? '';
  if (!/\bpnpm\s+(?:run\s+)?compile\b/.test(build)) {
    problems.push(item('package.json', 'The build script must invoke pnpm compile.', lineForJsonKey(root, 'build')));
  }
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

async function command(bin, args, cwd, timeoutMs) {
  const result = await runChild(bin, args, { cwd, timeoutMs });
  if (result.interruptedSignal) {
    const signal = result.interruptedSignal;
    throw Object.assign(new Error(result.cleanupError?.message ?? `${bin} received ${signal}`), { signal });
  }
  const truncated = result.outputTruncated && args[0] !== 'build';
  const error =
    result.spawnError?.message ??
    result.cleanupError?.message ??
    (truncated ? 'Archive listing exceeded the 1 MiB capture limit' : undefined);
  return { ...result, error };
}

function expandTarget(target, files) {
  if (!target.includes('*')) return [target];
  const expression = new RegExp(`^${target.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.+')}$`);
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
      files.push({ source, destination: path.posix.join(to, target), flatten });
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
      (file) => !/^build\/(?:tests|bin|examples)\//.test(file) && /\.(?:[cm]?js|json|d\.(?:ts|mts|cts))$/.test(file)
    )
  );
  const exportsLine = lineForJsonKey(root, 'exports');
  const explicitlyTypedRuntimes = explicitTypeTargets(pkg);
  const typeExportTargets = targets(pkg.exports?.['./types']);
  if (!typeExportTargets.some((target) => /\.(?:[cm]?js|d\.(?:ts|mts|cts))$/.test(target))) {
    problems.push(item('package.json', 'Expected a public export for "./types".', exportsLine));
  }
  if (!pkg.exports?.['.'] || !runtimeTargets(pkg.exports['.']).some((entry) => /\.[cm]?js$/.test(entry))) {
    problems.push(item('package.json', 'Expected a public runtime export for ".".', exportsLine));
  }

  for (const target of Object.values(pkg.exports ?? {}).flatMap(targets)) {
    if (!target.startsWith('./'))
      problems.push(
        item('package.json', `Export target ${target} must be a package-relative path beginning with ./.`, exportsLine)
      );
  }

  const visitExportConditions = (value) => {
    if (Array.isArray(value)) {
      for (const nested of value) visitExportConditions(nested);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (typeof value.types === 'string' && !/\.d\.(?:ts|mts|cts)$/.test(value.types)) {
      problems.push(
        item('package.json', `Types condition target ${value.types} must be a declaration file.`, exportsLine)
      );
    }
    for (const condition of ['default', 'import', 'require']) {
      const target = value[condition];
      if (typeof target === 'string' && !/\.[cm]?js$/.test(target)) {
        const label = condition === 'default' ? 'Default' : condition;
        problems.push(
          item('package.json', `${label} export target ${target} must be a JavaScript runtime file.`, exportsLine)
        );
      }
    }
    for (const nested of Object.values(value)) visitExportConditions(nested);
  };
  visitExportConditions(pkg.exports);

  const commandEntries = runtimeTargets(pkg.exports?.['./commands']);
  if (
    profile.commands &&
    (!commandEntries.length || commandEntries.some((entry) => entry !== './build/commands/main.js'))
  ) {
    problems.push(
      item('package.json', 'Command packages must export ./commands to ./build/commands/main.js.', exportsLine)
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
      const runtimeExtension = relative.match(/\.(js|mjs|cjs)$/)?.[1];
      if (runtimeExtension) {
        if (!explicitlyTypedRuntimes.has(target)) {
          const declaration = relative.replace(
            /\.(js|mjs|cjs)$/,
            (_, extension) => `.${extension === 'mjs' ? 'd.mts' : extension === 'cjs' ? 'd.cts' : 'd.ts'}`
          );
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
      if (/\.d\.(?:ts|mts|cts)$/.test(relative)) mustPack.add(relative);
    }
  }

  if (profile.commands) {
    const index = 'build/commands/commands.json';
    if (!buildFiles.includes('build/commands/main.js') || !buildFiles.includes(index)) {
      problems.push(item('build/commands', 'Command indexing must produce main.js and commands.json.'));
    } else {
      try {
        const { commands } = JSON.parse(readFileSync(path.join(root, index), 'utf8'));
        if (!Array.isArray(commands) || !commands.length) problems.push(item(index, 'Expected indexed Ace commands.'));
        else
          for (const command of commands) {
            if (!command.filePath || !buildFiles.includes('build/commands/' + command.filePath)) {
              problems.push(item(index, `Missing indexed command file: ${command.filePath}.`));
            }
          }
      } catch (error) {
        problems.push(item(index, `Could not read command index: ${error.message}.`));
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
    else if (copied.some((entry) => entry.source === source && entry.flatten)) {
      problems.push(
        item(source, 'Package stubs must preserve their relative paths; tsdown.copy flatten must be false.')
      );
    }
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
      /(?:^|\/)scripts\//i.test(packed) ||
      /(?:^|\/)[^/]+\.(?:spec|test)\.[cm]?(?:js|ts)$/i.test(packed) ||
      /(?:^|\/)(?:tsconfig[^/]*\.json|(?:eslint|prettier|vitest|jest|playwright|tap|uvu|ava)(?:\.config)?\.[^/]+|\.eslintrc(?:\.[^/]+)?)$/i.test(
        packed
      )
    ) {
      problems.push(item(packed, 'Development tooling, examples, or tests should not ship in the package archive.'));
    }
  }

  return problems;
}

export async function checkArchive(root, profile, pkg, { destination } = {}) {
  if (profile.kind !== 'package') return [];
  const problems = [];
  if (destination !== undefined && !path.isAbsolute(destination)) {
    return [item('package.json', 'The retained archive destination must be an absolute path.')];
  }
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'verify-archive-'));
  let backupDirectory;
  let buildBackup;
  const hadBuild = existsSync(path.join(root, 'build'));
  let buildMoved = false;
  let retainedDestination;
  try {
    try {
      if (hadBuild) {
        try {
          // Keep generated declarations outside the checkout so build-time linters ignore them.
          backupDirectory = mkdtempSync(path.join(path.dirname(path.resolve(root)), '.verify-previous-'));
          buildBackup = path.join(backupDirectory, 'build');
          renameSync(path.join(root, 'build'), buildBackup);
          buildMoved = true;
        } catch (error) {
          problems.push(
            item('build', `Could not move existing build output aside before verification: ${error.message}.`)
          );
          return problems;
        }
      }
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
        if (error.signal) throw error;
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
      const analysis = analyzeArchive(root, profile, pkg, packed);
      if (analysis.length || destination === undefined) return analysis;
      try {
        copyFileSync(archive, destination, constants.COPYFILE_EXCL);
        retainedDestination = destination;
      } catch (error) {
        return [item('package.json', `Could not retain the verified package archive: ${error.message}.`)];
      }
      return [];
    } finally {
      if (buildMoved) {
        rmSync(path.join(root, 'build'), { recursive: true, force: true });
        try {
          renameSync(buildBackup, path.join(root, 'build'));
        } catch (error) {
          throw new Error(`Could not restore the previous build output from ${buildBackup}: ${error.message}`);
        }
      }
      if (backupDirectory) rmdirSync(backupDirectory);
      rmSync(temporary, { recursive: true, force: true });
    }
  } catch (error) {
    if (retainedDestination) rmSync(retainedDestination, { force: true });
    throw error;
  }
}
