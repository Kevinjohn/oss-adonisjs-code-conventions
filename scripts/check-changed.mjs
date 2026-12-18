#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_BASE = 'origin/main'
const RUNTIME_MAJOR = 22
const OUTPUT_LIMIT = 1024 * 1024
const GIT_TIMEOUT_MS = 30_000
const SYNTAX_TIMEOUT_MS = 30_000
const CHANGED_TEST_TIMEOUT_MS = 90_000
const FULL_TEST_TIMEOUT_MS = 120_000
const TERMINATION_GRACE_MS = 1_000
const CLEANUP_TIMEOUT_MS = 5_000
const TEST_FILE = /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?js$/
const JS_FILE = /\.[cm]?js$/
const JSON_FILE = /\.json$/
const DOC_FILE = /\.(?:md|mdx|html?)$/i
const RUNTIME_CONFIG = new Set(['.nvmrc', '.node-version', '.tool-versions', '.npmrc', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])

export function parseArgs(args) {
  let staticMode = false
  let base
  for (const arg of args) {
    if (arg === '--static') {
      if (staticMode) throw new Error('Use --static once.')
      staticMode = true
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else if (base === undefined) {
      base = arg
    } else {
      throw new Error('Provide at most one base Git ref.')
    }
  }
  return { staticMode, base: base ?? DEFAULT_BASE }
}

export function assertSupportedNode(version) {
  const major = Number(String(version).replace(/^v/, '').split('.')[0])
  if (!Number.isInteger(major) || major < RUNTIME_MAJOR) {
    throw new Error(`Node.js ${RUNTIME_MAJOR}+ is required; activate a supported runtime and retry.`)
  }
}

function normalizedName(status) {
  if (status.startsWith('R')) return 'R'
  if (status.startsWith('C')) return 'C'
  return status
}

export function parseNameStatus(output) {
  const fields = output.split('\0')
  const changes = []
  for (let index = 0; index < fields.length && fields[index];) {
    const rawStatus = fields[index++]
    const status = normalizedName(rawStatus)
    if (status === 'R' || status === 'C') {
      const oldPath = fields[index++]
      const filePath = fields[index++]
      if (oldPath && filePath) changes.push({ status, path: filePath, oldPath })
    } else {
      const filePath = fields[index++]
      if (filePath) changes.push({ status, path: filePath })
    }
  }
  return changes
}

const pathsOf = (change) => [change.oldPath, change.path].filter(Boolean)
const isTestPath = (filePath) => TEST_FILE.test(filePath)
const isSourcePath = (filePath) => JS_FILE.test(filePath) && !isTestPath(filePath)
const isConfigPath = (filePath) =>
  filePath.endsWith('.json') || RUNTIME_CONFIG.has(filePath) || /(?:^|\/)[^/]*\.config\.[cm]?js$/.test(filePath)
const isDocumentationPath = (filePath) => DOC_FILE.test(filePath)

export function buildPlan(changes) {
  const sourcePaths = new Set()
  const configPaths = new Set()
  const docsPaths = new Set()
  const testPaths = new Set()
  let deletedTest = false
  const syntaxPaths = new Set()

  for (const change of changes) {
    for (const filePath of pathsOf(change)) {
      if (isSourcePath(filePath)) sourcePaths.add(filePath)
      if (isConfigPath(filePath)) configPaths.add(filePath)
      if (isDocumentationPath(filePath)) docsPaths.add(filePath)
    }

    if (change.status === 'D' && isTestPath(change.path)) deletedTest = true
    if (change.status === 'R' && isTestPath(change.oldPath) && change.oldPath !== change.path) deletedTest = true
    if (change.status !== 'D' && isTestPath(change.path)) testPaths.add(change.path)
    if (change.status !== 'D' && (JS_FILE.test(change.path) || JSON_FILE.test(change.path))) {
      syntaxPaths.add(change.path)
    }
  }

  const fullSuite = sourcePaths.size > 0 || configPaths.size > 0 || deletedTest
  const namedTests = [...testPaths].sort()
  return {
    sourcePaths: [...sourcePaths].sort(),
    configPaths: [...configPaths].sort(),
    docsPaths: [...docsPaths].sort(),
    testPaths: namedTests,
    syntaxPaths: [...syntaxPaths].sort(),
    deletedTest,
    fullSuite,
    testSelection: fullSuite ? 'full' : namedTests.length > 0 ? 'named' : 'none',
  }
}

function git(args, { allowFailure = false } = {}) {
  const result = spawnSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  })
  if (result.error || result.signal || result.status !== 0) {
    if (allowFailure) return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error }
    const detail = result.error?.message ?? result.stderr?.trim() ?? `exit ${result.status ?? result.signal}`
    throw new Error(`git ${args.join(' ')} failed: ${detail}`)
  }
  return { status: 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function resolveBase(base) {
  if (base.startsWith('-') || base.includes('..')) {
    throw new Error(`Base must be one Git ref, not an option or range: ${base}`)
  }
  const resolved = git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { allowFailure: true })
  const commit = resolved.stdout.trim()
  if (resolved.status !== 0 || !/^[0-9a-f]{40,64}$/i.test(commit)) {
    throw new Error(`Unknown base ref "${base}". Fetch it or provide an existing commit ref.`)
  }
  const merge = git(['merge-base', commit, 'HEAD'], { allowFailure: true })
  const mergeBase = merge.stdout.trim()
  if (merge.status !== 0 || !/^[0-9a-f]{40,64}$/i.test(mergeBase)) {
    throw new Error(`Base "${base}" has no merge base with HEAD.`)
  }
  return { commit, mergeBase }
}

function collectChanges(mergeBase) {
  const committed = git(['diff', '--name-status', '-z', '--find-renames', mergeBase, 'HEAD'])
  const working = git(['diff', '--name-status', '-z', '--find-renames', 'HEAD'])
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'])
  const changes = new Map()
  for (const change of [...parseNameStatus(committed.stdout), ...parseNameStatus(working.stdout)]) {
    const previous = changes.get(change.path)
    changes.set(change.path, previous?.oldPath ? { ...change, oldPath: previous.oldPath } : change)
  }
  for (const filePath of untracked.stdout.split('\0').filter(Boolean)) {
    if (!changes.has(filePath)) changes.set(filePath, { status: 'A', path: filePath })
  }
  return [...changes.values()].sort((a, b) => a.path.localeCompare(b.path))
}

function tailAppend(current, next) {
  return (current + next).slice(-OUTPUT_LIMIT)
}

function hasOwnedGroup(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function signalOwnedTree(child, force = false) {
  if (!Number.isSafeInteger(child.pid) || child.pid <= 1) return null
  if (process.platform === 'win32') {
    const killer = spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
      encoding: 'utf8',
      timeout: CLEANUP_TIMEOUT_MS,
      windowsHide: true,
    })
    if (killer.error || killer.status !== 0) {
      return killer.error ?? new Error(killer.stderr?.trim() || `taskkill exited ${killer.status ?? killer.signal}`)
    }
    return null
  }
  if (!hasOwnedGroup(child.pid)) return null
  try { process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM') } catch (error) {
    if (error?.code !== 'ESRCH') return error
  }
  return null
}

export function runChild(command, args, { timeoutMs, env = process.env, cwd = ROOT } = {}) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let outputTruncated = false
    let timedOut = false
    let interruptedSignal
    let spawnError
    let cleanupError
    let closeInfo
    let settled = false
    let terminationStarted = false
    let forceSent = false
    let cleanupDone = false
    let killTimer
    let pollTimer
    let pollStarted
    let child
    let timeout
    const childEnv = { ...env }
    if (cwd === ROOT) childEnv.PNPM_CONFIG_LOCKFILE = 'false'
    delete childEnv.NODE_TEST_CONTEXT
    const cleanupLimit = TERMINATION_GRACE_MS * 3
    const finish = () => {
      if (settled || !cleanupDone) return
      settled = true
      clearTimeout(timeout)
      process.off('SIGINT', onSigint)
      process.off('SIGTERM', onSigterm)
      if (killTimer) clearTimeout(killTimer)
      if (pollTimer) clearTimeout(pollTimer)
      if (!closeInfo) {
        child.stdout.destroy()
        child.stderr.destroy()
        child.unref()
        closeInfo = { code: null, signal: null }
      }
      resolve({ ...closeInfo, timedOut, interruptedSignal, spawnError, cleanupError, stdout, stderr, outputTruncated })
    }
    const groupExists = () => Boolean(child) && process.platform !== 'win32' && hasOwnedGroup(child.pid)
    const confirmRetired = () => {
      if (!groupExists()) {
        cleanupDone = true
        return finish()
      }
      if (Date.now() - pollStarted >= cleanupLimit) {
        cleanupError ??= new Error('owned child process group remained after forced cleanup')
        cleanupDone = true
        return finish()
      }
      pollTimer = setTimeout(confirmRetired, 25)
    }
    const forceTree = () => {
      killTimer = undefined
      forceSent = true
      cleanupError = signalOwnedTree(child, true) ?? cleanupError
      pollStarted = Date.now()
      confirmRetired()
    }
    const requestTermination = (cause) => {
      if (cause === 'timeout') timedOut = true
      else if (cause === 'SIGINT' || cause === 'SIGTERM') interruptedSignal ??= cause
      if (terminationStarted) return
      terminationStarted = true
      if (process.platform === 'win32') {
        forceSent = true
        cleanupError = signalOwnedTree(child, true) ?? cleanupError
        cleanupDone = true
        killTimer = setTimeout(() => {
          cleanupError ??= new Error('taskkill did not close the child process tree')
          finish()
        }, CLEANUP_TIMEOUT_MS)
        if (closeInfo) finish()
        return
      }
      cleanupError = signalOwnedTree(child) ?? cleanupError
      killTimer = setTimeout(forceTree, TERMINATION_GRACE_MS)
    }
    const onSigint = () => requestTermination('SIGINT')
    const onSigterm = () => requestTermination('SIGTERM')
    try {
      process.on('SIGINT', onSigint)
      process.on('SIGTERM', onSigterm)
      child = spawn(command, args, {
        cwd,
        env: childEnv,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      process.off('SIGINT', onSigint)
      process.off('SIGTERM', onSigterm)
      throw error
    }
    timeout = setTimeout(() => requestTermination('timeout'), timeoutMs)
    child.stdout.on('data', (data) => {
      const combined = stdout + data.toString()
      outputTruncated ||= combined.length > OUTPUT_LIMIT
      stdout = tailAppend(stdout, data.toString())
    })
    child.stderr.on('data', (data) => {
      const combined = stderr + data.toString()
      outputTruncated ||= combined.length > OUTPUT_LIMIT
      stderr = tailAppend(stderr, data.toString())
    })
    child.on('error', (error) => { spawnError = error })
    child.on('close', (code, signal) => {
      closeInfo = { code, signal }
      if (process.platform !== 'win32' && groupExists()) {
        if (!terminationStarted) requestTermination('cleanup')
      } else if (!terminationStarted) {
        cleanupDone = true
      }
      if (terminationStarted && process.platform !== 'win32' && forceSent) confirmRetired()
      else if (cleanupDone) finish()
    })
  })
}

function isExistingFile(filePath) {
  try { return statSync(path.join(ROOT, filePath)).isFile() } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function parseJsonFile(filePath) {
  try {
    JSON.parse(readFileSync(path.join(ROOT, filePath), 'utf8'))
    return null
  } catch (error) {
    return `${filePath}: ${error.message}`
  }
}

function whitespaceCheck(mergeBase) {
  const outputs = []
  const tracked = git(['diff', '--check', mergeBase, '--'], { allowFailure: true })
  if (tracked.status !== 0 || tracked.error) outputs.push(tracked.stdout.trim() || tracked.stderr.trim() || tracked.error?.message || 'git diff --check failed')

  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'])
  for (const filePath of untracked.stdout.split('\0').filter(Boolean)) {
    const checked = git(['diff', '--check', '--no-index', '--', '/dev/null', filePath], { allowFailure: true })
    if (checked.status > 1 || checked.error) outputs.push(checked.stderr || checked.error?.message || `${filePath}: Git whitespace check failed`)
    if (checked.stdout.trim()) outputs.push(checked.stdout.trim())
    if (checked.stderr.trim() && checked.status !== 1) outputs.push(checked.stderr.trim())
  }
  return outputs.filter(Boolean)
}

export function testCount(output) {
  const total = [...output.matchAll(/(?:^|\n)(?:#|ℹ) tests\s+(\d+)(?:\s|$)/g)].at(-1)?.[1]
  if (total === undefined) return null
  const summaryCount = (name) => Number([...output.matchAll(new RegExp(`(?:^|\\n)(?:#|ℹ) ${name}\\s+(\\d+)(?:\\s|$)`, 'g'))].at(-1)?.[1] ?? 0)
  return Math.max(0, Number(total) - summaryCount('skipped') - summaryCount('todo'))
}

function printStep(name, state, detail = '') {
  console.log(`${name}: ${state}${detail ? ` (${detail})` : ''}`)
}

function stopOnInterrupt(result) {
  if (!result.interruptedSignal) return false
  const exitCode = result.interruptedSignal === 'SIGINT' ? 130 : 143
  printStep('check:changed', 'interrupted', `${result.reason}; exit ${exitCode}`)
  process.exitCode = exitCode
  return true
}

function tail(output) {
  return output.split('\n').slice(-24).join('\n').trim()
}

export async function runCheck(command, args, timeoutMs, { env = process.env } = {}) {
  const result = await runChild(command, args, { timeoutMs, env })
  const output = `${result.stdout}${result.stderr}`
  if (result.interruptedSignal) {
    const cleanup = result.cleanupError ? `; cleanup failed: ${result.cleanupError.message}` : '; active child cleanup completed'
    return { ok: false, output, reason: `received ${result.interruptedSignal}${cleanup}`, interruptedSignal: result.interruptedSignal, cleanupError: result.cleanupError, outputTruncated: result.outputTruncated }
  }
  if (result.timedOut) return { ok: false, output, reason: `timed out after ${timeoutMs}ms`, timedOut: true, cleanupError: result.cleanupError, outputTruncated: result.outputTruncated }
  if (result.spawnError) return { ok: false, output, reason: result.spawnError.message, cleanupError: result.cleanupError, outputTruncated: result.outputTruncated }
  if (result.cleanupError) return { ok: false, output, reason: `child cleanup failed: ${result.cleanupError.message}`, cleanupError: result.cleanupError, outputTruncated: result.outputTruncated }
  if (result.code !== 0) return { ok: false, output, reason: `exited ${result.code ?? result.signal}`, cleanupError: result.cleanupError, outputTruncated: result.outputTruncated }
  return { ok: true, output, cleanupError: result.cleanupError, outputTruncated: result.outputTruncated }
}

const testRunEnv = () => ({ ...process.env, CHECK_CHANGED_TEST_ACCOUNTING: '1' })

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
    assertSupportedNode(process.versions.node)
    git(['rev-parse', '--show-toplevel'])
  } catch (error) {
    printStep('preflight', 'fail', error.message)
    process.exitCode = 2
    return
  }

  let selected
  try {
    const base = resolveBase(options.base)
    const changes = collectChanges(base.mergeBase)
    selected = { ...base, changes, plan: buildPlan(changes) }
  } catch (error) {
    printStep('preflight', 'fail', error.message)
    process.exitCode = 2
    return
  }

  const { mergeBase, changes, plan } = selected
  printStep('preflight', 'pass', `Node ${process.versions.node}; base ${options.base}; merge-base ${mergeBase.slice(0, 12)}`)
  const names = changes.map((change) => change.oldPath ? `${change.oldPath} -> ${change.path}` : change.path)
  printStep('changed files', 'pass', `${changes.length} selected${names.length ? `: ${names.join(', ')}` : ''}`)
  const whitespace = whitespaceCheck(mergeBase)
  if (whitespace.length) {
    printStep('whitespace', 'fail', 'Git found whitespace errors')
    console.error(whitespace.join('\n'))
    process.exitCode = 1
  } else {
    printStep('whitespace', 'pass', 'final tracked worktree contents and untracked files')
  }

  const liveSyntax = plan.syntaxPaths.filter(isExistingFile)
  let syntaxFailed = false
  for (const filePath of liveSyntax.filter((file) => JS_FILE.test(file))) {
    const result = await runCheck(process.execPath, ['--check', '--', filePath], SYNTAX_TIMEOUT_MS)
    if (stopOnInterrupt(result)) return
    if (!result.ok) {
      syntaxFailed = true
      printStep('JavaScript syntax', 'fail', `${filePath}: ${result.reason}`)
      if (result.output) console.error(tail(result.output))
    }
  }
  for (const filePath of liveSyntax.filter((file) => JSON_FILE.test(file))) {
    const error = parseJsonFile(filePath)
    if (error) {
      syntaxFailed = true
      printStep('JSON syntax', 'fail', error)
    }
  }
  if (!liveSyntax.length) printStep('syntax', 'skip', 'no existing changed JavaScript or JSON files')
  else if (!syntaxFailed) printStep('syntax', 'pass', `${liveSyntax.length} changed JavaScript/JSON file(s)`)

  printStep('format', 'skip', 'no formatter is configured in this repository')
  printStep('lint', 'skip', 'no lint script is configured in this repository')
  printStep('type-check', 'skip', 'no type-check script is configured in this repository')
  printStep('documentation build', 'skip', 'no documentation build is configured in this repository')

  let testFailed = false
  if (options.staticMode) {
    if (plan.testPaths.length) {
      const result = await runCheck('pnpm', ['run', 'test:files', '--', ...plan.testPaths], CHANGED_TEST_TIMEOUT_MS, { env: testRunEnv() })
      if (stopOnInterrupt(result)) return
      const count = result.outputTruncated ? null : testCount(result.output)
      if (!result.ok || count === null || count === 0) {
        testFailed = true
        const reason = !result.ok ? result.reason : result.outputTruncated ? 'test output exceeded the 1 MiB accounting limit' : count === 0 ? 'the selected files executed zero tests' : 'test count was not reported'
        printStep('changed tests', 'fail', reason)
        if (result.output) console.error(tail(result.output))
      } else printStep('changed tests', 'pass', `${count} ${count === 1 ? 'test' : 'tests'} in ${plan.testPaths.length} ${plan.testPaths.length === 1 ? 'file' : 'files'}`)
    } else printStep('changed tests', 'skip', 'no changed test files')
    printStep('full test suite', 'skip', plan.fullSuite ? 'static mode skips suite expansion for source/config changes' : 'static mode never runs the full suite')
  } else if (plan.testSelection === 'full') {
    const result = await runCheck('pnpm', ['test'], FULL_TEST_TIMEOUT_MS, { env: testRunEnv() })
    if (stopOnInterrupt(result)) return
    const count = result.outputTruncated ? null : testCount(result.output)
    if (!result.ok || count === null || count === 0) {
      testFailed = true
      const reason = !result.ok ? result.reason : result.outputTruncated ? 'test output exceeded the 1 MiB accounting limit' : count === 0 ? 'the suite executed zero tests' : 'test count was not reported'
      printStep('full test suite', 'fail', reason)
      if (result.output) console.error(tail(result.output))
    } else printStep('full test suite', 'pass', `${count} ${count === 1 ? 'test' : 'tests'}`)
  } else if (plan.testSelection === 'named') {
    const result = await runCheck('pnpm', ['run', 'test:files', '--', ...plan.testPaths], CHANGED_TEST_TIMEOUT_MS, { env: testRunEnv() })
    if (stopOnInterrupt(result)) return
    const count = result.outputTruncated ? null : testCount(result.output)
    if (!result.ok || count === null || count === 0) {
      testFailed = true
      const reason = !result.ok ? result.reason : result.outputTruncated ? 'test output exceeded the 1 MiB accounting limit' : count === 0 ? 'the selected files executed zero tests' : 'test count was not reported'
      printStep('changed tests', 'fail', reason)
      if (result.output) console.error(tail(result.output))
    } else printStep('changed tests', 'pass', `${count} ${count === 1 ? 'test' : 'tests'} in ${plan.testPaths.length} ${plan.testPaths.length === 1 ? 'file' : 'files'}`)
    printStep('full test suite', 'skip', 'changed-test-only mode runs named files')
  } else {
    printStep('tests', 'skip', 'no source/config or test changes select a test run')
  }

  if (syntaxFailed || testFailed || whitespace.length) process.exitCode = 1
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(process.argv[1]))) {
  main().catch((error) => {
    printStep('check:changed', 'fail', error.message)
    process.exitCode = 1
  })
}
