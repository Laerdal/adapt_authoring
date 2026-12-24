// "Chat history" slide-over — Figma "Adapt 2026" screen "Samaritan AI: Chat History".

import { useEffect, useRef, useState } from 'react'
import { Ellipsis, X } from 'lucide-react'
import { formatAgo, type SamConversation } from './samStorage'

export default function SamHistorySlideOver({
  conversations,
  onOpen,
  onRename,
  onDelete,
  onClose,
}: {
  conversations: SamConversation[]
  onOpen: (id: string) => void
  onRename: (id: string, title: string) => void
  onDelete: (id: string) => void
  onClose: () => void
}) {
  const [menuId, setMenuId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)

  // Close the row menu on outside click.
  useEffect(() => {
    if (!menuId) return
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setMenuId(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuId])

  const commitRename = (id: string) => {
    const title = draft.trim()
    if (title) onRename(id, title)
    setRenamingId(null)
  }

  return (
    <div
      className="absolute inset-0 z-10 flex flex-col"
      style={{ background: 'var(--life-color-bg-fill-inverse-hover, #fff)' }}
      role="dialog"
      aria-label="Chat history"
    >
      <div
        className="flex shrink-0 items-center justify-between"
        style={{ padding: 'var(--life-space-200, 16px) var(--life-space-200, 16px) var(--life-space-100, 8px) var(--life-space-300, 24px)' }}
      >
        <h2 className="font-bold" style={{ fontSize: 20, lineHeight: '24px', color: 'var(--life-color-text-default, #1a1a1a)' }}>
          Chat history
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close chat history"
          className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
        >
          <X className="h-6 w-6" strokeWidth={1.75} />
        </button>
      </div>

      <div ref={wrapRef} className="min-h-0 flex-1 overflow-y-auto" style={{ padding: '0 var(--life-space-300, 24px) var(--life-space-300, 24px)' }}>
        {conversations.length === 0 ? (
          <p style={{ fontSize: 16, lineHeight: '24px', color: 'var(--life-color-text-subtle, #5e5e5e)', paddingTop: 16 }}>
            No earlier chats yet. Start a conversation with Sam and it will show up here.
          </p>
        ) : (
          <ul>
            {conversations.map((c) => (
              <li
                key={c.id}
                className="relative flex items-center gap-2"
                style={{ borderBottom: 'var(--life-border-sm, 1px) solid var(--life-color-border-subtle, #ccc)' }}
              >
                {renamingId === c.id ? (
                  <input
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => commitRename(c.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename(c.id)
                      if (e.key === 'Escape') setRenamingId(null)
                    }}
                    aria-label="Rename chat"
                    className="my-2 h-8 min-w-0 flex-1 rounded-lg px-2 outline-none"
                    style={{ border: '1px solid var(--life-color-border-default, #949494)', fontSize: 16 }}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpen(c.id)}
                    className="flex min-w-0 flex-1 items-center justify-between gap-3 px-2 py-3 text-left hover:bg-[var(--life-color-bg-surface-subtle,#f5f5f5)]"
                  >
                    <span className="truncate" style={{ fontSize: 16, lineHeight: '24px', color: 'var(--life-color-text-subtle, #5e5e5e)' }}>
                      {c.title}
                    </span>
                    <span className="shrink-0" style={{ fontSize: 14, color: 'var(--life-color-text-subtle, #5e5e5e)' }}>
                      {formatAgo(c.updatedAt)}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Options for ${c.title}`}
                  aria-haspopup="menu"
                  onClick={() => setMenuId(menuId === c.id ? null : c.id)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
                  style={{ color: 'var(--life-color-text-subtle, #5e5e5e)' }}
                >
                  <Ellipsis className="h-5 w-5" />
                </button>
                {menuId === c.id && (
                  <div
                    role="menu"
                    className="absolute right-0 top-10 z-20 flex flex-col py-1"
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
                      className="px-4 py-2 text-left hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
                      style={{ fontSize: 16, fontWeight: 700 }}
                      onClick={() => {
                        setMenuId(null)
                        setDraft(c.title)
                        setRenamingId(c.id)
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="px-4 py-2 text-left hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
                      style={{ fontSize: 16, fontWeight: 700, color: 'var(--life-color-text-critical, #b3261e)' }}
                      onClick={() => {
                        setMenuId(null)
                        onDelete(c.id)
                      }}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
