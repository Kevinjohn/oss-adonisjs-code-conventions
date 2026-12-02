#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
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
  const rank = (p) => (p.startsWith('src/') || p.startsWith('app/') || p.startsWith('apps/') ? 0 : 1)
  return [...items].sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path))
}

export function createBraceScanner() {
  let inBlockComment = false
  let inTemplate = false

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
            out += '{'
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

function runGit(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    return ''
  }
}

function walkFiles(root, includeSet, rel = '') {
  const full = path.join(root, rel)
  const entries = readdirSync(full)
  const results = []
  for (const entry of entries) {
    const nextRel = rel ? `${rel}/${entry}` : entry
    const explicitlyIncluded = [...includeSet].some(
      (inc) => nextRel === inc || nextRel.startsWith(`${inc}/`) || inc.startsWith(`${nextRel}/`)
    )
    if (SKIP_DIRS.has(entry) && !explicitlyIncluded) {
      continue
    }
    const stat = statSync(path.join(root, nextRel))
    if (stat.isDirectory()) {
      results.push(...walkFiles(root, includeSet, nextRel))
    } else {
      results.push(nextRel)
    }
  }
  return results
}

function listFiles(cwd, include = []) {
  const includeSet = new Set(include.map((s) => s.replace(/^\/+|\/+$/g, '')))
  const tracked = runGit(cwd, ['ls-files']).trim()
  const raw = tracked ? tracked.split('\n').filter(Boolean) : walkFiles(cwd, includeSet)
  return raw.filter((filePath) => {
    const explicitlyIncluded = [...includeSet].some(
      (inc) => filePath === inc || filePath.startsWith(`${inc}/`)
    )
    if (explicitlyIncluded) {
      return true
    }
    const parts = filePath.split('/')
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

    const delta = scanner.delta(line)

    if (trimmed.startsWith('//') || trimmed.startsWith('*')) {
      continue
    }

    const typeMatch = trimmed.match(/^(?:export\s+)?(?:interface|type)\s+([A-Za-z_][A-Za-z0-9_]*)\b.*\{/)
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

    if (/\bcatch\b/.test(trimmed)) {
      const windowText = lines.slice(i, Math.min(lines.length, i + 6)).join(' ')
      const bareCatch = /\bcatch\s*\{/.test(trimmed)
      const emptyBody = /\bcatch(?:\s*\([^)]*\))?\s*\{\s*\}/.test(windowText)
      const rethrows = /\bthrow\b/.test(windowText)
      if (bareCatch || emptyBody || !rethrows) {
        catchBlocks.push({
          path: filePath,
          line: lineNumber,
          bareCatch,
          emptyBody,
          snippet: trimmed.slice(0, 120),
        })
      }
    }

    if (/^(?:for|while)\s*\(/.test(trimmed) || /\bfor\s+await\s*\(/.test(trimmed)) {
      loopDepth += 1
      loopBraceDepth += delta
    } else if (loopDepth > 0) {
      if (/\bawait\b/.test(trimmed)) {
        awaitInLoops.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      }
      loopBraceDepth += delta
      if (loopBraceDepth <= 0) {
        loopDepth = 0
        loopBraceDepth = 0
      }
    }

    if (/Promise\.all\s*\([^)]*\.map\s*\(/.test(trimmed)) {
      unboundedPromiseAll.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
    }

    const nonDbFrom = /\b(?:Buffer|Array|Uint8Array|Int8Array|Set|Map|Object|DateTime|URL)\.from\s*\(/
    if (/\.(?:from|query)\s*\(/.test(trimmed) && !nonDbFrom.test(trimmed)) {
      const statementLines = [trimmed]
      for (let j = i + 1; j < Math.min(lines.length, i + 12); j += 1) {
        const next = lines[j].trim()
        if (!next || /^(?:const|let|var|return|if|for|while|await)\b/.test(next)) {
          break
        }
        statementLines.push(next)
      }
      const statementText = statementLines.join(' ')
      // Only genuinely row-bounded operations count as bounded; unbounded DELETE/UPDATE/whereIn stay flagged.
      const bounded = /\.(?:limit|first|paginate|count|insert|increment|decrement)\s*\(/.test(
        statementText
      )
      if (!bounded) {
        queriesWithoutLimit.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      }
    }

    if (!isClockHelper && (/\bDate\.now\s*\(\)/.test(trimmed) || /\bnew\s+Date\s*\(\)/.test(trimmed))) {
      bareClockCalls.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
    }

    if (/\bhasTable\s*\(/.test(trimmed) || /\.enabled\.includes\s*\(/.test(trimmed)) {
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
  // Include merge commits via --first-parent --diff-merges=first-parent so PR-merge repos work.
  const log = runGit(cwd, [
    'log',
    '-n',
    '200',
    '--first-parent',
    '--diff-merges=first-parent',
    '--name-only',
    '--pretty=format:---',
  ])
  if (!log) {
    return []
  }
  const pairCounts = new Map()
  for (const chunk of log.split('---')) {
    const files = [...new Set(chunk.split('\n').map((s) => s.trim()).filter((f) => sourceSet.has(f)))]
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
  const commit = runGit(cwd, ['rev-parse', '--short', 'HEAD']).trim() || null
  const allFiles = listFiles(cwd, include)

  const codeFiles = allFiles.filter((f) => SOURCE_EXTENSIONS.has(path.extname(f)))
  const sourceFiles = codeFiles.filter((f) => !isTestFile(f))
  const testFiles = codeFiles.filter((f) => isTestFile(f))
  const sourceSet = new Set(sourceFiles)

  const importersByFile = new Map()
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
    let content = ''
    try {
      content = readFileSync(path.join(cwd, filePath), 'utf8')
    } catch {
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
    include,
    summary: {
      sourceFileCount: sourceFiles.length,
      testFileCount: testFiles.length,
      recommendedSharding: recommendedShardingForCount(sourceFiles.length),
    },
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

function parseCli(argv) {
  const options = { target: process.cwd(), out: undefined, include: [], runId: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--target' && argv[i + 1]) {
      options.target = argv[++i]
    } else if (arg === '--out' && argv[i + 1]) {
      options.out = argv[++i]
    } else if (arg === '--include' && argv[i + 1]) {
      options.include.push(...argv[++i].split(',').filter(Boolean))
    } else if (arg === '--run-id' && argv[i + 1]) {
      options.runId = argv[++i]
    }
  }
  return options
}

if (import.meta.url === `file://${process.argv[1]}`) {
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
