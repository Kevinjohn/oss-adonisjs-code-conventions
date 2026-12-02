#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import {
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

const NON_COLUMN_TABLE_METHODS = new Set([
  'unique',
  'index',
  'primary',
  'foreign',
  'references',
  'dropColumn',
  'dropColumns',
  'dropUnique',
  'dropIndex',
  'dropForeign',
  'dropPrimary',
  'check',
  'checkRaw',
  'timestamps',
  'comment',
  'charset',
  'collate',
  'engine',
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
  const results = []
  for (const entry of readdirSync(full)) {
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

export function isMigrationFile(filePath) {
  return (
    !isTestFile(filePath) &&
    /(?:^|\/)migrations?\//.test(filePath) &&
    (SOURCE_EXTENSIONS.has(path.extname(filePath)) || filePath.endsWith('.stub'))
  )
}

export function scanMigrationGuards(filePath, content) {
  const lines = content.split('\n')
  const tables = new Map()
  let currentTable = null
  let lastColumnName = null

  const ensureTable = (name) => {
    if (!tables.has(name)) {
      tables.set(name, {
        table: name,
        path: filePath,
        direction: 'up',
        nullableColumns: [],
        uniqueConstraints: [],
        foreignKeys: [],
        checkConstraints: [],
      })
    }
    return tables.get(name)
  }

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    const lineNumber = i + 1

    // Stop scanning at down() so rollback constraints are never reported as active schema guards.
    if (/^(?:async\s+)?down\s*\(\s*\)/.test(trimmed)) {
      break
    }

    if (!trimmed) {
      lastColumnName = null
      continue
    }

    const tableNameProp = trimmed.match(/\btableName\s*=\s*['"`]([^'"`]+)['"`]/)
    if (tableNameProp) {
      currentTable = ensureTable(tableNameProp[1])
      lastColumnName = null
    }

    const tableMatch = trimmed.match(/(?:createTable|alterTable|table)\s*\(\s*['"`]([^'"`]+)['"`]/)
    if (tableMatch) {
      currentTable = ensureTable(tableMatch[1])
      lastColumnName = null
    }

    if (!currentTable) {
      continue
    }

    // Match any table/t column declaration method and reset lastColumnName so unsupported types never bleed.
    const anyTableCall = trimmed.match(/^(?:table|t)\.([a-zA-Z]+)\s*\(\s*(?:['"`]([^'"`]+)['"`])?/)
    let colNameOnLine = null
    if (anyTableCall) {
      const method = anyTableCall[1]
      const arg = anyTableCall[2] ?? null
      if (!NON_COLUMN_TABLE_METHODS.has(method) && arg) {
        lastColumnName = arg
        colNameOnLine = arg
      } else {
        lastColumnName = null
      }
    } else {
      const chainedCol = trimmed.match(/^\.([a-zA-Z]+)\s*\(\s*['"`]([^'"`]+)['"`]/)
      if (chainedCol && !NON_COLUMN_TABLE_METHODS.has(chainedCol[1])) {
        lastColumnName = chainedCol[2]
        colNameOnLine = chainedCol[2]
      }
    }

    if (/\.nullable\s*\(/.test(trimmed)) {
      const colName = colNameOnLine ?? lastColumnName
      if (colName && !currentTable.nullableColumns.includes(colName)) {
        currentTable.nullableColumns.push(colName)
      }
    }

    if (/\.unique\s*\(/.test(trimmed)) {
      currentTable.uniqueConstraints.push({ line: lineNumber, snippet: trimmed.slice(0, 120) })
    }

    if (/\.references\s*\(/.test(trimmed) || /\.foreign\s*\(/.test(trimmed)) {
      currentTable.foreignKeys.push({ line: lineNumber, snippet: trimmed.slice(0, 120) })
    }

    if (/\bCHECK\s*\(/i.test(trimmed) || /\.check(?:Raw)?\s*\(/.test(trimmed)) {
      currentTable.checkConstraints.push({ line: lineNumber, snippet: trimmed.slice(0, 120) })
    }
  }

  return [...tables.values()]
}

export function scanImplicitStateSignals(filePath, content) {
  const lines = content.split('\n')
  const stateFieldClusters = []
  const moduleMutableState = []
  const classStateFields = []
  const storageKeys = []

  let block = null
  let blockDepth = 0
  let blockFields = []
  let topBraceDepth = 0
  let uiHookCount = 0
  let lifecycleBranchCount = 0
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

    if (topBraceDepth === 0) {
      if (/^(?:export\s+)?let\s+[A-Za-z_][A-Za-z0-9_]*/.test(clean.trim())) {
        moduleMutableState.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      } else if (
        /^(?:export\s+)?const\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*new\s+(?:Map|Set|WeakMap|WeakSet)\b/.test(
          clean.trim()
        )
      ) {
        moduleMutableState.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      }
    }

    const blockMatch = clean
      .trim()
      .match(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:interface|type|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b.*\{/)
    if (blockMatch && !block) {
      block = { name: blockMatch[1], line: lineNumber }
      blockDepth = delta
      blockFields = []
    } else if (block) {
      const boolOrNullable = trimmed.match(
        /^(?:declare\s+|readonly\s+|public\s+|private\s+|protected\s+)?([A-Za-z_#][A-Za-z0-9_]*)\??\s*:\s*([^;=]+)/
      )
      if (boolOrNullable) {
        const fieldName = boolOrNullable[1]
        const typeExpr = boolOrNullable[2]
        if (/\bboolean\b/.test(typeExpr) || /\|\s*null\b/.test(typeExpr)) {
          blockFields.push(fieldName)
        }
      }
      if (
        /^(?:#[A-Za-z_][A-Za-z0-9_]*|private\s+(?!readonly\b)[A-Za-z_][A-Za-z0-9_]*)\??\s*(?::|=|;|$)/.test(
          trimmed
        ) &&
        !/^(?:#[A-Za-z_][A-Za-z0-9_]*|private\s+[A-Za-z_][A-Za-z0-9_]*)\s*\(/.test(trimmed)
      ) {
        classStateFields.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      }
      blockDepth += delta
      if (blockDepth <= 0) {
        if (blockFields.length >= 3) {
          stateFieldClusters.push({
            path: filePath,
            line: block.line,
            name: block.name,
            fields: blockFields,
          })
        }
        block = null
      }
    }

    // Match SKILL.md: count useState/useRef/useEffect (excluding useReducer).
    const uiMatches = clean.match(/\b(?:useState|useRef|useEffect)\s*(?:<[^>]*>)?\s*\(/g)
    if (uiMatches) {
      uiHookCount += uiMatches.length
    }

    if (/\b(?:status|state|mode|phase|step|stage)\b\s*(?:===|!==|==|!=)\s*['"]/.test(trimmed)) {
      lifecycleBranchCount += 1
    }

    const storageMatch = trimmed.match(
      /\b(?:(?:session|store)\.(?:put|get|forget)|(?:localStorage|sessionStorage)\.(?:setItem|getItem|removeItem)|(?:response|request)\.(?:cookie|plainCookie|encryptedCookie|clearCookie)|cache\.(?:get|set|delete|getOrSet))\(\s*(?:['"]([^'"]+)['"]|([A-Za-z_][A-Za-z0-9_.]*))/
    )
    if (storageMatch) {
      storageKeys.push({
        path: filePath,
        line: lineNumber,
        key: storageMatch[1] ?? storageMatch[2],
      })
    }

    topBraceDepth = Math.max(0, topBraceDepth + delta)
  }

  return {
    stateFieldClusters,
    moduleMutableState,
    classStateFields,
    storageKeys,
    uiStateCluster: uiHookCount >= 4 ? { path: filePath, hookCount: uiHookCount } : null,
    lifecycleComparison:
      lifecycleBranchCount >= 3 ? { path: filePath, branchCount: lifecycleBranchCount } : null,
  }
}

export function recommendedShardingForCount(sourceFileCount) {
  if (sourceFileCount <= 30) return 'single-agent'
  if (sourceFileCount <= 250) return 'small-batches'
  return 'subsystem-sharded'
}

export function prepareImplicitState({ target, include = [], runId = null }) {
  const cwd = path.resolve(target)
  const rootReal = realpathSync(cwd)
  const commit = runGit(cwd, ['rev-parse', '--short', 'HEAD'], { allowFailure: true }).trim() || null
  const normalizedInclude = normalizeInclude(include)
  const allFiles = listFiles(cwd, normalizedInclude)
  const sourceFiles = allFiles.filter(
    (f) => SOURCE_EXTENSIONS.has(path.extname(f)) && !isTestFile(f)
  )
  const migrationFiles = allFiles.filter((f) => isMigrationFile(f))

  const stateFieldClusters = []
  const moduleMutableState = []
  const classStateFields = []
  const storageKeys = []
  const uiStateClusters = []
  const lifecycleComparisons = []
  const unreadableFiles = []
  let readableSourceCount = 0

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
    const res = scanImplicitStateSignals(filePath, content)
    stateFieldClusters.push(...res.stateFieldClusters)
    moduleMutableState.push(...res.moduleMutableState)
    classStateFields.push(...res.classStateFields)
    storageKeys.push(...res.storageKeys)
    if (res.uiStateCluster) uiStateClusters.push(res.uiStateCluster)
    if (res.lifecycleComparison) lifecycleComparisons.push(res.lifecycleComparison)
  }

  // Keep per-file provenance instead of unioning unrelated apps/migrations by bare table name.
  const schemaGuardsAll = []
  for (const filePath of migrationFiles) {
    let content = ''
    try {
      content = readFileSync(path.join(cwd, filePath), 'utf8')
    } catch {
      unreadableFiles.push({ path: filePath, reason: 'unreadable' })
      continue
    }
    schemaGuardsAll.push(...scanMigrationGuards(filePath, content))
  }

  uiStateClusters.sort((a, b) => b.hookCount - a.hookCount || a.path.localeCompare(b.path))
  lifecycleComparisons.sort((a, b) => b.branchCount - a.branchCount || a.path.localeCompare(b.path))

  const capByPath = (list, limit = 40) => {
    const sorted = prioritizeCorePaths(list)
    return { total: sorted.length, items: sorted.slice(0, limit) }
  }
  const capPreSorted = (list, limit = 40) => ({ total: list.length, items: list.slice(0, limit) })

  return {
    target: cwd,
    runId,
    commit,
    include: normalizedInclude,
    summary: {
      sourceFileCount: readableSourceCount,
      migrationFileCount: migrationFiles.length,
      unreadableFileCount: unreadableFiles.length,
      recommendedSharding: recommendedShardingForCount(readableSourceCount),
    },
    unreadableFiles: unreadableFiles.slice(0, 20),
    schemaGuards: { total: schemaGuardsAll.length, items: schemaGuardsAll.slice(0, 60) },
    signals: {
      stateFieldClusters: capByPath(stateFieldClusters),
      moduleMutableState: capByPath(moduleMutableState),
      classStateFields: capByPath(classStateFields),
      uiStateClusters: capPreSorted(uiStateClusters),
      lifecycleComparisons: capPreSorted(lifecycleComparisons),
      storageKeys: capByPath(storageKeys),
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
  const result = prepareImplicitState(options)
  const json = JSON.stringify(result, null, 2) + '\n'
  if (options.out) {
    mkdirSync(path.dirname(options.out), { recursive: true })
    writeFileSync(options.out, json, 'utf8')
  } else {
    process.stdout.write(json)
  }
}
