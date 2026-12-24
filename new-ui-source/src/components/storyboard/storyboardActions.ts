// Action channel for storyboard component cards.
//
// AI and Comment are authoring ACTIONS attached to a component card, not course
// components. The cards are rendered inside BlockNote's block layer, so instead
// of threading props through that layer we use a tiny module singleton: the
// workspace registers handlers on mount and the card invokes open*() on click.
// This opens the workspace-level AI Assistance / Comment popovers.

export interface AiAssistRequest {
  /** Seed text for the popover (the card's current content). */
  initialText?: string;
  /** Apply the AI result as a NEW Text component. */
  onInsert: (text: string) => void;
  /** Apply the AI result in place (replace the card's content). */
  onReplace: (text: string) => void;
}

/** The three actions in the card's Sam AI dropdown (Figma "AIDropdownBtn"). */
export type SamStoryboardAction = 'improve' | 'rewrite' | 'summarize';

export const SAM_STORYBOARD_ACTIONS: { action: SamStoryboardAction; label: string }[] = [
  { action: 'improve', label: 'Improve content' },
  { action: 'rewrite', label: 'Rewrite' },
  { action: 'summarize', label: 'Summarize' },
];

/** Run one of the dropdown actions in the floating Sam panel. */
export interface SamRunRequest {
  action: SamStoryboardAction;
  /** Shown as the chip message in the Sam panel, e.g. "Improve content". */
  label: string;
  /** The card's current content the action operates on. */
  text: string;
  /** "Use suggestion": move the output into the component. */
  onUse: (text: string) => void;
}

export interface CommentRequest {
  /** BlockNote block id the comment anchors to (never changes course structure). */
  blockId: string;
  /** Header label, e.g. "CONTENT · TEXT". */
  label: string;
}

interface Handlers {
  openAi?: (req: AiAssistRequest) => void;
  openSam?: (req: SamRunRequest) => void;
  openComment?: (req: CommentRequest) => void;
}

let handlers: Handlers = {};

export const storyboardActions = {
  /** Called by the workspace on mount; returns an unregister fn. */
  register(h: Handlers): () => void {
    handlers = h;
    return () => {
      handlers = {};
    };
  },
  openAi(req: AiAssistRequest): void {
    handlers.openAi?.(req);
  },
  openSam(req: SamRunRequest): void {
    handlers.openSam?.(req);
  },
  openComment(req: CommentRequest): void {
    handlers.openComment?.(req);
  },
};
