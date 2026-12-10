import assert from 'node:assert/strict'
import test from 'node:test'
import {
  OPENING_USER_SQL,
  STAMPS_MAX_BYTES,
  childEnv,
  orcaUserDataDir,
  pythonCandidates,
  rememberStamp,
  resolveOrcaCli,
  worktreeSelector,
  sessionDbPath,
  sqliteReadOnlyUri,
  parseStamps,
} from './host-files.mts'

test('user data dir follows Orca, including the env override', () => {
  assert.equal(
    orcaUserDataDir({ ORCA_USER_DATA_PATH: '/custom/orca' }, 'linux', '/home/a'),
    '/custom/orca'
  )
  assert.equal(
    orcaUserDataDir({}, 'darwin', '/Users/a'),
    '/Users/a/Library/Application Support/orca'
  )
  assert.equal(orcaUserDataDir({}, 'linux', '/home/a'), '/home/a/.config/orca')
  assert.equal(
    orcaUserDataDir({ XDG_CONFIG_HOME: '/xdg' }, 'linux', '/home/a'),
    '/xdg/orca'
  )
  assert.equal(
    orcaUserDataDir({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32', 'C:\\Users\\a'),
    'C:\\Users\\a\\AppData\\Roaming\\orca'
  )
  assert.equal(orcaUserDataDir({}, 'win32', 'C:\\Users\\a'), null)
})

test('session db is the private file inside that directory', () => {
  const db = sessionDbPath({}, 'darwin', '/Users/a')
  assert.equal(db, '/Users/a/Library/Application Support/orca/agent-session-domain.db')
  assert.equal(
    sqliteReadOnlyUri(db!),
    'file:/Users/a/Library/Application Support/orca/agent-session-domain.db?mode=ro'
  )
  assert.equal(
    sqliteReadOnlyUri('C:\\Users\\a\\AppData\\Roaming\\orca\\agent-session-domain.db'),
    'file:C:/Users/a/AppData/Roaming/orca/agent-session-domain.db?mode=ro'
  )
})

test('opening query is a read of the earliest user messages', () => {
  const sql = OPENING_USER_SQL.toLowerCase()
  assert.ok(sql.startsWith('select '))
  assert.equal(sql.includes('insert') || sql.includes('update') || sql.includes('delete'), false)
  assert.match(OPENING_USER_SQL, /ORDER BY ordinal LIMIT 6/)
})

test('stamps ignore junk and keep the newest titles under the storage cap', () => {
  assert.deepEqual(parseStamps({ a: 'one', b: 2, c: '', ['__proto__']: 'nope' }), { a: 'one' })
  const many: Record<string, string> = {}
  for (let i = 0; i < 4000; i += 1) many[`id-${i}`] = '1208｜修复｜标题'.repeat(8)
  const kept = rememberStamp(many, 'newest', '1208｜修复｜目录审核')
  assert.equal(kept.newest, '1208｜修复｜目录审核')
  assert.ok(Buffer.byteLength(JSON.stringify(kept)) <= STAMPS_MAX_BYTES)
  assert.equal(Object.keys(kept).at(-1), 'newest')
  assert.equal('id-0' in kept, false)
})

test('resolveOrcaCli honors the env override first', () => {
  const exists = (p: string) => p === '/custom/orca-cli'
  assert.equal(
    resolveOrcaCli({ ORCA_CLI_COMMAND: '  /custom/orca-cli  ' }, 'linux', undefined, undefined, exists),
    '/custom/orca-cli'
  )
  // Falls through when the override path does not exist.
  assert.equal(
    resolveOrcaCli({ ORCA_CLI_COMMAND: '/missing' }, 'linux', undefined, undefined, () => false),
    'orca-ide'
  )
})

test('resolveOrcaCli finds the CLI inside resources/bin on win32', () => {
  const target = 'C:\\apps\\orca\\resources\\bin\\orca.exe'
  const exists = (p: string) => p === target
  assert.equal(resolveOrcaCli({}, 'win32', 'C:\\apps\\orca\\resources', undefined, exists), target)
})

test('resolveOrcaCli derives the resources dir from execPath on win32', () => {
  const target = 'C:\\Users\\a\\Programs\\orca\\resources\\bin\\orca.exe'
  const exists = (p: string) => p === target
  assert.equal(
    resolveOrcaCli({}, 'win32', undefined, 'C:\\Users\\a\\Programs\\orca\\Orca.exe', exists),
    target
  )
})

test('resolveOrcaCli uses the macOS app bundle paths', () => {
  const target = '/Applications/Orca.app/Contents/Resources/bin/orca'
  const exists = (p: string) => p === target
  assert.equal(resolveOrcaCli({}, 'darwin', undefined, undefined, exists), target)
  // Also derivable from the executable inside the bundle.
  const viaExec = resolveOrcaCli({}, 'darwin', undefined, '/Applications/Orca.app/Contents/MacOS/Orca', exists)
  assert.equal(viaExec, target)
})

test('resolveOrcaCli falls back to orca-ide on linux and orca elsewhere', () => {
  assert.equal(resolveOrcaCli({}, 'linux', undefined, undefined, () => false), 'orca-ide')
  assert.equal(resolveOrcaCli({}, 'win32', undefined, undefined, () => false), 'orca')
})

test('childEnv strips electron and session tokens case-insensitively', () => {
  const out = childEnv({
    PATH: '/bin',
    ORCA_USER_DATA_PATH: '/data',
    ELECTRON_RUN_AS_NODE: '1',
    orca_agent_session_id: 'abc',
    ORCA_AGENT_SESSION_SPAWN_TOKEN: 'tok',
    ORCA_STRUCTURED_SESSION: '1',
    ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'x',
    ORCA_AGENT_SESSION_TOOL_TOKEN: 'y',
  })
  assert.equal(out.PATH, '/bin')
  assert.equal(out.ORCA_USER_DATA_PATH, '/data')
  for (const key of Object.keys(out)) {
    assert.equal(
      [
        'ELECTRON_RUN_AS_NODE',
        'ORCA_STRUCTURED_SESSION',
        'ORCA_AGENT_SESSION_ID',
        'ORCA_AGENT_SESSION_SPAWN_TOKEN',
        'ORCA_SHARED_TOOL_PROCESS_PROVIDER',
        'ORCA_AGENT_SESSION_TOOL_TOKEN',
      ].includes(key.toUpperCase()),
      false,
      `unexpected key ${key}`
    )
  }
})

test('childEnv merges extra entries on top', () => {
  const out = childEnv({ PATH: '/bin', PYTHONUTF8: '0' }, { PYTHONUTF8: '1', EXTRA: 'yes' })
  assert.equal(out.PYTHONUTF8, '1')
  assert.equal(out.EXTRA, 'yes')
  assert.equal(out.PATH, '/bin')
})

test('worktreeSelector wraps bare ids and passes selectors through', () => {
  assert.equal(worktreeSelector('93a8045a'), 'id:93a8045a')
  assert.equal(worktreeSelector('folder:chat'), 'folder:chat')
  assert.equal(worktreeSelector('id:already'), 'id:already')
  assert.equal(worktreeSelector('name:main'), 'name:main')
  assert.equal(worktreeSelector(''), null)
  assert.equal(worktreeSelector(null), null)
  assert.equal(worktreeSelector(undefined), null)
  assert.equal(worktreeSelector('   '), null)
})

test('pythonCandidates prefers py -3 on win32 and python3 elsewhere', () => {
  assert.deepEqual(pythonCandidates('win32'), [
    ['py', ['-3']],
    ['python', []],
    ['python3', []],
  ])
  assert.deepEqual(pythonCandidates('darwin'), [
    ['python3', []],
    ['python', []],
  ])
  assert.deepEqual(pythonCandidates('linux'), [
    ['python3', []],
    ['python', []],
  ])
})
