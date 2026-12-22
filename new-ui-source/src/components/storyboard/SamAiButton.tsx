// The Sam AI button on a storyboard component card, with its 3-option dropdown
// (Improve content / Rewrite / Summarize). Figma "Adapt 2026" — Samaritan AI
// for Adapt Studio: LifeSamaritanIconButton (1989:11830) + AIDropdownBtn (1989:11934).

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, PenLine, Star } from 'lucide-react';
import SamaritanIcon from './SamaritanIcon';
import { SAM_STORYBOARD_ACTIONS, type SamStoryboardAction } from './storyboardActions';

const ICONS: Record<SamStoryboardAction, React.ReactNode> = {
  improve: <Star className="h-[14px] w-[14px]" strokeWidth={1.75} />,
  rewrite: <PenLine className="h-4 w-4" strokeWidth={1.75} />,
  summarize: <FileText className="h-4 w-4" strokeWidth={1.75} />,
};

export default function SamAiButton({
  onSelect,
  title = 'Sam AI',
}: {
  onSelect: (action: SamStoryboardAction) => void;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Anchor the menu under the button (portal, so card overflow can't clip it).
  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const MENU_W = 210;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - MENU_W - 8));
    setPos({ top: r.bottom + 4, left });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        btnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  // Move focus into the menu when it opens.
  useEffect(() => {
    if (open && pos) menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [open, pos]);

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition-[filter] hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a429a]"
        style={{ background: 'linear-gradient(to right, #af50af, #5f73ba)' }}
      >
        <SamaritanIcon monochrome className="h-6 w-6" />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Sam AI actions"
            onKeyDown={onMenuKey}
            className="fixed z-[1200] flex w-[210px] flex-col py-1"
            style={{
              top: pos.top,
              left: pos.left,
              background: 'var(--life-color-bg-fill-inverse-hover, #fff)',
              border: 'var(--life-border-sm, 1px) solid var(--life-color-border-subtle, #ccc)',
              borderRadius: 'var(--life-radius-md, 8px)',
              filter: 'drop-shadow(0 4px 8px #0000001f)',
              fontFamily: 'var(--life-font-family, Lato, sans-serif)',
            }}
          >
            {SAM_STORYBOARD_ACTIONS.map((a) => (
              <button
                key={a.action}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onSelect(a.action);
                }}
                className="flex h-[37px] w-full items-center gap-2 px-[14px] text-left hover:bg-[var(--life-color-bg-surface-primary,#d4e9f2)] focus-visible:bg-[var(--life-color-bg-surface-primary,#d4e9f2)] focus-visible:outline-none"
                style={{ fontSize: 14, lineHeight: '21px', color: 'var(--life-color-text-default, #1a1a1a)' }}
              >
                <span className="flex w-4 shrink-0 items-center justify-center">{ICONS[a.action]}</span>
                {a.label}
              </button>
            ))}
          </div>,
          document.body
        )}
    </>
  );
}
