import { Link } from "react-router-dom";
import { useState, useRef } from "react";
import ImageCropper from "@/components/common/ImageCropper";
import AssetPickerModal from "@/components/common/AssetPickerModal";
import TagOverflowList from "@/components/common/TagOverflowList";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import ErrorDialog from "@/components/common/ErrorDialog";
import { stripHtmlToText } from "@/utils/format";
import { lifeButtonClass } from "@/components/common/Button";
import { useEscapeToClose } from "@/components/common/useEscapeToClose";

interface CourseCardProps {
  id: number;
  title: string;
  body?: string;
  description: string;
  savedDate: string;
  authorName?: string | null;
  imageUrl?: string | null;
  heroAssetId?: string | null;
  tags?: string[];
  view?: "grid" | "list";
  showAuthor?: boolean;
  canManageCourses?: boolean;
  onPermissionDenied?: (action: "create" | "edit" | "delete") => void;
  onUpdate: (patch: { title?: string; body?: string; heroAssetId?: string | null; tags?: string[] }) => void;
  onCopy: () => void;
  onCopyId: () => void;
  onDelete: () => void;
  viewHref: string;
}

export default function CourseCard({
  id, title, body, description, savedDate, authorName = null, imageUrl, heroAssetId = null, tags = [],
  view = "grid", showAuthor = false, canManageCourses = true, onPermissionDenied, onUpdate, onCopy, onCopyId, onDelete, viewHref,
}: CourseCardProps) {
  const [modalOpen, setModalOpen]           = useState(false);
  const [menuOpen, setMenuOpen]             = useState(false);
  const [deleteOpen, setDeleteOpen]         = useState(false);
  const [editTitle, setEditTitle]           = useState(title);
  const cardDescription = (body && body.trim()) ? body : description;
  const displayDescription = stripHtmlToText(cardDescription);
  const [editDesc, setEditDesc]             = useState(displayDescription);
  const [editImage, setEditImage]           = useState<string | null>(imageUrl ?? null);
  const [editHeroAssetId, setEditHeroAssetId] = useState<string | null>(heroAssetId);
  const [editTags, setEditTags]             = useState<string[]>(tags);
  const [tagInput, setTagInput]             = useState("");
  const [tagError, setTagError]             = useState<string | null>(null);
  const [cropSrc, setCropSrc]               = useState<string | null>(null);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const menuRef                             = useRef<HTMLDivElement>(null);
  useEscapeToClose(menuOpen, () => setMenuOpen(false));
  const trimmedTitle = editTitle.trim();

  function addTag() {
    const t = tagInput.trim();
    if (!t) {
      setTagError(null);
      return;
    }

    if (editTags.includes(t)) {
      setTagError(`Tag "${t}" already exists.`);
      setTagInput("");
      return;
    }

    setTagError(null);
    setEditTags((prev) => [...prev, t]);
    setTagInput("");
  }

  function removeTag(tag: string) {
    setEditTags((prev) => prev.filter((t) => t !== tag));
  }

  function openModal() {
    if (!canManageCourses) {
      onPermissionDenied?.("edit");
      return;
    }
    setEditTitle(title);
    setEditDesc(displayDescription);
    setEditImage(imageUrl ?? null);
    setEditHeroAssetId(heroAssetId);
    setEditTags(tags);
    setTagInput("");
    setTagError(null);
    setCropSrc(null);
    setModalOpen(true);
  }

  function handleSave() {
    if (!trimmedTitle) return; // reject empty / whitespace-only titles
    onUpdate({ title: trimmedTitle, body: editDesc.trim(), heroAssetId: editHeroAssetId, tags: editTags });
    setModalOpen(false);
  }

  function handleAssetSelected(asset: { id: string; url: string }) {
    setEditHeroAssetId(asset.id);
    setEditImage(asset.url);
    setAssetPickerOpen(false);
  }

  function handleRemoveImage() {
    setEditHeroAssetId(null);
    setEditImage(null);
  }

  function handleMenuAction(action: () => void) {
    setMenuOpen(false);
    action();
  }

  const thumbnailStyle = imageUrl
    ? { backgroundImage: `url(${imageUrl})`, backgroundSize: "cover", backgroundPosition: "center" }
    : { background: "linear-gradient(135deg, #2d6fa8 0%, #3498a0 60%, #4db0b8 100%)" };

  const placeholderIcon = (
    <svg viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
      <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
    </svg>
  );

  /* Shared 3-dot menu dropdown */
  const MoreMenu = () => (
    <div ref={menuRef} role="menu" className="life-menu absolute z-30 w-52"
      style={{ top: "calc(100% + 4px)", right: 0 }}
    >
      {/* Duplicate Course */}
      <button
        type="button"
        role="menuitem"
        onClick={() => handleMenuAction(onCopy)}
        className="life-menu-item"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
        Duplicate Course
      </button>

      {/* Copy ID */}
      <button
        type="button"
        role="menuitem"
        onClick={() => handleMenuAction(onCopyId)}
        className="life-menu-item"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
          <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
        </svg>
        Copy ID to Clipboard
      </button>
    </div>
  );

  /* 3-dot trigger button (shared) */
  const MoreButton = ({ className }: { className: string }) => (
    <div className="relative" ref={view === "list" ? menuRef : undefined}>
      <button
        type="button"
        onClick={(e) => { e.preventDefault(); setMenuOpen((o) => !o); }}
        aria-label="Course options"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title="Course options"
        className={className}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
        </svg>
      </button>
      {menuOpen && <MoreMenu />}
    </div>
  );

  return (
    <>
      {/* Click-outside to close menu */}
      {menuOpen && (
        <div className="fixed inset-0 z-20" onClick={() => setMenuOpen(false)} />
      )}

      {view === "grid" ? (
        /* ── GRID CARD ── */
        <div className="life-card overflow-visible group">
          {/* Thumbnail */}
          <div className="h-44 flex items-center justify-center relative rounded-t-xl overflow-hidden" style={thumbnailStyle}>
            {!imageUrl && <span className="w-12 h-12">{placeholderIcon}</span>}
            <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 transition-opacity">
            <button
              type="button"
              onClick={openModal}
              aria-label="Edit course details"
              title="Edit course details"
              className="life-icon-btn life-icon-btn--sm life-icon-btn--outlined text-[var(--life-primary-600)] shadow-sm"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                if (!canManageCourses) {
                  onPermissionDenied?.("delete");
                  return;
                }
                setDeleteOpen(true);
              }}
              aria-label="Delete course"
              title="Delete course"
              className="life-icon-btn life-icon-btn--sm life-icon-btn--outlined life-icon-btn--critical text-[var(--life-critical-500)] shadow-sm"
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.33333" strokeLinecap="round" strokeLinejoin="round">
                {/* delete-icon.svg */}
                <path d="M2 4H14" />
                <path d="M12.6673 4V13.3333C12.6673 14 12.0007 14.6667 11.334 14.6667H4.66732C4.00065 14.6667 3.33398 14 3.33398 13.3333V4" />
                <path d="M5.33398 3.99999V2.66666C5.33398 1.99999 6.00065 1.33333 6.66732 1.33333H9.33398C10.0007 1.33333 10.6673 1.99999 10.6673 2.66666V3.99999" />
                <path d="M6.66602 7.33333V11.3333" />
                <path d="M9.33398 7.33333V11.3333" />
              </svg>
            </button>
            </div>
          </div>

          {/* Body */}
          <div className="px-4 pt-3 pb-4 flex flex-col flex-1 gap-2">
            <div className="flex items-start justify-between gap-2 min-h-[2.75rem]">
              {/* max-h is exactly two lines (2 x leading-snug 1.375em) so the top of a third line can never peek out below the ellipsis; the row keeps the 2.75rem card layout height. */}
              <h3 title={title} className="font-bold text-[var(--life-neutral-850)] text-sm leading-snug line-clamp-2 flex-1 min-w-0 break-words max-h-[2.75em] overflow-hidden">{title}</h3>
              {/* 3-dot menu — grid */}
              <div className="relative shrink-0 -mt-0.5">
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); setMenuOpen((o) => !o); }}
                  aria-label="Course options"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  title="Course options"
                  className="life-icon-btn life-icon-btn--sm"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
                  </svg>
                </button>
                {menuOpen && <MoreMenu />}
              </div>
            </div>
            <p title={displayDescription} className="text-xs text-[var(--life-neutral-600)] leading-relaxed line-clamp-2 min-h-[2.5rem]">{displayDescription}</p>
            {/* Reserved single-row slot so cards keep equal height with or without tags */}
            <div className="min-h-[1.25rem]">
              <TagOverflowList tags={tags} />
            </div>
            <div className="flex items-center gap-1.5 text-xs text-[var(--life-neutral-400)] mt-auto">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" />
              </svg>
              Saved {savedDate}
            </div>
            {showAuthor && authorName && (
              <div className="flex items-center gap-1.5 text-xs text-[var(--life-neutral-600)]">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 21a8 8 0 0 0-16 0" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
                {authorName}
              </div>
            )}
            <Link
              to={viewHref}
              className={lifeButtonClass("primary", "md", "mt-1 w-full")}
            >
              Open Course
            </Link>
          </div>
        </div>
      ) : (
        /* ── LIST ROW ── */
        <div className="bg-white rounded-xl border border-[var(--life-neutral-100)] flex items-center gap-4 px-4 py-3 shadow-sm hover:shadow-md hover:border-[var(--life-neutral-200)] transition-all group">
          {/* Thumbnail */}
          <div className="w-16 h-16 rounded-lg flex items-center justify-center shrink-0 relative overflow-hidden" style={thumbnailStyle}>
            {!imageUrl && <span className="w-7 h-7 block">{placeholderIcon}</span>}
          </div>

          {/* Main content */}
          <div className="flex-1 min-w-0">
            <h3 title={title} className="font-semibold text-[var(--life-neutral-850)] text-sm leading-snug truncate">{title}</h3>
            <p title={displayDescription} className="text-xs text-[var(--life-neutral-600)] mt-0.5 line-clamp-1 leading-relaxed">{displayDescription}</p>
            <div className="flex items-center gap-2 mt-1.5 flex-wrap">
              <div className="flex items-center gap-1 text-xs text-[var(--life-neutral-400)]">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" />
                </svg>
                Saved {savedDate}
              </div>
              {showAuthor && authorName && (
                <div className="flex items-center gap-1 text-xs text-[var(--life-neutral-600)]">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 21a8 8 0 0 0-16 0" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                  {authorName}
                </div>
              )}
              {tags.length > 0 && <TagOverflowList tags={tags} className="flex-1" />}
            </div>
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openModal}
              aria-label="Edit course details"
              title="Edit course details"
              className="life-icon-btn life-icon-btn--outlined"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                if (!canManageCourses) {
                  onPermissionDenied?.("delete");
                  return;
                }
                setDeleteOpen(true);
              }}
              aria-label="Delete course"
              title="Delete course"
              className="life-icon-btn life-icon-btn--outlined life-icon-btn--critical"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.33333" strokeLinecap="round" strokeLinejoin="round">
                {/* delete-icon.svg */}
                <path d="M2 4H14" />
                <path d="M12.6673 4V13.3333C12.6673 14 12.0007 14.6667 11.334 14.6667H4.66732C4.00065 14.6667 3.33398 14 3.33398 13.3333V4" />
                <path d="M5.33398 3.99999V2.66666C5.33398 1.99999 6.00065 1.33333 6.66732 1.33333H9.33398C10.0007 1.33333 10.6673 1.99999 10.6673 2.66666V3.99999" />
                <path d="M6.66602 7.33333V11.3333" />
                <path d="M9.33398 7.33333V11.3333" />
              </svg>
            </button>

            {/* 3-dot — list */}
            <MoreButton className="life-icon-btn life-icon-btn--outlined" />

            <Link
              to={viewHref}
              className={lifeButtonClass("primary")}
            >
              View Course
            </Link>
          </div>
        </div>
      )}

      {/* ── EDIT MODAL ── */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4 py-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !cropSrc) {
              setModalOpen(false);
              setTagError(null);
            }
          }}
        >
          <div className={`bg-white rounded-2xl shadow-xl flex flex-col min-h-0 ${cropSrc ? "w-full max-w-xl max-h-[calc(100vh-2rem)] overflow-y-auto" : "w-full max-w-md max-h-[calc(100vh-2rem)] overflow-hidden"}`}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--life-neutral-100)] shrink-0">
              <h2 className="font-semibold text-[var(--life-neutral-850)] text-base">
                {cropSrc ? "Crop & Adjust Image" : "Edit Course Details"}
              </h2>
              {!cropSrc && (
                <button type="button" onClick={() => setModalOpen(false)} className="p-1.5 rounded-lg hover:bg-[var(--life-neutral-050)] text-[var(--life-neutral-600)] transition-colors" aria-label="Close">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>

            {/* ── Crop view ── */}
            {cropSrc ? (
              <div className="px-5 py-5 overflow-y-auto">
                <ImageCropper
                  src={cropSrc}
                  aspectRatio={16 / 9}
                  onApply={(croppedUrl) => { setEditImage(croppedUrl); setCropSrc(null); }}
                  onCancel={() => setCropSrc(null)}
                />
              </div>
            ) : (
            <>
            <div className="px-5 py-5 flex flex-col gap-4 overflow-y-auto min-h-0">
              <div>
                <label className="block text-sm font-medium text-[var(--life-neutral-700)] mb-2">Cover Image</label>
                {/* Preview + actions row when image exists */}
                {editImage ? (
                  <div className="flex flex-col gap-2">
                    <div className="h-36 rounded-xl relative overflow-hidden border border-[var(--life-neutral-100)]"
                      style={{ backgroundImage: `url(${editImage})`, backgroundSize: "cover", backgroundPosition: "center" }}>
                      <div className="absolute inset-0 bg-black/0 hover:bg-black/25 transition-colors" />
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => setAssetPickerOpen(true)}
                        className="life-btn life-btn--secondary">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" />
                        </svg>
                        Change
                      </button>
                      <button type="button" onClick={handleRemoveImage}
                        className="ml-auto text-xs text-[var(--life-critical-500)] hover:text-[var(--life-critical-600)] font-medium transition-colors">
                        Remove image
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="h-36 w-full rounded-xl flex flex-col items-center justify-center border-2 border-dashed border-[var(--life-neutral-200)] hover:border-[var(--life-primary-500)] transition-colors cursor-pointer relative overflow-hidden"
                    style={{ background: "linear-gradient(135deg, #2d6fa8 0%, #3498a0 60%, #4db0b8 100%)" }}
                    onClick={() => setAssetPickerOpen(true)}
                    aria-label="Select cover image from asset library"
                  >
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><circle cx="8.5" cy="8.5" r="1.5" />
                      <polyline points="21 15 16 10 5 21" />
                    </svg>
                    <span className="mt-2 text-xs text-white/80">Click to select from asset library</span>
                  </button>
                )}
              </div>

              <div>
                <label htmlFor={`course-title-${id}`} className="block text-sm font-medium text-[var(--life-neutral-700)] mb-1.5">Course Title</label>
                <input type="text" id={`course-title-${id}`} value={editTitle} onChange={(e) => setEditTitle(e.target.value)}
                  aria-invalid={!trimmedTitle}
                  aria-describedby={!trimmedTitle ? `course-title-error-${id}` : undefined}
                  className="life-field"
                  placeholder="Enter course title" />
                {!trimmedTitle && (
                  <p id={`course-title-error-${id}`} className="mt-1 text-xs text-[var(--life-critical-500)]">Course title is required.</p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--life-neutral-700)] mb-1.5">Description</label>
                <textarea value={editDesc} onChange={(e) => setEditDesc(e.target.value)} rows={3}
                  className="life-field"
                  placeholder="Enter course description" />
              </div>

              {/* Tags */}
              <div>
                <label className="block text-sm font-medium text-[var(--life-neutral-700)] mb-1.5">Tags</label>
                {editTags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {editTags.map((tag) => (
                      <span key={tag} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--life-primary-100)] text-[var(--life-primary-800)]">
                        {tag}
                        <button
                          type="button"
                          onClick={() => removeTag(tag)}
                          aria-label={`Remove tag ${tag}`}
                          className="text-[var(--life-primary-800)]/60 hover:text-[var(--life-primary-800)] transition-colors"
                        >
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                          </svg>
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={tagInput}
                    aria-invalid={Boolean(tagError)}
                    onChange={(e) => {
                      setTagInput(e.target.value);
                      if (tagError) setTagError(null);
                    }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }}
                    placeholder="Add a tag and press Enter"
                    className="life-field flex-1"
                  />
                  <button
                    type="button"
                    onClick={addTag}
                    disabled={!tagInput.trim()}
                    className={lifeButtonClass("primary")}
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 px-5 py-4 border-t border-[var(--life-neutral-100)] shrink-0">
              <button type="button" onClick={() => setModalOpen(false)} className={lifeButtonClass("secondary")}>
                Cancel
              </button>
              <button type="button" onClick={handleSave} disabled={!trimmedTitle} className={lifeButtonClass("primary")}>
                Save Changes
              </button>
            </div>
            </>
            )} {/* end cropSrc ternary */}
          </div>
        </div>
      )}

      {/* ── DELETE CONFIRMATION MODAL ── */}
      <ConfirmDialog
        open={deleteOpen}
        title="Delete Course"
        message="Are you sure you want to delete this course?"
        note="This action cannot be undone. The course and all its content will be permanently deleted."
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => { setDeleteOpen(false); onDelete(); }}
      />

      <ErrorDialog
        open={Boolean(tagError)}
        title="Tag already added"
        message={tagError ?? ""}
        onClose={() => setTagError(null)}
      />

      {/* ── ASSET PICKER MODAL ── */}
      {assetPickerOpen && (
        <AssetPickerModal
          assetType="image"
          onSelect={handleAssetSelected}
          onClose={() => setAssetPickerOpen(false)}
        />
      )}
    </>
  );
}
