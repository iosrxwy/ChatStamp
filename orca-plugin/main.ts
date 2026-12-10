// Orca transpiles this file on load. Titles come from orca-plugin/title.py.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { PluginEvents } from 'orca/host'
import {
  OPENING_USER_SQL,
  STAMPS_KEY,
  childEnv,
  parseStamps,
  pythonCandidates,
  rememberStamp,
  resolveOrcaCli,
  sessionDbPath,
  sqliteReadOnlyUri,
  worktreeSelector,
} from './host-files.mts'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const TITLE_PY = path.join(ROOT, 'title.py')
// 1.8.2 wrote here. Migrated into storage:own on the next save, then deleted.
const LEGACY_STAMPS = path.join(homedir(), '.config', 'chat-stamp', 'orca-plugin-stamps.json')
const DELAY_MS = 4000
const MAX_STAMP = 40
const ORCA_CLI = resolveOrcaCli(
  process.env,
  process.platform,
  (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
  process.execPath,
  existsSync
)
const PYTHON_UTF8_ENV = { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }

type AgentRow = {
  orcaSessionId?: string
  kind?: string
  agent?: string
  paneKey?: string
  title?: string | null
  state?: string
  updatedAt?: number
}

type TermRow = { handle?: string; tabId?: string; leafId?: string }

const pending = new Map<string, ReturnType<typeof setTimeout>>()
const inflight = new Set<string>()

type RunOptions = {
  input?: string
  cwd?: string
  env?: Record<string, string | undefined>
}

function run(cmd: string, args: string[], options?: RunOptions): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: options?.cwd ?? tmpdir(),
      env: options?.env ?? childEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      resolve({ code: 1, stdout, stderr: `${stderr}${error.message}` })
    })
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr })
    })
    child.stdin.on('error', () => {})
    if (options?.input) child.stdin.write(options.input)
    child.stdin.end()
  })
}

function runOrca(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return run(ORCA_CLI, args)
}

let cachedPython: readonly [string, readonly string[]] | null = null
let pythonProbe: Promise<readonly [string, readonly string[]] | null> | null = null

async function probePython(): Promise<readonly [string, readonly string[]] | null> {
  for (const [cmd, prefix] of pythonCandidates(process.platform)) {
    const probe = await run(cmd, [...prefix, '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'], {
      env: childEnv(process.env, PYTHON_UTF8_ENV),
    })
    if (probe.code === 0) {
      cachedPython = [cmd, prefix]
      return cachedPython
    }
  }
  return null
}

async function resolvePython(): Promise<readonly [string, readonly string[]] | null> {
  if (cachedPython) return cachedPython
  if (!pythonProbe) {
    pythonProbe = probePython().finally(() => {
      pythonProbe = null
    })
  }
  return pythonProbe
}

async function runPython(
  args: string[],
  input?: string
): Promise<{ code: number; stdout: string; stderr: string }> {
  const python = await resolvePython()
  if (!python) return { code: 1, stdout: '', stderr: 'python 3.9+ not found' }
  const [cmd, prefix] = python
  return run(cmd, [...prefix, ...args], { input, env: childEnv(process.env, PYTHON_UTF8_ENV) })
}

function parseResult<T>(stdout: string): T | null {
  try {
    const data = JSON.parse(stdout) as { ok?: boolean; result?: T }
    if (data && typeof data === 'object' && 'result' in data) return data.result ?? null
    return data as T
  } catch {
    return null
  }
}

type WorktreeRow = { worktreeId?: string; isActive?: boolean }

async function activeWorktreeSelector(): Promise<string | null> {
  const proc = await runOrca(['worktree', 'ps', '--json'])
  const result = parseResult<{ worktrees?: WorktreeRow[] }>(proc.stdout)
  for (const row of result?.worktrees ?? []) {
    if (row.isActive === true && row.worktreeId) return worktreeSelector(row.worktreeId)
  }
  return null
}

async function agentRows(activeOnly: boolean): Promise<AgentRow[]> {
  const args = ['agent', 'list', '--json']
  if (activeOnly) {
    const selector = (await activeWorktreeSelector()) ?? 'active'
    args.splice(2, 0, '--worktree', selector)
  }
  const proc = await runOrca(args)
  const result = parseResult<{ agents?: AgentRow[] }>(proc.stdout)
  return result?.agents ?? []
}

async function terminalHandle(paneKey: string): Promise<string | null> {
  const proc = await runOrca(['terminal', 'list', '--json'])
  const result = parseResult<{ terminals?: TermRow[] }>(proc.stdout)
  for (const term of result?.terminals ?? []) {
    if (term.tabId && term.leafId && `${term.tabId}:${term.leafId}` === paneKey && term.handle) {
      return term.handle
    }
  }
  return null
}

const PING_RE = /^(?:ok|回复我\s*ok)$/i

function pickUser(texts: string[]): string {
  const real = texts.map((text) => text.trim()).filter((text) => text && !PING_RE.test(text))
  return real[0] || texts.find((text) => text.trim()) || ''
}

async function transcript(sessionId: string): Promise<{ user: string; assistant: string }> {
  const proc = await runOrca(['agent', 'read', `orca_session_id:${sessionId}`, '--limit', '100', '--json'])
  const result = parseResult<{ entries?: { kind?: string; role?: string; text?: string }[] }>(proc.stdout)
  const users: string[] = []
  let assistant = ''
  for (const entry of result?.entries ?? []) {
    if (entry.kind !== 'message' || !entry.text) continue
    if (entry.role === 'user') users.push(entry.text)
    if (entry.role === 'assistant') assistant = entry.text
  }
  let user = pickUser(users)
  if (!user) user = pickUser(await openingUsers(sessionId))
  return { user, assistant }
}

async function openingUsers(sessionId: string): Promise<string[]> {
  // Fallback only. `orca agent read` is newest-100, so a long chat's first user
  // lines are not in it. Read-only; remove once a CLI or Host API returns them.
  const db = sessionDbPath(process.env, process.platform, homedir())
  if (!db) return []
  const script = [
    'import json, sqlite3, sys',
    'sid, uri = sys.argv[1], sys.argv[2]',
    'con = sqlite3.connect(uri, uri=True, timeout=2)',
    `rows = con.execute(${JSON.stringify(OPENING_USER_SQL)}, (sid,))`,
    'out = []',
    'for (payload,) in rows:',
    '    for block in (json.loads(payload).get("body") or {}).get("blocks") or []:',
    '        if isinstance(block, dict) and block.get("text"): out.append(block["text"])',
    'print(json.dumps(out, ensure_ascii=False))',
  ].join('\n')
  const proc = await runPython(['-c', script, sessionId, sqliteReadOnlyUri(db)])
  if (proc.code !== 0) return []
  try {
    const data = JSON.parse(proc.stdout) as unknown
    return Array.isArray(data) ? data.filter((item) => typeof item === 'string') : []
  } catch {
    return []
  }
}

function linkedSessionId(user: string, selfId: string): string | null {
  const match = user.match(/orcaSessionId:\s*([0-9a-fA-F-]{36})/)
  if (!match || match[1] === selfId) return null
  return match[1]
}

type Proposal = { title: string | null; reason: string }

let stampCache: Record<string, string> | null = null
let storageReadable = true
let stampLoad: Promise<Record<string, string>> | null = null
let stampWrite: Promise<void> = Promise.resolve()

function readLegacyStamps(): Record<string, string> {
  try {
    return parseStamps(JSON.parse(readFileSync(LEGACY_STAMPS, 'utf8')))
  } catch {
    return {}
  }
}

async function loadStamps(orca: OrcaWorkerApi): Promise<Record<string, string>> {
  if (stampCache) return stampCache
  if (!stampLoad) {
    stampLoad = loadStampsOnce(orca).finally(() => {
      stampLoad = null
    })
  }
  return stampLoad
}

function dropLegacyStamps(orca: OrcaWorkerApi): void {
  try {
    unlinkSync(LEGACY_STAMPS)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      orca.log(`stamp legacy remove failed: ${error instanceof Error ? error.message : error}`)
    }
  }
}

async function loadStampsOnce(orca: OrcaWorkerApi): Promise<Record<string, string>> {
  let stored: Record<string, string> = {}
  try {
    stored = parseStamps(await orca.storage.get(STAMPS_KEY))
  } catch (error) {
    storageReadable = false
    orca.log(`storage get failed: ${error instanceof Error ? error.message : error}`)
    stampCache = readLegacyStamps()
    return stampCache
  }
  const legacy = readLegacyStamps()
  let stamps = stored
  if (Object.keys(legacy).length > 0) {
    let merged: Record<string, string> = {}
    for (const [id, title] of Object.entries(legacy)) merged = rememberStamp(merged, id, title)
    for (const [id, title] of Object.entries(stored)) merged = rememberStamp(merged, id, title)
    stamps = merged
    try {
      if (JSON.stringify(merged) !== JSON.stringify(stored)) await orca.storage.set(STAMPS_KEY, merged)
      dropLegacyStamps(orca)
    } catch (error) {
      orca.log(`stamp migrate failed: ${error instanceof Error ? error.message : error}`)
    }
  }
  stampCache = stamps
  return stamps
}

async function saveStamp(orca: OrcaWorkerApi, id: string, title: string): Promise<void> {
  const run = stampWrite.then(async () => {
    const stamps = rememberStamp(await loadStamps(orca), id, title)
    stampCache = stamps
    if (!storageReadable) return
    await orca.storage.set(STAMPS_KEY, stamps)
  })
  stampWrite = run.then(
    () => undefined,
    () => undefined
  )
  await run
}

async function propose(input: {
  title: string
  user: string
  assistant: string
  atMs: number
  linkedTitle?: string
}): Promise<Proposal> {
  const proc = await runPython([TITLE_PY], JSON.stringify(input))
  if (proc.code !== 0) return { title: null, reason: 'error' }
  try {
    const data = JSON.parse(proc.stdout) as { title?: string | null; reason?: string }
    return { title: data.title || null, reason: data.reason || 'unclear' }
  } catch {
    return { title: null, reason: 'error' }
  }
}

async function rename(row: AgentRow, title: string): Promise<boolean> {
  const id = row.orcaSessionId
  if (!id) return false
  let ok = false
  const chat = await runOrca(['chat', 'rename', '--session', id, '--name', title, '--json'])
  if (chat.code === 0) ok = true
  if (row.kind === 'terminal' && row.paneKey) {
    const handle = await terminalHandle(row.paneKey)
    if (handle) {
      const term = await runOrca(['terminal', 'rename', '--terminal', handle, '--title', title, '--json'])
      if (term.code === 0) ok = true
    }
  }
  return ok
}

async function stampRow(orca: OrcaWorkerApi, row: AgentRow): Promise<boolean> {
  const id = row.orcaSessionId
  if (!id || inflight.has(id)) return false
  inflight.add(id)
  try {
    const title = (row.title || '').trim()
    const atMs = row.updatedAt || Date.now()
    // Antigravity keeps the turn in `working` after the reply, so `done` never arrives.
    if (row.state === 'working' && row.agent !== 'antigravity') return false
    const remembered = (await loadStamps(orca))[id]
    let decision = await propose({ title, user: '', assistant: '', atMs })
    if (decision.reason === 'formatted') return false
    // A clear hand edit is not our last stamp and is not a raw prompt.
    if (decision.reason === 'wrapped' && remembered && remembered !== title) return false
    let next = decision.title
    if (!next) {
      const body = await transcript(id)
      if (!body.user && !body.assistant) return false
      const link = linkedSessionId(body.user, id)
      let linkedTitle = ''
      if (link) {
        const linked = (await agentRows(false)).find((item) => item.orcaSessionId === link)
        linkedTitle = (linked?.title || '').trim()
      }
      decision = await propose({
        title,
        user: body.user,
        assistant: body.assistant,
        atMs,
        linkedTitle,
      })
      next = decision.title
    }
    if (!next || next === title) return false
    const wrote = await rename(row, next)
    if (wrote) {
      try {
        await saveStamp(orca, id, next)
      } catch (error) {
        orca.log(`stamp memory failed ${id}: ${error instanceof Error ? error.message : error}`)
      }
      orca.log(`stamped ${id} ${row.kind || ''} ${row.agent || ''} -> ${next}`)
    }
    return wrote
  } finally {
    inflight.delete(id)
  }
}

async function stampPane(orca: OrcaWorkerApi, paneKey: string): Promise<void> {
  const row = (await agentRows(false)).find((item) => item.paneKey === paneKey)
  if (!row) return
  await stampRow(orca, row)
}

async function stampActive(orca: OrcaWorkerApi): Promise<number> {
  const rows = await agentRows(true)
  let n = 0
  for (const row of rows) {
    if (n >= MAX_STAMP) break
    if (await stampRow(orca, row)) n += 1
  }
  return n
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.commands.register('stamp-workspace', async () => {
    const n = await stampActive(orca)
    return `已整理 ${n} 条会话`
  })
  orca.events.on('agent.status.changed', (event: PluginEvents['agent.status.changed']) => {
    const state = event.mainAgent?.state ?? event.state
    const outcome = event.mainAgent?.outcome
    if (state !== 'done' && state !== 'working') return
    if (outcome === 'cancellation' || outcome === 'superseded') return
    const key = event.paneKey
    const prev = pending.get(key)
    if (prev) clearTimeout(prev)
    pending.set(
      key,
      setTimeout(() => {
        pending.delete(key)
        void stampPane(orca, key)
      }, DELAY_MS)
    )
  })
}
