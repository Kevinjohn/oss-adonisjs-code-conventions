#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])
const ALWAYS_SKIP_DIRS = new Set(['node_modules', '.git'])
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  '.adonisjs',
  'tmp',
  'examples',
  'example',
])

function prioritizeCorePaths(items) {
  const rank = (p) =>
    p.startsWith('src/') ||
    p.startsWith('app/') ||
    p.startsWith('apps/') ||
    /^packages\/[^/]+\/src\//.test(p)
      ? 0
      : 1
  return [...items].sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path))
}

export function isMainModule(metaUrl, argv1) {
  if (!argv1) return false
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(path.resolve(argv1))
  } catch {
    return false
  }
}

export function normalizeInclude(entries = []) {
  return entries
    .flatMap((entry) => String(entry).split(','))
    .map((entry) =>
      entry
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\//, '')
        .replace(/^\/+|\/+$/g, '')
    )
    .filter(Boolean)
}

export function createBraceScanner() {
  let inBlockComment = false
  let inTemplate = false
  // Tracks nested brace depths inside `${ ... }` template interpolations.
  const templateExprDepths = []

  return {
    stripLine(line) {
      let out = ''
      let quote = null
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i]
        const next = line[i + 1]

        if (inBlockComment) {
          if (ch === '*' && next === '/') {
            inBlockComment = false
            i += 1
          }
          continue
        }

        if (inTemplate) {
          if (ch === '\\') {
            i += 1
            continue
          }
          if (ch === '$' && next === '{') {
            inTemplate = false
            templateExprDepths.push(0)
            i += 1
            continue
          }
          if (ch === '`') {
            inTemplate = false
          }
          continue
        }

        if (quote) {
          if (ch === '\\') {
            i += 1
            continue
          }
          if (ch === quote) {
            quote = null
          }
          continue
        }

        if (ch === '/' && next === '/') {
          break
        }
        if (ch === '/' && next === '*') {
          inBlockComment = true
          i += 1
          continue
        }
        if (ch === '`') {
          inTemplate = true
          continue
        }
        if (ch === "'" || ch === '"') {
          quote = ch
          continue
        }
        if (templateExprDepths.length > 0) {
          if (ch === '{') {
            templateExprDepths[templateExprDepths.length - 1] += 1
          } else if (ch === '}') {
            const top = templateExprDepths[templateExprDepths.length - 1]
            if (top === 0) {
              templateExprDepths.pop()
              inTemplate = true
              continue
            }
            templateExprDepths[templateExprDepths.length - 1] = top - 1
          }
        }
        out += ch
      }
      return out
    },
    delta(line) {
      const clean = this.stripLine(line)
      let delta = 0
      for (const ch of clean) {
        if (ch === '{') delta += 1
        else if (ch === '}') delta -= 1
      }
      return delta
    },
  }
}

export function stripStringsAndComments(line) {
  return createBraceScanner().stripLine(line)
}

export function resolveCatalogPath(scriptDir = path.dirname(fileURLToPath(import.meta.url))) {
  const skillDir = path.resolve(scriptDir, '..')
  const candidates = [
    path.resolve(skillDir, '../../house/emergent-properties.md'),
    path.resolve(skillDir, 'emergent-properties.md'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  throw new Error(
    `Could not find emergent-properties.md lens catalog. Tried:\n- ${candidates.join('\n- ')}`
  )
}

function runGit(cwd, args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (allowFailure) {
      return ''
    }
    const stderr = error?.stderr ? String(error.stderr).trim() : error.message
    throw new Error(`git ${args.join(' ')} failed: ${stderr}`)
  }
}

function isInGitRepo(cwd) {
  return runGit(cwd, ['rev-parse', '--is-inside-work-tree'], { allowFailure: true }).trim() === 'true'
}

function walkFiles(root, includeSet, rel = '') {
  const full = path.join(root, rel)
  const entries = readdirSync(full)
  const results = []
  for (const entry of entries) {
    if (ALWAYS_SKIP_DIRS.has(entry)) {
      continue
    }
    const nextRel = rel ? `${rel}/${entry}` : entry
    const fullEntry = path.join(root, nextRel)
    let stat
    try {
      stat = lstatSync(fullEntry)
    } catch {
      continue
    }
    // Never follow symlinks during filesystem walks to avoid cycles or escaping target root.
    if (stat.isSymbolicLink()) {
      continue
    }
    const explicitlyIncluded = [...includeSet].some(
      (inc) =>
        nextRel === inc ||
        nextRel.startsWith(`${inc}/`) ||
        nextRel.includes(`/${inc}/`) ||
        inc.startsWith(`${nextRel}/`)
    )
    if (SKIP_DIRS.has(entry) && !explicitlyIncluded) {
      continue
    }
    if (stat.isDirectory()) {
      results.push(...walkFiles(root, includeSet, nextRel))
    } else if (stat.isFile()) {
      results.push(nextRel)
    }
  }
  return results
}

function listFiles(cwd, include = []) {
  const includeSet = new Set(normalizeInclude(include))
  const inGit = isInGitRepo(cwd)
  const raw = inGit
    ? runGit(cwd, ['ls-files', '-z']).split('\0').filter(Boolean)
    : walkFiles(cwd, includeSet)
  return raw.filter((filePath) => {
    const parts = filePath.split('/')
    if (parts.some((p) => ALWAYS_SKIP_DIRS.has(p))) {
      return false
    }
    const explicitlyIncluded = [...includeSet].some(
      (inc) => filePath === inc || filePath.startsWith(`${inc}/`) || filePath.includes(`/${inc}/`)
    )
    if (explicitlyIncluded) {
      return true
    }
    return !parts.some((p) => SKIP_DIRS.has(p))
  })
}

export function isTestFile(filePath) {
  return (
    /(?:^|\/)(?:tests?|e2e|__tests__|tooling)\//.test(filePath) ||
    /\.(spec|test)\.[cm]?[jt]sx?$/.test(filePath)
  )
}

function resolveRelativeImport(fromFile, specifier, sourceSet) {
  if (!specifier.startsWith('.')) {
    return null
  }
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier))
  const stripped = base.replace(/\.[cm]?[jt]sx?$/, '')
  const candidates = [
    base,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.mts`,
    `${stripped}.cts`,
    `${stripped}.js`,
    `${stripped}.mjs`,
    `${stripped}/index.ts`,
    `${stripped}/index.js`,
  ]
  for (const candidate of candidates) {
    if (sourceSet.has(candidate)) {
      return candidate
    }
  }
  return null
}

export function scanSourceSignals(filePath, content) {
  const lines = content.split('\n')
  const catchBlocks = []
  const awaitInLoops = []
  const unboundedPromiseAll = []
  const queriesWithoutLimit = []
  const bareClockCalls = []
  const capabilityGates = []
  const booleanClusters = []

  const isClockHelper = /(clock|time)/i.test(path.basename(filePath))

  let loopDepth = 0
  let loopBraceDepth = 0
  let inTypeBlock = null
  let typeBraceDepth = 0
  let typeBoolFields = []
  const scanner = createBraceScanner()

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineNumber = i + 1
    const trimmed = line.trim()

    const clean = scanner.stripLine(line)
    let delta = 0
    for (const ch of clean) {
      if (ch === '{') delta += 1
      else if (ch === '}') delta -= 1
    }

    if (trimmed.startsWith('//') || trimmed.startsWith('*')) {
      continue
    }

    const typeMatch = clean.trim().match(/^(?:export\s+)?(?:interface|type)\s+([A-Za-z_][A-Za-z0-9_]*)\b.*\{/)
    if (typeMatch && !inTypeBlock) {
      inTypeBlock = { name: typeMatch[1], line: lineNumber }
      typeBraceDepth = delta
      typeBoolFields = []
    } else if (inTypeBlock) {
      const boolField = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\??\s*:\s*boolean\b/)
      if (boolField) {
        typeBoolFields.push(boolField[1])
      }
      typeBraceDepth += delta
      if (typeBraceDepth <= 0) {
        if (typeBoolFields.length >= 3) {
          booleanClusters.push({
            path: filePath,
            line: inTypeBlock.line,
            name: inTypeBlock.name,
            fields: typeBoolFields,
          })
        }
        inTypeBlock = null
      }
    }

    if (/\bcatch\b/.test(clean)) {
      const windowText = lines.slice(i, Math.min(lines.length, i + 6)).join(' ')
      const bareCatch = /\bcatch\s*\{/.test(clean)
      const emptyBody = /\bcatch(?:\s*\([^)]*\))?\s*\{\s*\}/.test(windowText)
      const rethrows = /\bthrow\b/.test(windowText)
      if (emptyBody || !rethrows) {
        catchBlocks.push({
          path: filePath,
          line: lineNumber,
          bareCatch,
          emptyBody,
          snippet: trimmed.slice(0, 120),
        })
      }
    }

    const isLoopLine = /^(?:for|while)\s*\(/.test(clean.trim()) || /\bfor\s+await\s*\(/.test(clean)
    if (isLoopLine) {
      if (delta > 0) {
        loopDepth += 1
        loopBraceDepth += delta
      } else if (/\bawait\b/.test(clean) && !/\bfor\s+await\s*\(/.test(clean)) {
        // Single-line loop containing await on the same line.
        awaitInLoops.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      }
    } else if (loopDepth > 0) {
      if (/\bawait\b/.test(clean)) {
        awaitInLoops.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      }
      loopBraceDepth += delta
      if (loopBraceDepth <= 0) {
        loopDepth = 0
        loopBraceDepth = 0
      }
    }

    if (/Promise\.all\s*\([^)]*\.map\s*\(/.test(clean)) {
      unboundedPromiseAll.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
    }

    const nonDbFrom = /\b(?:Buffer|Array|Uint8Array|Int8Array|Set|Map|Object|DateTime|URL)\.from\s*\(/
    if (/\.(?:from|query)\s*\(/.test(clean) && !nonDbFrom.test(clean)) {
      const statementLines = [trimmed]
      for (let j = i + 1; j < Math.min(lines.length, i + 12); j += 1) {
        const next = lines[j].trim()
        if (!next || /^(?:const|let|var|return|if|for|while|await)\b/.test(next)) {
          break
        }
        statementLines.push(next)
      }
      const statementText = statementLines.join(' ')
      // Only genuinely row-bounded operations count as bounded; DELETE/UPDATE/increment/decrement stay flagged.
      const bounded = /\.(?:limit|first|paginate|count|insert)\s*\(/.test(statementText)
      if (!bounded) {
        queriesWithoutLimit.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      }
    }

    if (!isClockHelper && (/\bDate\.now\s*\(\)/.test(clean) || /\bnew\s+Date\s*\(\)/.test(clean))) {
      bareClockCalls.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
    }

    if (/\bhasTable\s*\(/.test(clean) || /\.enabled\.includes\s*\(/.test(clean)) {
      capabilityGates.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
    }
  }

  return {
    booleanClusters,
    catchBlocks,
    awaitInLoops,
    unboundedPromiseAll,
    queriesWithoutLimit,
    bareClockCalls,
    capabilityGates,
  }
}

export function computeCoChangeClusters(cwd, sourceSet) {
  if (!isInGitRepo(cwd)) {
    return []
  }
  const gitRoot = runGit(cwd, ['rev-parse', '--show-toplevel'], { allowFailure: true }).trim()
  const targetRel = gitRoot
    ? path.posix.relative(gitRoot.replace(/\\/g, '/'), cwd.replace(/\\/g, '/'))
    : ''

  const log = runGit(
    cwd,
    [
      'log',
      '-n',
      '200',
      '--first-parent',
      '--diff-merges=first-parent',
      '--name-only',
      '-z',
      '--pretty=format:---',
    ],
    { allowFailure: true }
  )
  if (!log) {
    return []
  }
  const pairCounts = new Map()
  for (const chunk of log.split('---')) {
    const files = [
      ...new Set(
        chunk
          .split(/\0|\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((repoRel) =>
            targetRel && repoRel.startsWith(`${targetRel}/`)
              ? repoRel.slice(targetRel.length + 1)
              : repoRel
          )
          .filter((f) => sourceSet.has(f))
      ),
    ]
    if (files.length < 2 || files.length > 25) {
      continue
    }
    files.sort()
    for (let i = 0; i < files.length; i += 1) {
      for (let j = i + 1; j < files.length; j += 1) {
        const key = `${files[i]} <> ${files[j]}`
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1)
      }
    }
  }
  return [...pairCounts.entries()]
    .filter(([, count]) => count >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([pair, count]) => ({ files: pair.split(' <> '), coChanges: count }))
}

export function recommendedShardingForCount(sourceFileCount) {
  if (sourceFileCount <= 30) return 'single-agent'
  if (sourceFileCount <= 250) return 'small-batches'
  return 'subsystem-sharded'
}

export function prepareEmergentProperties({ target, include = [], runId = null }) {
  const catalogPath = resolveCatalogPath()
  const cwd = path.resolve(target)
  const rootReal = realpathSync(cwd)
  const commit = runGit(cwd, ['rev-parse', '--short', 'HEAD'], { allowFailure: true }).trim() || null
  const normalizedInclude = normalizeInclude(include)
  const allFiles = listFiles(cwd, normalizedInclude)

  const codeFiles = allFiles.filter((f) => SOURCE_EXTENSIONS.has(path.extname(f)))
  const sourceFiles = codeFiles.filter((f) => !isTestFile(f))
  const testFiles = codeFiles.filter((f) => isTestFile(f))
  const sourceSet = new Set(sourceFiles)

  const importersByFile = new Map()
  const unreadableFiles = []
  let readableSourceCount = 0
  const aggregate = {
    booleanClusters: [],
    catchBlocks: [],
    awaitInLoops: [],
    unboundedPromiseAll: [],
    queriesWithoutLimit: [],
    bareClockCalls: [],
    capabilityGates: [],
  }

  const importPattern = /(?:import|export)\s+[^'"]*?\sfrom\s+['"]([^'"]+)['"]/g

  for (const filePath of sourceFiles) {
    const fullPath = path.join(cwd, filePath)
    let content = ''
    try {
      const stat = lstatSync(fullPath)
      if (stat.isSymbolicLink()) {
        const real = realpathSync(fullPath)
        if (!real.startsWith(`${rootReal}${path.sep}`)) {
          unreadableFiles.push({ path: filePath, reason: 'symlink-outside-target' })
          continue
        }
      }
      content = readFileSync(fullPath, 'utf8')
      readableSourceCount += 1
    } catch {
      unreadableFiles.push({ path: filePath, reason: 'unreadable' })
      continue
    }

    for (const match of content.matchAll(importPattern)) {
      const resolved = resolveRelativeImport(filePath, match[1], sourceSet)
      if (!resolved || resolved === filePath) {
        continue
      }
      const importers = importersByFile.get(resolved) ?? new Set()
      importers.add(filePath)
      importersByFile.set(resolved, importers)
    }

    const signals = scanSourceSignals(filePath, content)
    for (const key of Object.keys(aggregate)) {
      aggregate[key].push(...signals[key])
    }
  }

  const gravityWells = [...importersByFile.entries()]
    .map(([filePath, importers]) => {
      const folders = new Set([...importers].map((f) => path.posix.dirname(f)))
      return { path: filePath, importerCount: importers.size, distinctFolders: folders.size }
    })
    .filter((entry) => entry.importerCount >= 4)
    .sort((a, b) => b.importerCount - a.importerCount)
    .slice(0, 15)

  const coChangeClusters = computeCoChangeClusters(cwd, sourceSet)

  const cap = (list, limit = 30) => {
    const sorted = prioritizeCorePaths(list)
    return { total: sorted.length, items: sorted.slice(0, limit) }
  }

  return {
    target: cwd,
    catalogPath,
    runId,
    commit,
    include: normalizedInclude,
    summary: {
      sourceFileCount: readableSourceCount,
      testFileCount: testFiles.length,
      unreadableFileCount: unreadableFiles.length,
      recommendedSharding: recommendedShardingForCount(readableSourceCount),
    },
    unreadableFiles: unreadableFiles.slice(0, 20),
    gravityWells,
    coChangeClusters,
    signals: {
      booleanClusters: cap(aggregate.booleanClusters),
      catchBlocks: cap(aggregate.catchBlocks),
      awaitInLoops: cap(aggregate.awaitInLoops),
      unboundedPromiseAll: cap(aggregate.unboundedPromiseAll),
      queriesWithoutLimit: cap(aggregate.queriesWithoutLimit),
      bareClockCalls: cap(aggregate.bareClockCalls),
      capabilityGates: cap(aggregate.capabilityGates),
    },
  }
}

export function parseCli(argv) {
  const options = { target: process.cwd(), out: undefined, include: [], runId: null }
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i]
    const eq = raw.indexOf('=')
    const flag = eq === -1 ? raw : raw.slice(0, eq)
    const inlineVal = eq === -1 ? undefined : raw.slice(eq + 1)

    const nextValue = () => {
      if (inlineVal !== undefined) {
        if (!inlineVal) throw new Error(`Missing value for ${flag}`)
        return inlineVal
      }
      const val = argv[++i]
      if (!val || val.startsWith('--')) {
        throw new Error(`Missing value for ${flag}`)
      }
      return val
    }

    if (flag === '--target') {
      options.target = nextValue()
    } else if (flag === '--out') {
      options.out = nextValue()
    } else if (flag === '--include') {
      options.include.push(...normalizeInclude([nextValue()]))
    } else if (flag === '--run-id') {
      options.runId = nextValue()
    } else {
      throw new Error(`Unknown option: ${raw}`)
    }
  }
  return options
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const options = parseCli(process.argv.slice(2))
  const result = prepareEmergentProperties(options)
  const json = JSON.stringify(result, null, 2) + '\n'
  if (options.out) {
    mkdirSync(path.dirname(options.out), { recursive: true })
    writeFileSync(options.out, json, 'utf8')
  } else {
    process.stdout.write(json)
  }
}
