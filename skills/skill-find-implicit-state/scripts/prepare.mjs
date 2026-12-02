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
  const rank = (p) => (p.startsWith('src/') || p.startsWith('app/') ? 0 : 1)
  return [...items].sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path))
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

function walkFiles(root, rel = '') {
  const full = path.join(root, rel)
  const results = []
  for (const entry of readdirSync(full)) {
    if (SKIP_DIRS.has(entry)) {
      continue
    }
    const nextRel = rel ? `${rel}/${entry}` : entry
    if (statSync(path.join(root, nextRel)).isDirectory()) {
      results.push(...walkFiles(root, nextRel))
    } else {
      results.push(nextRel)
    }
  }
  return results
}

function listFiles(cwd) {
  const tracked = runGit(cwd, ['ls-files']).trim()
  const raw = tracked ? tracked.split('\n').filter(Boolean) : walkFiles(cwd)
  return raw.filter((filePath) => !filePath.split('/').some((p) => SKIP_DIRS.has(p)))
}

function isTestFile(filePath) {
  return (
    filePath.startsWith('tests/') ||
    filePath.includes('/tests/') ||
    /\.(spec|test)\.[cm]?[jt]sx?$/.test(filePath)
  )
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

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineNumber = i + 1
    const trimmed = line.trim()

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
      blockDepth = (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0)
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
      blockDepth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0)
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
      /\b(?:(?:session|store)\.(?:put|get|forget)|(?:localStorage|sessionStorage)\.(?:setItem|getItem|removeItem))\(\s*(?:['"]([^'"]+)['"]|([A-Za-z_][A-Za-z0-9_.]*))/
    )
    if (storageMatch) {
      storageKeys.push({
        path: filePath,
        line: lineNumber,
        key: storageMatch[1] ?? storageMatch[2],
      })
    }

    topBraceDepth = Math.max(
      0,
      topBraceDepth + (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0)
    )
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

export function prepareImplicitState({ target }) {
  const cwd = path.resolve(target)
  const commit = runGit(cwd, ['rev-parse', '--short', 'HEAD']).trim() || null
  const allFiles = listFiles(cwd)
  const sourceFiles = allFiles.filter(
    (f) => SOURCE_EXTENSIONS.has(path.extname(f)) && !isTestFile(f)
  )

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

  uiStateClusters.sort((a, b) => b.hookCount - a.hookCount)
  lifecycleComparisons.sort((a, b) => b.branchCount - a.branchCount)

  const cap = (list, limit = 40) => {
    const sorted = prioritizeCorePaths(list)
    return { total: sorted.length, items: sorted.slice(0, limit) }
  }

  return {
    target: cwd,
    commit,
    summary: {
      sourceFileCount: sourceFiles.length,
      recommendedSharding: sourceFiles.length > 30 ? 'shard-by-subsystem' : 'single-agent',
    },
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
  const options = { target: process.cwd(), out: undefined }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--target' && argv[i + 1]) {
      options.target = argv[++i]
    } else if (arg === '--out' && argv[i + 1]) {
      options.out = argv[++i]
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
