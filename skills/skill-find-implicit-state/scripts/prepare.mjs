#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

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
  const results = []
  for (const entry of readdirSync(full)) {
    const nextRel = rel ? `${rel}/${entry}` : entry
    const explicitlyIncluded = [...includeSet].some(
      (inc) => nextRel === inc || nextRel.startsWith(`${inc}/`) || inc.startsWith(`${nextRel}/`)
    )
    if (SKIP_DIRS.has(entry) && !explicitlyIncluded) {
      continue
    }
    if (statSync(path.join(root, nextRel)).isDirectory()) {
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
    return !filePath.split('/').some((p) => SKIP_DIRS.has(p))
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
    /(?:^|\/)migrations?\//.test(filePath) &&
    (SOURCE_EXTENSIONS.has(path.extname(filePath)) || filePath.endsWith('.stub'))
  )
}

export function scanMigrationGuards(filePath, content) {
  const lines = content.split('\n')
  const tables = new Map()
  let currentTable = null

  const ensureTable = (name) => {
    if (!tables.has(name)) {
      tables.set(name, {
        table: name,
        path: filePath,
        nullableColumns: [],
        uniqueConstraints: [],
        foreignKeys: [],
        checkConstraints: [],
      })
    }
    return tables.get(name)
  }

  let lastColumnName = null

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    const lineNumber = i + 1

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

    const colDecl = trimmed.match(/(?:table|\.)\s*(?:string|text|integer|bigInteger|boolean|timestamp|datetime|date|json|jsonb|uuid|decimal|float|enum|specificType)\s*\(\s*['"`]([^'"`]+)['"`]/)
    if (colDecl) {
      lastColumnName = colDecl[1]
    }

    if (/\.nullable\s*\(/.test(trimmed)) {
      const colName = colDecl?.[1] ?? lastColumnName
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

    const delta = scanner.delta(line)

    if (trimmed.startsWith('//') || trimmed.startsWith('*')) {
      continue
    }

    if (topBraceDepth === 0) {
      if (/^(?:export\s+)?let\s+[A-Za-z_][A-Za-z0-9_]*/.test(trimmed)) {
        moduleMutableState.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      } else if (
        /^(?:export\s+)?const\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*new\s+(?:Map|Set|WeakMap|WeakSet)\b/.test(
          trimmed
        )
      ) {
        moduleMutableState.push({ path: filePath, line: lineNumber, snippet: trimmed.slice(0, 120) })
      }
    }

    const blockMatch = trimmed.match(
      /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:interface|type|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b.*\{/
    )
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

    const uiMatches = trimmed.match(/\b(?:useState|useRef|useReducer)\s*(?:<[^>]*>)?\s*\(/g)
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
  const commit = runGit(cwd, ['rev-parse', '--short', 'HEAD']).trim() || null
  const allFiles = listFiles(cwd, include)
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

  for (const filePath of sourceFiles) {
    let content = ''
    try {
      content = readFileSync(path.join(cwd, filePath), 'utf8')
    } catch {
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

  const guardsByTable = new Map()
  for (const filePath of migrationFiles) {
    let content = ''
    try {
      content = readFileSync(path.join(cwd, filePath), 'utf8')
    } catch {
      continue
    }
    for (const guard of scanMigrationGuards(filePath, content)) {
      const existing = guardsByTable.get(guard.table)
      if (!existing) {
        guardsByTable.set(guard.table, {
          table: guard.table,
          paths: [guard.path],
          nullableColumns: [...guard.nullableColumns],
          uniqueConstraints: [...guard.uniqueConstraints],
          foreignKeys: [...guard.foreignKeys],
          checkConstraints: [...guard.checkConstraints],
        })
      } else {
        if (!existing.paths.includes(guard.path)) existing.paths.push(guard.path)
        for (const col of guard.nullableColumns) {
          if (!existing.nullableColumns.includes(col)) existing.nullableColumns.push(col)
        }
        existing.uniqueConstraints.push(...guard.uniqueConstraints)
        existing.foreignKeys.push(...guard.foreignKeys)
        existing.checkConstraints.push(...guard.checkConstraints)
      }
    }
  }
  const schemaGuards = [...guardsByTable.values()]

  uiStateClusters.sort((a, b) => b.hookCount - a.hookCount)
  lifecycleComparisons.sort((a, b) => b.branchCount - a.branchCount)

  const cap = (list, limit = 40) => {
    const sorted = prioritizeCorePaths(list)
    return { total: sorted.length, items: sorted.slice(0, limit) }
  }

  return {
    target: cwd,
    runId,
    commit,
    include,
    summary: {
      sourceFileCount: sourceFiles.length,
      migrationFileCount: migrationFiles.length,
      recommendedSharding: recommendedShardingForCount(sourceFiles.length),
    },
    schemaGuards: schemaGuards.slice(0, 60),
    signals: {
      stateFieldClusters: cap(stateFieldClusters),
      moduleMutableState: cap(moduleMutableState),
      classStateFields: cap(classStateFields),
      uiStateClusters: cap(uiStateClusters),
      lifecycleComparisons: cap(lifecycleComparisons),
      storageKeys: cap(storageKeys),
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
  const result = prepareImplicitState(options)
  const json = JSON.stringify(result, null, 2) + '\n'
  if (options.out) {
    mkdirSync(path.dirname(options.out), { recursive: true })
    writeFileSync(options.out, json, 'utf8')
  } else {
    process.stdout.write(json)
  }
}
