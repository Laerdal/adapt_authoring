// "Publish to KH" settings page (Publish ▾ → Publish to KH — "Deploy to Knowledge Hub").
// The course creator reviews/edits the metadata Knowledge Hub needs — prefilled
// from the course where possible, manual fields alongside — then publishes.
// Registered like the Preflight Validator: SetupPage panel id "publish-knowledge-hub",
// deep link `?panel=publish-knowledge-hub`. Metadata is stored in the course config
// (`_knowledgeHub`); see api/knowledgeHub.ts. Errors use the shared
// ExportStatusPopup (error dialog / toast) like Export does. No automatic retry:
// Publish only runs when the user clicks it.

import { useEffect, useRef, useState } from "react";
import { Calendar, Check, Copy, Loader2 } from "lucide-react";
import { SaveChangesButton } from "./SaveChangesButton";
import AssetPickerModal from "../../components/common/AssetPickerModal";
import { ExportStatusPopup } from "../../components/importExport/Export";
import {
  KNOWLEDGE_HUB_COURSE_TYPES,
  KNOWLEDGE_HUB_DEFAULT_VALUES,
  KNOWLEDGE_HUB_LANGUAGES,
  KNOWLEDGE_HUB_SERVICE_TYPE_OPTIONS,
  KNOWLEDGE_HUB_SIMULATORS,
  KNOWLEDGE_HUB_VISIBILITY_OPTIONS,
  generateKnowledgeHubCourseCode,
  getKnowledgeHubProgress,
  getKnowledgeHubStatus,
  KNOWLEDGE_HUB_FIELD_LABELS,
  loadKnowledgeHubSettings,
  prepareKnowledgeHubPackage,
  publishToKnowledgeHub,
  saveKnowledgeHubSettings,
  validateKnowledgeHubForm,
  type KnowledgeHubPublishMode,
  type KnowledgeHubFieldErrors,
  type KnowledgeHubFormValues,
  type KnowledgeHubPreparedPackage,
  type KnowledgeHubStatus,
} from "../../api/knowledgeHub";

interface PublishToKnowledgeHubPageProps {
  courseId: string;
  courseTitle?: string;
  onNavigationRequest?: (target: string) => void;
}

type LogLine = { key: string; time: string; level: "info" | "success" | "warning" | "error" | "running"; message: string };
// What Knowledge Hub answered to the upload, shown in a dialog for both success and failure.
type KhResponseDialog = { ok: boolean; title: string; message: string; response: unknown } | null;

function KnowledgeHubResponsePopup({ dialog, onClose }: { dialog: NonNullable<KhResponseDialog>; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  const text = dialog.response === undefined || dialog.response === null || dialog.response === "" ? "(empty response)" : typeof dialog.response === "string" ? dialog.response : JSON.stringify(dialog.response, null, 2);
  async function copyResponse() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API unavailable (e.g. insecure context): fall back to a temporary textarea.
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
      } finally {
        document.body.removeChild(area);
      }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" className="bg-white rounded-2xl shadow-xl w-full max-w-lg flex flex-col overflow-hidden">
        <div className="px-6 pt-6 pb-4 flex flex-col gap-3">
          <h2 className={`font-semibold text-base ${dialog.ok ? "text-[#15803d]" : "text-[var(--life-error-500)]"}`}>{dialog.title}</h2>
          <p className="text-sm text-[var(--life-neutral-600)] break-words">{dialog.message}</p>
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-[var(--life-neutral-700)]">Knowledge Hub response</div>
            <button
              type="button"
              onClick={copyResponse}
              aria-label={copied ? "Response copied" : "Copy response to clipboard"}
              title={copied ? "Copied" : "Copy to clipboard"}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--life-neutral-600)] hover:bg-[var(--life-neutral-050)] hover:text-[var(--life-neutral-850)] cursor-pointer"
            >
              {copied ? <Check className="h-4 w-4 text-[#16a34a]" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>
          <pre className="max-h-64 overflow-auto rounded-lg border border-[var(--life-neutral-100)] bg-[var(--life-neutral-020)] p-3 text-xs leading-relaxed text-[var(--life-neutral-700)] whitespace-pre-wrap break-words">{text}</pre>
        </div>
        <div className="flex justify-end px-6 py-4 border-t border-[var(--life-neutral-100)]">
          <button type="button" onClick={onClose} className="px-5 py-2 text-sm font-semibold text-white bg-[var(--life-primary-500)] hover:bg-[var(--life-primary-600)] rounded-lg cursor-pointer">OK</button>
        </div>
      </div>
    </div>
  );
}

type Popup = { status: "processing" | "success" | "error"; message: string } | null;
type Field = keyof KnowledgeHubFormValues;

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-[var(--life-neutral-100)] bg-white overflow-hidden">
      <div className="px-5 py-4 border-b border-[var(--life-neutral-050)]">
        <h3 className="text-sm font-semibold text-[var(--life-neutral-850)]">{title}</h3>
        {description && <p className="text-xs text-[var(--life-neutral-600)] mt-1 leading-relaxed">{description}</p>}
      </div>
      <div className="px-5 py-5 flex flex-col gap-4">{children}</div>
    </div>
  );
}

function FieldShell({
  label, required, hint, error, children,
}: { label: string; required?: boolean; hint?: React.ReactNode; error?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-sm font-semibold text-[var(--life-base-black)]">
        {label}{required && <span className="text-[var(--life-error-500)]"> *</span>}
      </label>
      {children}
      {error ? (
        <p className="text-[11px] text-[var(--life-error-500)] leading-snug">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-[var(--life-neutral-600)] leading-snug">{hint}</p>
      ) : null}
    </div>
  );
}

const isoToDisplay = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso;
};

// Date as typed text (DD-MM-YYYY) with a calendar button on the right. The value kept in the form is
// ISO (YYYY-MM-DD) when valid; anything else is kept as typed so validation can report it.
function DateField({ value, onChange, invalid }: { value: string; onChange: (v: string) => void; invalid?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const pickerRef = useRef<HTMLInputElement>(null);

  const commit = (text: string) => {
    const t = text.trim();
    const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(t);
    if (m) {
      const iso = `${m[3]}-${m[2]}-${m[1]}`;
      const d = new Date(`${iso}T00:00:00`);
      if (!Number.isNaN(d.getTime()) && d.getDate() === Number(m[1])) return onChange(iso);
    }
    onChange(t);
  };

  return (
    <div className={`life-field relative ${invalid ? "!border-[var(--life-critical-500)]" : ""}`}>
      <input
        type="text"
        inputMode="numeric"
        placeholder="DD-MM-YYYY"
        maxLength={10}
        value={draft ?? isoToDisplay(value)}
        onChange={(e) => {
          setDraft(e.target.value);
          if (/^\d{2}-\d{2}-\d{4}$/.test(e.target.value)) commit(e.target.value);
        }}
        onBlur={() => {
          if (draft !== null) commit(draft);
          setDraft(null);
        }}
        aria-invalid={invalid}
        className="flex-1 min-w-0 bg-transparent outline-none"
      />
      <button
        type="button"
        aria-label="Open calendar"
        onClick={() => pickerRef.current?.showPicker?.()}
        className="shrink-0 text-[var(--life-neutral-600)] hover:text-[var(--life-neutral-850)]"
      >
        <Calendar size={16} aria-hidden="true" />
      </button>
      <input
        ref={pickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ""}
        onChange={(e) => {
          setDraft(null);
          onChange(e.target.value);
        }}
        className="absolute left-0 bottom-0 w-full h-0 opacity-0 pointer-events-none"
      />
    </div>
  );
}

// "0 - Free, 1 - …" list shown under a numeric dropdown so the numbers are self-explanatory.
const optionLegend = (options: ReadonlyArray<{ value: string; meaning: string }>) =>
  options.map((o) => `${o.value} - ${o.meaning}`).join(", ");

export function PublishToKnowledgeHubPage({ courseId }: PublishToKnowledgeHubPageProps) {
  const [values, setValues] = useState<KnowledgeHubFormValues>(KNOWLEDGE_HUB_DEFAULT_VALUES);
  const [courseImageId, setCourseImageId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [errors, setErrors] = useState<KnowledgeHubFieldErrors>({});
  const [status, setStatus] = useState<KnowledgeHubStatus | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"save" | "verify" | "publish" | null>(null);
  const [verification, setVerification] = useState<KnowledgeHubPreparedPackage | null>(null);
  const [popup, setPopupState] = useState<Popup>(null);
  const [popupSeq, setPopupSeq] = useState(0);
  const [khDialog, setKhDialog] = useState<KhResponseDialog>(null);
  // Every message is a fresh popup, so an error dismissed earlier shows again if it happens again.
  function setPopup(next: Popup) {
    setPopupSeq((n) => n + 1);
    setPopupState(next);
  }
  const [logLines, setLogLines] = useState<LogLine[]>([]);
  const [lastRun, setLastRun] = useState<"verify" | "publish">("verify");
  const logCounter = useRef(0);
  const logBoxRef = useRef<HTMLDivElement>(null);

  // Keep the newest step in view while a run is in progress.
  useEffect(() => {
    const box = logBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [logLines.length]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([loadKnowledgeHubSettings(courseId), getKnowledgeHubStatus()])
      .then(([loaded, hubStatus]) => {
        if (cancelled) return;
        setValues(loaded.values);
        setSavedSnapshot(JSON.stringify(loaded.values));
        setCourseImageId(loaded.heroAssetId);
        setStatus(hubStatus);
      })
      .catch((err) => {
        if (!cancelled) setPopup({ status: "error", message: `Unable to load Knowledge Hub settings. ${err instanceof Error ? err.message : ""}`.trim() });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  useEffect(() => {
    if (!popup || popup.status !== "success") return;
    const timer = window.setTimeout(() => setPopup(null), 3200);
    return () => window.clearTimeout(timer);
  }, [popup]);

  // Already in Knowledge Hub -> every publish is a re-publish of the same course.
  const publishMode: KnowledgeHubPublishMode = values.publishedCourseCode ? "update" : "new";

  function setField<K extends Field>(key: K, value: KnowledgeHubFormValues[K]) {
    // The course code is derived from the title until the course is published; then it is locked.
    setValues((prev) => {
      const next = { ...prev, [key]: value };
      // The code follows the product code and title until the course has been published once; then it stays.
      if ((key === "title" || key === "productCode") && !prev.publishedCourseCode) next.courseCode = generateKnowledgeHubCourseCode(next.title, next.productCode);
      return next;
    });
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  }

  async function handleSave() {
    setBusy("save");
    setPopup({ status: "processing", message: "Saving Knowledge Hub settings…" });
    try {
      await saveKnowledgeHubSettings(courseId, values);
      setSavedSnapshot(JSON.stringify(values));
      setPopup({ status: "success", message: "Knowledge Hub settings saved" });
    } catch (err) {
      setPopup({ status: "error", message: `Unable to save Knowledge Hub settings. ${err instanceof Error ? err.message : ""}`.trim() });
    } finally {
      setBusy(null);
    }
  }

  // Names the fields that need attention, highlights them and scrolls to the first one.
  function reportInvalid(found: KnowledgeHubFieldErrors, action: string) {
    const labels = (Object.keys(found) as Field[]).map((k) => KNOWLEDGE_HUB_FIELD_LABELS[k] ?? k);
    setPopup({ status: "error", message: `Please fill in or correct the following before ${action}: ${labels.join(", ")}.` });
    window.setTimeout(() => {
      (document.querySelector('[aria-invalid="true"]') as HTMLElement | null)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 0);
  }

  const newRunId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  // Local step: shown as running, then finished in place with finishLogLine.
  function startLogLine(message: string): string {
    logCounter.current += 1;
    const key = `local-${logCounter.current}`;
    setLogLines((prev) => [...prev, { key, time: new Date().toLocaleTimeString(), level: "running", message }]);
    return key;
  }

  function finishLogLine(key: string, message: string, level: LogLine["level"] = "success") {
    setLogLines((prev) => prev.map((l) => (l.key === key ? { ...l, level, message } : l)));
  }

  // An error that the server has not already shown: fails the step still running, or adds a row.
  function failLog(message: string) {
    setLogLines((prev) => {
      if (prev.some((l) => l.level === "error" && l.message === message)) return prev;
      const i = prev.findIndex((l) => l.level === "running");
      if (i >= 0) return prev.map((l, j) => (j === i ? { ...l, level: "error", message } : l));
      logCounter.current += 1;
      return [...prev, { key: `local-${logCounter.current}`, time: new Date().toLocaleTimeString(), level: "error", message }];
    });
  }

  function addLogLine(message: string, level: LogLine["level"] = "info") {
    logCounter.current += 1;
    const key = `local-${logCounter.current}`;
    setLogLines((prev) =>
      // The server already logs its own failures; don't repeat the same message.
      level === "error" && prev.some((l) => l.message === message)
        ? prev
        : [...prev, { key, time: new Date().toLocaleTimeString(), level, message }],
    );
  }

  // Runs `task` while polling the server for its steps, so they appear in the log as they happen.
  async function runWithProgress<T>(runId: string, task: () => Promise<T>): Promise<T> {
    let after = 0;
    let chain: Promise<void> = Promise.resolve();
    const poll = () => {
      chain = chain.then(async () => {
        const entries = await getKnowledgeHubProgress(courseId, after, runId);
        if (!entries.length) return;
        after = entries[entries.length - 1].id;
        setLogLines((prev) => {
          let next = prev;
          for (const e of entries) {
            const line: LogLine = { key: `${runId}-${e.id}`, time: new Date(e.time).toLocaleTimeString(), level: e.level, message: e.message };
            const target = e.replaces ? `${runId}-${e.replaces}` : null;
            // A finished step takes the place of its "running" row, so each step shows once.
            next = target && next.some((l) => l.key === target)
              ? next.map((l) => (l.key === target ? { ...line, key: target } : l))
              : [...next, line];
          }
          return next;
        });
      });
      return chain;
    };
    const timer = window.setInterval(() => void poll(), 600);
    try {
      return await task();
    } finally {
      window.clearInterval(timer);
      await poll();
    }
  }

  // Builds the SCORM package and checks it, the image and the metadata. Nothing is uploaded.
  async function handleVerify() {
    const found = validateKnowledgeHubForm(values, publishMode);
    setErrors(found);
    if (Object.keys(found).length) {
      reportInvalid(found, "verifying the package");
      return;
    }
    setBusy("verify");
    setLastRun("verify");
    setVerification(null);
    setLogLines([]);
    const runId = newRunId();
    try {
      // Only shown when there is something unsaved.
      if (JSON.stringify(values) !== savedSnapshot) {
        const saveKey = startLogLine("Saving Knowledge Hub settings…");
        await saveKnowledgeHubSettings(courseId, values);
        setSavedSnapshot(JSON.stringify(values));
        finishLogLine(saveKey, "Knowledge Hub settings saved.");
      }
      const prepared = await runWithProgress(runId, () => prepareKnowledgeHubPackage(courseId, values, runId, publishMode));
      setVerification(prepared);
      setPopup(
        prepared.ready
          ? { status: "success", message: "Package verified and ready for Knowledge Hub" }
          : { status: "error", message: "The package is not ready for Knowledge Hub. See the verification steps below." },
      );
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "Unable to verify the Knowledge Hub package.";
      failLog(message);
      setPopup({ status: "error", message });
    } finally {
      setBusy(null);
    }
  }

  async function handlePublish() {
    const found = validateKnowledgeHubForm(values, publishMode);
    setErrors(found);
    if (Object.keys(found).length) {
      reportInvalid(found, "publishing to Knowledge Hub");
      return;
    }
    setBusy("publish");
    setLastRun("publish");
    setVerification(null);
    setLogLines([]);
    const runId = newRunId();
    try {
      // Only shown when there is something unsaved.
      if (JSON.stringify(values) !== savedSnapshot) {
        const saveKey = startLogLine("Saving Knowledge Hub settings…");
        await saveKnowledgeHubSettings(courseId, values);
        setSavedSnapshot(JSON.stringify(values));
        finishLogLine(saveKey, "Knowledge Hub settings saved.");
      }
      const published = await runWithProgress(runId, () => publishToKnowledgeHub(courseId, values, runId, publishMode));
      // Remember the Knowledge Hub course code (it stays fixed from now on) and what Knowledge Hub answered.
      const answer = (published as { response?: { body?: Record<string, unknown> }; environment?: string } | undefined);
      const body = answer?.response?.body ?? {};
      const saved: KnowledgeHubFormValues = {
        ...values,
        publishedCourseCode: values.publishedCourseCode || values.courseCode,
        lastPublish: {
          at: new Date().toISOString(),
          environment: answer?.environment ?? "",
          created: typeof body.created === "boolean" ? body.created : undefined,
          imcCourseId: typeof body.imcCourseId === "number" ? body.imcCourseId : undefined,
          imcMediaId: typeof body.imcMediaId === "number" ? body.imcMediaId : undefined,
          sanityDocumentId: typeof body.sanityDocumentId === "string" ? body.sanityDocumentId : undefined,
        },
      };
      await saveKnowledgeHubSettings(courseId, saved);
      setValues(saved);
      setSavedSnapshot(JSON.stringify(saved));
      addLogLine(values.publishedCourseCode ? "Publish details saved." : `Knowledge Hub course code saved: ${saved.publishedCourseCode}`, "success");
      setKhDialog({
        ok: true,
        title: publishMode === "update" ? "Course re-published to Knowledge Hub" : "Course published to Knowledge Hub",
        message: "Knowledge Hub accepted the upload.",
        response: (published as { response?: { status?: number; statusText?: string; body?: unknown } } | undefined)?.response,
      });
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "Publishing to Knowledge Hub failed.";
      failLog(message);
      const details = (err as { details?: { knowledgeHub?: unknown } }).details;
      if (details?.knowledgeHub) setKhDialog({ ok: false, title: "Knowledge Hub rejected the upload", message, response: details.knowledgeHub });
      else setPopup({ status: "error", message });
    } finally {
      setBusy(null);
    }
  }

  const text = (key: Field, props: { placeholder?: string; type?: string; inputMode?: "numeric"; className?: string } = {}) => (
    <input
      type={props.type ?? "text"}
      inputMode={props.inputMode}
      value={String(values[key])}
      placeholder={props.placeholder}
      onChange={(e) => setField(key, e.target.value as never)}
      aria-invalid={!!errors[key]}
      className={`life-field ${props.className ?? ""} ${errors[key] ? "!border-[var(--life-critical-500)]" : ""}`}
    />
  );

  const select = (key: Field, options: ReadonlyArray<string | { value: string; label: string }>, emptyLabel?: string) => (
    <select
      value={String(values[key])}
      onChange={(e) => setField(key, e.target.value as never)}
      aria-invalid={!!errors[key]}
      className={`life-field ${errors[key] ? "!border-[var(--life-critical-500)]" : ""}`}
    >
      {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
      {options.map((o) => {
        const opt = typeof o === "string" ? { value: o, label: o } : o;
        return <option key={opt.value} value={opt.value}>{opt.label}</option>;
      })}
    </select>
  );

  const imageUrl = values.imageAssetId ? `/api/asset/serve/${values.imageAssetId}` : null;
  const dirty = !loading && savedSnapshot !== "" && JSON.stringify(values) !== savedSnapshot;
  const disabled = loading || busy !== null;

  return (
    <div className="max-w-2xl w-full flex flex-col gap-8">
      {/* Common Save — lives in the setup header slot like the other settings pages */}
      <SaveChangesButton dirty={dirty} saving={busy === "save"} disabled={loading || (busy !== null && busy !== "save")} onClick={() => void handleSave()} portalTargetId="setup-save-button-slot" />

      {/* Heading — same layout as the Preflight Validator page */}
      <div>
        <h2 className="text-xl font-semibold text-[var(--life-neutral-850)]">Publish to KH</h2>
        <p className="text-sm text-[var(--life-neutral-600)] mt-1.5 leading-relaxed">
          Review the details below before deploying this course to Knowledge Hub. Fields marked * are required.
        </p>
      </div>

      {status && !status.configured && (
        <div className="rounded-lg border border-[var(--life-neutral-100)] bg-white px-4 py-3 text-xs text-[var(--life-neutral-700)] leading-relaxed" role="note">
          Knowledge Hub publishing is not configured on this server yet, so Publish will report an error. You can still
          review and save the details now.
        </div>
      )}

      <Section title="Course details">
        <FieldShell label="Title" required error={errors.title}>{text("title")}</FieldShell>
        <FieldShell label="Description" required error={errors.description}>
          <textarea
            value={values.description}
            onChange={(e) => setField("description", e.target.value)}
            rows={4}
            aria-invalid={!!errors.description}
            className={`life-field ${errors.description ? "!border-[var(--life-critical-500)]" : ""}`}
          />
        </FieldShell>
        <FieldShell label="Language" required error={errors.language}>
          {select("language", KNOWLEDGE_HUB_LANGUAGES)}
        </FieldShell>
        <FieldShell label="Authors" hint="Comma-separated names.">
          {text("authors")}
        </FieldShell>
        <FieldShell label="Course image">
          <div
            role="button"
            tabIndex={0}
            aria-label={imageUrl ? "Replace course image" : "Choose a course image"}
            onClick={() => setPickerOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setPickerOpen(true);
              }
            }}
            className="cursor-pointer overflow-hidden flex items-center justify-center"
            style={{
              width: 225, height: 150, borderRadius: 8,
              border: imageUrl ? "1px solid var(--life-neutral-100)" : "2px dashed var(--life-neutral-300)",
              background: imageUrl ? "transparent" : "var(--life-neutral-050)",
            }}
          >
            {imageUrl ? (
              <img src={imageUrl} alt="Course" className="w-full h-full object-cover" />
            ) : (
              <span className="text-xs text-[var(--life-neutral-600)]">Choose an image</span>
            )}
          </div>
          <div className="flex flex-wrap gap-2 mt-1">
            <button type="button" onClick={() => setPickerOpen(true)} className="life-btn life-btn--secondary">
              {imageUrl ? "Change image" : "Select image"}
            </button>
            {values.imageAssetId !== (courseImageId ?? "") && (
              <button type="button" onClick={() => setField("imageAssetId", courseImageId ?? "")} className="life-btn life-btn--secondary">
                Use course image
              </button>
            )}
          </div>
        </FieldShell>
      </Section>

      <Section title="Knowledge Hub details">
        <FieldShell
          label="Course code"
          hint={
            values.publishedCourseCode
              ? `Fixed after the first publish because it identifies the course in Knowledge Hub.${values.lastPublish ? ` Last published ${new Date(values.lastPublish.at).toLocaleString()} (${values.lastPublish.environment}).` : ""}`
              : "Generated automatically: product code, a hyphen, then the first letter of each word in the title."
          }
        >
          <input type="text" value={values.courseCode} readOnly disabled className="life-field" />
        </FieldShell>
        <FieldShell label="Course type" required error={errors.courseType}>
          {select("courseType", KNOWLEDGE_HUB_COURSE_TYPES)}
        </FieldShell>
        <FieldShell label="Simulator" required error={errors.simulator}>
          {select("simulator", KNOWLEDGE_HUB_SIMULATORS, "Select a simulator")}
        </FieldShell>
        <div className="grid grid-cols-2 gap-4">
          <FieldShell label="Duration from (minutes)" error={errors.durationFrom}>
            {text("durationFrom", { type: "number", inputMode: "numeric", placeholder: "e.g. 5" })}
          </FieldShell>
          <FieldShell label="Duration to (minutes)" error={errors.durationTo} hint="Use only this field if you have a single value.">
            {text("durationTo", { type: "number", inputMode: "numeric", placeholder: "e.g. 10" })}
          </FieldShell>
        </div>

        <div className="flex flex-col gap-4">
          <span className="text-sm font-semibold text-[var(--life-base-black)]">Mapping</span>
          <div className="flex flex-col gap-4 pl-4">
          <FieldShell label="Product code" required error={errors.productCode} hint="Four characters. It is also the first part of the course code.">
            {text("productCode", { placeholder: "e.g. 1234" })}
          </FieldShell>
          <FieldShell label="Visibility" hint={optionLegend(KNOWLEDGE_HUB_VISIBILITY_OPTIONS)}>
            {select("visibility", KNOWLEDGE_HUB_VISIBILITY_OPTIONS)}
          </FieldShell>
          <FieldShell label="Free for limited time" hint="When true, a free course gets the “Free for a limited time” tag. It has no other effect.">
            <select
              value={values.freeForLimitedTime ? "true" : "false"}
              onChange={(e) => setField("freeForLimitedTime", e.target.value === "true")}
              className="life-field"
            >
              <option value="false">false</option>
              <option value="true">true</option>
            </select>
          </FieldShell>
          <FieldShell label="Service type" hint={optionLegend(KNOWLEDGE_HUB_SERVICE_TYPE_OPTIONS)}>
            {select("serviceType", KNOWLEDGE_HUB_SERVICE_TYPE_OPTIONS)}
          </FieldShell>
          <FieldShell label="Release date" error={errors.releaseDate} hint="Used for the “New to Knowledgehub” tag.">
            <DateField value={values.releaseDate} onChange={(v) => setField("releaseDate", v)} invalid={!!errors.releaseDate} />
          </FieldShell>
          </div>
        </div>
      </Section>

      {logLines.length > 0 && !(lastRun === "verify" && verification?.ready) && (
        <Section title={lastRun === "publish" ? "Publish steps" : "Verification steps"}>
          <div
            ref={logBoxRef}
            role="log"
            aria-live="polite"
            className="rounded-lg border border-[var(--life-neutral-100)] bg-[var(--life-neutral-020)] px-3 py-2.5 flex flex-col gap-2.5 max-h-64 overflow-y-auto"
          >
            {logLines.map((line) => (
              <div key={line.key} className="text-xs text-[var(--life-neutral-700)] border-b border-[var(--life-neutral-050)] pb-2 last:border-b-0 last:pb-0 flex items-start gap-2">
                <span className="text-[var(--life-neutral-400)] shrink-0">{line.time}</span>
                {line.level === "running" ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--life-neutral-500)]" aria-hidden="true" />
                ) : (
                  <span
                    aria-hidden="true"
                    className={`shrink-0 font-bold ${line.level === "success" ? "text-[#16a34a]" : line.level === "warning" ? "text-[#b45309]" : line.level === "error" ? "text-[var(--life-error-500)]" : "text-[var(--life-neutral-400)]"}`}
                  >
                    {line.level === "success" ? "✓" : line.level === "warning" ? "!" : line.level === "error" ? "✕" : "•"}
                  </span>
                )}
                <span className={`min-w-0 break-words ${line.level === "error" ? "text-[var(--life-error-500)]" : ""}`}>{line.message}</span>
              </div>
            ))}
          </div>
        </Section>
      )}

      {verification?.ready && (
        <Section
          title="Package verified"
          description={[
            verification.package.fileName,
            verification.package.sizeBytes ? `${(verification.package.sizeBytes / 1024 / 1024).toFixed(1)} MB` : null,
            verification.package.scormVersion ? `SCORM ${verification.package.scormVersion}` : null,
          ].filter(Boolean).join(" · ")}
        >
          <ul className="flex flex-col gap-2.5">
            {verification.checks.map((c) => (
              <li key={c.id} className="flex items-start gap-2.5 text-sm">
                <span
                  aria-hidden="true"
                  className={`mt-0.5 font-bold ${c.passed ? "text-[#16a34a]" : c.level === "warning" ? "text-[#b45309]" : "text-[var(--life-error-500)]"}`}
                >
                  {c.passed ? "✓" : c.level === "warning" ? "!" : "✕"}
                </span>
                <span className="flex flex-col">
                  <span className="font-semibold text-[var(--life-neutral-850)]">{c.label}</span>
                  <span className="text-xs text-[var(--life-neutral-600)] leading-snug">{c.message}</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <div className="flex items-center justify-end gap-3">
        <button type="button" onClick={handleVerify} disabled={disabled} className="life-btn life-btn--secondary">
          {busy === "verify" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy === "verify" ? "Verifying…" : "Verify package"}
        </button>
        <button type="button" onClick={handlePublish} disabled={disabled} className="life-btn life-btn--primary">
          {busy === "publish" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy === "publish" ? "Publishing…" : publishMode === "update" ? "Re-publish" : "Publish"}
        </button>
      </div>

      {pickerOpen && (
        <AssetPickerModal
          assetType="image"
          onClose={() => setPickerOpen(false)}
          onSelect={(asset) => {
            setField("imageAssetId", asset.id);
            setPickerOpen(false);
          }}
        />
      )}

      {khDialog && <KnowledgeHubResponsePopup dialog={khDialog} onClose={() => setKhDialog(null)} />}
      {popup && <ExportStatusPopup key={popupSeq} status={popup.status} message={popup.message} />}
    </div>
  );
}
