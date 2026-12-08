import assert from 'node:assert/strict'
import test from 'node:test'
import {
  OPENING_USER_SQL,
  STAMPS_MAX_BYTES,
  orcaUserDataDir,
  rememberStamp,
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
