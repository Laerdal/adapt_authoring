// Browser speech helpers for Sam: dictation / voice mode use the Web Speech API
// (the browser turns speech into text and may send audio to its maker — the
// voice-mode disclaimer in the design says exactly that), and read-aloud uses
// speechSynthesis.

/* eslint-disable @typescript-eslint/no-explicit-any */

export type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: any) => void) | null
  onerror: ((e: any) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

export function getRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as any
  return w.SpeechRecognition || w.webkitSpeechRecognition || null
}

export type MicAccess = 'granted' | 'blocked' | 'unsupported'

/** Ask for microphone access once (also triggers the browser permission prompt). */
export async function requestMic(): Promise<MicAccess> {
  if (!getRecognitionCtor() || !navigator.mediaDevices?.getUserMedia) return 'unsupported'
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    stream.getTracks().forEach((t) => t.stop())
    return 'granted'
  } catch {
    return 'blocked'
  }
}

export const MIC_BLOCKED_MESSAGE =
  'Microphone access is blocked. Allow it from the icon in the address bar, then try again.'
export const MIC_UNSUPPORTED_MESSAGE = 'Voice input isn’t supported in this browser. Try Chrome or Edge.'

/** Plain text for reading aloud — drops markdown links/images/bold markers. */
export function toSpeakable(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .trim()
}

export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

export function speak(text: string, onEnd?: () => void) {
  if (!canSpeak()) {
    onEnd?.()
    return
  }
  window.speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(toSpeakable(text))
  u.onend = () => onEnd?.()
  u.onerror = () => onEnd?.()
  window.speechSynthesis.speak(u)
}

export function stopSpeaking() {
  if (canSpeak()) window.speechSynthesis.cancel()
}
