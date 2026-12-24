/* eslint-disable @typescript-eslint/no-explicit-any */
// "Sam voice mode" dialog — Figma node 1994:16949.
// Listens with the browser's speech recognition, sends each utterance to Sam via
// `ask`, reads the reply aloud, then listens again.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, MicOff, X } from 'lucide-react'
import {
  MIC_UNSUPPORTED_MESSAGE,
  getRecognitionCtor,
  requestMic,
  speak,
  stopSpeaking,
  type SpeechRecognitionLike,
} from './speech'

type Phase = 'starting' | 'listening' | 'thinking' | 'speaking' | 'muted' | 'blocked' | 'unsupported'

const STATUS: Record<Phase, string> = {
  starting: 'Getting ready…',
  listening: 'Listening… go ahead and talk to Sam.',
  thinking: 'Sam is thinking…',
  speaking: 'Sam is speaking…',
  muted: 'Muted. Unmute to keep talking.',
  blocked: 'Microphone access is blocked. Allow it in your browser to talk to Sam.',
  unsupported: MIC_UNSUPPORTED_MESSAGE,
}

export default function SamVoiceDialog({
  ask,
  onClose,
}: {
  /** Sends the transcript to Sam; resolves with the reply text (or null on failure). */
  ask: (text: string) => Promise<string | null>
  onClose: () => void
}) {
  const [phase, setPhase] = useState<Phase>('starting')
  const [heard, setHeard] = useState('')
  const recRef = useRef<SpeechRecognitionLike | null>(null)
  const aliveRef = useRef(true)
  const mutedRef = useRef(false)
  const phaseRef = useRef<Phase>('starting')
  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p
    setPhase(p)
  }

  const listen = useCallback(() => {
    const Ctor = getRecognitionCtor()
    if (!Ctor || !aliveRef.current || mutedRef.current) return
    const rec = new Ctor()
    rec.lang = navigator.language || 'en-US'
    rec.continuous = false
    rec.interimResults = true
    let finalText = ''
    rec.onresult = (e: any) => {
      let interim = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) finalText += r[0].transcript
        else interim += r[0].transcript
      }
      setHeard((finalText + interim).trim())
    }
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setPhaseBoth('blocked')
    }
    rec.onend = async () => {
      if (!aliveRef.current || phaseRef.current === 'blocked') return
      const text = finalText.trim()
      if (!text) {
        // Nothing heard — keep listening unless muted.
        if (!mutedRef.current) listen()
        return
      }
      setPhaseBoth('thinking')
      const reply = await ask(text)
      if (!aliveRef.current) return
      if (reply) {
        setPhaseBoth('speaking')
        speak(reply, () => {
          if (!aliveRef.current) return
          setHeard('')
          setPhaseBoth(mutedRef.current ? 'muted' : 'listening')
          listen()
        })
      } else {
        setHeard('')
        setPhaseBoth(mutedRef.current ? 'muted' : 'listening')
        listen()
      }
    }
    recRef.current = rec
    try {
      rec.start()
      if (phaseRef.current === 'starting') setPhaseBoth('listening')
    } catch {
      /* already started */
    }
  }, [ask])

  useEffect(() => {
    aliveRef.current = true
    ;(async () => {
      const access = await requestMic()
      if (!aliveRef.current) return
      if (access !== 'granted') {
        setPhaseBoth(access === 'blocked' ? 'blocked' : 'unsupported')
        return
      }
      setPhaseBoth('listening')
      listen()
    })()
    return () => {
      aliveRef.current = false
      recRef.current?.abort()
      stopSpeaking()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggleMute = () => {
    if (phase === 'blocked' || phase === 'unsupported') return
    const next = !mutedRef.current
    mutedRef.current = next
    if (next) {
      recRef.current?.abort()
      stopSpeaking()
      setPhaseBoth('muted')
    } else {
      setPhaseBoth('listening')
      listen()
    }
  }

  const active = phase === 'listening' || phase === 'speaking'
  const message =
    phase === 'listening' && heard ? heard : STATUS[phase]

  return (
    <div
      className="absolute inset-0 z-20 flex items-start p-3"
      style={{ background: 'var(--life-color-bg-fill-inverse-hover, #fff)' }}
      role="dialog"
      aria-label="Sam voice mode"
    >
      <div
        className="flex h-full min-w-0 flex-1 flex-col items-center p-3"
        style={{
          borderRadius: 'var(--life-radius-lg, 12px)',
          backgroundImage:
            'linear-gradient(148deg, rgb(241, 238, 254) 8.5%, rgb(249, 235, 253) 50%, rgb(240, 241, 254) 91.5%)',
        }}
      >
        <h2
          className="font-bold"
          style={{ paddingTop: 'var(--life-space-400, 32px)', fontSize: 24, lineHeight: '28.8px', color: 'var(--life-color-text-samaritan, #9a429a)' }}
        >
          Sam
        </h2>

        <div className="flex min-h-0 flex-1 flex-col items-center justify-center" style={{ gap: 'var(--life-space-400, 32px)' }}>
          <div
            aria-hidden="true"
            className={`h-40 w-40 rounded-full ${active ? 'animate-pulse' : ''}`}
            style={{
              boxShadow: '0 12px 40px 0 #7a50aa40',
              background:
                'radial-gradient(circle at 30% 28%, rgba(178,127,198,1) 0%, rgba(154,86,176,1) 30%, rgba(125,79,156,1) 55%, rgba(106,107,176,1) 85%)',
            }}
          />
          <p
            role="status"
            aria-live="polite"
            className="text-center"
            style={{ fontSize: 20, lineHeight: '28px', color: 'var(--life-color-text-default, #1a1a1a)', width: '100%' }}
          >
            {message}
          </p>
        </div>

        <div className="flex items-start" style={{ gap: 'var(--life-space-300, 24px)', paddingBottom: 'var(--life-space-200, 16px)' }}>
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={toggleMute}
              aria-pressed={phase === 'muted'}
              aria-label={phase === 'muted' ? 'Unmute' : 'Mute'}
              className="flex h-16 w-16 items-center justify-center rounded-full"
              style={{ background: 'var(--life-color-bg-fill-inverse-hover, #fff)', filter: 'drop-shadow(0 2px 4px #0000002e)', color: '#5e5e5e' }}
            >
              {phase === 'muted' ? <MicOff className="h-8 w-8" strokeWidth={1.75} /> : <Mic className="h-8 w-8" strokeWidth={1.75} />}
            </button>
            <span className="font-bold" style={{ fontSize: 14, lineHeight: '21px', color: 'var(--life-color-text-subtle, #5e5e5e)' }}>
              {phase === 'muted' ? 'Unmute' : 'Mute'}
            </span>
          </div>
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              aria-label="End voice"
              className="flex h-16 w-16 items-center justify-center rounded-full text-white"
              style={{ background: '#407d9e', filter: 'drop-shadow(0 2px 4px #0000002e)' }}
            >
              <X className="h-8 w-8" strokeWidth={1.75} />
            </button>
            <span className="font-bold" style={{ fontSize: 14, lineHeight: '21px', color: 'var(--life-color-text-subtle, #5e5e5e)' }}>
              End voice
            </span>
          </div>
        </div>

        <p className="w-full" style={{ fontSize: 12, lineHeight: '18px', color: 'var(--life-color-text-subtle, #5e5e5e)' }}>
          Sam is AI and can make mistakes. Please double-check responses. Your browser turns your speech into text, and
          may send the audio to its maker to do it.
        </p>
      </div>
    </div>
  )
}
