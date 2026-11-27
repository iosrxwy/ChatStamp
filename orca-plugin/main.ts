// Orca transpiles this file on load. Titles come from orca-plugin/title.py.
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { PluginEvents } from 'orca/host'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const TITLE_PY = path.join(ROOT, 'title.py')
const STAMPS = path.join(homedir(), '.config', 'chat-stamp', 'orca-plugin-stamps.json')
const DELAY_MS = 4000
const MAX_STAMP = 40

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

function run(cmd: string, args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] })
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
    if (input) child.stdin.write(input)
    child.stdin.end()
  })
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

async function agentRows(activeOnly: boolean): Promise<AgentRow[]> {
  const args = ['agent', 'list', '--json']
  if (activeOnly) args.splice(2, 0, '--worktree', 'active')
  const proc = await run('orca', args)
  const result = parseResult<{ agents?: AgentRow[] }>(proc.stdout)
  return result?.agents ?? []
}

async function terminalHandle(paneKey: string): Promise<string | null> {
  const proc = await run('orca', ['terminal', 'list', '--json'])
  const result = parseResult<{ terminals?: TermRow[] }>(proc.stdout)
  for (const term of result?.terminals ?? []) {
    if (term.tabId && term.leafId && `${term.tabId}:${term.leafId}` === paneKey && term.handle) {
      return term.handle
    }
  }
  return null
}

async function transcript(sessionId: string): Promise<{ user: string; assistant: string }> {
  const proc = await run('orca', ['agent', 'read', `orca_session_id:${sessionId}`, '--limit', '40', '--json'])
  const result = parseResult<{ entries?: { kind?: string; role?: string; text?: string }[] }>(proc.stdout)
  let user = ''
  let assistant = ''
  for (const entry of result?.entries ?? []) {
    if (entry.kind !== 'message' || !entry.text) continue
    if (entry.role === 'user' && !user) user = entry.text
    if (entry.role === 'assistant') assistant = entry.text
  }
  return { user, assistant }
}

type Proposal = { title: string | null; reason: string }

function loadStamps(): Record<string, string> {
  try {
    const data = JSON.parse(readFileSync(STAMPS, 'utf8')) as Record<string, unknown>
    const stamps: Record<string, string> = {}
    for (const [id, title] of Object.entries(data)) {
      if (typeof title === 'string' && title) stamps[id] = title
    }
    return stamps
  } catch {
    return {}
  }
}

function saveStamp(id: string, title: string): void {
  const stamps = loadStamps()
  stamps[id] = title
  mkdirSync(path.dirname(STAMPS), { recursive: true })
  writeFileSync(STAMPS, JSON.stringify(stamps))
}

async function propose(input: { title: string; user: string; assistant: string; atMs: number }): Promise<Proposal> {
  const proc = await run('python3', [TITLE_PY], JSON.stringify(input))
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
  const chat = await run('orca', ['chat', 'rename', '--session', id, '--name', title, '--json'])
  if (chat.code === 0) ok = true
  if (row.kind === 'terminal' && row.paneKey) {
    const handle = await terminalHandle(row.paneKey)
    if (handle) {
      const term = await run('orca', ['terminal', 'rename', '--terminal', handle, '--title', title, '--json'])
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
    const remembered = loadStamps()[id]
    let decision = await propose({ title, user: '', assistant: '', atMs })
    if (decision.reason === 'formatted') return false
    // A clear hand edit is not our last stamp and is not a raw prompt.
    if (decision.reason === 'wrapped' && remembered && remembered !== title) return false
    let next = decision.title
    if (!next) {
      const body = await transcript(id)
      if (!body.user && !body.assistant) return false
      decision = await propose({ title, user: body.user, assistant: body.assistant, atMs })
      next = decision.title
    }
    if (!next || next === title) return false
    const wrote = await rename(row, next)
    if (wrote) {
      saveStamp(id, next)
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
    if (state !== 'done') return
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
