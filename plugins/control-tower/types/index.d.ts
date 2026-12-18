export type TowerState = 'working' | 'waiting' | 'done' | 'failed' | 'idle' | 'ended'

/** What a waiting session wants from you. */
export type NeedKind = 'permission' | 'question' | 'decision' | 'command' | 'action'

export type TowerNeed = {
  kind: NeedKind
  what: string
  /** An open dialog holds the session: a real block, not a reading of its last answer. */
  dialog?: true
}

export type TowerEntry = {
  id: string
  repo: string
  task: string
  prompt: string
  last: string
  state: TowerState
  since: number
  updatedAt: number
  need?: TowerNeed
  /** The desktop app's id for the session (local_…), which a claude:// link opens. */
  hostId?: string
  /** The session's name in the desktop app's sidebar. */
  title?: string
  /** When its last turn ended, from the desktop app's record (survives restarts, unlike `since`). */
  activeAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'control-tower': {
      sessions: TowerEntry[]
      self: string
      now: number
      /** `muteKey` of a session → when you pressed its ✓; gone once you write in that session. */
      dismissed: Record<string, number>
    }
  }
}
