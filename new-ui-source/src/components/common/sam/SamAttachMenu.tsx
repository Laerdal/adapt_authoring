// "+" attach menu — Figma node 1979:7529 — plus the capture helpers behind it.

import { Camera, CirclePlus, MousePointerClick, Scan, Upload } from 'lucide-react'

export interface SamAttachment {
  id: string
  kind: 'element' | 'asset' | 'file' | 'image'
  name: string
  /** Text Sam can read (picked element text, text-file contents). */
  text?: string
  /** Thumbnail / preview for images. */
  dataUrl?: string
}

export type AttachAction = 'point' | 'library' | 'upload' | 'screenshot' | 'camera'

const ITEMS: { action: AttachAction; label: string; icon: React.ReactNode }[] = [
  { action: 'point', label: 'Point at something on the page', icon: <MousePointerClick className="h-5 w-5" strokeWidth={1.75} /> },
  { action: 'library', label: 'Add file from library', icon: <CirclePlus className="h-5 w-5" strokeWidth={1.75} /> },
  { action: 'upload', label: 'Upload file', icon: <Upload className="h-5 w-5" strokeWidth={1.75} /> },
  { action: 'screenshot', label: 'Take a screenshot', icon: <Scan className="h-5 w-5" strokeWidth={1.75} /> },
  { action: 'camera', label: 'Take photo with device camera', icon: <Camera className="h-5 w-5" strokeWidth={1.75} /> },
]

export default function SamAttachMenu({ onPick }: { onPick: (action: AttachAction) => void }) {
  return (
    <div
      role="menu"
      aria-label="Attach"
      className="flex flex-col py-1"
      style={{
        background: 'var(--life-color-bg-fill-inverse-hover, #fff)',
        border: 'var(--life-border-sm, 1px) solid var(--life-color-border-subtle, #ccc)',
        borderRadius: 'var(--life-radius-md, 8px)',
        filter: 'drop-shadow(0 4px 8px #00000029)',
      }}
    >
      {ITEMS.map((item) => (
        <button
          key={item.action}
          type="button"
          role="menuitem"
          onClick={() => onPick(item.action)}
          className="flex h-12 items-center gap-3 px-4 text-left font-bold whitespace-nowrap hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
          style={{ fontSize: 16, lineHeight: '24px', color: 'var(--life-color-text-default, #1a1a1a)' }}
        >
          {item.icon}
          {item.label}
        </button>
      ))}
    </div>
  )
}

// ── Capture helpers ──────────────────────────────────────────────────────

let seq = 0
export const attachmentId = () => `a_${Date.now().toString(36)}_${seq++}`

function frameToDataUrl(video: HTMLVideoElement, maxW = 1280): string {
  const scale = Math.min(1, maxW / (video.videoWidth || maxW))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round((video.videoWidth || maxW) * scale)
  canvas.height = Math.round((video.videoHeight || 720) * scale)
  canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.85)
}

async function grabFrame(stream: MediaStream): Promise<string> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = stream
  await video.play()
  // Give the first frame a moment to paint (camera exposure, tab-capture picker close).
  await new Promise((r) => setTimeout(r, 400))
  const url = frameToDataUrl(video)
  stream.getTracks().forEach((t) => t.stop())
  return url
}

export async function captureScreenshot(): Promise<SamAttachment> {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('Screenshots aren’t supported in this browser.')
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true })
  const dataUrl = await grabFrame(stream)
  return { id: attachmentId(), kind: 'image', name: 'Screenshot', dataUrl }
}

export async function capturePhoto(): Promise<SamAttachment> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access isn’t supported in this browser.')
  const stream = await navigator.mediaDevices.getUserMedia({ video: true })
  const dataUrl = await grabFrame(stream)
  return { id: attachmentId(), kind: 'image', name: 'Camera photo', dataUrl }
}

const TEXT_FILE = /\.(txt|md|csv|json|html?|xml|ya?ml|log)$/i
const MAX_TEXT = 20000

export function readUploadedFile(file: File): Promise<SamAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Couldn’t read ${file.name}.`))
    if (file.type.startsWith('image/')) {
      reader.onload = () =>
        resolve({ id: attachmentId(), kind: 'image', name: file.name, dataUrl: String(reader.result) })
      reader.readAsDataURL(file)
    } else if (file.type.startsWith('text/') || TEXT_FILE.test(file.name)) {
      reader.onload = () =>
        resolve({ id: attachmentId(), kind: 'file', name: file.name, text: String(reader.result).slice(0, MAX_TEXT) })
      reader.readAsText(file)
    } else {
      resolve({ id: attachmentId(), kind: 'file', name: file.name })
    }
  })
}

/**
 * "Point at something on the page": highlights elements under the cursor and
 * resolves with the clicked element's text. Resolves null if cancelled (Esc).
 * Clicks inside the widget (`[data-sam-widget]`) are ignored.
 */
export function pickPageElement(): { promise: Promise<SamAttachment | null>; cancel: () => void } {
  let cleanup = () => {}
  let finish: (v: SamAttachment | null) => void = () => {}
  const promise = new Promise<SamAttachment | null>((resolve) => {
    finish = resolve
    let last: HTMLElement | null = null
    const prevCursor = document.body.style.cursor
    const unhighlight = () => {
      if (last) last.style.outline = (last.dataset.samPrevOutline as string) ?? ''
      if (last) delete last.dataset.samPrevOutline
      last = null
    }
    const inWidget = (el: Element | null) => !!el?.closest('[data-sam-widget]')
    const onOver = (e: MouseEvent) => {
      const el = e.target as HTMLElement
      if (inWidget(el)) return unhighlight()
      if (el === last) return
      unhighlight()
      last = el
      el.dataset.samPrevOutline = el.style.outline
      el.style.outline = '2px solid #9a429a'
    }
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement
      if (inWidget(el)) return
      e.preventDefault()
      e.stopPropagation()
      const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || '').trim().slice(0, 800)
      const tag = el.tagName.toLowerCase()
      const label = text ? text.replace(/\s+/g, ' ').slice(0, 28) : `<${tag}>`
      cleanup()
      resolve({ id: attachmentId(), kind: 'element', name: label, text: text || `<${tag}> element` })
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cleanup()
        resolve(null)
      }
    }
    document.addEventListener('mouseover', onOver, true)
    document.addEventListener('click', onClick, true)
    document.addEventListener('keydown', onKey, true)
    document.body.style.cursor = 'crosshair'
    cleanup = () => {
      document.removeEventListener('mouseover', onOver, true)
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('keydown', onKey, true)
      document.body.style.cursor = prevCursor
      unhighlight()
    }
  })
  return {
    promise,
    cancel: () => {
      cleanup()
      finish(null)
    },
  }
}
