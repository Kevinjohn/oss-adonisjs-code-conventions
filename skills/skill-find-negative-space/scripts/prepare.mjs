#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

const ALWAYS_SKIP_DIRS = new Set(['node_modules', '.git'])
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

const MAX_ANCHOR_FILE_BYTES = 2 * 1024 * 1024

function runCommand(cwd, bin, args, { allowFailure = false, allowNoMatch = false } = {}) {
  try {
    return execFileSync(bin, args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (allowNoMatch && error?.status === 1) {
      return ''
    }
    if (allowFailure) {
      return ''
    }
    const stderr = error?.stderr ? String(error.stderr).trim() : error.message
    throw new Error(`${bin} ${args.join(' ')} failed: ${stderr}`)
  }
}

function runGit(cwd, args, opts = {}) {
  return runCommand(cwd, 'git', args, opts)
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

export function isTestPath(filePath) {
  return (
    /(?:^|\/)(?:tests?|e2e|__tests__|tooling)\//.test(filePath) ||
    /\.(spec|test)\.[cm]?[jt]?[jt]sx?$/.test(filePath)
  )
}

export function isPrReference(diffSpec) {
  return Boolean(
    diffSpec &&
      (/^\d{1,6}$/.test(diffSpec) || /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+/.test(diffSpec))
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

function resolveShortCommit(cwd, ref) {
  if (!ref) return null
  const sha = runGit(cwd, ['rev-parse', '--short', ref], { allowFailure: true }).trim()
  return sha || null
}

function mapChangeType(raw) {
  if (!raw) return 'M'
  const upper = String(raw).toUpperCase()
  if (upper === 'ADDED' || upper === 'A') return 'A'
  if (upper === 'DELETED' || upper === 'D') return 'D'
  if (upper === 'RENAMED' || upper.startsWith('R')) return 'R'
  if (upper === 'COPIED' || upper.startsWith('C')) return 'C'
  return 'M'
}

export function resolveDiffSource(cwd, diffSpec) {
  if (isPrReference(diffSpec)) {
    const raw = runCommand(cwd, 'gh', ['pr', 'view', diffSpec, '--json', 'baseRefOid,headRefOid,files'])
    const parsed = JSON.parse(raw)
    if (
      parsed.baseRefOid &&
      parsed.headRefOid &&
      hasLocalCommit(cwd, parsed.baseRefOid) &&
      hasLocalCommit(cwd, parsed.headRefOid)
    ) {
      // Three-dot merge-base matches GitHub's PR diff even when base advanced after branch point.
      return {
        kind: 'git',
        args: ['diff', `${parsed.baseRefOid}...${parsed.headRefOid}`],
        headRef: parsed.headRefOid,
      }
    }
    return {
      kind: 'gh-pr',
      ref: diffSpec,
      headRef: parsed.headRefOid ?? null,
      files: parsed.files ?? [],
    }
  }

  const args = resolveDiffArgs(cwd, diffSpec)
  const spec = args[1]
  let headRef = 'HEAD'
  if (spec && spec.includes('...')) {
    headRef = spec.split('...')[1] || 'HEAD'
  } else if (spec && spec.includes('..')) {
    headRef = spec.split('..')[1] || 'HEAD'
  }
  return { kind: 'git', args, headRef }
}

export function resolveDiffArgs(cwd, diffSpec) {
  if (diffSpec === 'working-tree') {
    return ['diff', 'HEAD']
  }

  if (diffSpec) {
    return diffSpec.includes('..') ? ['diff', diffSpec] : ['diff', `${diffSpec}...HEAD`]
  }

  // Only treat tracked modifications/staged changes as working-tree work; ignore untracked (??) files.
  const trackedChanges = runGit(cwd, ['status', '--porcelain'], { allowFailure: true })
    .split('\n')
    .filter((line) => line.length > 0 && !line.startsWith('?? '))
  if (trackedChanges.length > 0) {
    return ['diff', 'HEAD']
  }

  for (const base of ['origin/main', 'main', 'origin/master', 'master']) {
    const exists = runGit(cwd, ['rev-parse', '--verify', '--quiet', base], { allowFailure: true }).trim()
    if (exists) {
      const mergeBase = runGit(cwd, ['merge-base', base, 'HEAD'], { allowFailure: true }).trim()
      const head = runGit(cwd, ['rev-parse', 'HEAD'], { allowFailure: true }).trim()
      if (mergeBase && mergeBase !== head) {
        return ['diff', `${base}...HEAD`]
      }
    }
  }

  const parents = runGit(cwd, ['rev-list', '--parents', '-n', '1', 'HEAD'], { allowFailure: true })
    .trim()
    .split(' ')
    .filter(Boolean)
  if (parents.length >= 3) {
    return ['diff', 'HEAD^1..HEAD']
  }
  if (parents.length === 2) {
    return ['diff', 'HEAD~1..HEAD']
  }
  throw new Error('Cannot determine default diff: repository has no parent commit for HEAD')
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

  let oldFile = null
  let skipFile = false

  for (const line of patchText.split('\n')) {
    if (line.startsWith('--- a/')) {
      oldFile = line.slice(6).trim()
      skipFile = isTestPath(oldFile) || oldFile.endsWith('.md')
      continue
    }
    if (line.startsWith('--- /dev/null')) {
      oldFile = null
      continue
    }
    if (line.startsWith('+++ b/')) {
      const p = line.slice(6).trim()
      skipFile = isTestPath(p) || p.endsWith('.md')
      continue
    }
    if (line.startsWith('+++ /dev/null')) {
      // Deletion: keep classification from --- a/<oldFile> instead of inheriting a prior file.
      skipFile = !oldFile || isTestPath(oldFile) || oldFile.endsWith('.md')
      continue
    }
    if (skipFile) {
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

function countContentLines(content) {
  if (content.length === 0) return 0
  const trimmed = content.endsWith('\n') ? content.slice(0, -1) : content
  return trimmed.length === 0 ? 0 : trimmed.split('\n').length
}

function readRepoFileAtRef(gitRoot, relPath, evidenceRef) {
  const normalized = path.posix.normalize(relPath).replace(/^\.\//, '')
  if (normalized.startsWith('../') || path.isAbsolute(normalized)) {
    return { status: 'outside-repo' }
  }

  if (evidenceRef) {
    try {
      const content = runGit(gitRoot, ['show', `${evidenceRef}:${normalized}`])
      return { status: 'ok', content }
    } catch {
      return { status: 'missing-file' }
    }
  }

  const fullPath = path.resolve(gitRoot, normalized)
  const rootReal = realpathSync(gitRoot)
  if (!existsSync(fullPath)) {
    return { status: 'missing-file' }
  }
  const stat = lstatSync(fullPath)
  if (stat.isSymbolicLink()) {
    let realTarget = ''
    try {
      realTarget = realpathSync(fullPath)
    } catch {
      return { status: 'missing-file' }
    }
    if (!realTarget.startsWith(`${rootReal}${path.sep}`) && realTarget !== rootReal) {
      return { status: 'outside-repo' }
    }
    const targetStat = lstatSync(realTarget)
    if (!targetStat.isFile()) return { status: 'not-a-file' }
    if (targetStat.size > MAX_ANCHOR_FILE_BYTES) return { status: 'too-large' }
    return { status: 'ok', content: readFileSync(realTarget, 'utf8') }
  }
  if (!stat.isFile()) return { status: 'not-a-file' }
  if (stat.size > MAX_ANCHOR_FILE_BYTES) return { status: 'too-large' }
  return { status: 'ok', content: readFileSync(fullPath, 'utf8') }
}

export function extractDocSignalsFromPatch(gitRoot, patchText, evidenceRef = null) {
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
    if (line.startsWith('+++ /dev/null')) {
      currentFile = null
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
        const endLine = match[3] ? Number(match[3]) : startLine
        const key = `${currentFile}:${rawTarget}#L${startLine}-L${endLine}`
        if (seenAnchors.has(key)) continue
        seenAnchors.add(key)

        const docRelCandidate = path.posix.normalize(path.posix.join(path.posix.dirname(currentFile), rawTarget))
        let readRes = readRepoFileAtRef(gitRoot, docRelCandidate, evidenceRef)
        if (readRes.status === 'missing-file') {
          readRes = readRepoFileAtRef(gitRoot, rawTarget, evidenceRef)
        }

        if (readRes.status !== 'ok') {
          anchors.push({ doc: currentFile, target: rawTarget, line: startLine, endLine, status: readRes.status })
        } else {
          const lineCount = countContentLines(readRes.content)
          const invalidRange = startLine < 1 || endLine < startLine || endLine > lineCount
          anchors.push({
            doc: currentFile,
            target: rawTarget,
            line: startLine,
            endLine,
            lineCount,
            status: invalidRange ? 'out-of-range' : 'ok',
          })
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
  const entries = []
  const seen = new Set()
  const envGet = /\benv\.get\(\s*['"]([A-Z0-9_]+)['"]/g
  const processEnv = /\bprocess\.env\.([A-Z][A-Z0-9_]{2,})\b/g
  let currentFile = null

  for (const line of patchText.split('\n')) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6).trim()
      continue
    }
    if (!line.startsWith('+') || line.startsWith('+++')) {
      continue
    }
    for (const match of [...line.matchAll(envGet), ...line.matchAll(processEnv)]) {
      const key = match[1]
      const dedupeKey = `${currentFile ?? ''}:${key}`
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey)
        entries.push({ key, path: currentFile })
      }
    }
  }

  return entries
}

function parseNameStatusZ(raw) {
  if (!raw) return []
  const tokens = raw.split('\0').filter((t, idx, arr) => !(idx === arr.length - 1 && t === ''))
  const files = []
  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i]
    if (!status) continue
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = tokens[i + 1]
      const newPath = tokens[i + 2]
      i += 2
      if (newPath) files.push({ status: status[0], path: newPath, previousPath: oldPath })
    } else {
      const filePath = tokens[i + 1]
      i += 1
      if (filePath) files.push({ status: status[0], path: filePath })
    }
  }
  return files
}

export function prepareNegativeSpace({ target, diff, include = [], runId = null }) {
  const targetAbs = realpathSync(path.resolve(target))
  const gitRoot = realpathSync(runGit(targetAbs, ['rev-parse', '--show-toplevel']).trim())
  const targetRel = path.posix.relative(
    gitRoot.replace(/\\/g, '/'),
    targetAbs.replace(/\\/g, '/')
  )
  const normalizedInclude = normalizeInclude(include)
  const includeSet = new Set(normalizedInclude)

  const source = resolveDiffSource(gitRoot, diff)
  const currentHead = resolveShortCommit(gitRoot, 'HEAD')
  const reviewedCommit =
    source.headRef && hasLocalCommit(gitRoot, source.headRef)
      ? resolveShortCommit(gitRoot, source.headRef)
      : source.headRef
        ? String(source.headRef).slice(0, 8)
        : currentHead

  // If reviewing a local commit other than current HEAD, query git objects at that commit directly.
  const evidenceRef =
    source.headRef &&
    source.headRef !== 'HEAD' &&
    hasLocalCommit(gitRoot, source.headRef) &&
    reviewedCommit !== currentHead
      ? source.headRef
      : null
  const evidenceSource = evidenceRef
    ? `git-ref:${reviewedCommit}`
    : source.kind === 'gh-pr' && reviewedCommit !== currentHead
      ? 'worktree-differs-from-reviewed-head'
      : 'worktree'

  let diffLabel = ''
  let changedFiles = []
  let patch = ''

  if (source.kind === 'gh-pr') {
    diffLabel = `pr:${source.ref}`
    patch = runCommand(gitRoot, 'gh', ['pr', 'diff', source.ref])
    changedFiles = source.files.map((f) => ({
      status: mapChangeType(f.changeType ?? f.status),
      path: f.path,
    }))
    if (changedFiles.length === 0 && patch.trim()) {
      for (const line of patch.split('\n')) {
        if (line.startsWith('+++ b/')) {
          changedFiles.push({ status: 'M', path: line.slice(6).trim() })
        }
      }
    }
  } else {
    diffLabel = source.args.slice(1).join(' ')
    const pathScope = targetRel ? ['--', targetRel] : []
    const nameStatusRaw = runGit(gitRoot, [...source.args, '--name-status', '-z', ...pathScope])
    changedFiles = parseNameStatusZ(nameStatusRaw)
    if (changedFiles.length > 0) {
      patch = runGit(gitRoot, [...source.args, '--unified=0', ...pathScope])
    }
  }

  if (targetRel && source.kind === 'gh-pr') {
    const prefix = `${targetRel}/`
    changedFiles = changedFiles.filter((f) => f.path === targetRel || f.path.startsWith(prefix))
  }

  if (changedFiles.length === 0) {
    return {
      target: targetAbs,
      gitRoot,
      commit: reviewedCommit,
      evidenceSource,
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
  const docSignals = extractDocSignalsFromPatch(gitRoot, patch, evidenceRef)

  const hasDeletions = changedFiles.some((f) => f.status === 'D')
  const docsOnly = !hasDeletions && changedFiles.every((f) => f.path.endsWith('.md'))
  const highRiskPath = changedFiles.some(
    (f) =>
      f.status === 'D' ||
      f.status === 'R' ||
      /(migration|schema|auth|middleware|route|config|openapi|types)/i.test(f.path)
  )
  // Any exported/named symbol change or high-risk path requires a full sweep.
  const triage = docsOnly
    ? 'docs-only'
    : changedFiles.length <= 3 && !highRiskPath && changedSymbols.length === 0
      ? 'small'
      : 'full'

  const symbolsToSearch = [...new Set([...changedSymbols, ...docSignals.identifiers])].slice(0, 40)
  const outsideReferences = []
  for (const symbol of symbolsToSearch) {
    const grepArgs = symbol.startsWith('--')
      ? ['grep', '-n', '-z', '-F', '--', symbol]
      : ['grep', '-n', '-z', '-w', '--', symbol]
    if (evidenceRef) {
      grepArgs.splice(grepArgs.indexOf('--'), 0, evidenceRef)
    }
    const raw = runGit(gitRoot, grepArgs, { allowNoMatch: true })
    if (!raw) {
      continue
    }
    const codeHits = []
    const docHits = []
    for (const line of raw.split('\n')) {
      if (!line) continue
      const parts = line.split('\0')
      if (parts.length < 3) continue
      let filePath = parts[0]
      if (evidenceRef && filePath.startsWith(`${evidenceRef}:`)) {
        filePath = filePath.slice(evidenceRef.length + 1)
      }
      if (changedSet.has(filePath)) {
        continue
      }
      const lineNumber = Number(parts[1])
      const text = parts.slice(2).join('\0').trim().slice(0, 140)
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

  const trackedRaw = evidenceRef
    ? runGit(gitRoot, ['ls-tree', '-r', '-z', '--name-only', evidenceRef])
    : runGit(gitRoot, ['ls-files', '-z'])
  const tracked = trackedRaw.split('\0').filter(Boolean)

  const isIncluded = (filePath) =>
    [...includeSet].some(
      (inc) => filePath === inc || filePath.startsWith(`${inc}/`) || filePath.includes(`/${inc}/`)
    )

  const changedDirs = new Set(
    changedFiles
      .map((f) => path.posix.dirname(f.path))
      .filter((dir) => !isTestPath(`${dir}/x`))
  )
  const siblingsByDir = new Map()
  for (const filePath of tracked) {
    if (changedSet.has(filePath)) {
      continue
    }
    const parts = filePath.split('/')
    if (parts.some((p) => ALWAYS_SKIP_DIRS.has(p))) {
      continue
    }
    if (parts.some((p) => SKIP_SIBLING_DIRS.has(p)) && !isIncluded(filePath)) {
      continue
    }
    const dir = path.posix.dirname(filePath)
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
  const envExampleFiles = tracked.filter((f) => path.posix.basename(f) === '.env.example')
  const envContentsByFile = new Map()
  for (const f of envExampleFiles) {
    const readRes = readRepoFileAtRef(gitRoot, f, evidenceRef)
    if (readRes.status === 'ok') {
      envContentsByFile.set(f, readRes.content)
    }
  }
  const missingEnvKeys = []
  for (const entry of addedEnvKeys) {
    if (envExampleFiles.length === 0) continue
    // Prefer the closest .env.example to the originating file's directory; fall back to any in repo.
    const sortedExamples = [...envExampleFiles].sort((a, b) => {
      const dirA = path.posix.dirname(a)
      const dirB = path.posix.dirname(b)
      const matchA = entry.path && entry.path.startsWith(`${dirA}/`) ? dirA.length : -1
      const matchB = entry.path && entry.path.startsWith(`${dirB}/`) ? dirB.length : -1
      return matchB - matchA
    })
    const targetExample = sortedExamples[0]
    const text = envContentsByFile.get(targetExample) ?? ''
    if (!new RegExp(`^${entry.key}=`, 'm').test(text)) {
      missingEnvKeys.push({ key: entry.key, sourcePath: entry.path, checkedExample: targetExample })
    }
  }

  return {
    target: targetAbs,
    gitRoot,
    commit: reviewedCommit,
    evidenceSource,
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

export function parseCli(argv) {
  const options = { target: process.cwd(), diff: undefined, out: undefined, include: [], runId: null }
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
    } else if (flag === '--diff') {
      options.diff = nextValue()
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
  const result = prepareNegativeSpace(options)
  const json = JSON.stringify(result, null, 2) + '\n'
  if (options.out) {
    mkdirSync(path.dirname(options.out), { recursive: true })
    writeFileSync(options.out, json, 'utf8')
  } else {
    process.stdout.write(json)
  }
}
