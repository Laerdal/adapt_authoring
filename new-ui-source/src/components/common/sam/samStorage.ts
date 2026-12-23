// Persistence for the Sam (AI Assistant) widget: personalisation settings and
// chat history. Stored in localStorage on this browser, because the ai-tutor
// service only keeps a short server-side session memory (no list/restore API).
// Swap these functions for API calls if/when the backend adds persistence.

import type { CitationBadge } from '@/api/ai'

export type SamAnswerLength = 'shorter' | 'standard' | 'detailed'

export interface SamSettings {
  callMe: string
  answerLength: SamAnswerLength
  howToAnswer: string
  aboutMe: string
  useEarlierChats: boolean
  allowOverwrite: boolean
}

export const SAM_TEXT_LIMIT = 1500

export const DEFAULT_SAM_SETTINGS: SamSettings = {
  callMe: '',
  answerLength: 'standard',
  howToAnswer: '',
  aboutMe: '',
  useEarlierChats: true,
  allowOverwrite: false,
}

export interface SamMessage {
  role: 'ai' | 'user'
  text: string
  /** User message created from a suggestion chip — rendered as a chip. */
  chip?: boolean
  citationBadges?: CitationBadge[]
  /** The AI reply can be applied to the page (shows Dismiss / Use suggestion). */
  suggestion?: boolean
  /** Links a suggestion reply to its "Use suggestion" handler for this session. */
  actionId?: string
  /** Reply came from an action run; set on saved history where actionId is stripped. */
  fromAction?: boolean
  feedback?: 'up' | 'down'
}

export interface SamConversation {
  id: string
  title: string
  updatedAt: number
  messages: SamMessage[]
}

// Keys are scoped per tenant + user: localStorage is shared by every account on
// this origin and logout doesn't clear it.
const SETTINGS_KEY = 'sam.settings.v1'
const HISTORY_KEY = 'sam.history.v1'

export function samScope(user: { _id: string; _tenantId?: string }): string {
  return `${user._tenantId ?? 'no-tenant'}:${user._id}`
}

const settingsKey = (scope: string) => `${SETTINGS_KEY}:${scope}`
const historyKey = (scope: string) => `${HISTORY_KEY}:${scope}`

/** Drop the old unscoped keys: their owner is unknown, so they must not be inherited. */
export function purgeLegacySamStorage() {
  try {
    window.localStorage.removeItem(SETTINGS_KEY)
    window.localStorage.removeItem(HISTORY_KEY)
  } catch {
    // storage disabled
  }
}
const MAX_CONVERSATIONS = 50

function read<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage full / disabled — settings and history simply won't persist
  }
}

export function loadSamSettings(scope: string): SamSettings {
  return { ...DEFAULT_SAM_SETTINGS, ...(read<Partial<SamSettings>>(settingsKey(scope)) ?? {}) }
}

export function saveSamSettings(scope: string, settings: SamSettings) {
  write(settingsKey(scope), settings)
}

export function loadSamHistory(scope: string): SamConversation[] {
  const list = read<SamConversation[]>(historyKey(scope))
  return Array.isArray(list) ? list.sort((a, b) => b.updatedAt - a.updatedAt) : []
}

export function saveSamHistory(scope: string, list: SamConversation[]) {
  write(historyKey(scope), list.slice(0, MAX_CONVERSATIONS))
}

export function newConversationId() {
  return `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

export function conversationTitle(messages: SamMessage[]): string {
  const first = messages.find((m) => m.role === 'user')?.text.trim() ?? 'New chat'
  return first.length > 60 ? `${first.slice(0, 57)}…` : first
}

/** "34m ago" · "5h ago" · "Yesterday" · "4 days ago" · "25 Nov" */
export function formatAgo(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts)
  const min = Math.floor(diff / 60000)
  if (min < 1) return 'Just now'
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  const days = Math.floor(hr / 24)
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days} days ago`
  const d = new Date(ts)
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return d.toLocaleDateString('en-GB', sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' })
}
