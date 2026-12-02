#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const IGNORED_IDENTIFIERS = new Set([
  'aftereach',
  'assert',
  'async',
  'await',
  'beforeeach',
  'boolean',
  'break',
  'case',
  'catch',
  'class',
  'cleanup',
  'const',
  'continue',
  'default',
  'defineconfig',
  'delete',
  'describe',
  'else',
  'enum',
  'existssync',
  'export',
  'extends',
  'false',
  'finally',
  'from',
  'function',
  'implements',
  'import',
  'index',
  'interface',
  'length',
  'makeconfig',
  'mkdirsync',
  'null',
  'number',
  'object',
  'options',
  'private',
  'promise',
  'protected',
  'public',
  'readfilesync',
  'readonly',
  'record',
  'result',
  'return',
  'rmsync',
  'static',
  'string',
  'super',
  'switch',
  'test',
  'this',
  'throw',
  'true',
  'type',
  'typeof',
  'undefined',
  'unknown',
  'value',
  'values',
  'void',
  'while',
  'writefilesync',
])

const SKIP_SIBLING_DIRS = new Set([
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

function runCommand(cwd, bin, args, allowFailure = false) {
  try {
    return execFileSync(bin, args, {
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
    throw new Error(`${bin} ${args.join(' ')} failed: ${stderr}`)
  }
}

function runGit(cwd, args, allowFailure = false) {
  return runCommand(cwd, 'git', args, allowFailure)
}

export function isTestPath(filePath) {
  return (
    /(?:^|\/)(?:tests?|e2e|__tests__|tooling)\//.test(filePath) ||
    /\.(spec|test)\.[cm]?[jt]sx?$/.test(filePath)
  )
}

export function isPrReference(diffSpec) {
  return Boolean(
    diffSpec && (/^\d{1,6}$/.test(diffSpec) || /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+/.test(diffSpec))
  )
}

function hasLocalCommit(cwd, oid) {
  if (!oid) return false
  try {
    execFileSync('git', ['cat-file', '-e', `${oid}^{commit}`], {
      cwd,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    return true
  } catch {
    return false
  }
}

export function resolveDiffSource(cwd, diffSpec) {
  if (isPrReference(diffSpec)) {
    const raw = runCommand(cwd, 'gh', ['pr', 'view', diffSpec, '--json', 'baseRefOid,headRefOid,files'])
    const parsed = JSON.parse(raw)
    if (parsed.baseRefOid && parsed.headRefOid && hasLocalCommit(cwd, parsed.baseRefOid) && hasLocalCommit(cwd, parsed.headRefOid)) {
      return { kind: 'git', args: ['diff', `${parsed.baseRefOid}..${parsed.headRefOid}`] }
    }
    return { kind: 'gh-pr', ref: diffSpec, files: parsed.files ?? [] }
  }
  return { kind: 'git', args: resolveDiffArgs(cwd, diffSpec) }
}

export function resolveDiffArgs(cwd, diffSpec) {
  if (diffSpec === 'working-tree') {
    return ['diff', 'HEAD']
  }

  if (diffSpec) {
    return diffSpec.includes('..') ? ['diff', diffSpec] : ['diff', `${diffSpec}...HEAD`]
  }

  // Only treat tracked modifications/staged changes as working-tree work; ignore untracked (??) files.
  const trackedChanges = runGit(cwd, ['status', '--porcelain'], true)
    .split('\n')
    .filter((line) => line.length > 0 && !line.startsWith('?? '))
  if (trackedChanges.length > 0) {
    return ['diff', 'HEAD']
  }

  for (const base of ['origin/main', 'main', 'origin/master', 'master']) {
    const exists = runGit(cwd, ['rev-parse', '--verify', '--quiet', base], true).trim()
    if (exists) {
      const mergeBase = runGit(cwd, ['merge-base', base, 'HEAD'], true).trim()
      const head = runGit(cwd, ['rev-parse', 'HEAD'], true).trim()
      if (mergeBase && mergeBase !== head) {
        return ['diff', `${base}...HEAD`]
      }
    }
  }

  // Handle merge commits cleanly by diffing against first parent.
  const parents = runGit(cwd, ['rev-list', '--parents', '-n', '1', 'HEAD'], true).trim().split(' ')
  if (parents.length >= 3) {
    return ['diff', 'HEAD^1..HEAD']
  }
  return ['diff', 'HEAD~1..HEAD']
}

export function extractSymbolsFromPatch(patchText) {
  const symbols = new Set()
  const addSymbol = (name) => {
    if (name && name.length >= 4 && !IGNORED_IDENTIFIERS.has(name.toLowerCase())) {
      symbols.add(name)
    }
  }

  const linePatterns = [
    /^[+-]\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|type|interface|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/,
    /^[+-]\s*(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)/,
    /^[+-]\s*(?:public|private|protected)?\s*(?:static\s+)?(?:async\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
  ]
  const hunkPatterns = [
    /\b(?:function|class|interface|type)\s+([A-Za-z_][A-Za-z0-9_]*)/,
    /\b(?:async\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
  ]

  let skipFile = false

  for (const line of patchText.split('\n')) {
    if (line.startsWith('+++ b/')) {
      const p = line.slice(6).trim()
      skipFile = isTestPath(p) || p.endsWith('.md')
      continue
    }
    if (line.startsWith('---') || skipFile) {
      continue
    }
    if (line.startsWith('@@')) {
      const ctxIndex = line.indexOf('@@', 2)
      const headerCtx = ctxIndex === -1 ? '' : line.slice(ctxIndex + 2).trim()
      for (const pattern of hunkPatterns) {
        const match = headerCtx.match(pattern)
        if (match) {
          addSymbol(match[1])
          break
        }
      }
      continue
    }
    for (const pattern of linePatterns) {
      const match = line.match(pattern)
      if (!match) {
        continue
      }
      addSymbol(match[1])
      break
    }
  }

  return [...symbols].slice(0, 40)
}

export function extractDocSignalsFromPatch(cwd, patchText) {
  const identifiers = new Set()
  const anchors = []
  const seenAnchors = new Set()
  let currentFile = null

  const anchorPattern = /([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)#L(\d+)(?:-L(\d+))?/g
  const backtickPattern = /`([A-Za-z_][A-Za-z0-9_.-]{3,}|--[a-z][a-z0-9-]+)`/g

  for (const line of patchText.split('\n')) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6).trim()
      continue
    }
    if (!currentFile || !currentFile.endsWith('.md')) {
      continue
    }
    if ((!line.startsWith('+') && !line.startsWith('-')) || line.startsWith('+++') || line.startsWith('---')) {
      continue
    }

    if (line.startsWith('+')) {
      for (const match of line.matchAll(anchorPattern)) {
        const before = line.slice(Math.max(0, (match.index ?? 0) - 12), match.index ?? 0)
        if (before.includes('://') || /https?:$/.test(before)) {
          continue
        }
        const rawTarget = match[1]
        const startLine = Number(match[2])
        const key = `${currentFile}:${rawTarget}#L${startLine}`
        if (seenAnchors.has(key)) continue
        seenAnchors.add(key)

        const resolvedFromDoc = path.resolve(cwd, path.dirname(currentFile), rawTarget)
        const resolvedFromRoot = path.resolve(cwd, rawTarget)
        const fullPath = existsSync(resolvedFromDoc)
          ? resolvedFromDoc
          : existsSync(resolvedFromRoot)
            ? resolvedFromRoot
            : null

        if (!fullPath) {
          anchors.push({ doc: currentFile, target: rawTarget, line: startLine, status: 'missing-file' })
        } else {
          const lineCount = readFileSync(fullPath, 'utf8').split('\n').length
          const status = startLine > lineCount ? 'out-of-range' : 'ok'
          anchors.push({ doc: currentFile, target: rawTarget, line: startLine, lineCount, status })
        }
      }
    }

    for (const match of line.matchAll(backtickPattern)) {
      const token = match[1]
      if (/^[A-Z][A-Z0-9_]{3,}$/.test(token) || /[A-Z]/.test(token) || token.includes('_') || token.startsWith('--')) {
        if (!IGNORED_IDENTIFIERS.has(token.toLowerCase())) {
          identifiers.add(token)
        }
      }
    }
  }

  return {
    identifiers: [...identifiers].slice(0, 30),
    anchors: anchors.slice(0, 40),
    brokenAnchors: anchors.filter((a) => a.status !== 'ok'),
  }
}

export function extractAddedEnvKeys(patchText) {
  const keys = new Set()
  const envGet = /\benv\.get\(\s*['"]([A-Z0-9_]+)['"]/g
  const processEnv = /\bprocess\.env\.([A-Z][A-Z0-9_]{2,})\b/g

  for (const line of patchText.split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) {
      continue
    }
    for (const match of line.matchAll(envGet)) {
      keys.add(match[1])
    }
    for (const match of line.matchAll(processEnv)) {
      keys.add(match[1])
    }
  }

  return [...keys]
}

export function prepareNegativeSpace({ target, diff, include = [], runId = null }) {
  const cwd = path.resolve(target)
  const includeSet = new Set(include.map((s) => s.replace(/^\/+|\/+$/g, '')))
  const source = resolveDiffSource(cwd, diff)

  let diffLabel = ''
  let changedFiles = []
  let patch = ''

  if (source.kind === 'gh-pr') {
    diffLabel = `pr:${source.ref}`
    patch = runCommand(cwd, 'gh', ['pr', 'diff', source.ref], false)
    changedFiles = source.files.map((f) => ({ status: f.status ?? 'M', path: f.path }))
    if (changedFiles.length === 0 && patch.trim()) {
      for (const line of patch.split('\n')) {
        if (line.startsWith('+++ b/')) {
          changedFiles.push({ status: 'M', path: line.slice(6).trim() })
        }
      }
    }
  } else {
    diffLabel = source.args.slice(1).join(' ')
    // Fail loudly if git diff fails (e.g. bad ref) instead of silently reporting empty.
    const nameStatusRaw = runGit(cwd, [...source.args, '--name-status'], false).trim()
    if (nameStatusRaw) {
      changedFiles = nameStatusRaw.split('\n').map((line) => {
        const parts = line.split('\t')
        const status = parts[0]
        const filePath = parts[parts.length - 1]
        return { status, path: filePath }
      })
      patch = runGit(cwd, [...source.args, '--unified=0'], false)
    }
  }

  if (changedFiles.length === 0) {
    return {
      target: cwd,
      runId,
      diff: diffLabel,
      empty: true,
      triage: 'empty',
      changedFiles: [],
      changedSymbols: [],
      docSignals: { identifiers: [], anchors: [], brokenAnchors: [] },
      outsideReferences: [],
      siblingFiles: [],
      addedEnvKeys: [],
      envExampleFiles: [],
      missingEnvKeys: [],
    }
  }

  const changedSet = new Set(changedFiles.map((f) => f.path))
  const changedSymbols = extractSymbolsFromPatch(patch)
  const docSignals = extractDocSignalsFromPatch(cwd, patch)

  const docsOnly = changedFiles.every(
    (f) => f.path.endsWith('.md') || f.path.startsWith('docs/') || f.path.includes('/docs/')
  )
  const highRiskPath = changedFiles.some(
    (f) =>
      f.status.startsWith('D') ||
      f.status.startsWith('R') ||
      /(migration|schema|auth|middleware|route|config|openapi|types)/i.test(f.path)
  )
  const triage = docsOnly ? 'docs-only' : changedFiles.length <= 3 && !highRiskPath ? 'small' : 'full'

  const symbolsToSearch = [...new Set([...changedSymbols, ...docSignals.identifiers])].slice(0, 40)
  const outsideReferences = []
  for (const symbol of symbolsToSearch) {
    const grepArgs = symbol.startsWith('--')
      ? ['grep', '-n', '-F', '--', symbol]
      : ['grep', '-n', '-w', '--', symbol]
    const raw = runGit(cwd, grepArgs, true).trim()
    if (!raw) {
      continue
    }
    const codeHits = []
    const docHits = []
    for (const line of raw.split('\n')) {
      const firstColon = line.indexOf(':')
      const secondColon = line.indexOf(':', firstColon + 1)
      if (firstColon === -1 || secondColon === -1) {
        continue
      }
      const filePath = line.slice(0, firstColon)
      if (changedSet.has(filePath)) {
        continue
      }
      const lineNumber = Number(line.slice(firstColon + 1, secondColon))
      const text = line.slice(secondColon + 1).trim().slice(0, 140)
      const hit = { path: filePath, line: lineNumber, text }
      if (filePath.endsWith('.md')) {
        if (docHits.length < 10) docHits.push(hit)
      } else if (codeHits.length < 15) {
        codeHits.push(hit)
      }
    }
    if (codeHits.length > 0 || docHits.length > 0) {
      outsideReferences.push({ symbol, codeHits, docHits })
    }
  }

  const tracked = runGit(cwd, ['ls-files'], true).trim().split('\n').filter(Boolean)
  const isIncluded = (filePath) =>
    [...includeSet].some((inc) => filePath === inc || filePath.startsWith(`${inc}/`))

  const changedDirs = new Set(
    changedFiles
      .map((f) => path.dirname(f.path))
      .filter((dir) => dir !== '.' && !isTestPath(`${dir}/x`))
  )
  const siblingsByDir = new Map()
  for (const filePath of tracked) {
    if (changedSet.has(filePath)) {
      continue
    }
    const parts = filePath.split('/')
    if (parts.some((p) => SKIP_SIBLING_DIRS.has(p)) && !isIncluded(filePath)) {
      continue
    }
    const dir = path.dirname(filePath)
    if (!changedDirs.has(dir)) {
      continue
    }
    const list = siblingsByDir.get(dir) ?? []
    list.push(filePath)
    siblingsByDir.set(dir, list)
  }
  const siblingFiles = [...siblingsByDir.entries()].map(([dir, files]) => ({
    dir,
    total: files.length,
    files: files.slice(0, 60),
  }))

  const addedEnvKeys = extractAddedEnvKeys(patch)
  const envExampleFiles = tracked.filter((f) => path.basename(f) === '.env.example')
  const combinedEnvExampleText = envExampleFiles
    .map((f) => {
      try {
        return readFileSync(path.join(cwd, f), 'utf8')
      } catch {
        return ''
      }
    })
    .join('\n')
  const missingEnvKeys =
    addedEnvKeys.length > 0 && envExampleFiles.length > 0
      ? addedEnvKeys.filter((key) => !new RegExp(`^${key}=`, 'm').test(combinedEnvExampleText))
      : []

  return {
    target: cwd,
    runId,
    diff: diffLabel,
    empty: false,
    triage,
    changedFiles,
    changedSymbols,
    docSignals,
    outsideReferences,
    siblingFiles,
    addedEnvKeys,
    envExampleFiles,
    missingEnvKeys,
  }
}

function parseCli(argv) {
  const options = { target: process.cwd(), diff: undefined, out: undefined, include: [], runId: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--target' && argv[i + 1]) {
      options.target = argv[++i]
    } else if (arg === '--diff' && argv[i + 1]) {
      options.diff = argv[++i]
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
  const result = prepareNegativeSpace(options)
  const json = JSON.stringify(result, null, 2) + '\n'
  if (options.out) {
    mkdirSync(path.dirname(options.out), { recursive: true })
    writeFileSync(options.out, json, 'utf8')
  } else {
    process.stdout.write(json)
  }
}
