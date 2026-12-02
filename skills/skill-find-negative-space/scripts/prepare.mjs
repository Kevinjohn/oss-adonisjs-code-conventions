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

function runGit(cwd, args, allowFailure = false) {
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
    throw error
  }
}

export function resolveDiffArgs(cwd, diffSpec) {
  if (diffSpec === 'working-tree') {
    return ['diff', 'HEAD']
  }
  if (diffSpec) {
    return diffSpec.includes('..') ? ['diff', diffSpec] : ['diff', `${diffSpec}...HEAD`]
  }

  const dirty = runGit(cwd, ['status', '--porcelain'], true).trim()
  if (dirty.length > 0) {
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

  return ['diff', 'HEAD~1..HEAD']
}

function isTestPath(filePath) {
  return (
    filePath.startsWith('tests/') ||
    filePath.includes('/tests/') ||
    /\.(spec|test)\.[cm]?[jt]sx?$/.test(filePath)
  )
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
      skipFile = isTestPath(line.slice(6).trim())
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

export function prepareNegativeSpace({ target, diff }) {
  const cwd = path.resolve(target)
  const diffArgs = resolveDiffArgs(cwd, diff)
  const nameStatusRaw = runGit(cwd, [...diffArgs, '--name-status'], true).trim()

  if (!nameStatusRaw) {
    return {
      target: cwd,
      diff: diffArgs.slice(1).join(' '),
      empty: true,
      triage: 'empty',
      changedFiles: [],
      changedSymbols: [],
      outsideReferences: [],
      siblingFiles: [],
      missingEnvKeys: [],
    }
  }

  const changedFiles = nameStatusRaw.split('\n').map((line) => {
    const parts = line.split('\t')
    const status = parts[0]
    const filePath = parts[parts.length - 1]
    return { status, path: filePath }
  })
  const changedSet = new Set(changedFiles.map((f) => f.path))

  const patch = runGit(cwd, [...diffArgs, '--unified=0'], true)
  const changedSymbols = extractSymbolsFromPatch(patch)

  const highRiskPath = changedFiles.some(
    (f) =>
      f.status.startsWith('D') ||
      f.status.startsWith('R') ||
      /(migration|schema|auth|middleware|route|config|openapi|types)/i.test(f.path)
  )
  const triage = changedFiles.length <= 3 && !highRiskPath ? 'small' : 'full'

  const outsideReferences = []
  for (const symbol of changedSymbols) {
    const raw = runGit(cwd, ['grep', '-n', '-w', symbol], true).trim()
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
  const changedDirs = new Set(
    changedFiles
      .map((f) => path.dirname(f.path))
      .filter((dir) => dir !== '.' && !dir.startsWith('tests'))
  )
  const siblingsByDir = new Map()
  for (const filePath of tracked) {
    if (changedSet.has(filePath)) {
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
  const envExamplePath = path.join(cwd, '.env.example')
  const envExampleText = existsSync(envExamplePath) ? readFileSync(envExamplePath, 'utf8') : ''
  const missingEnvKeys = envExampleText
    ? addedEnvKeys.filter((key) => !new RegExp(`^${key}=`, 'm').test(envExampleText))
    : []

  return {
    target: cwd,
    diff: diffArgs.slice(1).join(' '),
    empty: false,
    triage,
    changedFiles,
    changedSymbols,
    outsideReferences,
    siblingFiles,
    missingEnvKeys,
  }
}

function parseCli(argv) {
  const options = { target: process.cwd(), diff: undefined, out: undefined }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--target' && argv[i + 1]) {
      options.target = argv[++i]
    } else if (arg === '--diff' && argv[i + 1]) {
      options.diff = argv[++i]
    } else if (arg === '--out' && argv[i + 1]) {
      options.out = argv[++i]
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
