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
