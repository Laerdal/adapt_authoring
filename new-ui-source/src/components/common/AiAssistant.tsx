/* eslint-disable @typescript-eslint/no-explicit-any */
// Global "Samaritan Assistance" chat widget — the floating action button on
// Home / Setup / User / Template / Plugin Management pages.
//
// Full functional parity with the existing legacy AI Tutor plugin at
// `frontend/src/plugins/ai-tutor/views/chatPanelView.js`. Both surfaces now
// share one Samaritan brain:
//   • POST `/api/ai-tutor/chat` with `{ message, context }`; render
//     `data.reply` + `data.citationBadges`.
//   • Typing indicator (three animated dots), quick-start chips, "new chat"
//     that also POSTs `/api/ai-tutor/history/clear` to reset server memory.
//   • Simple markdown formatter: **bold**, [links](url), ![img](url),
//     inline videos, YouTube embeds — safe against `javascript:` /
//     `data:` schemes (mirrors the legacy view's URL normalisation).
//   • Header help button opens the Samaritan intro card (the same "help
//     note" the CKEditor Samaritan popover uses) with the LIFE link.
//
// Icon/branding: the FAB and the AI avatars are the branded Samaritan mark
// on a *white* background (light-mode SVG at
// `public/assets/icons/Samaritan-icon-light-mode.svg`).

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp, AudioLines, Check, CircleAlert, Copy, Ellipsis, LayoutGrid, List, MessageSquarePlus, MousePointerClick,
  PanelRightClose, Paperclip, Plus, RefreshCw, Settings, Square, ThumbsDown, ThumbsUp, Volume2, X, Mic,
} from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import SamaritanIcon from '@/components/storyboard/SamaritanIcon'
import { aiTutorChat, aiTutorClearHistory, aiTutorCredits, type AiTutorContext, type AiTutorCredits } from '@/api/ai'
import SamAttachMenu, {
  attachmentId, pickPageElement, readUploadedFile,
  type AttachAction, type SamAttachment,
} from './sam/SamAttachMenu'
import SamHistorySlideOver from './sam/SamHistorySlideOver'
import SamSettingsSlideOver from './sam/SamSettingsSlideOver'
import SamVoiceDialog from './sam/SamVoiceDialog'
import {
  conversationTitle, loadSamHistory, purgeLegacySamStorage, samScope, loadSamSettings, newConversationId, saveSamHistory, saveSamSettings,
  type SamConversation, type SamMessage, type SamSettings,
} from './sam/samStorage'
import {
  MIC_BLOCKED_MESSAGE, MIC_UNSUPPORTED_MESSAGE, canSpeak, getRecognitionCtor, requestMic, speak, stopSpeaking,
  type SpeechRecognitionLike,
} from './sam/speech'

// Reused from Asset Management; lazy to avoid a circular import (that page renders this widget).
const AssetPickerModal = lazy(() => import('./AssetPickerModal'))

interface AiAssistantProps {
  context?: string
  suggestions?: string[]
  /**
   * Run an AI action (e.g. the storyboard card's "Improve content") in the panel:
   * opens a fresh chat showing the action as a chip, "thinking", then the output
   * with Dismiss / Use suggestion. Re-runs whenever `request.id` changes.
   */
  request?: SamActionRequest | null
}

export interface SamActionRequest {
  /** Unique per run (a new id triggers a new run). */
  id: string
  /** Chip text in the user message, e.g. "Improve content". */
  label: string
  /** Produces the suggestion. Rejecting shows the error message in the chat. */
  run: () => Promise<string>
  /** "Use suggestion" — apply the output to the page. */
  onUse: (text: string) => void
}

// Figma "Adapt 2026" — Samaritan AI: quick-start chips.
const DEFAULT_SUGGESTIONS = [
  'Think for longer',
  'Draft course objectives',
  'Outline a course',
  'Review my course',
  'Ask me a question',
  'Interview me',
  'Make a quiz',
]

const SAMARITAN_LEARN_MORE_URL =
  'https://life.laerdal.com/5d20fd236/p/920ebb-samaritan/b/080590'

const GREETING = 'Hi, I\u2019m Sam. What are you working on?'

// ── URL sanitisation (ported verbatim from the legacy chatPanelView.js) ──
// Blocks `javascript:` / `data:` / `vbscript:` schemes; allows absolute
// http(s), root-relative, and hash routes; promotes bare authoring paths
// (`course/assets/...`, `api/...`) to root-relative.
function normaliseLinkUrl(raw: string): string {
  const url = String(raw || '').trim()
  if (!url) return ''
  if (/^(?:javascript|data|vbscript):/i.test(url)) return ''
  if (/^https?:\/\//i.test(url) || url.startsWith('#') || url.startsWith('/')) return url
  if (/^(?:course\/assets\/|api\/)/i.test(url)) return '/' + url
  return '/' + url
}
function normaliseMediaUrl(raw: string): string {
  const url = String(raw || '').trim()
  if (!url) return ''
  if (/^(?:javascript|data|vbscript):/i.test(url)) return ''
  if (/^https?:\/\//i.test(url) || url.startsWith('/')) return url
  if (/^(?:course\/assets\/|api\/)/i.test(url)) return '/' + url
  return '/' + url
}

// Minimal HTML escape — matches `_.escape`.
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Segmented markdown renderer (mirrors the legacy `_formatMessage` /
// `_applyPattern`): each pattern replaces matches with `html` segments and
// leaves untouched text as `text` segments; a final pass HTML-escapes text
// and adds inline **bold** + <br> handling.
type Seg = { type: 'text' | 'html'; value: string }

function applyPattern(
  segs: Seg[],
  regex: RegExp,
  toHtml: (match: string, ...groups: string[]) => string
): Seg[] {
  const out: Seg[] = []
  for (const seg of segs) {
    if (seg.type === 'html') { out.push(seg); continue }
    const text = seg.value
    let last = 0
    let m: RegExpExecArray | null
    regex.lastIndex = 0
    while ((m = regex.exec(text)) !== null) {
      if (m.index > last) out.push({ type: 'text', value: text.slice(last, m.index) })
      out.push({ type: 'html', value: toHtml(m[0], ...m.slice(1)) })
      last = m.index + m[0].length
    }
    if (last < text.length) out.push({ type: 'text', value: text.slice(last) })
  }
  return out
}

function formatMessage(text: string): string {
  let segs: Seg[] = [{ type: 'text', value: text }]

  // Images: ![alt](url)
  segs = applyPattern(segs, /!\[([^\]]*)\]\(([^\s)]+)\)/g, (m, alt, url) => {
    const src = normaliseMediaUrl(url)
    if (!src) return esc(m)
    return `<img class="ai-tutor-media" src="${esc(src)}" alt="${esc(alt)}">`
  })

  // YouTube (youtube.com/watch?v=ID | youtu.be/ID)
  segs = applyPattern(
    segs,
    /https?:\/\/(?:(?:www\.)?youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{5,15})/g,
    (_m, id) =>
      `<div class="ai-tutor-video-wrap"><iframe src="https://www.youtube-nocookie.com/embed/${esc(id)}" title="Embedded YouTube video" frameborder="0" allowfullscreen></iframe></div>`
  )

  // Inline video links: [label](url.mp4)
  segs = applyPattern(
    segs,
    /\[([^\]]+)\]\(([^\s)]+\.(?:mp4|webm|ogg)(?:[?#][^\s)]*)?)\)/g,
    (m, label, url) => {
      const src = normaliseMediaUrl(url)
      if (!src) return esc(m)
      return `<video class="ai-tutor-media" controls><source src="${esc(src)}"><a href="${esc(src)}">${esc(label)}</a></video>`
    }
  )

  // Inline video links: [filename.mp4](opaque-url)
  segs = applyPattern(
    segs,
    /\[([^\]]+\.(?:mp4|webm|ogg))\]\(([^\s)]+)\)/gi,
    (m, label, url) => {
      const src = normaliseMediaUrl(url)
      if (!src) return esc(m)
      return `<video class="ai-tutor-media" controls><source src="${esc(src)}"><a href="${esc(src)}">${esc(label)}</a></video>`
    }
  )

  // Generic markdown links: [label](url)
  segs = applyPattern(segs, /\[([^\]]+)\]\(([^\s)]+)\)/g, (m, label, url) => {
    const href = normaliseLinkUrl(url)
    if (!href) return esc(m)
    const externalAttrs = /^https?:\/\//i.test(href) ? ' target="_blank" rel="noopener noreferrer"' : ''
    return `<a class="ai-tutor-link" href="${esc(href)}" title="${esc(href)}"${externalAttrs}>${esc(label)}</a>`
  })

  return segs
    .map((seg) => {
      if (seg.type === 'html') return seg.value
      return esc(seg.value)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br>')
    })
    .join('')
}

// ─────────────────────────────────────────────────────────────────────────

// Remounts per user/tenant so chats and settings never carry over between
// accounts on the same browser. Renders nothing until the user is known.
export default function AiAssistant(props: AiAssistantProps) {
  const { user } = useAuth()
  const scope = user ? samScope(user) : null
  useEffect(() => {
    if (scope) purgeLegacySamStorage()
  }, [scope])
  if (!scope) return null
  return <AiAssistantInner key={scope} scope={scope} {...props} />
}

function AiAssistantInner({
  scope,
  context = 'Dashboard',
  suggestions = DEFAULT_SUGGESTIONS,
  request,
}: AiAssistantProps & { scope: string }) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'chat' | 'history' | 'settings'>('chat')
  const [helpOpen, setHelpOpen] = useState(false)
  const [voiceOpen, setVoiceOpen] = useState(false)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  // New chat is waiting on the server-side history reset. Tracked apart from
  // `busy` so it shows no Stop button and Stop can't unblock sending early.
  const [resetting, setResetting] = useState(false)
  // A chat reopened from history is read-only: the AI Tutor backend only keeps
  // the current session's memory (no API to restore an old conversation), so a
  // follow-up would be answered with the wrong context.
  const [readOnly, setReadOnly] = useState(false)
  const [includeContext, setIncludeContext] = useState(true)
  const [messages, setMessages] = useState<SamMessage[]>([{ role: 'ai', text: GREETING }])
  const [settings, setSettings] = useState<SamSettings>(() => loadSamSettings(scope))
  const [history, setHistory] = useState<SamConversation[]>(() => loadSamHistory(scope))
  const [credits, setCredits] = useState<AiTutorCredits | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [attachments, setAttachments] = useState<SamAttachment[]>([])
  const [attachOpen, setAttachOpen] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [dictating, setDictating] = useState(false)
  const [speakingIdx, setSpeakingIdx] = useState<number | null>(null)
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const [moreIdx, setMoreIdx] = useState<number | null>(null)

  const inputRef = useRef<HTMLTextAreaElement>(null)
  const messagesRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const fieldRef = useRef<HTMLDivElement>(null)
  const convIdRef = useRef(newConversationId())
  const skipPersistRef = useRef(false)
  const reqRef = useRef(0)
  const pickRef = useRef<{ cancel: () => void } | null>(null)
  const recRef = useRef<SpeechRecognitionLike | null>(null)
  // actionId → "Use suggestion" handler for runs started via `request`.
  const useHandlersRef = useRef<Map<string, (text: string) => void>>(new Map())
  const requestsRef = useRef<Map<string, SamActionRequest>>(new Map())

  const started = messages.some((m) => m.role === 'user')
  const showChips = !started && !busy && view === 'chat'

  // ── Effects ────────────────────────────────────────────────────────────
  useEffect(() => {
    const el = messagesRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, busy])

  useEffect(() => {
    if (open && view === 'chat') setTimeout(() => inputRef.current?.focus(), 50)
  }, [open, view])

  const refreshCredits = useCallback(() => {
    void aiTutorCredits().then(setCredits)
  }, [])
  useEffect(() => {
    if (open) refreshCredits()
  }, [open, refreshCredits])

  // Save the running conversation into history (keeps a user-renamed title).
  useEffect(() => {
    if (!started) return
    if (skipPersistRef.current) {
      skipPersistRef.current = false
      return
    }
    setHistory((prev) => {
      const id = convIdRef.current
      const existing = prev.find((c) => c.id === id)
      const next = [
        {
          id,
          title: existing?.title ?? conversationTitle(messages),
          updatedAt: Date.now(),
          // The Use-suggestion handler and action request only live for this session.
          // actionIds restart on every mount and would collide, so drop them and
          // keep `fromAction` so restored replies don't offer a retry.
          messages: messages.map((m) => {
            if (!m.actionId) return m
            const { actionId: _actionId, ...rest } = m
            return { ...rest, suggestion: false, fromAction: true }
          }),
        },
        ...prev.filter((c) => c.id !== id),
      ]
      saveSamHistory(scope, next)
      return next
    })
  }, [messages, started])

  // Escape: close menu → slide-over.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || voiceOpen || helpOpen || libraryOpen || picking) return
      if (attachOpen) setAttachOpen(false)
      else if (view !== 'chat') setView('chat')
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, attachOpen, view, voiceOpen, helpOpen, libraryOpen, picking])

  // Close the attach / "more" menus on outside click.
  useEffect(() => {
    if (!attachOpen && moreIdx === null) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (attachOpen && !t.closest('[data-sam-attach]')) setAttachOpen(false)
      if (moreIdx !== null && !t.closest('[data-sam-more]')) setMoreIdx(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [attachOpen, moreIdx])

  // Stop any dictation / read-aloud / picking when the widget unmounts.
  useEffect(
    () => () => {
      recRef.current?.abort()
      stopSpeaking()
      pickRef.current?.cancel()
    },
    []
  )

  // The panel only hides when closed (the widget stays mounted), so stop
  // dictation / read-aloud / picking here too, and reset their UI state.
  useEffect(() => {
    if (open) return
    recRef.current?.abort()
    stopSpeaking()
    pickRef.current?.cancel()
    pickRef.current = null
    setDictating(false)
    setSpeakingIdx(null)
    setPicking(false)
    setVoiceOpen(false)
    setAttachOpen(false)
    setMoreIdx(null)
  }, [open])

  const routeHint = useMemo(() => context.toLowerCase().replace(/\s+/g, '-'), [context])

  // ── Sending ────────────────────────────────────────────────────────────
  const send = useCallback(
    async (rawText?: string, opts?: { chip?: boolean }): Promise<string | null> => {
      const msg = (rawText ?? input).trim()
      if (!msg || busy || resetting || readOnly) return null
      const reqId = ++reqRef.current
      const sentAttachments = attachments
      setMessages((prev) => [...prev, { role: 'user', text: msg, chip: opts?.chip }])
      setInput('')
      setAttachments([])
      setNotice(null)
      if (inputRef.current) inputRef.current.style.height = 'auto'
      setBusy(true)

      const ctx: AiTutorContext = { route: includeContext ? routeHint : '', courseName: '' }
      const prefs: Record<string, unknown> = {
        answerLength: settings.answerLength,
        useEarlierChats: settings.useEarlierChats,
        allowOverwrite: settings.allowOverwrite,
      }
      if (settings.callMe.trim()) prefs.callMe = settings.callMe.trim()
      if (settings.howToAnswer.trim()) prefs.howToAnswer = settings.howToAnswer.trim()
      if (settings.aboutMe.trim()) prefs.aboutMe = settings.aboutMe.trim()
      ctx.preferences = prefs
      if (sentAttachments.length) {
        ctx.attachments = sentAttachments.map((a) => ({ kind: a.kind, name: a.name, text: a.text }))
      }

      try {
        const { reply, citationBadges } = await aiTutorChat(msg, ctx)
        if (reqRef.current !== reqId) return null // stopped by the user
        const text = reply?.trim() || "Sorry, I didn't get a response. Please try again."
        setMessages((prev) => [
          ...prev,
          { role: 'ai', text, citationBadges },
        ])
        refreshCredits()
        return text
      } catch (err) {
        if (reqRef.current !== reqId) return null
        const detail = err instanceof Error ? err.message : String(err)
        setMessages((prev) => [...prev, { role: 'ai', text: `Something went wrong. ${detail}` }])
        return null
      } finally {
        if (reqRef.current === reqId) {
          setBusy(false)
          setTimeout(() => inputRef.current?.focus(), 50)
        }
      }
    },
    [input, busy, resetting, readOnly, attachments, includeContext, routeHint, settings, refreshCredits]
  )

  // ── Action runs (storyboard card dropdown) ─────────────────────────────
  const runAction = useCallback(
    (req: SamActionRequest) => {
      const reqId = ++reqRef.current
      stopSpeaking()
      setSpeakingIdx(null)
      convIdRef.current = newConversationId()
      setReadOnly(false)
      useHandlersRef.current.set(req.id, req.onUse)
      requestsRef.current.set(req.id, req)
      setOpen(true)
      setView('chat')
      setVoiceOpen(false)
      setInput('')
      setAttachments([])
      setNotice(null)
      setMessages([
        { role: 'ai', text: GREETING },
        { role: 'user', text: req.label, chip: true },
      ])
      setBusy(true)
      req
        .run()
        .then((out) => {
          if (reqRef.current !== reqId) return // stopped, or superseded by another run
          const text = out?.trim()
          setMessages((prev) => [
            ...prev,
            text
              ? { role: 'ai', text, suggestion: true, actionId: req.id }
              : { role: 'ai', text: 'Sam returned no content. Please try again.' },
          ])
        })
        .catch((err) => {
          if (reqRef.current !== reqId) return
          setMessages((prev) => [
            ...prev,
            { role: 'ai', text: err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.' },
          ])
        })
        .finally(() => {
          if (reqRef.current === reqId) setBusy(false)
        })
    },
    []
  )
  const lastRequestId = useRef<string | null>(null)
  useEffect(() => {
    if (!request || request.id === lastRequestId.current) return
    lastRequestId.current = request.id
    runAction(request)
  }, [request, runAction])

  const sendRef = useRef(send)
  sendRef.current = send
  const askForVoice = useCallback((text: string) => sendRef.current(text), [])

  const stop = () => {
    reqRef.current++
    setBusy(false)
  }

  function handleTextareaChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value)
    const el = e.target
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 96) + 'px'
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send()
    }
  }

  // ── Conversations ──────────────────────────────────────────────────────
  // `force` is for deleting the active chat mid-request: the pending reply is
  // invalidated (reqRef bump) so it can't resurrect the deleted conversation.
  async function newChat(force = false) {
    if (!force && (busy || resetting)) return
    if (force) setBusy(false)
    setReadOnly(false)
    reqRef.current++
    stopSpeaking()
    setSpeakingIdx(null)
    convIdRef.current = newConversationId()
    setMessages([{ role: 'ai', text: GREETING }])
    setInput('')
    setAttachments([])
    setNotice(null)
    setView('chat')
    setResetting(true) // block sending until the server-side history reset lands
    try {
      await aiTutorClearHistory()
    } catch {
      // nothing actionable for the user here
    } finally {
      setResetting(false)
    }
  }

  function openConversation(id: string) {
    const conv = history.find((c) => c.id === id)
    if (!conv) return
    reqRef.current++
    setBusy(false)
    stopSpeaking()
    skipPersistRef.current = true
    convIdRef.current = conv.id
    setMessages(conv.messages)
    setReadOnly(true)
    setNotice('This is an archived chat, so it’s read-only. Start a new chat to continue.')
    setView('chat')
  }

  function renameConversation(id: string, title: string) {
    setHistory((prev) => {
      const next = prev.map((c) => (c.id === id ? { ...c, title } : c))
      saveSamHistory(scope, next)
      return next
    })
  }

  function deleteConversation(id: string) {
    setHistory((prev) => {
      const next = prev.filter((c) => c.id !== id)
      saveSamHistory(scope, next)
      return next
    })
    if (id === convIdRef.current) void newChat(true)
  }

  function updateSettings(next: SamSettings) {
    setSettings(next)
    saveSamSettings(scope, next)
  }

  // ── Voice: dictation into the text field ───────────────────────────────
  async function toggleDictation() {
    if (dictating) {
      recRef.current?.stop()
      return
    }
    const access = await requestMic()
    if (access !== 'granted') {
      setNotice(access === 'blocked' ? MIC_BLOCKED_MESSAGE : MIC_UNSUPPORTED_MESSAGE)
      return
    }
    const Ctor = getRecognitionCtor()
    if (!Ctor) return
    const rec = new Ctor()
    rec.lang = navigator.language || 'en-US'
    rec.continuous = false
    rec.interimResults = true
    const base = input ? input.replace(/\s*$/, ' ') : ''
    rec.onresult = (e: any) => {
      let text = ''
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript
      setInput(base + text)
    }
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setNotice(MIC_BLOCKED_MESSAGE)
    }
    rec.onend = () => setDictating(false)
    recRef.current = rec
    setNotice(null)
    setDictating(true)
    try {
      rec.start()
    } catch {
      setDictating(false)
    }
  }

  // ── Attachments ────────────────────────────────────────────────────────
  const addAttachment = (a: SamAttachment) => setAttachments((prev) => [...prev, a])
  const removeAttachment = (id: string) => setAttachments((prev) => prev.filter((a) => a.id !== id))

  async function handleAttach(action: AttachAction) {
    setAttachOpen(false)
    setNotice(null)
    try {
      if (action === 'upload') {
        fileRef.current?.click()
      } else if (action === 'library') {
        setLibraryOpen(true)
      } else if (action === 'point') {
        setPicking(true)
        const picker = pickPageElement()
        pickRef.current = picker
        const picked = await picker.promise
        pickRef.current = null
        setPicking(false)
        if (picked) addAttachment(picked)
      }
    } catch (err) {
      setPicking(false)
      const name = err instanceof DOMException ? err.name : ''
      setNotice(
        name === 'NotAllowedError'
          ? 'Permission was denied. Allow access in your browser, then try again.'
          : err instanceof Error
            ? err.message
            : 'Couldn’t add that. Please try again.'
      )
    }
  }

  async function handleFiles(files: FileList | null) {
    if (!files?.length) return
    try {
      for (const f of Array.from(files)) addAttachment(await readUploadedFile(f))
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Couldn’t read that file.')
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  // ── Reply actions ──────────────────────────────────────────────────────
  function toggleSpeak(idx: number, text: string) {
    if (speakingIdx === idx) {
      stopSpeaking()
      setSpeakingIdx(null)
      return
    }
    setSpeakingIdx(idx)
    speak(text, () => setSpeakingIdx((cur) => (cur === idx ? null : cur)))
  }

  async function copyReply(idx: number, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedIdx(idx)
      setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1500)
    } catch {
      setNotice('Couldn’t copy to the clipboard.')
    }
  }

  function rate(idx: number, value: 'up' | 'down') {
    setMessages((prev) =>
      prev.map((m, i) => (i === idx ? { ...m, feedback: m.feedback === value ? undefined : value } : m))
    )
  }

  function tryAgain(idx: number) {
    setMoreIdx(null)
    // A reply from an action run (Improve content / Rewrite / Summarize) re-runs that action.
    const actionReq = messages[idx]?.actionId ? requestsRef.current.get(messages[idx].actionId!) : undefined
    if (actionReq) {
      runAction(actionReq)
      return
    }
    const prevUser = [...messages.slice(0, idx)].reverse().find((m) => m.role === 'user')
    if (prevUser) void send(prevUser.text, { chip: prevUser.chip })
  }

  function dismissSuggestion(idx: number) {
    setMessages((prev) => prev.map((m, i) => (i === idx ? { ...m, suggestion: false } : m)))
  }

  function useSuggestion(idx: number, actionId: string, text: string) {
    useHandlersRef.current.get(actionId)?.(text)
    dismissSuggestion(idx)
  }

  // ── Styles shared below ────────────────────────────────────────────────
  const iconBtn =
    'flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--life-color-text-default,#1a1a1a)] transition-colors hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)] disabled:opacity-40 disabled:cursor-not-allowed'
  const chipStyle: React.CSSProperties = {
    background: 'var(--life-color-bg-fill-inverse-hover, #fff)',
    border: 'var(--life-border-md, 2px) solid var(--life-color-border-subtle, #ccc)',
    color: 'var(--life-color-text-subtle, #5e5e5e)',
    fontSize: 'var(--life-font-ui-font-size-xs, 14px)',
    lineHeight: 'var(--life-font-ui-line-height-sm, 20px)',
  }
  const replyBtn =
    'flex h-8 w-8 items-center justify-center rounded-full text-[var(--life-color-text-subtle,#5e5e5e)] hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)] hover:text-[var(--life-color-text-default,#1a1a1a)]'
  const fieldBtn =
    'flex h-8 w-8 items-center justify-center rounded-full text-[var(--life-color-text-subtle,#5e5e5e)] hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)] disabled:opacity-40'

  return (
    <div data-sam-widget className="fixed bottom-6 right-6 z-50 flex flex-col items-end gap-3">
      {/* Panel — Figma "Adapt 2026" node 1979:2518 (LifeSamaritanPanel) */}
      {open && (
        <div
          className="relative flex flex-col overflow-hidden w-[clamp(360px,25vw,432px)] max-w-[calc(100vw-48px)] h-[720px] max-h-[calc(100vh-120px)]"
          style={{
            background: 'var(--life-color-bg-fill-inverse-hover, #fff)',
            border: 'var(--life-border-sm, 1px) solid var(--life-color-border-subtle, #ccc)',
            borderRadius: 'var(--life-radius-xl, 16px)',
            boxShadow: '0 10px 15px -3px #0000001a, 0 4px 6px -4px #0000001a',
            fontFamily: 'var(--life-font-family, Lato, sans-serif)',
          }}
        >
          {/* Header */}
          <div
            className="flex items-center shrink-0 min-h-[40px] gap-1"
            style={{ padding: 'var(--life-space-150, 12px) var(--life-space-200, 16px) 0 var(--life-space-300, 24px)' }}
          >
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              title="About Samaritan"
              aria-label="About Samaritan"
              className="flex h-6 items-center gap-1 pr-2"
            >
              <SamaritanIcon className="h-6 w-6" />
              <span
                className="font-bold"
                style={{
                  fontSize: 'var(--life-font-content-font-size-paragraph, 16px)',
                  lineHeight: 'var(--life-font-ui-line-height-md, 24px)',
                  color: 'var(--life-color-text-samaritan, #9a429a)',
                }}
              >
                Sam
              </span>
            </button>

            <button
              type="button"
              onClick={() => void newChat()}
              disabled={busy || resetting}
              title="New chat"
              aria-label="New chat"
              className={iconBtn}
              style={{ background: 'var(--life-color-bg-surface-primary, #d4e9f2)' }}
            >
              <MessageSquarePlus className="h-6 w-6" strokeWidth={1.75} />
            </button>
            <button type="button" onClick={() => setView('history')} title="Chat history" aria-label="Chat history" className={iconBtn}>
              <List className="h-6 w-6" strokeWidth={1.75} />
            </button>
            <button type="button" onClick={() => setView('settings')} title="Sam settings" aria-label="Sam settings" className={iconBtn}>
              <Settings className="h-6 w-6" strokeWidth={1.75} />
            </button>

            <div className="flex-1" />

            <button type="button" onClick={() => setOpen(false)} title="Collapse panel" aria-label="Collapse panel" className={iconBtn}>
              <PanelRightClose className="h-6 w-6" strokeWidth={1.75} />
            </button>
            <button type="button" onClick={() => setOpen(false)} title="Close" aria-label="Close AI assistant" className={iconBtn}>
              <X className="h-6 w-6" strokeWidth={1.75} />
            </button>
          </div>

          {/* Messages */}
          <div
            ref={messagesRef}
            className="flex-1 min-h-0 overflow-y-auto flex flex-col"
            style={{
              gap: 'var(--life-space-200, 16px)',
              padding: `${started ? 'var(--life-space-200, 16px)' : 'var(--life-space-400, 32px)'} var(--life-space-300, 24px) var(--life-space-200, 16px)`,
            }}
          >
            {started && (
              <p
                className="text-center"
                style={{ fontSize: 12, lineHeight: '16px', color: 'var(--life-color-text-subtle, #5e5e5e)' }}
              >
                Sam is AI and can make mistakes. Please double-check responses.
              </p>
            )}

            {messages.map((msg, i) => {
              if (msg.role === 'user') {
                return (
                  <div key={i} className="flex justify-end">
                    <div
                      className="max-w-[85%] break-words"
                      style={{
                        background: 'var(--life-color-bg-surface-subtle, #f2f2f2)',
                        borderRadius: 'var(--life-radius-lg, 12px)',
                        padding: 'var(--life-space-150, 12px) var(--life-space-200, 16px)',
                        fontSize: 'var(--life-font-ui-font-size-xs, 14px)',
                        lineHeight: 'var(--life-font-ui-line-height-md, 24px)',
                        color: 'var(--life-color-text-default, #1a1a1a)',
                      }}
                    >
                      {msg.chip ? (
                        <span className="inline-flex h-8 items-center gap-1 rounded-full px-3" style={chipStyle}>
                          <LayoutGrid className="h-5 w-5" strokeWidth={1.75} />
                          {msg.text}
                        </span>
                      ) : (
                        <span className="whitespace-pre-wrap">{msg.text}</span>
                      )}
                    </div>
                  </div>
                )
              }
              const isGreeting = i === 0
              return (
                <div key={i} className="flex flex-col" style={{ gap: 'var(--life-space-150, 12px)' }}>
                  <div
                    className="break-words"
                    style={{
                      fontSize: 'var(--life-font-ui-font-size-xs, 14px)',
                      lineHeight: 'var(--life-font-ui-line-height-md, 24px)',
                      color: 'var(--life-color-text-default, #1a1a1a)',
                    }}
                  >
                    <div
                      className="ai-tutor-bubble-content"
                      // Rendered HTML is produced only by our sanitising formatter
                      // (URLs re-normalised, all raw user/AI text HTML-escaped).
                      dangerouslySetInnerHTML={{ __html: formatMessage(msg.text) }}
                    />
                    {msg.citationBadges && msg.citationBadges.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {msg.citationBadges.slice(0, 4).map((b, bi) =>
                          b.label ? (
                            <span
                              key={bi}
                              className="inline-block rounded-full border bg-white px-2 py-0.5 text-[10px] font-semibold"
                              style={{ color: 'var(--life-color-text-subtle, #5e5e5e)', borderColor: 'var(--life-color-border-subtle, #ccc)' }}
                            >
                              {b.label}
                            </span>
                          ) : null
                        )}
                      </div>
                    )}
                  </div>

                  {!isGreeting && (
                    <div className="flex items-center gap-1">
                      {canSpeak() && (
                        <button
                          type="button"
                          onClick={() => toggleSpeak(i, msg.text)}
                          aria-label={speakingIdx === i ? 'Stop reading aloud' : 'Read aloud'}
                          aria-pressed={speakingIdx === i}
                          title={speakingIdx === i ? 'Stop reading aloud' : 'Read aloud'}
                          className={replyBtn}
                        >
                          <Volume2 className="h-5 w-5" strokeWidth={1.75} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => rate(i, 'up')}
                        aria-label="Good response"
                        aria-pressed={msg.feedback === 'up'}
                        title="Good response"
                        className={replyBtn}
                        style={msg.feedback === 'up' ? { color: 'var(--life-color-bg-fill-primary, #2e7fa1)' } : undefined}
                      >
                        <ThumbsUp className="h-5 w-5" strokeWidth={1.75} fill={msg.feedback === 'up' ? 'currentColor' : 'none'} />
                      </button>
                      <button
                        type="button"
                        onClick={() => rate(i, 'down')}
                        aria-label="Bad response"
                        aria-pressed={msg.feedback === 'down'}
                        title="Bad response"
                        className={replyBtn}
                        style={msg.feedback === 'down' ? { color: 'var(--life-color-bg-fill-primary, #2e7fa1)' } : undefined}
                      >
                        <ThumbsDown className="h-5 w-5" strokeWidth={1.75} fill={msg.feedback === 'down' ? 'currentColor' : 'none'} />
                      </button>
                      <button type="button" onClick={() => void copyReply(i, msg.text)} aria-label="Copy" title="Copy" className={replyBtn}>
                        {copiedIdx === i ? <Check className="h-5 w-5" strokeWidth={2} /> : <Copy className="h-5 w-5" strokeWidth={1.75} />}
                      </button>
                      {/* Action replies can only be retried while their original request is alive. */}
                      {!(msg.fromAction && !(msg.actionId && requestsRef.current.has(msg.actionId))) && (
                      <div className="relative" data-sam-more>
                        <button
                          type="button"
                          onClick={() => setMoreIdx(moreIdx === i ? null : i)}
                          aria-label="More"
                          aria-haspopup="menu"
                          title="More"
                          className={replyBtn}
                        >
                          <Ellipsis className="h-5 w-5" strokeWidth={1.75} />
                        </button>
                        {moreIdx === i && (
                          <div
                            role="menu"
                            className="absolute left-0 top-9 z-10 flex flex-col py-1"
                            style={{
                              background: 'var(--life-color-bg-fill-inverse-hover, #fff)',
                              border: '1px solid var(--life-color-border-subtle, #ccc)',
                              borderRadius: 'var(--life-radius-md, 8px)',
                              filter: 'drop-shadow(0 4px 8px #00000029)',
                              minWidth: 140,
                            }}
                          >
                            <button
                              type="button"
                              role="menuitem"
                              disabled={busy || resetting}
                              onClick={() => tryAgain(i)}
                              className="flex items-center gap-2 px-4 py-2 text-left font-bold hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)] disabled:opacity-40"
                              style={{ fontSize: 14 }}
                            >
                              <RefreshCw className="h-4 w-4" /> Try again
                            </button>
                          </div>
                        )}
                      </div>
                      )}
                    </div>
                  )}

                  {!isGreeting && msg.suggestion && msg.actionId && useHandlersRef.current.has(msg.actionId) && (
                    <div className="flex items-center justify-end" style={{ gap: 'var(--life-space-200, 16px)' }}>
                      <button
                        type="button"
                        onClick={() => dismissSuggestion(i)}
                        className="h-10 rounded-lg px-3 font-bold hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
                        style={{ fontSize: 18, color: 'var(--life-color-text-primary, #266580)' }}
                      >
                        Dismiss
                      </button>
                      <button
                        type="button"
                        onClick={() => useSuggestion(i, msg.actionId!, msg.text)}
                        className="h-10 rounded-lg px-4 font-bold text-white hover:brightness-95"
                        style={{ fontSize: 18, background: 'var(--life-color-bg-fill-primary, #2e7fa1)' }}
                      >
                        Use suggestion
                      </button>
                    </div>
                  )}
                </div>
              )
            })}

            {/* Thinking indicator */}
            {busy && (
              <div className="flex items-center gap-3" role="status" aria-live="polite">
                <SamaritanIcon className="h-6 w-6 shrink-0" />
                <span className="sam-shimmer" style={{ fontSize: 14, lineHeight: '24px' }}>
                  Thinking…
                </span>
              </div>
            )}
          </div>

          {/* Quick-start chips */}
          {showChips && (
            <div
              className="flex flex-wrap shrink-0"
              style={{ gap: 'var(--life-space-100, 8px)', padding: '0 var(--life-space-300, 24px) var(--life-space-200, 16px)' }}
            >
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void send(s, { chip: true })}
                  className="h-8 rounded-full px-3 font-bold whitespace-nowrap transition-colors hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
                  style={chipStyle}
                >
                  {s}
                </button>
              ))}
            </div>
          )}

          {/* Chat field */}
          <div className="shrink-0" style={{ padding: '0 var(--life-space-100, 8px)' }}>
            <div
              ref={fieldRef}
              className="relative flex flex-col"
              style={{
                background: 'var(--life-color-bg-fill-inverse-hover, #fff)',
                border: 'var(--life-border-sm, 1px) solid var(--life-color-border-default, #949494)',
                borderRadius: 'var(--life-radius-2xl, 24px)',
                boxShadow: '0 2px 4px 0 #00000026',
              }}
            >
              {notice && (
                <div
                  role="alert"
                  className="flex items-center gap-3 overflow-hidden px-4 py-3"
                  style={{
                    background: 'color-mix(in oklab, var(--life-color-text-critical, #c4143c) 10%, white)',
                    color: 'var(--life-color-text-critical, #c4143c)',
                    borderRadius: 'var(--life-radius-2xl, 24px) var(--life-radius-2xl, 24px) 0 0',
                    fontSize: 14,
                    lineHeight: '20px',
                  }}
                >
                  <CircleAlert className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="flex-1">{notice}</span>
                  <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" className="shrink-0">
                    <X className="h-5 w-5" strokeWidth={1.75} />
                  </button>
                </div>
              )}

              <div className="flex flex-col" style={{ gap: 'var(--life-space-100, 8px)', padding: 'var(--life-space-100, 8px) var(--life-space-100, 8px) 0' }}>
                <div className="flex flex-wrap" style={{ gap: 'var(--life-space-100, 8px)' }}>
                  {includeContext && (
                    <span
                      className="inline-flex h-8 items-center rounded-full"
                      title={context}
                      style={{ ...chipStyle, gap: 4, padding: '0 4px 0 12px', fontWeight: 600, lineHeight: '21px' }}
                    >
                      <LayoutGrid className="h-5 w-5" strokeWidth={1.75} />
                      Current page
                      <button
                        type="button"
                        onClick={() => setIncludeContext(false)}
                        aria-label="Remove Current page context"
                        className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
                      >
                        <X className="h-4 w-4" strokeWidth={1.75} />
                      </button>
                    </span>
                  )}
                  {attachments.map((a) => (
                    <span
                      key={a.id}
                      className="inline-flex h-8 max-w-[220px] items-center rounded-full"
                      style={{ ...chipStyle, gap: 4, padding: '0 4px 0 12px', fontWeight: 600, lineHeight: '21px' }}
                    >
                      {a.kind === 'image' && a.dataUrl ? (
                        <img src={a.dataUrl} alt="" className="h-5 w-5 rounded object-cover" />
                      ) : a.kind === 'element' ? (
                        <MousePointerClick className="h-5 w-5 shrink-0" strokeWidth={1.75} />
                      ) : (
                        <Paperclip className="h-5 w-5 shrink-0" strokeWidth={1.75} />
                      )}
                      <span className="truncate">{a.name}</span>
                      <button
                        type="button"
                        onClick={() => removeAttachment(a.id)}
                        aria-label={`Remove ${a.name}`}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
                      >
                        <X className="h-4 w-4" strokeWidth={1.75} />
                      </button>
                    </span>
                  ))}
                </div>
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={handleTextareaChange}
                  onKeyDown={handleKeyDown}
                  rows={1}
                  disabled={busy || resetting || readOnly}
                  aria-label="Message Sam"
                  placeholder={readOnly ? 'Archived chat – start a new chat to continue' : 'Sam here – what do you want to do?...'}
                  className="w-full resize-none bg-transparent outline-none placeholder:italic disabled:opacity-60"
                  style={{
                    padding: 'var(--life-space-025, 2px) var(--life-space-100, 8px)',
                    fontSize: 'var(--life-font-ui-font-size-sm, 16px)',
                    lineHeight: 'var(--life-font-ui-line-height-sm, 20px)',
                    minHeight: 24,
                    color: 'var(--life-color-text-default, #1a1a1a)',
                  }}
                />
              </div>

              <div className="flex min-h-[48px] items-center justify-between" style={{ paddingRight: 'var(--life-space-050, 4px)' }}>
                <div className="relative flex h-12 w-12 items-center justify-center" data-sam-attach>
                  <button
                    type="button"
                    onClick={() => setAttachOpen((o) => !o)}
                    aria-label="Add to message"
                    aria-haspopup="menu"
                    aria-expanded={attachOpen}
                    title="Add to message"
                    className={fieldBtn}
                  >
                    <Plus className="h-5 w-5" strokeWidth={1.75} />
                  </button>
                  {attachOpen && (
                    <div className="absolute bottom-full left-2 z-20 mb-2">
                      <SamAttachMenu onPick={(a) => void handleAttach(a)} />
                    </div>
                  )}
                </div>

                <div className="flex items-center pl-2">
                  {busy ? (
                    <div className="flex h-12 w-10 items-center justify-center">
                      <button
                        type="button"
                        onClick={stop}
                        aria-label="Stop"
                        title="Stop"
                        className="flex h-8 w-8 items-center justify-center rounded-full text-white"
                        style={{ background: 'var(--life-color-bg-fill-primary, #2e7fa1)' }}
                      >
                        <Square className="h-3.5 w-3.5" fill="currentColor" />
                      </button>
                    </div>
                  ) : input.trim() ? (
                    <div className="flex h-12 w-10 items-center justify-center">
                      <button
                        type="button"
                        onClick={() => void send()}
                        aria-label="Send message"
                        title="Send"
                        className="flex h-8 w-8 items-center justify-center rounded-full text-white"
                        style={{ background: 'var(--life-color-bg-fill-primary, #2e7fa1)' }}
                      >
                        <ArrowUp className="h-5 w-5" strokeWidth={2} />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex h-12 w-10 items-center justify-center">
                        <button
                          type="button"
                          onClick={() => void toggleDictation()}
                          aria-label={dictating ? 'Stop dictation' : 'Dictate'}
                          aria-pressed={dictating}
                          title={dictating ? 'Stop dictation' : 'Dictate'}
                          className={fieldBtn}
                          style={dictating ? { background: 'var(--life-color-bg-surface-primary, #d4e9f2)', color: 'var(--life-color-text-samaritan, #9a429a)' } : undefined}
                        >
                          <Mic className="h-5 w-5" strokeWidth={1.75} />
                        </button>
                      </div>
                      <div className="flex h-12 w-10 items-center justify-center">
                        <button
                          type="button"
                          onClick={() => setVoiceOpen(true)}
                          aria-label="Talk to Sam"
                          title="Talk to Sam"
                          className={fieldBtn}
                        >
                          <AudioLines className="h-5 w-5" strokeWidth={1.75} />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>

            <p
              style={{
                padding: 'var(--life-space-100, 8px) 17px 0',
                fontSize: 'var(--life-font-content-font-size-note, 12px)',
                lineHeight: 'var(--life-font-ui-line-height-xxs, 16px)',
                color: 'var(--life-color-text-subtle, #5e5e5e)',
              }}
            >
              Sam is AI and can make mistakes. Please double-check responses.
            </p>
          </div>

          {/* Credits */}
          <div
            className="flex shrink-0 justify-end"
            style={{ padding: 'var(--life-space-100, 8px) var(--life-space-300, 24px) var(--life-space-200, 16px)', minHeight: 44 }}
          >
            {credits && (
              <p
                className="text-right"
                style={{ fontSize: 'var(--life-font-ui-font-size-xs, 14px)', lineHeight: '20px', color: 'var(--life-color-text-subtle, #5e5e5e)' }}
              >
                {credits.remaining} of {credits.limit} credits left today
              </p>
            )}
          </div>

          {/* Slide-overs / voice mode cover the whole panel */}
          {view === 'settings' && (
            <SamSettingsSlideOver settings={settings} onChange={updateSettings} onClose={() => setView('chat')} />
          )}
          {view === 'history' && (
            <SamHistorySlideOver
              conversations={history}
              onOpen={openConversation}
              onRename={renameConversation}
              onDelete={deleteConversation}
              onClose={() => setView('chat')}
            />
          )}
          {voiceOpen && <SamVoiceDialog ask={askForVoice} onClose={() => setVoiceOpen(false)} />}

          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
            onChange={(e) => void handleFiles(e.target.files)}
          />
        </div>
      )}

      {/* FAB — gradient circle with the Samaritan mark */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? 'Close AI Assistant' : 'Open AI Assistant'}
        aria-expanded={open}
        title="AI Assistant"
        className="flex h-14 w-14 items-center justify-center rounded-full text-white shadow-xl transition-transform hover:scale-105"
        style={{ background: 'linear-gradient(to right, #af50af, #5f73ba)' }}
      >
        <SamaritanIcon monochrome className="h-7 w-7" />
      </button>

      {/* "Point at something" hint */}
      {picking && (
        <div
          className="fixed left-1/2 top-4 z-[2000] -translate-x-1/2 rounded-full px-4 py-2 text-sm font-bold text-white shadow-lg"
          style={{ background: 'var(--life-color-text-samaritan, #9a429a)' }}
          role="status"
        >
          Click something on the page for Sam to look at · Esc to cancel
        </div>
      )}

      {/* "Add file from library" — reuses the Asset Management picker */}
      {libraryOpen && (
        <Suspense fallback={null}>
          <AssetPickerModal
            onClose={() => setLibraryOpen(false)}
            onSelect={(asset) => {
              const name = decodeURIComponent((asset.url || asset.assetLink || '').split('?')[0].split('/').pop() || 'Library file')
              addAttachment({ id: attachmentId(), kind: 'asset', name, text: asset.url })
              setLibraryOpen(false)
            }}
          />
        </Suspense>
      )}

      {/* Samaritan intro / help note */}
      {helpOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="About Samaritan"
          onClick={(e) => { if (e.target === e.currentTarget) setHelpOpen(false) }}
          className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-5"
        >
          <div className="relative bg-white rounded-lg shadow-2xl max-w-[600px] w-full max-h-[85vh] overflow-y-auto">
            <button
              type="button"
              onClick={() => setHelpOpen(false)}
              aria-label="Close help"
              className="absolute top-2 right-3 text-2xl leading-none text-[#666] hover:text-[#111]"
            >
              &times;
            </button>
            <div className="flex flex-col items-center px-6 pt-8 pb-6">
              <SamaritanIcon className="h-24 w-24" />
              <h3 className="mt-4 text-center text-lg font-semibold text-[var(--life-base-black)]">
                Introducing Samaritan&trade; &mdash; Responsible AI across Laerdal products.
              </h3>
              <p className="mt-4 text-sm leading-relaxed text-[var(--life-neutral-700)] text-center">
                Samaritan enhances clarity, efficiency, and intelligence in our product portfolio,
                ensuring that our AI solutions align with our mission and are trustworthy, fair,
                compliant, and sustainable. Samaritan seamlessly integrates intelligence through
                various AI models tailored to meet your needs.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-4">
                <a
                  href={SAMARITAN_LEARN_MORE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#3294BA] hover:underline"
                >
                  Learn more about Samaritan
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                    <path d="M20 10C19.4477 10 19 9.5523 19 9.00001V6.41441L12.7717 12.6428C12.3553 13.0591 11.7011 13.0801 11.3106 12.6896C10.9201 12.299 10.9411 11.6449 11.3574 11.2285L17.586 5.00001L15 5.00001C14.4477 5.00001 14 4.5523 14 4.00001C14 3.44773 14.4477 3.00001 15 3.00001L19.9953 3.00001L20 3C20.2527 3 20.4835 3.09373 20.6596 3.24833C20.6759 3.26254 20.6918 3.27739 20.7073 3.2929C20.7235 3.30911 20.739 3.32577 20.7538 3.34285C20.9071 3.51859 21 3.74845 21 4V9.00001C21 9.5523 20.5523 10 20 10Z" fill="currentColor"/>
                    <path d="M5 6.00001C5 5.44773 5.44772 5.00001 6 5.00001H10C10.5523 5.00001 11 4.5523 11 4.00001C11 3.44773 10.5523 3.00001 10 3.00001H6C4.34315 3.00001 3 4.34316 3 6.00001V18C3 19.6569 4.34315 21 6 21H18C19.6569 21 21 19.6569 21 18V14C21 13.4477 20.5523 13 20 13C19.4477 13 19 13.4477 19 14V18C19 18.5523 18.5523 19 18 19H6C5.44772 19 5 18.5523 5 18V6.00001Z" fill="currentColor"/>
                  </svg>
                </a>
                <button
                  type="button"
                  onClick={() => setHelpOpen(false)}
                  className="text-sm font-semibold text-[#6b4fa8] hover:underline"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
