import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  getCourseCstyle,
  getCourseTechnicalSettings,
  updateCourseCustomStyle,
  updateCourseTechnicalSettings,
  type CourseTechnicalSettings,
} from "../../api/adaptAuthoring";
import InfoIcon, { InfoFieldLabel } from "../../components/common/InfoIcon";
import { usePageLoader } from "../../hooks";
import { SaveChangesButton } from "./SaveChangesButton";
import { SaveStatusToast } from "./SaveStatusToast";
import { UnsavedChangesModal } from "./unsavedChangesModal";
import { useUnsavedChangesNavigationGuard } from "./useUnsavedChangesNavigationGuard";
import { CheckboxIndicator } from "../../components/common/Checkbox";
import { StylingHelpPanel, type InsertCssRequest } from "../../components/samaritan/StylingHelpPanel";
import { courseScopeLabel, reportStylingOutcome } from "../../api/stylingAssist";
import { appendBlock, newBlockId, parseBlocks, removeBlock, removeMarkerOnly } from "../../utils/customCssBlocks";
import { clearDraft, loadDraft, registerDraft } from "../../helpers/draftStore";
import { useEscapeToClose } from "../../components/common/useEscapeToClose";
import {
  getConfigRootSchema,
  getCourseRootSchema,
  getSchemaHint,
  getSchemaLabel,
  getSchemaNode,
  type SetupSchemaNode,
} from "../../helpers/setupInfoSchema";

const LOG_LEVEL_OPTIONS = ["debug", "info", "warn", "error", "fatal"];

declare global {
  interface Window {
    ace?: any;
    cssValueCompleterRegistered?: boolean;
  }
}

const aceScripts = [
  "/js/ace/ace.js",
  "/js/ace/ext-language_tools.js",
  "/js/ace/mode-less.js",
  "/js/ace/theme-chrome.js",
];

const cssValueSuggestions: Record<string, string[]> = {
  color: ["aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "black", "blue", "currentColor", "transparent", "#000000", "#ffffff", "rgb(0, 0, 0)", "rgba(0, 0, 0, 0.5)"],
  "background-color": ["transparent", "#ffffff", "#f7f9fb", "rgb(255, 255, 255)", "rgba(0, 0, 0, 0.5)"],
  "border-color": ["transparent", "#d1d5db", "#e5e7eb", "currentColor"],
  display: ["block", "inline", "inline-block", "flex", "inline-flex", "grid", "inline-grid", "none", "contents"],
  position: ["static", "relative", "absolute", "fixed", "sticky"],
  "flex-direction": ["row", "row-reverse", "column", "column-reverse"],
  "justify-content": ["flex-start", "flex-end", "center", "space-between", "space-around", "space-evenly"],
  "align-items": ["stretch", "flex-start", "flex-end", "center", "baseline"],
  "text-align": ["left", "center", "right", "justify"],
};

const cssValueCompleter = {
  getCompletions(editor: any, session: any, position: { row: number; column: number }, prefix: string, callback: (error: null, results: unknown[]) => void) {
    const beforeCursor = session.getLine(position.row).slice(0, position.column);
    const property = beforeCursor.match(/([\w-]+)\s*:\s*[^;]*$/)?.[1]?.toLowerCase();
    const suggestions = property ? cssValueSuggestions[property] || [] : [];
    callback(null, suggestions.map((value) => ({ caption: value, value, filterText: prefix, meta: "CSS value", score: 1000 })));
  },
};

function loadAceScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === "true") resolve();
      else existing.addEventListener("load", () => resolve(), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = src;
    script.async = false;
    script.addEventListener("load", () => {
      script.dataset.loaded = "true";
      resolve();
    }, { once: true });
    script.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true });
    document.head.appendChild(script);
  });
}

function CustomCssEditor({ value, onChange, expanded }: { value: string; onChange: (value: string) => void; expanded: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<any>(null);
  const valueRef = useRef(value);
  const layoutSizeRef = useRef({ width: 0, height: 0 });
  valueRef.current = value;

  useEffect(() => {
    let disposed = false;

    const initialize = async () => {
      try {
        for (const src of aceScripts) await loadAceScript(src);
        if (disposed || !containerRef.current || !window.ace) return;

        window.ace.config.set("basePath", "/js/ace");
        const editor = window.ace.edit(containerRef.current, {
          maxLines: 30,
          minLines: 10,
          mode: "ace/mode/less",
          theme: "ace/theme/chrome",
        });
        editorRef.current = editor;
        editor.setTheme("ace/theme/chrome");
        editor.setValue(valueRef.current, -1);
        editor.setOptions({
          enableBasicAutocompletion: true,
          enableLiveAutocompletion: true,
          enableSnippets: false,
          fontSize: "14px",
          tabSize: 2,
          useSoftTabs: true,
          showPrintMargin: false,
        });
        const languageTools = window.ace.require("ace/ext/language_tools");
        if (!window.cssValueCompleterRegistered) {
          languageTools.addCompleter(cssValueCompleter);
          window.cssValueCompleterRegistered = true;
        }
        editor.on("change", () => {
          const nextValue = editor.getValue();
          valueRef.current = nextValue;
          onChange(nextValue);
        });
      } catch (error) {
        console.error("Failed to initialize CSS editor", error);
      }
    };

    initialize();
    return () => {
      disposed = true;
      editorRef.current?.destroy();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    const container = containerRef.current;
    if (!editor || !container || editor.getValue() === value) return;

    // Do not replace the document while the user is typing; setValue resets
    // Ace's cursor and selection and can overwrite a newer local edit.
    if (container.contains(document.activeElement)) return;
    editor.setValue(value, -1);
  }, [value]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const resizeEditor = () => {
      const parent = container.parentElement;
      const width = parent?.clientWidth ?? container.clientWidth;
      const height = expanded ? parent?.clientHeight ?? container.clientHeight : 0;
      if (layoutSizeRef.current.width === width && layoutSizeRef.current.height === height) return;
      layoutSizeRef.current = { width, height };

      if (expanded && container.parentElement) {
        container.style.height = `${height}px`;
        editorRef.current?.resize(true);
        container.style.height = `${height}px`;
      } else {
        container.style.removeProperty("height");
        editorRef.current?.resize(true);
      }
    };

    resizeEditor();
    const observer = new ResizeObserver(resizeEditor);
    observer.observe(container.parentElement ?? container);
    return () => observer.disconnect();
  }, [expanded]);

  return <div ref={containerRef} className="relative w-full" aria-label="Custom CSS/LESS editor" />;
}

type TechnicalAccordion = "display" | "assistive" | "runtime";

function TsAccordion({ title, hint, open, onToggle, children }: { title: string; hint?: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <div className="border border-[var(--life-neutral-100)] rounded-xl overflow-hidden bg-white">
      <button
        type="button"
        onClick={onToggle}
        className="life-accordion-trigger group !px-5 !min-h-[64px]"
      >
        <span className="text-sm font-semibold text-current flex items-center gap-1.5">{title}{hint ? <InfoIcon label={title} hint={hint} /> : null}</span>
        <svg
          width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          className="shrink-0 ml-auto text-current"
        >
          <polyline points={open ? "6 9 12 15 18 9" : "9 6 15 12 9 18"} />
        </svg>
      </button>
      {open && <div className="px-[22px] py-[20px] border-t border-[var(--life-neutral-050)] bg-white flex flex-col gap-4">{children}</div>}
    </div>
  );
}

function TsDropdown({ label, hint, value, options, onChange }: {
  label: string; hint?: string; value: string; options: string[]; onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);

  const syncRect = useCallback(() => {
    if (!btnRef.current) return;
    setRect(btnRef.current.getBoundingClientRect());
  }, []);

  const handleOpen = () => {
    if (!open) syncRect();
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    syncRect();
    window.addEventListener("resize", syncRect);
    window.addEventListener("scroll", syncRect, true);
    return () => {
      window.removeEventListener("resize", syncRect);
      window.removeEventListener("scroll", syncRect, true);
    };
  }, [open, syncRect]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  useEscapeToClose(open, () => setOpen(false), btnRef);

  return (
    <div className="flex flex-col gap-1.5">
      <InfoFieldLabel label={label} hint={hint} className="text-[var(--life-neutral-700)]" />
      <div className="relative">
        <button
          ref={btnRef}
          type="button"
          onClick={handleOpen}
          className="life-btn life-btn--secondary"
          style={{ borderRadius: 8 }}
        >
          <span>{value}</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`transition-transform ${open ? "rotate-180" : ""}`}>
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
        {open && rect && createPortal(
          <div
            ref={listRef}
            style={{ position: "fixed", top: rect.bottom + 4, left: rect.left, width: rect.width, zIndex: 9999 }}
            className="bg-white border border-[var(--life-neutral-100)] rounded-[8px] shadow-lg py-1 overflow-hidden max-h-64 overflow-y-auto"
            data-radius="8px"
          >
            {options.map((opt) => (
              <button
                key={opt} type="button"
                onMouseDown={(e) => { e.preventDefault(); onChange(opt); setOpen(false); }}
                className={`w-full text-left px-3 py-2.5 text-sm flex items-center justify-between transition-colors cursor-pointer ${
                  value === opt ? "bg-[var(--life-primary-100)] text-[var(--life-primary-500)] font-medium" : "text-[var(--life-neutral-700)] hover:bg-[var(--life-neutral-020)]"
                }`}
              >
                {opt}
                {value === opt && (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </button>
            ))}
          </div>,
          document.body
        )}
      </div>
    </div>
  );
}

function TsCheckbox({ id, label, hint, description, checked, onChange }: { id: string; label: string; hint?: string; description?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2 cursor-pointer select-none group">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={label}
        className="sr-only peer"
      />
<CheckboxIndicator checked={!!(checked)} />
      <div className="flex flex-col gap-0.5">
        <span className="text-[13px] text-[var(--life-neutral-850)] leading-snug">{label}{hint ? <InfoIcon label={label} hint={hint} className="ml-1 inline-flex align-middle" /> : null}</span>
        {description && <span className="text-[13px] text-[var(--life-neutral-300)]">{description}</span>}
      </div>
    </label>
  );
}

export function TechnicalSettingPage({
  courseId,
  courseTitle,
  onNavigationRequest,
  onRequestNavigation,
  pendingNavigation,
  onPendingNavigationHandled,
}: {
  courseId?: string;
  courseTitle?: string;
  onNavigationRequest?: (nav: string) => void;
  /** Guarded navigation (asks about unsaved changes first); used by Samaritan "Open Setting". */
  onRequestNavigation?: (nav: string) => void;
  pendingNavigation?: string | null;
  onPendingNavigationHandled?: () => void;
}) {
  const logLevelMap: Record<string, string> = { debug: "debug", info: "info", warn: "warn", error: "error", fatal: "fatal" };
  const logLevelReverseMap: Record<string, string> = {
    info: "info",
    debug: "debug",
    warn: "warn",
    error: "error",
    fatal: "fatal",
    Info: "info",
    Debug: "debug",
    Warn: "warn",
    Error: "error",
    Fatal: "fatal",
  };

  const [isLoading, setIsLoading] = useState(true);
  usePageLoader(isLoading);
  const [configSchema, setConfigSchema] = useState<SetupSchemaNode | null>(null);
  const [courseSchema, setCourseSchema] = useState<SetupSchemaNode | null>(null);
  const [configId, setConfigId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);

  const [smallBp, setSmallBp] = useState<number>(0);
  const [mediumBp, setMediumBp] = useState<number>(720);
  const [largeBp, setLargeBp] = useState<number>(960);
  const [xlBp, setXlBp] = useState<number>(1280);
  const [optimizedScroll, setOptimizedScroll] = useState(false);
  const [sourceMaps, setSourceMaps] = useState(false);
  const [enableLogging, setEnableLogging] = useState(true);
  const [logLevel, setLogLevel] = useState("info");
  const [logToConsole, setLogToConsole] = useState(true);
  const [warnFirstOnly, setWarnFirstOnly] = useState(false);
  const [strictMode, setStrictMode] = useState(true);
  const [buildSettings, setBuildSettings] = useState<CourseTechnicalSettings["build"]>({});
  const [supportedBrowsersOverride, setSupportedBrowsersOverride] = useState("");
  const [customCss, setCustomCss] = useState("");
  const [cssExpanded, setCssExpanded] = useState(false);
  const [showStylingHelp, setShowStylingHelp] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  // Damaged block awaiting "Remove block" confirmation (shows a preview of the CSS to be removed).
  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null);
  // block id -> styling-assist requestId, for blocks inserted this session (undo telemetry).
  const insertedRequestIds = useRef<Record<string, string>>({});
  const [openAccordion, setOpenAccordion] = useState<TechnicalAccordion | "">("display");

  const [originalValues, setOriginalValues] = useState({
    smallBp: 0, mediumBp: 720, largeBp: 960, xlBp: 1280,
    optimizedScroll: false, sourceMaps: false,
    enableLogging: true, logLevel: "info", customCss: "", strictMode: true,
    logToConsole: true, warnFirstOnly: false, supportedBrowsersOverride: "",
  });

  const hasChanges =
    originalValues.smallBp !== smallBp ||
    originalValues.mediumBp !== mediumBp ||
    originalValues.largeBp !== largeBp ||
    originalValues.xlBp !== xlBp ||
    originalValues.optimizedScroll !== optimizedScroll ||
    originalValues.sourceMaps !== sourceMaps ||
    originalValues.enableLogging !== enableLogging ||
    originalValues.logLevel !== logLevel ||
    originalValues.logToConsole !== logToConsole ||
    originalValues.warnFirstOnly !== warnFirstOnly ||
    originalValues.supportedBrowsersOverride !== supportedBrowsersOverride ||
    originalValues.customCss !== customCss ||
    originalValues.strictMode !== strictMode;

  // Keep unsaved Custom CSS if the session expires (api/client.ts saves registered drafts on a 401).
  const draftRef = useRef<{ courseId?: string; dirty: boolean; value: string }>({ dirty: false, value: "" });
  draftRef.current = { courseId, dirty: originalValues.customCss !== customCss, value: customCss };
  useEffect(
    () =>
      registerDraft(() => {
        const d = draftRef.current;
        return d.courseId && d.dirty ? { courseId: d.courseId, key: "customCss", value: d.value } : null;
      }),
    []
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const {
    showConfirmModal,
    consumePendingNavigation,
    clearPendingNavigation,
  } = useUnsavedChangesNavigationGuard({
    hasChanges,
    pendingNavigation,
    onPendingNavigationHandled,
    onNavigate: onNavigationRequest,
  });

  useEffect(() => {
    if (!courseId) {
      console.warn("[TechnicalSettings] No courseId — skipping DB load");
      setIsLoading(false);
      return;
    }

    // Ignore a load that was superseded (React StrictMode runs effects twice in development): a stale load
    // must not consume the restored draft or overwrite state.
    let cancelled = false;

    const loadSettings = async () => {
      console.log("[TechnicalSettings] Loading settings for courseId:", courseId);
      try {
        setIsLoading(true);
        const [config, style] = await Promise.all([
          getCourseTechnicalSettings(courseId),
          getCourseCstyle(courseId),
        ]);
        if (cancelled) return;
        console.log("[TechnicalSettings] DB config:", config, "customStyle length:", style?.length);

        if (config._id) setConfigId(config._id);

        const small = config.screenSize?.small ?? 0;
        const medium = config.screenSize?.medium ?? 720;
        const large = config.screenSize?.large ?? 960;
        const xlarge = config.screenSize?.xlarge ?? 1280;
        setSmallBp(small);
        setMediumBp(medium);
        setLargeBp(large);
        setXlBp(xlarge);

        const optimized = config._scrollingContainer?._isEnabled ?? false;
        setOptimizedScroll(optimized);

        const sourceMap = config._generateSourcemap ?? false;
        setSourceMaps(sourceMap);

        const enableLog = config._logging?._isEnabled ?? true;
        const dbLevel = config._logging?._level ?? "info";
        const uiLevel = logLevelReverseMap[dbLevel] || "info";
        setEnableLogging(enableLog);
        setLogLevel(uiLevel);
        setLogToConsole(config._logging?._console ?? true);
        setWarnFirstOnly(config._logging?._warnFirstOnly ?? false);

        const strict = config.build?.strictMode ?? true;
        setBuildSettings(config.build ?? {});
        setSupportedBrowsersOverride(config.build?.targets ?? "");
        setStrictMode(strict);

        const customCssValue = style || "";
        setCustomCss(customCssValue);

        const draft = loadDraft(courseId, "customCss");
        if (draft !== null) {
          clearDraft(courseId, "customCss");
          if (draft !== customCssValue) {
            setCustomCss(draft);
            setDraftRestored(true);
          }
        }

        setOriginalValues({
          smallBp: small, mediumBp: medium, largeBp: large, xlBp: xlarge,
          optimizedScroll: optimized,
          sourceMaps: sourceMap,
          enableLogging: enableLog, logLevel: uiLevel,
          customCss: customCssValue, strictMode: strict,
          logToConsole: config._logging?._console ?? true,
          warnFirstOnly: config._logging?._warnFirstOnly ?? false,
          supportedBrowsersOverride: config.build?.targets ?? "",
        });
      } catch (err) {
        if (cancelled) return;
        console.error("Failed to load technical settings", err);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    loadSettings();
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getConfigRootSchema(), getCourseRootSchema()])
      .then(([nextConfigSchema, nextCourseSchema]) => {
        if (cancelled) return;
        setConfigSchema(nextConfigSchema);
        setCourseSchema(nextCourseSchema);
      })
      .catch(() => {
        if (cancelled) return;
        setConfigSchema(null);
        setCourseSchema(null);
      });
    return () => { cancelled = true; };
  }, []);

  const handleSave = async () => {
    console.log("[TechnicalSettings] handleSave called — courseId:", courseId, "configId:", configId);
    if (!courseId) {
      console.error("[TechnicalSettings] Cannot save: courseId is missing");
      return;
    }
    if (!configId) {
      console.error("[TechnicalSettings] Cannot save: configId is missing — config record not loaded from DB");
      return;
    }

    try {
      setIsSaving(true);
      setToast(null);

      const changedFields: Partial<CourseTechnicalSettings> = {
        _id: configId,
        _courseId: courseId,
      };
      if (smallBp !== originalValues.smallBp || mediumBp !== originalValues.mediumBp ||
          largeBp !== originalValues.largeBp || xlBp !== originalValues.xlBp) {
        changedFields.screenSize = { small: smallBp, medium: mediumBp, large: largeBp, xlarge: xlBp };
      }
      if (sourceMaps !== originalValues.sourceMaps) changedFields._generateSourcemap = sourceMaps;
      if (optimizedScroll !== originalValues.optimizedScroll) {
        changedFields._scrollingContainer = { _isEnabled: optimizedScroll };
      }
        if (enableLogging !== originalValues.enableLogging ||
          logLevel !== originalValues.logLevel ||
          logToConsole !== originalValues.logToConsole ||
          warnFirstOnly !== originalValues.warnFirstOnly) {
        changedFields._logging = {
          _isEnabled: enableLogging,
          _level: logLevelMap[logLevel] || "info",
          _console: logToConsole,
          _warnFirstOnly: warnFirstOnly,
        };
      }
      if (supportedBrowsersOverride !== originalValues.supportedBrowsersOverride) {
        changedFields.build = { ...buildSettings, targets: supportedBrowsersOverride };
      }
      if (strictMode !== originalValues.strictMode) {
        changedFields.build = { ...changedFields.build, strictMode };
      }

      await Promise.all([
        updateCourseTechnicalSettings(configId, changedFields),
        ...(customCss !== originalValues.customCss ? [updateCourseCustomStyle(courseId, customCss)] : []),
      ]);

      const navTarget = consumePendingNavigation();
      setOriginalValues({
        smallBp, mediumBp, largeBp, xlBp,
        optimizedScroll, sourceMaps, enableLogging, logLevel, customCss, strictMode,
        logToConsole, warnFirstOnly, supportedBrowsersOverride,
      });
      setBuildSettings((current) => ({ ...current, strictMode }));
      setDraftRestored(false);
      setToast({ type: "success", message: "Changes saved successfully" });
      if (navTarget) onNavigationRequest?.(navTarget);
    } catch (err) {
      console.error("Failed to save technical settings", err);
      setToast({ type: "error", message: "Couldn't save. Please try again." });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDiscard = () => {
    if (!originalValues) return;

    setOriginalValues({
      smallBp: originalValues.smallBp,
      mediumBp: originalValues.mediumBp,
      largeBp: originalValues.largeBp,
      xlBp: originalValues.xlBp,
      optimizedScroll: originalValues.optimizedScroll,
      sourceMaps: originalValues.sourceMaps,
      enableLogging: originalValues.enableLogging,
      logLevel: originalValues.logLevel,
      logToConsole: originalValues.logToConsole,
      warnFirstOnly: originalValues.warnFirstOnly,
      supportedBrowsersOverride: originalValues.supportedBrowsersOverride,
      customCss: originalValues.customCss,
      strictMode: originalValues.strictMode,
    });
    setSmallBp(originalValues.smallBp);
    setMediumBp(originalValues.mediumBp);
    setLargeBp(originalValues.largeBp);
    setXlBp(originalValues.xlBp);
    setOptimizedScroll(originalValues.optimizedScroll);
    setSourceMaps(originalValues.sourceMaps);
    setEnableLogging(originalValues.enableLogging);
    setLogLevel(originalValues.logLevel);
    setLogToConsole(originalValues.logToConsole);
    setWarnFirstOnly(originalValues.warnFirstOnly);
    setSupportedBrowsersOverride(originalValues.supportedBrowsersOverride);
    setCustomCss(originalValues.customCss);
    setStrictMode(originalValues.strictMode);

    const navTarget = consumePendingNavigation();
    if (navTarget) onNavigationRequest?.(navTarget);
  };

  // Samaritan styling help: Insert only appends to editor state. Saving stays an explicit user action.
  const handleInsertStylingCss = (request: InsertCssRequest) => {
    const id = newBlockId();
    insertedRequestIds.current[id] = request.requestId;
    setCustomCss((prev) =>
      appendBlock(prev, request.css, {
        id,
        component: request.component,
        scope: request.scope,
        fw: request.frameworkVersion,
        className: request.className,
        appliesTo: request.appliesTo,
      })
    );
  };

  const handleRemoveStylingBlock = (id: string) => {
    setCustomCss((prev) => removeBlock(prev, id));
    const requestId = insertedRequestIds.current[id];
    if (requestId) {
      delete insertedRequestIds.current[id];
      void reportStylingOutcome(requestId, "undo");
    }
  };

  const handleRemoveMarkerOnly = (id: string) => {
    setCustomCss((prev) => removeMarkerOnly(prev, id));
  };

  const stylingBlocks = parseBlocks(customCss);
  const pendingRemoval = stylingBlocks.find((b) => b.id === pendingRemovalId && b.broken);

  const handleExportCss = () => {
    if (!customCss) {
      alert("No custom CSS found for this course.");
      return;
    }

    const blob = new Blob([customCss], { type: "text/css" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${courseTitle || "course"}.css`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 0);
  };

  useEffect(() => {
    if (!cssExpanded) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [cssExpanded]);

  return (
    <div className="flex flex-col h-full w-full bg-[var(--life-neutral-020)]">
      <div className="shrink-0 px-6 py-5 bg-white border-b border-[var(--life-neutral-100)] flex items-center gap-4">
        <div>
          <h2 className="text-xl font-bold text-[var(--life-neutral-850)]">Technical Settings</h2>
          <p className="text-sm text-[var(--life-neutral-600)] mt-0.5">Advanced configuration settings for developers and advanced users</p>
        </div>
        <div className="ml-auto">
          <SaveChangesButton dirty={hasChanges} saving={isSaving} disabled={!courseId} onClick={() => void handleSave()} portalTargetId="setup-save-button-slot" />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto min-h-0">
      <div className="max-w-2xl px-6 py-6">
      {isLoading ? (
        <div className="flex items-center justify-center py-12 text-[var(--life-neutral-600)]">
          <svg className="animate-spin mr-2" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 12a9 9 0 1 1-6.219-8.56" strokeLinecap="round" />
          </svg>
          Loading settings…
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-4">
            <TsAccordion title="Display & Responsiveness" hint={getSchemaHint(getSchemaNode(configSchema, "screenSize"))} open={openAccordion === "display"} onToggle={() => setOpenAccordion((current) => current === "display" ? "" : "display")}>
              <div className="flex flex-col gap-3">
                <div>
                  <p className="text-[13px] font-bold text-[var(--life-base-black)]">Screen Size</p>
                  <p className="text-[13px] text-[var(--life-neutral-300)] mt-[4px] mb-[4px]">Default breakpoint to preview and author against.</p>
                </div>
                <div className="flex flex-col gap-2">
                  <div className="flex flex-col gap-1">
                    <InfoFieldLabel label={getSchemaLabel(getSchemaNode(configSchema, "screenSize", "small"), "Small")} hint={getSchemaHint(getSchemaNode(configSchema, "screenSize", "small"))} className="text-[var(--life-base-black)] font-normal" />
                    <input type="number" value={smallBp} onChange={(e) => setSmallBp(Number(e.target.value))} placeholder="0" className="life-field" style={{ borderRadius: 8 }} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <InfoFieldLabel label={getSchemaLabel(getSchemaNode(configSchema, "screenSize", "medium"), "Medium")} hint={getSchemaHint(getSchemaNode(configSchema, "screenSize", "medium"))} className="text-[var(--life-base-black)] font-normal" />
                    <input type="number" value={mediumBp} onChange={(e) => setMediumBp(Number(e.target.value))} placeholder="720" className="life-field" style={{ borderRadius: 8 }} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <InfoFieldLabel label={getSchemaLabel(getSchemaNode(configSchema, "screenSize", "large"), "Large")} hint={getSchemaHint(getSchemaNode(configSchema, "screenSize", "large"))} className="text-[var(--life-base-black)] font-normal" />
                    <input type="number" value={largeBp} onChange={(e) => setLargeBp(Number(e.target.value))} placeholder="960" className="life-field" style={{ borderRadius: 8 }} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <InfoFieldLabel label={getSchemaLabel(getSchemaNode(configSchema, "screenSize", "xlarge"), "Extra Large")} hint={getSchemaHint(getSchemaNode(configSchema, "screenSize", "xlarge"))} className="text-[var(--life-base-black)] font-normal" />
                    <input type="number" value={xlBp} onChange={(e) => setXlBp(Number(e.target.value))} placeholder="1280" className="life-field" style={{ borderRadius: 8 }} />
                  </div>
                </div>
              </div>
            </TsAccordion>

            <TsAccordion title="Assistive & Embedded Experience" hint={getSchemaHint(getSchemaNode(configSchema, "_scrollingContainer"))} open={openAccordion === "assistive"} onToggle={() => setOpenAccordion((current) => current === "assistive" ? "" : "assistive")}>
              <p className="text-[13px] text-[var(--life-neutral-300)] mb-[6px]">Control how your course behaves in assistive and embedded environments (LMS iframes, WebViews).</p>
              <div className="flex flex-col gap-4">
                <TsCheckbox id="ts-opt-scroll" label={getSchemaLabel(getSchemaNode(configSchema, "_scrollingContainer", "_isEnabled"), "Enable optimized scroll for iFrames")} hint={getSchemaHint(getSchemaNode(configSchema, "_scrollingContainer", "_isEnabled"))} description="Improves scroll behavior when the course is embedded inside an iframe." checked={optimizedScroll} onChange={setOptimizedScroll} />
                <TsCheckbox id="ts-src-maps" label={getSchemaLabel(getSchemaNode(configSchema, "_generateSourcemap"), "Generate source maps")} hint={getSchemaHint(getSchemaNode(configSchema, "_generateSourcemap"))} description="Ships source maps with the build so devtools can trace runtime issues." checked={sourceMaps} onChange={setSourceMaps} />
              </div>
            </TsAccordion>

            <TsAccordion title="Runtime Behavior" hint={getSchemaHint(getSchemaNode(configSchema, "_logging"))} open={openAccordion === "runtime"} onToggle={() => setOpenAccordion((current) => current === "runtime" ? "" : "runtime")}>
              <p className="text-[13px] text-[var(--life-neutral-300)] mb-[6px]">Configure how your course operates when run.</p>
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-3">
                  <TsCheckbox
                    id="ts-logging"
                    label={getSchemaLabel(getSchemaNode(configSchema, "_logging", "_isEnabled"), "Enable logging")}
                    hint={getSchemaHint(getSchemaNode(configSchema, "_logging", "_isEnabled"))}
                    description="Emit runtime logs to the browser console for debugging. Enforces strict browser behaviour. Not recommended for legacy IE / Edge."
                    checked={enableLogging}
                    onChange={setEnableLogging}
                  />
                  <div className="pl-7">
                    <TsDropdown label={getSchemaLabel(getSchemaNode(configSchema, "_logging", "_level"), "Log Level")} hint={getSchemaHint(getSchemaNode(configSchema, "_logging", "_level"))} value={logLevel} options={LOG_LEVEL_OPTIONS} onChange={setLogLevel} />
                  </div>
                  <div className="flex flex-col gap-3">
                    <TsCheckbox
                      id="ts-log-console"
                      label={getSchemaLabel(getSchemaNode(configSchema, "_logging", "_console"), "Log to browser console?")}
                      hint={getSchemaHint(getSchemaNode(configSchema, "_logging", "_console"))}
                      description="Writes runtime logging messages to the browser console."
                      checked={logToConsole}
                      onChange={setLogToConsole}
                    />
                    <TsCheckbox
                      id="ts-warn-first"
                      label={getSchemaLabel(getSchemaNode(configSchema, "_logging", "_warnFirstOnly"), "Show only first deprecated and removed warnings?")}
                      hint={getSchemaHint(getSchemaNode(configSchema, "_logging", "_warnFirstOnly"))}
                      description="Limits deprecated and removed warnings to the first occurrence of each warning."
                      checked={warnFirstOnly}
                      onChange={setWarnFirstOnly}
                    />
                  </div>
                </div>
                <TsCheckbox id="ts-strict" label={getSchemaLabel(getSchemaNode(configSchema, "build", "strictMode"), "Use strict mode?")} hint={getSchemaHint(getSchemaNode(configSchema, "build", "strictMode"))} checked={strictMode} onChange={setStrictMode} />
                <div className="flex flex-col gap-1.5">
                  <InfoFieldLabel label={getSchemaLabel(getSchemaNode(configSchema, "build", "targets"), "Supported browsers override")} hint={getSchemaHint(getSchemaNode(configSchema, "build", "targets"))} className="text-[var(--life-neutral-700)]" />
                  <p className="text-[13px] text-[var(--life-neutral-300)] mt-[4px] mb-[4px]">Override the browser targets used when the course is built.</p>
                  <input
                    type="text"
                    value={supportedBrowsersOverride}
                    onChange={(e) => setSupportedBrowsersOverride(e.target.value)}
                    className="life-field"
                    style={{ borderRadius: 8 }}
                  />
                </div>
              </div>
            </TsAccordion>

            {cssExpanded && <div className="fixed inset-0 z-40 bg-[rgba(26,26,26,0.5)]" aria-hidden="true" />}
            <div className={`border border-[var(--life-neutral-200)] rounded-lg bg-white overflow-hidden shadow-[0px_2px_4px_0px_rgba(0,0,0,0.15)] ${cssExpanded ? "fixed inset-8 z-50 flex flex-col" : ""}`}>
              <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--life-neutral-200)] bg-[var(--life-neutral-020)] shrink-0">
                <span className="text-sm font-semibold text-[var(--life-neutral-850)] flex items-center gap-1.5">{getSchemaLabel(getSchemaNode(courseSchema, "customStyle"), "Custom CSS/LESS")}{getSchemaHint(getSchemaNode(courseSchema, "customStyle")) ? <InfoIcon label="Custom CSS/LESS" hint={getSchemaHint(getSchemaNode(courseSchema, "customStyle"))} /> : null}</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowStylingHelp(true)}
                    className="life-btn life-btn--secondary"
                  >
                    Ask Samaritan for Styling Help
                  </button>
                  <button
                    type="button"
                    aria-label="Export CSS"
                    onClick={handleExportCss}
                    className="life-btn life-btn--primary"
                    title="Export"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    aria-label={cssExpanded ? "Collapse CSS editor" : "Expand CSS editor"}
                    onClick={() => setCssExpanded((o) => !o)}
                    className={`w-8 h-8 flex items-center justify-center rounded-[8px] border transition-colors cursor-pointer ${
                      cssExpanded
                        ? "bg-white text-[var(--life-neutral-400)] border-transparent hover:bg-[var(--life-critical-050)] hover:text-[var(--life-critical-600)] hover:border-[var(--life-critical-050)]"
                        : "bg-white text-[var(--life-neutral-400)] border-[var(--life-neutral-200)] hover:bg-[var(--life-primary-020)] hover:text-[var(--life-primary-500)] hover:border-[var(--life-primary-500)]"
                    }`}
                  >
                    {cssExpanded ? (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    ) : (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                      </svg>
                    )}
                  </button>
                </div>
              </div>
              <div className={`p-4 ${cssExpanded ? "flex-1 min-h-0" : ""}`}>
                <div className={`border border-[var(--life-neutral-200)] rounded-[8px] bg-white overflow-hidden focus-within:ring-2 focus-within:ring-[var(--life-primary-500)] focus-within:border-transparent ${cssExpanded ? "h-full" : ""}`}>
                  <CustomCssEditor value={customCss} onChange={setCustomCss} expanded={cssExpanded} />
                </div>
                {draftRestored && (
                  <div role="status" className="mt-3 flex items-center justify-between gap-3 rounded-[8px] border border-[#fed7aa] bg-[#fff7ed] px-3 py-2 text-sm text-[#9a3412]">
                    <span>We restored your unsaved Custom CSS. Save your changes to keep it.</span>
                    <button type="button" className="life-btn life-btn--ghost life-btn--sm" onClick={() => setDraftRestored(false)}>
                      Dismiss
                    </button>
                  </div>
                )}
                {stylingBlocks.length > 0 && (
                  <div className="mt-3 flex flex-col gap-1.5" aria-label="AI-inserted CSS blocks">
                    <span className="text-xs font-semibold text-[var(--life-neutral-600)]">AI-inserted CSS blocks</span>
                    {stylingBlocks.map((block) => (
                      <div key={`${block.id}-${block.start}`} className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-3 rounded-[8px] border border-[var(--life-neutral-200)] bg-[var(--life-neutral-020)] px-3 py-1.5">
                          <span className="text-xs text-[var(--life-neutral-850)] truncate">
                            {block.broken && <span className="font-semibold text-[#9a3412]">Marker damaged - </span>}
                            {block.className
                              ? `Class .${block.className} (add to a ${block.appliesTo ?? "block"})`
                              : block.appliesTo === "course"
                                ? `${courseScopeLabel(block.component)} - applies to every instance`
                                : block.scope === "component"
                                ? `Component: ${block.component}`
                                : "Course-wide"}{" "}
                            (framework {block.fw}) - {block.css.trim().slice(0, 60)}
                          </span>
                          {block.broken ? (
                            <span className="flex shrink-0 gap-1.5">
                              <button
                                type="button"
                                className="life-btn life-btn--ghost life-btn--sm"
                                aria-label={`Remove marker only for AI CSS block ${block.id}`}
                                onClick={() => handleRemoveMarkerOnly(block.id)}
                              >
                                Remove marker only
                              </button>
                              <button
                                type="button"
                                className="life-btn life-btn--ghost life-btn--sm"
                                aria-label={`Remove AI CSS block ${block.id}`}
                                onClick={() => setPendingRemovalId(block.id)}
                              >
                                Remove block
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="life-btn life-btn--ghost life-btn--sm"
                              aria-label={`Remove AI CSS block ${block.id}`}
                              onClick={() => handleRemoveStylingBlock(block.id)}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                        {block.broken && pendingRemoval?.id === block.id && (
                          <div role="alert" className="rounded-[8px] border border-[#fed7aa] bg-[#fff7ed] px-3 py-2 flex flex-col gap-2">
                            <p className="text-xs font-semibold text-[#9a3412]">This CSS will be removed (the end marker is missing, so the extent is a best guess):</p>
                            <pre className="text-xs bg-white border border-[var(--life-neutral-200)] rounded-[8px] p-2 max-h-40 overflow-auto whitespace-pre-wrap">{block.css || "(empty)"}</pre>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                className="life-btn life-btn--primary life-btn--sm"
                                onClick={() => {
                                  handleRemoveStylingBlock(block.id);
                                  setPendingRemovalId(null);
                                }}
                              >
                                Remove block
                              </button>
                              <button type="button" className="life-btn life-btn--ghost life-btn--sm" onClick={() => setPendingRemovalId(null)}>
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {showStylingHelp && courseId && (
              <StylingHelpPanel
                courseId={courseId}
                currentCss={customCss}
                onClose={() => setShowStylingHelp(false)}
                onInsertCss={handleInsertStylingCss}
                onOpenSetting={(panel) => {
                  setShowStylingHelp(false);
                  (onRequestNavigation ?? onNavigationRequest)?.(panel);
                }}
              />
            )}

            <div className="flex items-start gap-2.5 rounded-lg bg-[#fff7ed] border border-[#fed7aa] px-4 py-3">
              <span className="text-base leading-none mt-0.5" aria-hidden="true">💡</span>
              <p className="text-sm text-[#9a3412] leading-snug">
                <span className="font-semibold">Tip:</span> Use custom CSS with caution. Custom styles may be affected by future framework updates, especially when underlying class names or component structures change. Review and validate custom styling after major platform upgrades.
              </p>
            </div>
          </div>

          <SaveStatusToast toast={toast} onDismiss={() => setToast(null)} autoHideMs={3500} />

          <UnsavedChangesModal
            isOpen={showConfirmModal}
            isSaving={isSaving}
            onDiscard={handleDiscard}
            onSave={handleSave}
            onClose={clearPendingNavigation}
            stayLabel="Stay"
            onStay={clearPendingNavigation}
          />
        </>
      )}
      </div>
      </div>
    </div>
  );
}
