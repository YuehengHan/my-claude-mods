import { expect, test } from 'claude-code/testing'
import { ago, ageOf, arrange, bannerOf, isYours, nameOf, nameShown, parseNeed, sessionLink } from '../hooks/register.tsx'
import type { TowerEntry } from '../types'

const NOW = 1_000_000_000
const s = (o: Partial<TowerEntry>): TowerEntry => ({
  id: 'x', repo: 'web-sdk', task: '', prompt: '', last: '', state: 'idle', since: NOW - 1000, updatedAt: NOW - 1000, ...o,
})

test('sessions needing you come first; gone ones drop out', async () => {
  const list = arrange(
    [
      s({ id: 'a', repo: 'android-sdk', state: 'done' }),
      s({ id: 'b', repo: 'backend-ng', state: 'waiting' }),
      s({ id: 'c', repo: 'ios-sdk', state: 'working' }),
      s({ id: 'd', repo: 'dead', state: 'working', updatedAt: NOW - 120_000 }),
      s({ id: 'e', repo: 'closed', state: 'ended' }),
    ],
    NOW,
  )
  expect(list.map(x => x.repo)).toEqual(['backend-ng', 'ios-sdk', 'android-sdk'])
})

test('the banner lists only other sessions waiting for you', async () => {
  expect(bannerOf([s({ id: 'me', state: 'waiting' })], 'me', NOW)).toEqual([])
  const b = bannerOf(
    [
      s({ id: 'me', state: 'working' }),
      s({ id: 'a', repo: 'android-sdk', state: 'done' }),
      s({ id: 'b', repo: 'backend-ng', state: 'waiting', since: NOW - 120_000 }),
      s({ id: 'c', repo: 'ios-sdk', state: 'working' }),
      s({ id: 'd', repo: 'web-sdk', state: 'failed' }),
    ],
    'me',
    NOW,
  )
  expect(b).toEqual([{ id: 'b', hostId: undefined, muteKey: 'b', repo: 'backend-ng', age: '2m', icon: '✋', label: '在等你', what: '' }])
})

test('durations', async () => {
  expect(ago(42_000)).toBe('42s')
  expect(ago(5 * 60_000)).toBe('5m')
  expect(ago(90 * 60_000)).toBe('1h30m')
})

test('sessions are named by repo, with the branch in a worktree', async () => {
  expect(nameOf('https://github.com/SpatialReal-ai/backend-ng.git', 'backend-ng', 'main')).toBe('backend-ng')
  expect(nameOf('git@github.com:SpatialReal-ai/backend-ng.git', 'backend-sdk-error-codes-54b535', 'fix/error-codes')).toBe('backend-ng · fix/error-codes')
  expect(nameOf('', 'scratch', 'main')).toBe('scratch')
})

test('the banner says what each session wants', async () => {
  const b = bannerOf(
    [
      s({ id: 'a', repo: 'web-sdk', state: 'waiting', need: { kind: 'command', what: '/reload-plugins' } }),
      s({ id: 'b', repo: 'ios-sdk', state: 'waiting', need: { kind: 'decision', what: '选方案 A 还是 B' } }),
    ],
    'me',
    NOW,
  )
  expect(b.map(i => `${i.icon} ${i.repo} ${i.label}：${i.what}`)).toEqual([
    '⌨️ web-sdk 要你执行：/reload-plugins',
    '🤔 ios-sdk 等你决定：选方案 A 还是 B',
  ])
})

test("Haiku's verdict is read, and nonsense ignored", async () => {
  expect(parseNeed('{"kind":"command","what":"/reload-plugins"}')).toEqual({ kind: 'command', what: '/reload-plugins' })
  expect(parseNeed('好的：\n{"kind":"action","what":"Cmd+Q 重启 app"}')).toEqual({ kind: 'action', what: 'Cmd+Q 重启 app' })
  expect(parseNeed('{"kind":"none","what":""}')).toBeNull()
  expect(parseNeed('not json')).toBeNull()
  // It must name the work that stops without you.
  expect(parseNeed('{"stuck":"发布 beta.12","kind":"decision","what":"选版本"}')).toEqual({ kind: 'decision', what: '选版本' })
  expect(parseNeed('{"stuck":"无","kind":"decision","what":"要不要建报警"}')).toBeNull()
})

test('only a desktop session id makes a link', async () => {
  expect(sessionLink('local_d5473dcf-9b27-43fa-8427-3e74b80204e2')).toBe('claude://code/continue?session=local_d5473dcf-9b27-43fa-8427-3e74b80204e2')
  expect(sessionLink(undefined)).toBeNull()
  expect(sessionLink('5f431199-ef67-436b-9e96-e8581a869130')).toBeNull()
  expect(sessionLink('local_x; rm -rf ~')).toBeNull()
})

test('✓ holds through later turns and restarts; only a new dialog gets through', async () => {
  const at = NOW - 60_000
  const wait = s({ id: 'cli-1', hostId: 'local_b', state: 'waiting', since: at - 1_000, need: { kind: 'decision', what: 'A 还是 B' } })
  const shown = (e: TowerEntry) => bannerOf([e], 'me', NOW, { local_b: at }).length
  expect(shown(wait)).toBe(0)
  // A peer woke it and it asked again; then the app restarted and the engine's id changed.
  expect(shown({ ...wait, since: NOW - 5_000 })).toBe(0)
  expect(shown({ ...wait, id: 'cli-2', since: NOW - 5_000 })).toBe(0)
  // A permission dialog opened after the ✓ really blocks; one open before it was waved off.
  const dialog = { kind: 'permission', what: 'Bash', dialog: true } as const
  expect(shown({ ...wait, since: NOW - 5_000, need: dialog })).toBe(1)
  expect(shown({ ...wait, since: at - 5_000, need: dialog })).toBe(0)
  // You wrote there (at: 0): it may ask again.
  expect(bannerOf([wait], 'me', NOW, { local_b: 0 }).length).toBe(1)
})

test('only your own words lift a ✓', async () => {
  expect(isYours('composer', '合并吧')).toBe(true)
  expect(isYours('sdk', '合并吧')).toBe(true)
  expect(isYours('peer', 'done')).toBe(false)
  expect(isYours('task-notification', 'x')).toBe(false)
  expect(isYours('sdk', 'Another Claude session sent a message:\n<cross-session-message from="local_1">')).toBe(false)
})

test('sessions go by their sidebar title, the repo only without one', async () => {
  expect(nameShown({ title: 'Claude mod 玩法', repo: 'scratch-2026-10-08-9ce1b9' })).toBe('Claude mod 玩法')
  expect(nameShown({ title: '  ', repo: 'backend-ng' })).toBe('backend-ng')
  expect(nameShown({ repo: 'backend-ng' })).toBe('backend-ng')
  const b = bannerOf([s({ id: 'b', title: '修 websocket 重连', repo: 'web-sdk', state: 'waiting' })], 'me', NOW)
  expect(b[0]?.repo).toBe('修 websocket 重连')
})

test('age counts from the last turn, not from a restart', async () => {
  // Restarted 55 s ago, but its last turn ended 3 h ago.
  expect(ageOf({ state: 'done', since: NOW - 55_000, activeAt: NOW - 3 * 3600_000 }, NOW)).toBe('3h')
  // A running turn counts from its own start.
  expect(ageOf({ state: 'working', since: NOW - 20_000, activeAt: NOW - 3 * 3600_000 }, NOW)).toBe('20s')
  expect(ageOf({ state: 'done', since: NOW - 90_000 }, NOW)).toBe('1m')
})
