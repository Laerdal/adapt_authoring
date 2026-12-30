import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import CommonCourseTopBarRow from "../components/course/CommonCourseTopBarRow";
import { ensureCoursePreview, ensurePreviewEditEnabledForCourse, getCourseBootstrapData, publishCoursePackage, seedMissingCourseDefaults } from "../api/adaptAuthoring";
import { getUserRole, useAuth } from "../context/AuthContext";
import { usePageLoader } from "../hooks";
import { UnsavedChangesModal } from "./setup/unsavedChangesModal";
import ExportMenu, { ExportStatusPopup } from "../components/importExport/Export";
import { runExportSourceAction } from "../helpers/importExportHelper";
import PublishMenuButton from "../components/publish/PublishMenuButton";
import PublishCourseDialog, { type PublishCoursePhase } from "../components/publish/PublishCourseDialog";
import ExportPwaDialog from "../components/publish/ExportPwaDialog";
import { usePwaExport } from "../hooks/usePwaExport";
import ErrorDialog from "../components/common/ErrorDialog";

type DeviceMode = "desktop" | "tablet" | "mobile";
type QuickEditGuardMode = "leave-preview" | "course-navigation";

const deviceButtonBase = "h-full w-9 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer";
const ICON_BASE = "/new/assets/icons";

function MaskIcon({ file, className }: { file: string; className?: string }) {
  const iconPath = `${ICON_BASE}/${file}`;
  return (
    <span
      aria-hidden="true"
      className={className ?? "block w-[18px] h-[18px] shrink-0 bg-current"}
      style={{
        WebkitMaskImage: `url(${iconPath})`,
        maskImage: `url(${iconPath})`,
        WebkitMaskRepeat: "no-repeat",
        maskRepeat: "no-repeat",
        WebkitMaskPosition: "center",
        maskPosition: "center",
        WebkitMaskSize: "contain",
        maskSize: "contain",
      }}
    />
  );
}

export default function CoursePreviewPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const userRole = getUserRole(user);
  const canUseExport = userRole === "Super Admin";

  const [courseTitle, setCourseTitle] = useState("Untitled Course");
  const [courseDescription, setCourseDescription] = useState("");
  const [themeName, setThemeName] = useState("");
  const [menuName, setMenuName] = useState("");
  const [deviceMode, setDeviceMode] = useState<DeviceMode>("desktop");
  const [fullscreen, setFullscreen] = useState(false);
  const [quickEditEnabled, setQuickEditEnabled] = useState(false);
  const [quickEditDirty, setQuickEditDirty] = useState(false);
  const [quickEditSaving, setQuickEditSaving] = useState(false);
  const [quickEditAvailable, setQuickEditAvailable] = useState(false);
  const [currentPreviewPageId, setCurrentPreviewPageId] = useState<string | null>(null);
  const [fullscreenPageId, setFullscreenPageId] = useState<string | null>(null);
  const [showUnsavedChangesModal, setShowUnsavedChangesModal] = useState(false);
  const previewFrameRef = useRef<HTMLIFrameElement | null>(null);
  const fullscreenFrameRef = useRef<HTMLIFrameElement | null>(null);
  const pendingGuardedActionRef = useRef<(() => void) | null>(null);
  const runPendingActionAfterSaveRef = useRef(false);
  const pendingGuardModeRef = useRef<QuickEditGuardMode | null>(null);
  // Track when the one-shot defaults seed has resolved so the iframe waits for
  // the possibly-issued PUT to complete before the framework loads course.json.
  const [defaultsReady, setDefaultsReady] = useState(false);
  const [previewState, setPreviewState] = useState<"preparing" | "ready" | "error">("preparing");
  const [exportingSource, setExportingSource] = useState(false);
  const [exportPopup, setExportPopup] = useState<{ status: "processing" | "success" | "error"; message: string } | null>(null);
  const [publishDialogPhase, setPublishDialogPhase] = useState<PublishCoursePhase | null>(null);
  const [publishResult, setPublishResult] = useState<{ zipName?: string; downloadUrl?: string; message?: string }>({});
  const pwaExport = usePwaExport(id);

  usePageLoader(false);

  useEffect(() => {
    if (!exportPopup || (exportPopup.status !== "success" && exportPopup.status !== "error")) return;
    const timer = window.setTimeout(() => setExportPopup(null), 3200);
    return () => window.clearTimeout(timer);
  }, [exportPopup]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;

    (async () => {
      try {
        const data = await getCourseBootstrapData(id);
        if (cancelled) return;
        setCourseTitle(data.displayTitle || data.title || "Untitled Course");
        setCourseDescription(data.description || "");
        setThemeName(data.themeName || "");
        setMenuName(data.menuName || "");
        setDefaultsReady(true);
      } catch {
        if (cancelled) return;
        setCourseTitle("Untitled Course");
        setCourseDescription("");
        setThemeName("");
        setMenuName("");
        setDefaultsReady(true);
      }
    })();

    // Heal older courses (or courses freshly created via the minimal
    // POST /api/courses flow) whose top-level fields the Adapt runtime
    // dereferences — `_buttons`, `_globals`, `themeVariables._components`, … —
    // are absent or empty. This is intentionally best-effort and intentionally
    // does not block preview rendering because the preview can start before the
    // schema defaults finish patching the course document.
    void (async () => {
      try {
        await seedMissingCourseDefaults(id);
      } catch {
        /* seeding is best-effort */
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [id]);

  // Ensure a render shell exists before loading the preview. On a never-built course
  // this builds the shell once (matching its current fingerprint); otherwise it is an
  // instant cache hit. Prevents the blank/"unavailable" state on first preview.
  // `retryToken` lets the "Try again" button re-run this with force=true without
  // touching the fingerprint-cache fast path used on every normal load.
  const [retryToken, setRetryToken] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [previewErrorMessage, setPreviewErrorMessage] = useState("");
  const [previewErrorDialogDismissed, setPreviewErrorDialogDismissed] = useState(false);
  const pageLoading = !!id && previewState === "preparing" && !previewErrorMessage;

  usePageLoader(pageLoading);

  useEffect(() => {
    const tenantId = user?._tenantId;
    if (!id || !tenantId || !defaultsReady) return;
    let cancelled = false;
    const force = retryToken > 0;
    setPreviewState("preparing");
    setPreviewErrorMessage("");
    setPreviewErrorDialogDismissed(false);
    (async () => {
      try {
        await ensurePreviewEditEnabledForCourse(id);
        if (cancelled) return;
        const result = await ensureCoursePreview(tenantId, id, force);
        if (cancelled) return;
        setPreviewState(result?.success ? "ready" : "error");
        if (!result?.success) setPreviewErrorMessage(result?.message || "");
      } catch (err) {
        if (cancelled) return;
        setPreviewState("error");
        setPreviewErrorMessage(err instanceof Error ? err.message : "");
      } finally {
        if (!cancelled) setRetrying(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [defaultsReady, id, user?._tenantId, retryToken]);

  const retryPreview = useCallback(() => {
    setRetrying(true);
    setPreviewErrorDialogDismissed(false);
    setRetryToken((n) => n + 1);
  }, []);

  const closePreviewErrorDialog = useCallback(() => {
    setPreviewErrorDialogDismissed(true);
    if (window.history.length > 1) {
      navigate(-1);
      return;
    }
    navigate(id ? `/course/${id}/setup` : "/");
  }, [id, navigate]);


  const pageId = (params.get("pageId") || "").trim();

  const previewUrl = useMemo(() => {
    if (!id || !user?._tenantId || !defaultsReady || previewState !== "ready") return "";
    const baseUrl = `/studio/${user._tenantId}/${id}/?embedded=1`;
    return pageId
      ? `${baseUrl}&_cs=${Date.now()}#/id/${pageId}`
      : `${baseUrl}&_cs=${Date.now()}`;
  }, [id, pageId, user?._tenantId, defaultsReady, previewState]);

  const fullscreenPreviewUrl = useMemo(() => {
    if (!previewUrl || !fullscreenPageId) return previewUrl;
    return `${previewUrl.split("#")[0]}#/id/${fullscreenPageId}`;
  }, [fullscreenPageId, previewUrl]);

  const frameSizeClass = useMemo(() => {
    if (deviceMode === "mobile") return "w-[390px]";
    if (deviceMode === "tablet") return "w-[820px]";
    return "w-full";
  }, [deviceMode]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const activePageId =
        getFramePageId(fullscreenFrameRef.current) ?? currentPreviewPageId;
      if (activePageId) {
        sendPreviewEditCommand("adapt-preview-edit:navigate-to-page", activePageId);
      }
      setFullscreenPageId(null);
      setFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  const sendPreviewEditCommand = (type: string, pageId?: string | null) => {
    previewFrameRef.current?.contentWindow?.postMessage({ type, pageId }, window.location.origin);
  };

  const getFramePageId = (frame: HTMLIFrameElement | null) => {
    try {
      const match = frame?.contentWindow?.location.hash.match(/^#\/id\/([^/?]+)/);
      return match?.[1] ?? null;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent<{ type?: string; canEditText?: boolean; pageId?: string | null }>) => {
      const isNormalPreview = event.source === previewFrameRef.current?.contentWindow;
      const isFullscreenPreview = event.source === fullscreenFrameRef.current?.contentWindow;
      if (event.origin !== window.location.origin || (!isNormalPreview && !isFullscreenPreview)) return;
      switch (event.data?.type) {
        case "adapt-preview-edit:text-only-route":
          if (isNormalPreview) setQuickEditAvailable(event.data.canEditText === true);
          setCurrentPreviewPageId(event.data.canEditText ? event.data.pageId ?? null : null);
          break;
        case "adapt-preview-edit:text-only-dirty":
          setQuickEditDirty(true);
          break;
        case "adapt-preview-edit:text-only-saved":
          setQuickEditDirty(false);
          setQuickEditSaving(false);
          if (runPendingActionAfterSaveRef.current) {
            runPendingActionAfterSaveRef.current = false;
            setQuickEditEnabled(false);
            setShowUnsavedChangesModal(false);
            const action = pendingGuardedActionRef.current;
            pendingGuardedActionRef.current = null;
            pendingGuardModeRef.current = null;
            action?.();
          }
          break;
        case "adapt-preview-edit:text-only-save-failed":
          setQuickEditSaving(false);
          runPendingActionAfterSaveRef.current = false;
          break;
        case "adapt-preview-edit:text-only-disabled":
          setQuickEditEnabled(false);
          setQuickEditDirty(false);
          setQuickEditSaving(false);
          break;
        case "adapt-preview-edit:text-only-navigation-blocked":
          pendingGuardedActionRef.current = () => {
            sendPreviewEditCommand("adapt-preview-edit:text-only-continue-navigation");
          };
          pendingGuardModeRef.current = "course-navigation";
          setShowUnsavedChangesModal(true);
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!previewUrl || quickEditAvailable) return;
    let attempts = 0;
    let retryId: number | undefined;

    const requestRouteState = () => {
      sendPreviewEditCommand("adapt-preview-edit:text-only-route-request");
      attempts += 1;
      if (attempts < 10) {
        retryId = window.setTimeout(requestRouteState, 500);
      }
    };

    requestRouteState();
    return () => {
      if (retryId !== undefined) window.clearTimeout(retryId);
    };
  }, [previewUrl, quickEditAvailable]);

  const startQuickEdit = () => {
    if (!quickEditAvailable) return;
    setQuickEditEnabled(true);
    setQuickEditDirty(false);
    sendPreviewEditCommand("adapt-preview-edit:text-only-enable");
  };

  const saveQuickEdit = () => {
    if (!quickEditDirty || quickEditSaving) return;
    setQuickEditSaving(true);
    sendPreviewEditCommand("adapt-preview-edit:text-only-save");
  };

  const runPendingGuardedAction = () => {
    const action = pendingGuardedActionRef.current;
    pendingGuardedActionRef.current = null;
    pendingGuardModeRef.current = null;
    setShowUnsavedChangesModal(false);
    action?.();
  };

  const runWithQuickEditGuard = (action: () => void) => {
    if (quickEditEnabled && quickEditDirty) {
      pendingGuardedActionRef.current = action;
      pendingGuardModeRef.current = "leave-preview";
      setShowUnsavedChangesModal(true);
      return;
    }
    if (quickEditEnabled) {
      setQuickEditEnabled(false);
      sendPreviewEditCommand("adapt-preview-edit:text-only-disable");
    }
    action();
  };

  const saveAndRunPendingAction = () => {
    if (!pendingGuardedActionRef.current || quickEditSaving) return;
    runPendingActionAfterSaveRef.current = true;
    saveQuickEdit();
  };

  const discardAndRunPendingAction = () => {
    runPendingActionAfterSaveRef.current = false;
    setQuickEditEnabled(false);
    if (pendingGuardModeRef.current !== "course-navigation") {
      sendPreviewEditCommand("adapt-preview-edit:text-only-discard");
    }
    setQuickEditDirty(false);
    runPendingGuardedAction();
  };

  const cancelGuardedAction = () => {
    runPendingActionAfterSaveRef.current = false;
    pendingGuardedActionRef.current = null;
    pendingGuardModeRef.current = null;
    setShowUnsavedChangesModal(false);
  };

  const finishQuickEdit = () => {
    if (quickEditDirty) {
      pendingGuardedActionRef.current = () => {
        sendPreviewEditCommand("adapt-preview-edit:text-only-disable");
        setQuickEditEnabled(false);
      };
      pendingGuardModeRef.current = "leave-preview";
      setShowUnsavedChangesModal(true);
      return;
    }
    setQuickEditEnabled(false);
    sendPreviewEditCommand("adapt-preview-edit:text-only-disable");
  };

  const handleExportSource = () => {
    if (!canUseExport) return;
    runWithQuickEditGuard(() => {
      void runExportSourceAction({
        exportingSource,
        tenantId: user?._tenantId,
        courseId: id ?? "",
        setExportingSource,
        onProcessingStart: () => {
          setExportPopup({ status: "processing", message: "Preparing course source export…" });
        },
        onDownloadStarted: () => {
          setExportPopup({ status: "success", message: "Course source exported successfully" });
        },
        onUnavailable: () => {
          setExportPopup({ status: "error", message: "Course export is not available right now." });
        },
        onError: (message) => {
          setExportPopup({ status: "error", message: `Unable to export source. ${message}` });
        },
      });
    });
  };

  const openExportPdfPanel = () => {
    if (!canUseExport) return;
    runWithQuickEditGuard(() => {
      setExportPopup(null);
      navigate(`/course/${id}/setup?panel=export-pdf`);
    });
  };

  function openPublishDialog() {
    setPublishResult({});
    setPublishDialogPhase("confirm");
  }

  function closePublishDialog() {
    setPublishDialogPhase(null);
  }

  async function handleConfirmPublish() {
    const tenantId = user?._tenantId;
    if (!id || !tenantId) {
      setPublishResult({ message: "No course or tenant context available." });
      setPublishDialogPhase("error");
      return;
    }
    setPublishDialogPhase("running");
    try {
      const result = await publishCoursePackage(tenantId, id);
      if (result.success) {
        setPublishResult({ zipName: result.zipName, downloadUrl: result.downloadUrl });
        setPublishDialogPhase("success");
      } else {
        setPublishResult({ message: result.message });
        setPublishDialogPhase("error");
      }
    } catch (err) {
      setPublishResult({ message: err instanceof Error ? err.message : "Publish failed." });
      setPublishDialogPhase("error");
    }
  }

  return (
    <div className="flex flex-col h-screen bg-[var(--life-neutral-020)] overflow-hidden">
      <CommonCourseTopBarRow
        courseTitle={courseTitle}
        loginName={user?.username || user?.email || "Not signed in"}
        activeNav="preview"
        onBack={() => runWithQuickEditGuard(() => window.history.length > 1 ? navigate(-1) : navigate("/"))}
        onHome={() => runWithQuickEditGuard(() => navigate("/"))}
        onOpenCourseSettings={() => runWithQuickEditGuard(() => navigate(`/course/${id}/setup`))}
        onOpenStoryboard={() => runWithQuickEditGuard(() => navigate(`/course/${id}/setup?panel=storyboarding`))}
        onOpenEditor={() => runWithQuickEditGuard(() => navigate(`/course/${id}`, { state: { title: courseTitle, description: courseDescription, theme: themeName, menu: menuName, pageId: currentPreviewPageId ?? (pageId || undefined) } }))}
        onOpenPreview={() => undefined}
        previewDisabled={!id || !user?._tenantId}
        previewMode="button"
      />

      <div className="h-[56px] bg-white border-b border-[var(--life-neutral-200)] flex items-center px-4 md:px-6 shrink-0">
        <div className="ml-auto flex items-center gap-3">
          <div className="h-9 inline-flex items-center gap-1 p-[2px] rounded-[8px] border border-[var(--life-neutral-200)] bg-[#f3f6f9]">
            {(["desktop", "tablet", "mobile"] as const).map((mode) => {
              const active = mode === deviceMode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setDeviceMode(mode)}
                  disabled={quickEditEnabled}
                  aria-label={`Switch to ${mode} preview`}
                  title={quickEditEnabled ? "Preview size is locked during Quick Edit" : `Switch to ${mode} preview`}
                  className={`${deviceButtonBase} ${active ? "bg-[var(--life-primary-500)] text-white" : "text-[var(--life-neutral-850)] enabled:hover:bg-white active:bg-[var(--life-primary-100)]"} disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent`}
                >
                  <MaskIcon file={`${mode}-icon.svg`} className="block w-4 h-4 shrink-0 bg-current" />
                </button>
              );
            })}
          </div>

          {!quickEditEnabled ? (
            <button
              type="button"
              onClick={startQuickEdit}
              disabled={!quickEditAvailable || deviceMode !== "desktop"}
              title={
                deviceMode !== "desktop"
                  ? "Quick Edit is available in desktop preview only"
                  : quickEditAvailable
                    ? "Edit text on this page"
                    : "Open a course page to edit text"
              }
              className="h-9 px-4 rounded-[8px] border border-[var(--life-neutral-200)] bg-white text-[var(--life-neutral-850)] text-[13px] font-bold enabled:hover:bg-[var(--life-neutral-020)] enabled:hover:border-[#c4cfda] active:bg-[var(--life-neutral-100)] transition-colors cursor-pointer inline-flex items-center disabled:bg-[var(--life-neutral-100)] disabled:text-[var(--life-neutral-400)] disabled:cursor-not-allowed disabled:hover:bg-[var(--life-neutral-100)] disabled:hover:border-[var(--life-neutral-200)]"
            >
              Quick Edit
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={saveQuickEdit}
                disabled={!quickEditDirty || quickEditSaving}
                className="h-9 px-4 rounded-[8px] bg-[var(--life-primary-500)] text-white text-[13px] font-bold enabled:hover:bg-[var(--life-primary-700)] transition-colors cursor-pointer inline-flex items-center disabled:bg-[var(--life-neutral-100)] disabled:text-[var(--life-neutral-400)] disabled:cursor-not-allowed"
              >
                {quickEditSaving ? "Saving..." : "Save"}
              </button>
              <button
                type="button"
                onClick={finishQuickEdit}
                className="h-9 px-4 rounded-[8px] border border-[var(--life-neutral-200)] bg-white text-[var(--life-neutral-700)] text-[13px] font-bold hover:bg-[var(--life-neutral-020)] hover:border-[#c4cfda] transition-colors cursor-pointer inline-flex items-center"
              >
                 Exit Editing
              </button>
            </>
          )}

          {canUseExport && (
            <span title={quickEditEnabled ? "Export is disabled during Quick Edit" : undefined}>
              <ExportMenu
                disabled={!id || !user?._tenantId || quickEditEnabled}
                exportSourceLoading={exportingSource}
                onExportSource={handleExportSource}
                onExportPdf={openExportPdfPanel}
              />
            </span>
          )}

          <PublishMenuButton
            disabled={quickEditEnabled}
            onSelectPreflight={() => runWithQuickEditGuard(() => navigate(`/course/${id}/setup?panel=publish`))}
            onSelectPublish={() => runWithQuickEditGuard(openPublishDialog)}
            onSelectPublishToKnowledgeHub={() => runWithQuickEditGuard(() => navigate(`/course/${id}/setup?panel=publish-knowledge-hub`))}
            onSelectExportPwa={() => runWithQuickEditGuard(pwaExport.open)}
          />
        </div>
      </div>

      <main className="flex-1 overflow-auto bg-[#e9edf2] p-2">
        {!previewUrl ? (
          // Four distinct states share the empty-preview slot:
          //   1. "unavailable"  — no `id` in the URL, no tenant on the user, or the
          //      Studio render-shell build failed (`previewState === "error"`).
          //      Nothing to preview, and no amount of waiting will make it appear.
          //   2. "preparing"    — id + tenant are known but `defaultsReady` is still
          //      false while `seedMissingCourseDefaults` runs, or the Studio shell is
          //      still building on a cache miss. Showing "unavailable" here would
          //      mis-communicate a transient state.
          //   3. (implicit)     — once both flip ready, `previewUrl` is built and the
          //      iframe branch below renders instead.
          <div className="h-full flex flex-col items-center justify-center gap-3 text-sm text-[var(--life-neutral-600)]">
            <span>
              {(!id || !user?._tenantId || previewState === "error")
                ? "Preview is unavailable for this course."
                : "Preparing preview…"}
            </span>
            {previewState === "error" && id && user?._tenantId && (
              <button
                type="button"
                onClick={retryPreview}
                disabled={retrying}
                className="h-9 px-4 rounded-[8px] bg-[var(--life-primary-500)] text-white text-[13px] font-bold enabled:hover:bg-[var(--life-primary-700)] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {retrying ? "Generating preview…" : "Try again"}
              </button>
            )}
          </div>
        ) : (
          <div className="relative h-full w-full flex justify-center">
            <div className={`${frameSizeClass} h-full bg-white rounded-[10px] overflow-hidden shadow-[0_8px_30px_rgba(15,41,52,0.14)]`}>
              <iframe
                ref={previewFrameRef}
                title="Course Preview"
                src={previewUrl}
                onLoad={() => {
                  setQuickEditAvailable(false);
                  setCurrentPreviewPageId(null);
                  sendPreviewEditCommand("adapt-preview-edit:text-only-available");
                  sendPreviewEditCommand("adapt-preview-edit:text-only-route-request");
                  if (quickEditEnabled) sendPreviewEditCommand("adapt-preview-edit:text-only-enable");
                }}
                className="w-full h-full border-0"
              />
            </div>
            <button
              type="button"
              disabled={quickEditEnabled}
              onClick={() => {
                if (quickEditEnabled) return;
                setFullscreenPageId(
                  getFramePageId(previewFrameRef.current) ?? currentPreviewPageId
                );
                setFullscreen(true);
              }}
              aria-label="Open fullscreen preview"
              title={quickEditEnabled ? "Fullscreen is disabled during Quick Edit" : "Open fullscreen"}
              className="absolute right-0 top-0 z-10 -translate-y-[32%] translate-x-[10%] p-1.5 rounded-lg border border-[var(--life-neutral-100)] bg-white text-[var(--life-neutral-600)] shadow-sm enabled:hover:text-[var(--life-primary-500)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:text-[var(--life-neutral-600)]"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" /><line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            </button>
          </div>
        )}
      </main>

      {fullscreen && previewUrl && (
        <div className="fixed inset-0 z-50 bg-white">
          <iframe
            ref={fullscreenFrameRef}
            title="Fullscreen Course Preview"
            src={fullscreenPreviewUrl}
            className="block h-full w-full border-0"
          />
          <button
            type="button"
            onClick={() => {
              const activePageId =
                getFramePageId(fullscreenFrameRef.current) ?? currentPreviewPageId;
              if (activePageId) {
                sendPreviewEditCommand(
                  "adapt-preview-edit:navigate-to-page",
                  activePageId
                );
              }
              setFullscreenPageId(null);
              setFullscreen(false);
            }}
            aria-label="Close fullscreen preview"
            title="Close fullscreen"
            className="absolute right-0 top-0 z-10 p-1 rounded-md border border-[var(--life-neutral-100)] bg-white/95 text-[var(--life-neutral-700)] shadow-md hover:bg-white hover:text-[var(--life-neutral-850)] transition-colors cursor-pointer"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

      <UnsavedChangesModal
        isOpen={showUnsavedChangesModal}
        isSaving={quickEditSaving}
        onDiscard={discardAndRunPendingAction}
        onSave={saveAndRunPendingAction}
        onClose={cancelGuardedAction}
        title="Unsaved Quick Edit Changes"
        message="Save your Quick Edit changes before leaving Preview?"
        discardLabel="Discard"
        saveLabel="Save"
      />
      {exportPopup && <ExportStatusPopup status={exportPopup.status} message={exportPopup.message} />}

      <ErrorDialog
        open={previewState === "error" && !previewErrorDialogDismissed}
        title="Error"
        message="Error generating preview, please contact an administrator."
        debugDetails={previewErrorMessage}
        onClose={closePreviewErrorDialog}
      />

      {pwaExport.state.phase && (
        <ExportPwaDialog state={pwaExport.state} courseTitle={courseTitle} onConfirm={pwaExport.start} onClose={pwaExport.close} onRecheck={pwaExport.recheck} onAcknowledge={pwaExport.acknowledge} onRetryPublish={pwaExport.retryPublish} onGoToIssue={(target) => { pwaExport.close(); runWithQuickEditGuard(() => navigate(`/course/${id}`, { state: { title: courseTitle, description: courseDescription, theme: themeName, menu: menuName, pageId: target.pageId, articleId: target.articleId, blockId: target.blockId, componentId: target.componentId } })); }} />
      )}

      {publishDialogPhase && (
        <PublishCourseDialog
          phase={publishDialogPhase}
          courseTitle={courseTitle}
          zipName={publishResult.zipName}
          downloadUrl={publishResult.downloadUrl}
          errorMessage={publishResult.message}
          onConfirm={() => void handleConfirmPublish()}
          onClose={closePublishDialog}
        />
      )}
    </div>
  );
}
