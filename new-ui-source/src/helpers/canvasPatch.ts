// PERF-GUARD:BEGIN canvas-patch | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
// Model-first canvas (P1): update the framework's models IN PLACE after a save instead of reloading the iframe.
// Design + measurements: docs/studio-model-first-canvas-design.md
//
// Freshness rules this module enforces:
//  - only data the SERVER returned after the write is ever applied (never client-invented values);
//  - ANYTHING unexpected returns false, and the caller falls back to the full canvas reload (always correct);
//  - an older in-flight patch can never overwrite a newer one;
//  - a kill switch restores the reload path:  localStorage["studio.canvasPatch"] = "off".

/** The only thing the editor knows about the canvas. A later framework-extension host can replace the adapter. */
export interface CanvasHost {
  /** True only if EVERY node was applied in place. False means the caller must reload the canvas. */
  applyNodes(nodes: Array<Record<string, unknown>>): boolean;
}

// ── What is safe to patch in P1 ───────────────────────────────────────────────
// React component views re-render on model.set (measured on framework 5.55.2). Article and block views are
// Handlebars and do NOT update, so they are never patched. Question-style components also build runtime state
// at init (e.g. _items), which a structural set would wipe - so P1 is an explicit allowlist of simple text
// components (checked against the server-returned `_component`, which is authoritative) and an explicit
// allowlist of text fields. Extend both only after their own probe.
export const PATCHABLE_COMPONENTS = new Set(["text"]);
// NB: the /nodes route returns retrieve(jsonOnly) + canvasNode.toCanvasNode. It does NOT run the live JSON path's
// getContentJson extras (exportResults, flattenNestedObjects hoisting _extensions/menuSettings/themeSettings,
// layout sort). That is harmless for these plain-text fields; before adding ANY other field, prove the shape with a
// real-document comparison and extend the route to run the same steps.
export const PATCHABLE_FIELDS = ["title", "displayTitle", "body", "instruction", "subtitle"] as const;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

type EditorComponent = {
  showDisplayTitleInPreview?: unknown;
  settings?: Record<string, unknown> & { properties?: Record<string, unknown> };
  [key: string]: unknown;
};

// The editor's component keys that map to PATCHABLE_FIELDS. Everything else must be unchanged for a patch.
function withoutPatchableFields(input: object): unknown {
  const { showDisplayTitleInPreview: _s, settings, ...rest } = input as EditorComponent;
  const { title: _t, description: _d, instruction: _i, subtitle: _st, properties, ...settingsRest } = settings ?? {};
  const { instruction: _pi, subtitle: _ps, ...propertiesRest } = (properties ?? {}) as Record<string, unknown>;
  return { rest, settingsRest, propertiesRest };
}

/** True when `current` differs from `previous` ONLY in fields a patch can express. */
export function onlyPatchableFieldsChanged(previous: object, current: object): boolean {
  return stable(withoutPatchableFields(previous)) === stable(withoutPatchableFields(current));
}

/**
 * Decides whether a save can be reflected by patching. Returns the component ids to patch, or null when the
 * canvas must be reloaded. Pure: every input is something Save already knows.
 */
export function planCanvasPatch(input: {
  enabled: boolean;
  savedKeys: string[]; // "level:id" keys that were saved
  hasStructureDraft: boolean;
  assetMappingChanges: number;
  pendingExtensionDisables: number;
  findPrevious: (id: string) => object | null | undefined;
  findCurrent: (id: string) => object | null | undefined;
}): string[] | null {
  if (!input.enabled || input.hasStructureDraft || input.assetMappingChanges || input.pendingExtensionDisables) return null;
  const ids: string[] = [];
  for (const key of input.savedKeys) {
    const [level, id] = key.split(":");
    if (level !== "component" || !id) return null; // topics, sections and groups are Handlebars views
    const previous = input.findPrevious(id);
    const current = input.findCurrent(id);
    if (!previous || !current) return null;
    if (!onlyPatchableFieldsChanged(previous, current)) return null;
    ids.push(id);
  }
  return ids.length ? ids : null;
}

export function isCanvasPatchEnabled(storage: Pick<Storage, "getItem"> | undefined = typeof localStorage === "undefined" ? undefined : localStorage): boolean {
  try {
    return storage?.getItem("studio.canvasPatch") !== "off";
  } catch {
    return true;
  }
}

// ── Adapter: reaches the framework through its own module loader (no framework change needed) ──
type AdaptModel = { set(attrs: Record<string, unknown>): unknown };
type AdaptApi = {
  data: {
    hasId(id: string): boolean;
    findById(id: string): AdaptModel;
    findViewByModelId(id: string): { isJSX?: boolean } | undefined;
  };
};

function resolveAdapt(frame: HTMLIFrameElement | null): AdaptApi | null {
  try {
    const win = frame?.contentWindow as (Window & { require?: (id: string) => unknown }) | null | undefined;
    const mod = win?.require?.("core/js/adapt") as { default?: unknown } | undefined;
    const adapt = ((mod && (mod.default ?? mod)) ?? null) as AdaptApi | null;
    const ok = adapt && typeof adapt.data?.hasId === "function" && typeof adapt.data?.findById === "function";
    return ok ? adapt : null;
  } catch {
    return null;
  }
}

/** CanvasHost backed by the Adapt framework's internal module (framework is pinned; see the design doc). */
export function createAdaptCanvasHost(frame: HTMLIFrameElement | null): CanvasHost {
  return {
    applyNodes(nodes) {
      const adapt = resolveAdapt(frame);
      if (!adapt || !nodes.length) return false;
      // Validate everything BEFORE touching anything, so a refusal never leaves a half-applied canvas.
      const plan: Array<{ model: AdaptModel; attrs: Record<string, unknown> }> = [];
      for (const node of nodes) {
        const id = String(node._id ?? "");
        if (!id || node._type !== "component" || !PATCHABLE_COMPONENTS.has(String(node._component)) || !adapt.data.hasId(id)) return false;
        let view: { isJSX?: boolean } | undefined;
        try {
          view = adapt.data.findViewByModelId(id); // throws for models outside the current page: no view yet
        } catch {
          view = undefined;
        }
        if (view && !view.isJSX) return false; // a Handlebars view would silently ignore the change
        const attrs: Record<string, unknown> = {};
        for (const field of PATCHABLE_FIELDS) {
          const value = node[field];
          // A field the server no longer has must be CLEARED on the canvas too (otherwise old text would stay).
          // A value that is not plain text means the node's shape differs from what this allowlist was proven
          // for (the nodes route does not run the live path's flattenNestedObjects/exportResults) - refuse, reload.
          if (value !== undefined && typeof value !== "string") return false;
          attrs[field] = value;
        }
        plan.push({ model: adapt.data.findById(id), attrs });
      }
      plan.forEach(({ model, attrs }) => model.set(attrs));
      return true;
    },
  };
}

// ── Patcher ───────────────────────────────────────────────────────────────────
let latestPatchSeq = 0;

/**
 * Fetch the just-saved nodes fresh from the server and apply them to the live canvas.
 * Resolves true when the canvas now shows the saved content in place; false means "reload the canvas".
 * Never throws.
 */
export async function patchCanvasAfterSave(args: {
  ids: string[];
  host: CanvasHost | null;
  fetchNodes: (ids: string[]) => Promise<Array<Record<string, unknown>>>;
}): Promise<boolean> {
  if (!args.host || !args.ids.length) return false;
  const seq = ++latestPatchSeq;
  try {
    const nodes = await args.fetchNodes(args.ids);
    if (seq !== latestPatchSeq) return false; // a newer save started: never overwrite it with older data
    const returned = new Set(nodes.map((n) => String(n._id)));
    if (!args.ids.every((id) => returned.has(id))) return false; // a node vanished: structure changed elsewhere
    return args.host.applyNodes(nodes);
  } catch {
    return false;
  }
}
// PERF-GUARD:END canvas-patch
