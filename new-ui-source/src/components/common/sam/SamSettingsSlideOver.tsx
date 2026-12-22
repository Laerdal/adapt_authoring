// "Sam settings" slide-over — Figma "Adapt 2026" node 1979:4167 (LifeSamaritanSlideOver).

import { Check, Info, X } from 'lucide-react'
import {
  DEFAULT_SAM_SETTINGS,
  SAM_TEXT_LIMIT,
  type SamAnswerLength,
  type SamSettings,
} from './samStorage'

const LENGTHS: { value: SamAnswerLength; label: string }[] = [
  { value: 'shorter', label: 'Shorter' },
  { value: 'standard', label: 'Standard' },
  { value: 'detailed', label: 'Detailed' },
]

const labelStyle: React.CSSProperties = {
  fontSize: 18,
  lineHeight: '24px',
  color: 'var(--life-color-text-default, #1a1a1a)',
}
const helpStyle: React.CSSProperties = {
  fontSize: 16,
  lineHeight: '20px',
  color: 'var(--life-color-text-subtle, #5e5e5e)',
}
const fieldStyle: React.CSSProperties = {
  background: 'var(--life-color-bg-fill-inverse-hover, #fff)',
  border: 'var(--life-border-sm, 1px) solid var(--life-color-border-default, #949494)',
  borderRadius: 'var(--life-radius-lg, 12px)',
  fontSize: 16,
  lineHeight: '20px',
  color: 'var(--life-color-text-default, #1a1a1a)',
  width: '100%',
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative shrink-0 h-8 w-14 rounded-full transition-colors"
      style={{
        background: checked ? 'var(--life-color-bg-fill-primary, #2e7fa1)' : 'var(--life-color-text-inverse, #fafafa)',
        border: `var(--life-border-sm, 1px) solid ${
          checked ? 'var(--life-color-bg-fill-primary, #2e7fa1)' : 'var(--life-color-border-default, #949494)'
        }`,
      }}
    >
      {checked && <Check className="absolute left-2 top-[7px] h-4 w-4 text-white" strokeWidth={3} />}
      <span
        className="absolute top-[3px] h-6 w-6 rounded-full transition-all"
        style={{
          left: checked ? 27 : 3,
          background: checked ? 'var(--life-color-bg-fill-inverse-hover, #fff)' : 'var(--life-color-bg-surface-inverse, #262626)',
          boxShadow: '0 2px 4px 0 #00000026',
        }}
      />
    </button>
  )
}

export default function SamSettingsSlideOver({
  settings,
  onChange,
  onClose,
}: {
  settings: SamSettings
  onChange: (next: SamSettings) => void
  onClose: () => void
}) {
  const set = <K extends keyof SamSettings>(key: K, value: SamSettings[K]) =>
    onChange({ ...settings, [key]: value })

  return (
    <div
      className="absolute inset-0 z-10 flex flex-col"
      style={{ background: 'var(--life-color-bg-fill-inverse-hover, #fff)' }}
      role="dialog"
      aria-label="Sam settings"
    >
      <div
        className="flex shrink-0 items-center justify-between"
        style={{ padding: 'var(--life-space-200, 16px) var(--life-space-200, 16px) var(--life-space-100, 8px) var(--life-space-300, 24px)' }}
      >
        <h2 className="font-bold" style={{ fontSize: 20, lineHeight: '24px', color: 'var(--life-color-text-default, #1a1a1a)' }}>
          Sam settings
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Sam settings"
          className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
        >
          <X className="h-6 w-6" strokeWidth={1.75} />
        </button>
      </div>

      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        style={{ gap: 'var(--life-space-400, 32px)', padding: 'var(--life-space-100, 8px) var(--life-space-300, 24px) var(--life-space-300, 24px)' }}
      >
        <p style={{ fontSize: 16, lineHeight: '20px', color: 'var(--life-color-text-default, #1a1a1a)' }}>
          These settings change how Sam talks to you and what Sam remembers. They shape the style of answers you get,
          never what is true, what is safe, or what Sam can see.
        </p>

        {/* What should Sam call you? */}
        <div className="flex flex-col gap-2">
          <label htmlFor="sam-call-me" style={labelStyle}>What should Sam call you?</label>
          <input
            id="sam-call-me"
            type="text"
            value={settings.callMe}
            maxLength={80}
            onChange={(e) => set('callMe', e.target.value)}
            className="h-10 px-3 outline-none focus:ring-2 focus:ring-[var(--life-color-bg-fill-primary,#2e7fa1)]"
            style={fieldStyle}
          />
          <p style={helpStyle}>Leave it empty and Sam uses the name on your account, if there is one.</p>
        </div>

        {/* Answer length */}
        <div className="flex flex-col gap-2">
          <span id="sam-answer-length" style={labelStyle}>Answer length</span>
          <div
            role="radiogroup"
            aria-labelledby="sam-answer-length"
            className="flex items-start gap-1 p-1"
            style={{ background: 'var(--life-color-text-inverse, #fafafa)', borderRadius: 'var(--life-radius-lg, 12px)' }}
          >
            {LENGTHS.map((l) => {
              const active = settings.answerLength === l.value
              return (
                <button
                  key={l.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => set('answerLength', l.value)}
                  className="h-8 flex-1 font-bold transition-colors"
                  style={{
                    borderRadius: 'var(--life-radius-md, 8px)',
                    fontSize: 16,
                    lineHeight: '24px',
                    background: active ? 'var(--life-color-bg-fill-default, #1d4c60)' : 'transparent',
                    color: active ? 'var(--life-color-text-on-fill-default, #fafafa)' : 'var(--life-color-text-subtle, #5e5e5e)',
                  }}
                >
                  {l.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* How should Sam answer you? */}
        <div className="flex flex-col gap-2">
          <label htmlFor="sam-how" style={labelStyle}>How should Sam answer you?</label>
          <textarea
            id="sam-how"
            value={settings.howToAnswer}
            maxLength={SAM_TEXT_LIMIT}
            onChange={(e) => set('howToAnswer', e.target.value)}
            placeholder="For example: lead with the steps, and use bullet points for procedures."
            className="min-h-[88px] resize-y px-3 py-2 outline-none placeholder:italic focus:ring-2 focus:ring-[var(--life-color-bg-fill-primary,#2e7fa1)]"
            style={fieldStyle}
          />
          <p style={helpStyle}>{settings.howToAnswer.length} / {SAM_TEXT_LIMIT}</p>
        </div>

        {/* What should Sam know about you? */}
        <div className="flex flex-col gap-2">
          <label htmlFor="sam-about" style={labelStyle}>What should Sam know about you?</label>
          <textarea
            id="sam-about"
            value={settings.aboutMe}
            maxLength={SAM_TEXT_LIMIT}
            onChange={(e) => set('aboutMe', e.target.value)}
            placeholder="For example: I’m an ICU nurse educator and run simulation for new graduates."
            className="min-h-[88px] resize-y px-3 py-2 outline-none placeholder:italic focus:ring-2 focus:ring-[var(--life-color-bg-fill-primary,#2e7fa1)]"
            style={fieldStyle}
          />
          <p style={helpStyle}>
            Write what you want Sam to remember about you here. Used only to shape Sam’s answers to you.{' '}
            {settings.aboutMe.length} / {SAM_TEXT_LIMIT}
          </p>
        </div>

        {/* Toggles */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span style={labelStyle}>Let Sam use your earlier chats</span>
            <span title="Sam can use your earlier conversations to give more relevant answers." className="flex">
              <Info className="h-6 w-6" strokeWidth={1.75} />
            </span>
          </div>
          <Switch
            checked={settings.useEarlierChats}
            onChange={(v) => set('useEarlierChats', v)}
            label="Let Sam use your earlier chats"
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span style={{ ...labelStyle, maxWidth: 278 }}>Always allow Sam to overwrite data</span>
            <span title="When on, Sam can replace existing content without asking each time." className="flex">
              <Info className="h-6 w-6" strokeWidth={1.75} />
            </span>
          </div>
          <Switch
            checked={settings.allowOverwrite}
            onChange={(v) => set('allowOverwrite', v)}
            label="Always allow Sam to overwrite data"
          />
        </div>

        <div>
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_SAM_SETTINGS })}
            className="h-10 rounded-lg px-3 hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)]"
            style={{ fontSize: 18, color: 'var(--life-color-text-primary, #266580)' }}
          >
            Reset to default
          </button>
        </div>
      </div>
    </div>
  )
}
