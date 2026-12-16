import { acceptsRelease } from './fleet.mjs';

const FIRST_PARTY = /^@kevinjohn\/adonisjs-/;
const DEV_ONLY = new Set([
  '@adonisjs/eslint-config',
  '@adonisjs/prettier-config',
  '@adonisjs/tsconfig',
  '@poppinss/ts-exec',
  'c8',
  'eslint',
  'prettier',
  'rimraf',
  'shx',
  'tsdown',
  'typedoc',
  'typedoc-plugin-markdown',
  'typescript',
  'vitepress',
]);
const REQUIRED_PACKAGE_SCRIPTS = [
  'typecheck',
  'lint',
  'format',
  'format:check',
  'quick:test',
  'test',
  'test:built-exports',
  'test:consumer',
  'docs:build',
  'compile',
  'build',
  'check',
];
const REQUIRED_STARTER_SCRIPTS = [
  'test:app',
  'test:starter',
  'test:e2e:all',
  'test',
  'lint',
  'typecheck',
  'format',
  'format:check',
  'check',
  'check:changed',
];
const REQUIRED_CONVENTIONS_SCRIPTS = ['test', 'test:files', 'check:changed', 'verify', 'verify:all'];
const REQUIRED_PACKAGE_DEV_DEPENDENCIES = ['@poppinss/ts-exec', 'eslint', 'tsdown'];
const TYPESCRIPT_PEER_RANGE = '^5.9.3 || ^6.0.3';
const PACKAGE_MANAGER = 'pnpm@11.29.1';
const TSDOWN_MINIMUM = '0.23.10';

const PEER_FLOORS = {
  '@adonisjs/assembler': ['8.0.0'],
  '@adonisjs/auth': ['10.0.0'],
  '@adonisjs/bouncer': ['4.0.0'],
  '@adonisjs/core': ['7.0.0'],
  '@adonisjs/i18n': ['3.0.0'],
  '@adonisjs/limiter': ['3.0.0'],
  '@adonisjs/lucid': ['22.0.0'],
  '@adonisjs/mail': ['10.0.0'],
  '@adonisjs/session': ['8.1.0'],
  '@vinejs/vine': ['4.0.0'],
  luxon: ['3.0.0'],
  typescript: ['5.9.3', '6.0.3'],
};

const finding = (message) => ({
  item: 'metadata',
  path: 'package.json',
  message,
});

function releaseOf(specifier) {
  const text = String(specifier ?? '');
  const urlVersion = text.match(/(?:\/|\bv)(\d+\.\d+\.\d+)(?:\.tgz|\/|$)/);
  if (urlVersion) return urlVersion[1];
  const version = text.match(/^(?:[~^=]?)(\d+\.\d+\.\d+)$/);
  return version?.[1] ?? null;
}

function supportsNodeFloor(range, minimumMajor) {
  const branches = String(range ?? '')
    .split('||')
    .map((branch) => branch.trim());
  if (!branches.length || branches.some((branch) => !branch || /(?:\*|x)/i.test(branch))) return false;
  return branches.every((branch) => {
    const lowerBound = branch.match(/^(?:>=|\^|~|=)?\s*(\d+)(?:\.\d+)?(?:\.\d+)?(?:\s|$)/);
    return lowerBound !== null && Number(lowerBound[1]) >= minimumMajor;
  });
}

function compatibleRanges(left, right) {
  const normalize = (part) => {
    const partial = part.match(/^\^?(\d+)(?:\.(\d+))?(?:\.[x*])?$/i);
    return partial ? '^' + partial[1] + '.' + (partial[2] ?? '0') + '.0' : part;
  };
  right = String(right)
    .split('||')
    .map((part) => normalize(part.trim()))
    .join(' || ');
  const releases = (range) =>
    String(range)
      .split('||')
      .map((part) => releaseOf(part.trim()))
      .filter(Boolean);
  const leftReleases = releases(left);
  const rightReleases = releases(right);
  if (!leftReleases.length || !rightReleases.length) return false;
  return (
    rightReleases.some((version) => acceptsRelease(left, version)) ||
    leftReleases.some((version) => acceptsRelease(right, version))
  );
}

function meetsMinimumRelease(specifier, minimum) {
  const version = releaseOf(specifier);
  if (!version) return false;
  const candidate = version.split('.').map(Number);
  const floor = minimum.split('.').map(Number);
  for (let index = 0; index < candidate.length; index++) {
    if (candidate[index] !== floor[index]) return candidate[index] > floor[index];
  }
  return true;
}

function isDevelopmentOnly(name) {
  return name.startsWith('@types/') || name.startsWith('@japa/') || DEV_ONLY.has(name);
}

function meetsPeerFloor(name, range) {
  const floors = PEER_FLOORS[name];
  if (!floors) return true;
  const branches = String(range)
    .split('||')
    .map((part) => part.trim().match(/^\^(\d+\.\d+\.\d+)$/)?.[1]);
  return branches.every((version) => {
    if (!version) return false;
    const [major, minor, patch] = version.split('.').map(Number);
    const floor = floors.find((candidate) => candidate.startsWith(major + '.')) ?? floors[0];
    const [floorMajor, floorMinor, floorPatch] = floor.split('.').map(Number);
    return (
      major > floorMajor ||
      (major === floorMajor && (minor > floorMinor || (minor === floorMinor && patch >= floorPatch)))
    );
  });
}

/**
 * Checks the repository metadata and package scripts selected by a suite profile.
 * @param {string} root Absolute or relative repository root.
 * @param {{repository:string,kind:'package'|'starters'|'index'|'conventions',name?:string,databases:string[],commands:boolean}} profile Suite metadata profile.
 * @param {Record<string, any>} pkg Parsed package.json manifest.
 * @returns {{item:string,path:string,line?:number,message:string}[]}
 */
export function checkMetadata(_root, profile, pkg) {
  const found = [];
  const add = (message) => found.push(finding(message));
  const repositoryName = profile.repository;
  const repositoryUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const normalizedUrl = String(repositoryUrl ?? '').replace(/^git\+/, '');

  if (profile.kind === 'package' && pkg.name !== profile.name) add(`The package name must be \`${profile.name}\`.`);
  if (profile.kind === 'starters' && pkg.name !== repositoryName)
    add(`The package name must be \`${repositoryName}\`.`);
  if (profile.kind === 'package') {
    const expectedUrl = `https://github.com/Kevinjohn/${repositoryName}.git`;
    if (normalizedUrl !== expectedUrl) add(`The repository URL must be \`${expectedUrl}\`.`);
  }
  if (profile.kind === 'conventions') {
    if (pkg.name !== profile.name) add(`The package name must be \`${profile.name}\`.`);
    if (pkg.private !== true) add('The conventions package must be private.');
    if (!supportsNodeFloor(pkg.engines?.node, 22)) add('The Node engine must require Node 22 or later.');
  }
  if (profile.kind !== 'conventions') {
    if (pkg.license !== 'MIT') add('The package license must be `MIT`.');
    if (!supportsNodeFloor(pkg.engines?.node, 24)) add('The Node engine must require Node 24 or later.');
    if (pkg.packageManager !== PACKAGE_MANAGER) add(`The package manager must be pinned to \`${PACKAGE_MANAGER}\`.`);
  }
  if (profile.kind === 'package' || profile.kind === 'conventions') {
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?(?:\+[0-9A-Za-z][0-9A-Za-z.-]*)?$/.test(pkg.version ?? '')) {
      add('The package must declare a valid version.');
    }
  }
  if (pkg.type !== 'module') add('The package must set `type` to `module`.');

  const peers = pkg.peerDependencies ?? {};
  const dev = pkg.devDependencies ?? {};
  if (profile.kind === 'package') {
    if (peers.typescript !== TYPESCRIPT_PEER_RANGE || pkg.peerDependenciesMeta?.typescript?.optional !== true) {
      add(`The optional TypeScript peer must use \`${TYPESCRIPT_PEER_RANGE}\`.`);
    }
    for (const name of REQUIRED_PACKAGE_DEV_DEPENDENCIES) {
      if (!dev[name]) add(`The \`${name}\` development dependency is required.`);
    }
    if (dev.tsdown && !meetsMinimumRelease(dev.tsdown, TSDOWN_MINIMUM)) {
      add(`The \`tsdown\` development dependency must be at least \`${TSDOWN_MINIMUM}\`.`);
    }
  }
  for (const group of ['dependencies', 'optionalDependencies', 'devDependencies']) {
    if (Object.hasOwn(pkg[group] ?? {}, 'copyfiles')) {
      add(`Remove copyfiles from ${group}. Use tsdown copy rules for package assets.`);
    }
  }
  for (const [name, range] of Object.entries(peers)) {
    if (!meetsPeerFloor(name, range))
      add(`The peer range \`${name}: ${range}\` is below the agreed minimum ${PEER_FLOORS[name].join(' or ')}.`);
    if (FIRST_PARTY.test(name)) {
      const peerRelease = releaseOf(range);
      const devRelease = releaseOf(dev[name]);
      if (!dev[name]) add(`The first-party peer \`${name}\` must also be a devDependency.`);
      else if (/^\d+\.\d+\.\d+$/.test(String(range)) && !devRelease)
        add(`The first-party devDependency \`${name}\` must identify a release version.`);
      else if (peerRelease && devRelease && !acceptsRelease(range, devRelease)) {
        add(`The first-party peer \`${name}: ${range}\` does not accept development release \`${devRelease}\`.`);
      }
    }
    if (dev[name] && !FIRST_PARTY.test(name) && compatibleRanges(range, dev[name]) === false) {
      add(`The peer \`${name}: ${range}\` does not accept the development version \`${dev[name]}\`.`);
    }
  }
  for (const group of ['dependencies', 'optionalDependencies']) {
    for (const name of Object.keys(pkg[group] ?? {})) {
      if (isDevelopmentOnly(name))
        add(
          `Development tool \`${name}\` must not be a ${group === 'dependencies' ? 'production' : 'optional'} dependency.`
        );
      if (name.startsWith('@adonisjs/') && name !== '@adonisjs/presets') {
        add(
          `Framework package \`${name}\` must not be a ${group === 'dependencies' ? 'production' : 'optional'} dependency.`
        );
      }
    }
  }

  const requiredScripts =
    profile.kind === 'package'
      ? [...REQUIRED_PACKAGE_SCRIPTS, ...(profile.databases?.includes('pg') ? ['test:pg'] : [])]
      : profile.kind === 'starters'
        ? [...REQUIRED_STARTER_SCRIPTS, 'test:rc', ...(profile.databases?.includes('pg') ? ['test:pg'] : [])]
        : profile.kind === 'conventions'
          ? REQUIRED_CONVENTIONS_SCRIPTS
          : [];
  for (const script of requiredScripts) {
    if (typeof pkg.scripts?.[script] !== 'string' || !pkg.scripts[script].trim()) {
      add(`The \`${script}\` script is required.`);
    }
  }
  return found;
}
