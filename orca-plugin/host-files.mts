// Paths and stamp memory shared by the Orca worker. No I/O.
import path from 'node:path'

/** One JSON object in `storage:own`. Stay under Orca's 256 KiB value cap. */
export const STAMPS_KEY = 'stamps'
export const STAMPS_MAX_BYTES = 200_000

/**
 * Earliest user messages. Used only when `orca agent read --limit 100` has none,
 * because that CLI returns the newest entries and caps them at 100.
 * Read with SQLite `mode=ro`. Drop this once a CLI or Host API returns opening messages.
 */
export const OPENING_USER_SQL =
  "SELECT payload_json FROM journal_items WHERE session_id=? AND kind='message' AND message_role='user' ORDER BY ordinal LIMIT 6"

const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function joiner(platform: string): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}

/** Same directory Orca uses for its own user data (`getDefaultUserDataPath`). */
export function orcaUserDataDir(
  env: Record<string, string | undefined>,
  platform: string,
  home: string
): string | null {
  const override = env.ORCA_USER_DATA_PATH?.trim()
  if (override) return override
  const join = joiner(platform)
  if (platform === 'darwin') return join.join(home, 'Library', 'Application Support', 'orca')
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim()
    if (!appData) return null
    return join.join(appData, 'orca')
  }
  const configHome = env.XDG_CONFIG_HOME?.trim() || join.join(home, '.config')
  return join.join(configHome, 'orca')
}

export function sessionDbPath(
  env: Record<string, string | undefined>,
  platform: string,
  home: string
): string | null {
  const dir = orcaUserDataDir(env, platform, home)
  if (!dir) return null
  return joiner(platform).join(dir, 'agent-session-domain.db')
}

/** SQLite URI that cannot write. Missing files fail the connect; they are not created. */
export function sqliteReadOnlyUri(dbPath: string): string {
  return `file:${dbPath.replaceAll('\\', '/')}?mode=ro`
}

export function parseStamps(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const stamps: Record<string, string> = {}
  for (const [id, title] of Object.entries(value)) {
    if (RESERVED_KEYS.has(id) || typeof title !== 'string' || !title) continue
    stamps[id] = title
  }
  return stamps
}

/** Newest id stays. Older ids drop until the JSON fits in plugin storage. */
export function rememberStamp(
  stamps: Record<string, string>,
  id: string,
  title: string
): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(stamps)) {
    if (key !== id && !RESERVED_KEYS.has(key)) next[key] = value
  }
  next[id] = title
  while (Buffer.byteLength(JSON.stringify(next)) > STAMPS_MAX_BYTES) {
    const oldest = Object.keys(next).find((key) => key !== id)
    if (!oldest) break
    delete next[oldest]
  }
  return next
}

/** Orca GUI install ships the CLI inside resources/bin. Trusted workers run with
 * cwd at the install dir and ELECTRON_RUN_AS_NODE set, so a bare `orca` resolves
 * the GUI binary. Find the real CLI first; fall back to PATH lookup. */
export function resolveOrcaCli(
  env: Record<string, string | undefined>,
  platform: string,
  resourcesPath: string | undefined,
  execPath: string | undefined,
  exists: (filePath: string) => boolean
): string {
  const join = joiner(platform)
  const override = env.ORCA_CLI_COMMAND?.trim()
  if (override && exists(override)) return override
  if (resourcesPath?.trim()) {
    const binName = platform === 'win32' ? 'orca.exe' : 'orca'
    const candidate = join.join(resourcesPath.trim(), 'bin', binName)
    if (exists(candidate)) return candidate
  }
  if (execPath?.trim()) {
    const dir = join.dirname(execPath.trim())
    if (platform === 'win32') {
      const candidate = join.join(dir, 'resources', 'bin', 'orca.exe')
      if (exists(candidate)) return candidate
    }
    if (platform === 'darwin') {
      const candidate = join.join(dir, '..', 'Resources', 'bin', 'orca')
      if (exists(candidate)) return candidate
    }
  }
  if (platform === 'darwin') {
    const candidate = '/Applications/Orca.app/Contents/Resources/bin/orca'
    if (exists(candidate)) return candidate
  }
  return platform === 'linux' ? 'orca-ide' : 'orca'
}

/** Child processes must not inherit Electron's node-mode flag or the caller's
 * agent session tokens. Key match is case-insensitive for Windows env quirks. */
const STRIPPED_ENV = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_AGENT_SESSION_ID',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_SHARED_TOOL_PROCESS_PROVIDER',
  'ORCA_AGENT_SESSION_TOOL_TOKEN',
])

export function childEnv(
  env: Record<string, string | undefined>,
  extra?: Record<string, string>
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(env)) {
    if (!STRIPPED_ENV.has(key.toUpperCase())) out[key] = value
  }
  if (extra) Object.assign(out, extra)
  return out
}

/** A raw worktree id needs the id: prefix; selector strings pass through. */
export function worktreeSelector(worktreeId: string | undefined | null): string | null {
  const trimmed = (worktreeId || '').trim()
  if (!trimmed) return null
  if (/^(?:folder|id|path|name|branch|identity|issue):/.test(trimmed)) return trimmed
  return `id:${trimmed}`
}

/** Windows `python3` is often the Store alias; `py -3` is the real launcher. */
export function pythonCandidates(platform: string): readonly (readonly [string, readonly string[]])[] {
  if (platform === 'win32') {
    return [['py', ['-3']], ['python', []], ['python3', []]] as const
  }
  return [['python3', []], ['python', []]] as const
}
