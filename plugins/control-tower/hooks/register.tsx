import type { EngineInterface, Register } from 'claude-code'

import type { NeedKind, TowerEntry, TowerNeed, TowerState } from '../types'

const PANE = 'control-tower'
const SESSIONS = { plugin: 'control-tower', key: 'sessions' } as const
const SELF = { plugin: 'control-tower', key: 'self' } as const
const NOW = { plugin: 'control-tower', key: 'now' } as const
const DISMISSED = { plugin: 'control-tower', key: 'dismissed' } as const

/** Beside the sessions' own files, one per session you pressed ✓ on: `{ at }`, 0 once it may speak again. */
const MUTED_PREFIX = '_muted-'

/** A session that has not written for this long has exited or crashed. */
const GONE_AFTER_MS = 90_000
const BEAT_MS = 15_000
const SCAN_MS = 5_000
/** Waiting sessions the banner lists before it says how many more. */
const BANNER_ROWS = 3

export const ORDER: Record<TowerState, number> = { waiting: 0, failed: 1, working: 2, done: 3, idle: 4, ended: 5 }

export const LOOK: Record<TowerState, { icon: string; label: string; color: string }> = {
  waiting: { icon: '✋', label: '等你', color: 'warning' },
  failed: { icon: '❌', label: '出错', color: 'error' },
  working: { icon: '⏳', label: '在跑', color: 'suggestion' },
  done: { icon: '✅', label: '完成', color: 'success' },
  idle: { icon: '💤', label: '空闲', color: 'inactive' },
  ended: { icon: '⏹', label: '已关', color: 'inactive' },
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? `${m % 60}m` : ''}`
}

export function oneLine(text: string, max = 80): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** Live sessions, the ones needing you first. */
export function arrange(entries: readonly TowerEntry[], now: number): TowerEntry[] {
  return entries
    .filter(s => s.state !== 'ended' && now - s.updatedAt < GONE_AFTER_MS)
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.since - a.since)
}

export const NEED_LOOK: Record<NeedKind, { icon: string; label: string }> = {
  permission: { icon: '🔐', label: '等你批准' },
  question: { icon: '❓', label: '在问你' },
  decision: { icon: '🤔', label: '等你决定' },
  command: { icon: '⌨️', label: '要你执行' },
  action: { icon: '👉', label: '要你操作' },
}

/** What a session is called: its desktop sidebar title, else its repo. */
export function nameShown(s: Pick<TowerEntry, 'title' | 'repo'>): string {
  return s.title?.trim() || s.repo
}

/** How long ago a session last moved: a running turn from its start, else from the end of its last turn. */
export function ageOf(s: Pick<TowerEntry, 'state' | 'since' | 'activeAt'>, now: number): string {
  const from = s.state === 'working' || s.activeAt === undefined ? s.since : Math.min(s.since, s.activeAt)
  return ago(now - from)
}

export type BannerItem = {
  id: string
  hostId?: string
  muteKey: string
  repo: string
  age: string
  icon: string
  label: string
  what: string
}

/** What a ✓ is kept under: the desktop's id, which outlives a restart (the engine's own does not). */
export const muteKey = (s: Pick<TowerEntry, 'id' | 'hostId'>) => s.hostId ?? s.id

/**
 * Whether your ✓ still covers this wait. It holds until you write in that session: peers and
 * background tasks keep waking it to say the same thing. Only a dialog opened since then gets through.
 */
export function isDismissed(s: TowerEntry, dismissed: Record<string, number>): boolean {
  const at = dismissed[muteKey(s)] ?? 0
  return at > 0 && (s.need?.dialog !== true || s.since <= at)
}

/** The banner: only the other sessions waiting for you, and what each wants. */
export function bannerOf(
  entries: readonly TowerEntry[],
  self: string,
  now: number,
  dismissed: Record<string, number> = {},
): BannerItem[] {
  return arrange(entries, now)
    .filter(s => s.id !== self && s.state === 'waiting' && !isDismissed(s, dismissed))
    .map(s => {
      const look = s.need ? NEED_LOOK[s.need.kind] : { icon: '✋', label: '在等你' }
      return {
        id: s.id,
        hostId: s.hostId,
        muteKey: muteKey(s),
        repo: nameShown(s),
        age: ageOf(s, now),
        icon: look.icon,
        label: look.label,
        what: s.need?.what ?? '',
      }
    })
}

const KINDS: readonly string[] = ['permission', 'question', 'decision', 'command', 'action']

/** Haiku's `{"kind": ..., "what": ...}` → a need, or null for `none` and anything unreadable. */
export function parseNeed(text: string): TowerNeed | null {
  const json = /\{[\s\S]*\}/.exec(text)?.[0]
  if (!json) return null
  try {
    const v = JSON.parse(json) as { stuck?: unknown; kind?: unknown; what?: unknown }
    if (typeof v.kind !== 'string' || !KINDS.includes(v.kind)) return null
    // It names the work that stops without you; none named, nothing is stuck.
    if (typeof v.stuck === 'string' && /^(无|没有|none)?$/i.test(v.stuck.trim())) return null
    return { kind: v.kind as NeedKind, what: oneLine(typeof v.what === 'string' ? v.what : '', 40) }
  } catch {
    return null
  }
}

const NEED_SYSTEM = `用户同时开着很多 AI 编程助手的会话。你读其中一个会话这一轮的最后一条回复，判断要不要打断用户、把这个会话标成"卡在你这里"。标错会很烦人：拿不准就是 none。

只有同时满足这两条才标：
1. 用户已经交代的工作现在停住了，用户不出手就没法继续；
2. 这件事只有用户本人能做：拍板、批准、回答、运行命令、登录、动手机或电脑。

下面这些一律是 none：
- 汇报进度或结果；还在跑、在排队、等测试、等别的会话或别人
- 主动提议多做一点，不做也不影响已交代的工作（"要我顺便查一下吗""要我通知某某吗""要我建个报警吗"）
- 可做可不做的收尾：清理分支、有空看一眼、不急、晚点再说
- 提醒、注意事项、以后某个时间才要做的事
- 交付了草稿或成品，用户自己看着用就行
- 明说不需要用户做什么

先用一句话想清楚"用户不理它，什么工作会停住"，再输出一行 JSON：
{"stuck":"停住的工作，没有就写无","kind":"decision|question|command|action|none","what":"不超过 20 个字，用户要做的事；是命令就写命令本身"}
decision = 要用户拍板或批准；question = 要用户给信息；command = 要用户运行命令；action = 要用户动手操作。`

/** Whether the answer leaves the session stuck on you. In doubt, or without the model: no. */
async function needOf($: EngineInterface, answer: string): Promise<TowerNeed | null> {
  if (answer.trim().length < 2) return null
  const reply = answer.length > 6000 ? answer.slice(-6000) : answer
  const r = await $.model
    .complete({ model: 'haiku', system: NEED_SYSTEM, prompt: reply, maxTokens: 300, timeoutMs: 15_000 })
    .catch(() => null)
  return r !== null && r.isAnswered ? parseNeed(r.text) : null
}

const NOT_YOU: readonly string[] = [
  'task-notification',
  'scheduled-trigger',
  'peer',
  'peer-send-message',
  'projects-relay',
  'channel',
  'coordinator',
  'observer',
  'observer-activity',
  'plugin',
]

/** Whether you wrote this prompt, rather than another session, a background task or a schedule. */
export function isYours(kind: string, text: string): boolean {
  return !NOT_YOU.includes(kind) && !/^\s*(Another Claude session sent|<(cross-session-message|agent-message|teammate-message|task-notification)\b)/.test(text)
}

const HOST_ID = /^local_[A-Za-z0-9-]{1,64}$/

/** The desktop link that brings a session to the front; null where there is none to open. */
export function sessionLink(hostId: string | undefined): string | null {
  return hostId !== undefined && HOST_ID.test(hostId) ? `claude://code/continue?session=${hostId}` : null
}

/** Switches the desktop app to that session, as its own "continue" menu does. */
async function openSession($: EngineInterface, hostId: string | undefined) {
  const url = sessionLink(hostId)
  if (url === null) return
  await $.process.run(['open', url], { timeoutMs: 5000 }).catch(() => undefined)
}

const firstLine = (text: string) => oneLine(text.split('\n').find(l => l.trim()) ?? '')

/** A finished turn: done, then waiting if its last words ask something of you. */
async function settle($: EngineInterface, answer: string) {
  const need = await needOf($, answer)
  // You may have answered in the meantime: only a still-finished turn waits.
  if (need !== null && me?.state === 'done') await save($, { state: 'waiting', need })
}

let me: TowerEntry | null = null
let dir = ''
/** Settles once this session is on the board; a prompt may come before that. */
let ready: Promise<unknown> = Promise.resolve()

const basename = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path

/** `backend-ng`, or `backend-ng · fix/error-codes` in a worktree or a renamed checkout. */
export function nameOf(remote: string, folder: string, branch: string): string {
  const repo = remote.trim().replace(/\.git$/, '').split(/[/:]/).pop() || folder
  if (folder === repo || branch === '' || branch === 'HEAD') return repo
  return `${repo} · ${branch}`
}

async function displayName($: EngineInterface): Promise<string> {
  const run = async (args: string[]) => {
    const r = await $.process.run(['git', ...args], { timeoutMs: 5000 }).catch(() => null)
    return r !== null && r.exitCode === 0 ? r.stdout.trim() : ''
  }
  const top = await run(['rev-parse', '--show-toplevel'])
  if (top === '') return basename(await $.session.cwd())
  return nameOf(await run(['remote', 'get-url', 'origin']), basename(top), await run(['rev-parse', '--abbrev-ref', 'HEAD']))
}

async function init($: EngineInterface) {
  const home = (await $.env.get('HOME')) ?? ''
  dir = `${home}/.claude/control-tower`
  const repo = await displayName($)
  const now = await $.clock.now()
  const hostId = (await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')) || undefined
  me = { id: await $.session.id(), hostId, repo, task: '', prompt: '', last: '', state: 'idle', since: now, updatedAt: now }
  await $.state.set(SELF, me.id)
  await save($, {})
}

/** A session reopened after a night's work: did its last answer leave you something to do? */
async function lookBack($: EngineInterface) {
  const last = (await $.session.messages().catch(() => [])).at(-1)
  if (me?.state === 'idle' && last?.role === 'assistant' && last.text.trim() !== '') {
    await save($, { state: 'done', last: firstLine(last.text) })
    await settle($, last.text)
  }
}

let metaPath: string | null | undefined

/** This session's file in the desktop app's store, found once: claude-code-sessions/<org>/<account>/<id>.json. */
async function findMeta($: EngineInterface, hostId: string): Promise<string | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const base = `${home}/Library/Application Support/Claude/claude-code-sessions`
  for (const a of await $.fs.list(base).catch(() => [])) {
    if (a.kind !== 'dir') continue
    for (const b of await $.fs.list(`${base}/${a.name}`).catch(() => [])) {
      const path = `${base}/${a.name}/${b.name}/${hostId}.json`
      if (b.kind === 'dir' && (await $.fs.exists(path))) return path
    }
  }
  return null
}

/** The sidebar's name and last turn's end for this session, read afresh so a rename shows within a heartbeat. */
async function metaOf($: EngineInterface): Promise<{ title?: string; activeAt?: number }> {
  if (me?.hostId === undefined) return {}
  if (metaPath === undefined) metaPath = await findMeta($, me.hostId).catch(() => null)
  if (metaPath === null) return {}
  try {
    const m = JSON.parse(String(await $.fs.read(metaPath))) as { title?: unknown; lastTurnEdgeAt?: unknown; lastActivityAt?: unknown }
    const at = typeof m.lastTurnEdgeAt === 'number' ? m.lastTurnEdgeAt : typeof m.lastActivityAt === 'number' ? m.lastActivityAt : undefined
    return { title: typeof m.title === 'string' && m.title.trim() ? m.title.trim() : undefined, activeAt: at }
  } catch {
    return {}
  }
}

async function save($: EngineInterface, patch: Partial<TowerEntry>) {
  if (me === null || dir === '') return
  const meta = await metaOf($)
  if (meta.title !== undefined) me = { ...me, title: meta.title }
  if (meta.activeAt !== undefined) me = { ...me, activeAt: meta.activeAt }
  const now = await $.clock.now()
  const stateChanged = patch.state !== undefined && patch.state !== me.state
  me = { ...me, ...patch, since: stateChanged ? now : me.since, updatedAt: now }
  await $.fs.write(`${dir}/${me.id}.json`, JSON.stringify(me))
  await scan($)
}

async function scan($: EngineInterface) {
  if (dir === '') return
  const now = await $.clock.now()
  const found: TowerEntry[] = []
  const files = await $.fs.list(dir).catch(() => [])
  for (const f of files) {
    // A live session rewrites its file every beat: an older one is gone, skip it without reading.
    if (!f.name.endsWith('.json') || f.name.startsWith('_') || now - f.mtimeMs > GONE_AFTER_MS) continue
    try {
      found.push(JSON.parse(String(await $.fs.read(`${dir}/${f.name}`))) as TowerEntry)
    } catch {
      // A file mid-write: next scan.
    }
  }
  const names = new Set(files.map(f => f.name))
  const muted: Record<string, number> = {}
  for (const s of found) {
    const key = muteKey(s)
    if (names.has(`${MUTED_PREFIX}${key}.json`)) muted[key] = await mutedAt($, key)
  }
  await $.state.set(DISMISSED, muted)
  await $.state.set(SESSIONS, arrange(found, now))
  await $.state.set(NOW, now)
}

async function mutedAt($: EngineInterface, key: string): Promise<number> {
  try {
    const { at } = JSON.parse(String(await $.fs.read(`${dir}/${MUTED_PREFIX}${key}.json`))) as { at?: unknown }
    return typeof at === 'number' ? at : 0
  } catch {
    return 0
  }
}

/** ✓: keeps one session off every session's banner until you write in it. */
async function dismiss($: EngineInterface, key: string) {
  if (dir === '') return
  await $.fs.write(`${dir}/${MUTED_PREFIX}${key}.json`, JSON.stringify({ at: await $.clock.now() }))
  await scan($)
}

/** You wrote here: what this session asks from now on is news again. */
async function unmute($: EngineInterface) {
  if (me === null || dir === '') return
  const key = muteKey(me)
  if ((await mutedAt($, key)) > 0) await $.fs.write(`${dir}/${MUTED_PREFIX}${key}.json`, JSON.stringify({ at: 0 }))
}

function safely(work: Promise<unknown>) {
  return work.catch(() => undefined)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'tower', description: '🗼 Every Claude session on this machine: working, waiting for you, done' })
    ready = safely(init($))
    void ready.then(() => safely(lookBack($)))
    $.clock.every(BEAT_MS, () => void safely(save($, {})))
    $.clock.every(SCAN_MS, () => void safely(scan($)))
    return next(e)
  })

  on('command.run', { command: 'tower' }, async $ => {
    await safely(scan($))
    await $.ui.open({ id: PANE, title: '🗼 Control tower' })
    return { text: 'Control tower opened.' }
  })

  // where-am-i's /task names the session here too.
  on('command.run', { command: 'task' }, ($, e, next) => {
    void safely(save($, { task: e.args.trim() }))
    return next(e)
  })

  on('prompt.submit', ($, e, next) => {
    const yours = isYours(e.origin.kind, e.text)
    void ready.then(() => safely((yours ? unmute($) : Promise.resolve()).then(() => save($, { state: 'working', prompt: oneLine(e.text), need: undefined }))))
    return next(e)
  })

  on('classic.Notification', async ($, e, next) => {
    const ran = await next(e)
    if (e.notification_type === 'permission_prompt') {
      void safely(save($, { state: 'waiting', need: { kind: 'permission', what: oneLine(e.message, 40), dialog: true } }))
    } else if (e.notification_type === 'elicitation_dialog') {
      void safely(save($, { state: 'waiting', need: { kind: 'question', what: oneLine(e.message, 40), dialog: true } }))
    }
    return ran
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (me?.state === 'waiting') void safely(save($, { state: 'working', need: undefined }))
    return ran
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      const state: TowerState = e.isAborted ? 'idle' : e.reason === 'answer' ? 'done' : 'failed'
      const answer = e.answer
      void safely(save($, { state, last: firstLine(answer), need: undefined }).then(() => (state === 'done' ? settle($, answer) : undefined)))
    }
    return done
  })

  on('classic.SessionEnd', async ($, e, next) => {
    await safely(save($, { state: 'ended' }))
    return next(e)
  })

  // Rows under where-am-i's, only while another session waits for you: name left, what it wants, age and ✓ right.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const rest = await next(e)
    if (e.props.hasSurvey) return rest
    const { value: sessions = [] } = await $.state.get(SESSIONS)
    const { value: self = '' } = await $.state.get(SELF)
    const { value: now = 0 } = await $.state.get(NOW)
    const { value: dismissed = {} } = await $.state.get(DISMISSED)
    const waiting = bannerOf(sessions, self, now, dismissed)
    if (waiting.length === 0) return rest
    const { Box, Text, Button } = $.ui.resolve(e)
    const shown = waiting.slice(0, BANNER_ROWS)
    const nameWidth = Math.min(22, Math.max(...shown.map(it => it.repo.length)))
    return (
      <Box flexDirection="column">
        {rest}
        <Box flexDirection="row" justifyContent="space-between">
          <Text color="warning" bold>
            ✋ {waiting.length} 个会话在等你
          </Text>
          <Button key="tower" plain dimColor label="全部 ↗" onPress={() => $.ui.open({ id: PANE, title: '🗼 Control tower' })} />
        </Box>
        {shown.map(it => (
          <Box flexDirection="row" justifyContent="space-between" paddingLeft={2}>
            <Box flexDirection="row" gap={2} flexShrink={1}>
              <Button key={`go-${it.id}`} plain label={`${it.icon} ${it.repo.padEnd(nameWidth)}`} onPress={() => openSession($, it.hostId)} />
              <Text color="warning" wrap="truncate-end">
                {it.label}
                {it.what ? `  ${it.what}` : ''}
              </Text>
            </Box>
            <Box flexDirection="row" gap={2} flexShrink={0}>
              <Text dimColor>{it.age}</Text>
              <Button key={`done-${it.id}`} plain dimColor label="✓" onPress={() => dismiss($, it.muteKey)} />
            </Box>
          </Box>
        ))}
        {waiting.length > shown.length && (
          <Box paddingLeft={2}>
            <Text dimColor>还有 {waiting.length - shown.length} 个，点「全部」看</Text>
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const { value: sessions = [] } = await $.state.get(SESSIONS)
    const { value: self = '' } = await $.state.get(SELF)
    const { value: now = 0 } = await $.state.get(NOW)
    const { value: dismissed = {} } = await $.state.get(DISMISSED)

    if (sessions.length === 0) {
      return <Text dimColor>No live sessions yet. Each one shows up after its first prompt.</Text>
    }

    const counts = (['waiting', 'working', 'done', 'failed', 'idle'] as const)
      .map(st => [st, sessions.filter(s => s.state === st).length] as const)
      .filter(([, n]) => n > 0)
      .map(([st, n]) => `${LOOK[st].icon} ${n} ${LOOK[st].label}`)
      .join('   ')

    return (
      <Box flexDirection="column">
        <Text dimColor>{counts}</Text>
        {sessions.map(s => {
          const look = LOOK[s.state]
          const mine = s.id === self
          const off = isDismissed(s, dismissed)
          return (
            <Box flexDirection="column" marginTop={1}>
              <Box flexDirection="row" justifyContent="space-between">
                <Button
                  key={`go-${s.id}`}
                  plain
                  label={`${look.icon} ${nameShown(s)}${mine ? '（本会话）' : sessionLink(s.hostId) ? ' ↗' : ''}`}
                  onPress={() => (mine ? undefined : openSession($, s.hostId))}
                />
                <Text color={look.color} dimColor={s.state !== 'waiting' && s.state !== 'working'}>
                  {look.label} · {ageOf(s, now)}
                </Text>
              </Box>
              {s.state === 'waiting' && !mine && (
                <Box paddingLeft={3}>
                  <Text color={off ? 'inactive' : 'warning'} wrap="truncate-end">
                    {s.need ? `${NEED_LOOK[s.need.kind].icon} ${NEED_LOOK[s.need.kind].label}` : '✋ 在等你'}
                    {s.need?.what ? `：${s.need.what}` : ''}
                    {off ? '（已忽略）' : ''}
                  </Text>
                </Box>
              )}
              {s.last !== '' && s.state !== 'working' && (
                <Box paddingLeft={3}>
                  <Text dimColor wrap="truncate-end">
                    ↳ {s.last}
                  </Text>
                </Box>
              )}
            </Box>
          )
        })}
      </Box>
    )
  })
}
