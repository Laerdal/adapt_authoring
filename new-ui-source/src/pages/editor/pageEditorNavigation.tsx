import { useRef } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { CourseOutlinePanel } from "../../components/editor/index";
import type { ContentPageData } from "./pageEditorWorkspace";
import type { CourseStructure, StructureLevel } from "../../types/structure";

const ICON_BASE = "/new/assets/icons";

function MaskIcon({ file, className }: { file: string; className?: string }) {
  const iconPath = `${ICON_BASE}/${file}`;
  return (
    <span
      aria-hidden="true"
      className={className ?? "block w-[14px] h-[14px] shrink-0 bg-current"}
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

interface PageEditorNavigationProps {
  courseId: string;
  onMove?: (level: StructureLevel, id: string, parentId: string, beforeId: string | null) => void;
  onCheckDelete?: (level: StructureLevel, id: string) => boolean;
  leftPanelRef: RefObject<HTMLDivElement | null>;
  leftPanelWidth: number;
  leftPanelMinWidth: number;
  leftPanelActionsAlignToTitles: boolean;
  leftPanelMaxWidth: number;
  isResizingLeftPanel: boolean;
  onResizeLeftPanelStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeLeftPanelMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeLeftPanelEnd: () => void;
  onResizeLeftPanelTo: (width: number) => void;
  onResetLeftPanelWidth: () => void;
  leftPanelOpen: boolean;
  onClosePanels: () => void;
  onOpenPanels: () => void;
  menuPageCreated: boolean;
  menuSelected: boolean;
  courseStructure?: CourseStructure | null;
  contentPages: ContentPageData[];
  selectedPageId: string | null;
  selectedSubPageId: string | null;
  selectedArticleId: string | null;
  selectedBlockId: string | null;
  selectedComponentId: string | null;
  onMenuSelect: () => void;
  onPageSelect: (pageId: string) => void;
  onSubPageSelect: (pageId: string, subPageId: string) => void;
  onArticleSelect: (pageId: string, articleId: string) => void;
  onBlockSelect: (pageId: string, articleId: string, blockId: string) => void;
  onComponentSelect: (pageId: string, articleId: string, blockId: string, componentId: string) => void;
  onAddModule?: () => void;
  onAddSubModule?: (parentModuleId: string) => void;
  onDeleteModule?: (moduleId: string) => void;
  onAddPage: (moduleId?: string) => void;
  onDeletePage: (pageId: string) => void;
  onAddArticle: (pageId: string) => void;
  onDeleteArticle: (pageId: string, articleId: string) => void;
  onAddSubPage: (pageId: string) => void;
  onAddBlock: (pageId: string, articleId: string) => void;
  onDeleteBlock: (pageId: string, articleId: string, blockId: string) => void;
  onAddComponent: (pageId: string, articleId: string, blockId: string, componentId?: string) => void;
  onDeleteComponent: (pageId: string, articleId: string, blockId: string, componentId: string) => void;
  onUseTemplate?: (target: {
    level: "topic" | "section" | "group" | "component";
    pageId: string;
    articleId?: string;
    blockId?: string;
    moduleId?: string;
    componentId?: string;
  }) => void;
}

export default function PageEditorNavigation({
  courseId,
  onMove,
  onCheckDelete,
  leftPanelRef,
  leftPanelWidth,
  leftPanelMinWidth,
  leftPanelActionsAlignToTitles,
  leftPanelMaxWidth,
  isResizingLeftPanel,
  onResizeLeftPanelStart,
  onResizeLeftPanelMove,
  onResizeLeftPanelEnd,
  onResizeLeftPanelTo,
  onResetLeftPanelWidth,
  leftPanelOpen,
  onClosePanels,
  onOpenPanels,
  menuPageCreated,
  menuSelected,
  courseStructure,
  contentPages,
  selectedPageId,
  selectedSubPageId,
  selectedArticleId,
  selectedBlockId,
  selectedComponentId,
  onMenuSelect,
  onPageSelect,
  onSubPageSelect,
  onArticleSelect,
  onBlockSelect,
  onComponentSelect,
  onAddModule,
  onAddSubModule,
  onDeleteModule,
  onAddPage,
  onDeletePage,
  onAddArticle,
  onDeleteArticle,
  onAddSubPage,
  onAddBlock,
  onDeleteBlock,
  onAddComponent,
  onDeleteComponent,
  onUseTemplate,
}: PageEditorNavigationProps) {
  // Whether the outline has already treated the first selection after the editor opened (it starts collapsed).
  const outlineEntryRef = useRef(false);
  return (
    <>
      {leftPanelOpen && (
        <div
          className="md:hidden fixed inset-0 z-30 bg-black/40"
          onClick={onClosePanels}
          aria-hidden="true"
        />
      )}

      {leftPanelOpen && (
        <div ref={leftPanelRef} className="flex md:relative fixed inset-y-0 left-0 z-40 md:z-auto h-full md:h-auto shrink-0">
          <CourseOutlinePanel
            courseId={courseId}
            entryConsumedRef={outlineEntryRef}
            onMove={onMove}
            onCheckDelete={onCheckDelete}
            panelWidth={leftPanelWidth}
            panelActionsAlignToTitles={leftPanelActionsAlignToTitles}
            onClose={onClosePanels}
            menuPageCreated={menuPageCreated}
            menuSelected={menuSelected}
            onMenuSelect={onMenuSelect}
            courseStructure={courseStructure}
            contentPages={contentPages}
            selectedPageId={selectedPageId}
            selectedSubPageId={selectedSubPageId}
            selectedArticleId={selectedArticleId}
            selectedBlockId={selectedBlockId}
            selectedComponentId={selectedComponentId}
            onPageSelect={onPageSelect}
            onSubPageSelect={onSubPageSelect}
            onArticleSelect={onArticleSelect}
            onBlockSelect={onBlockSelect}
            onComponentSelect={onComponentSelect}
            onAddModule={onAddModule}
            onAddSubModule={onAddSubModule}
            onDeleteModule={onDeleteModule}
            onAddPage={onAddPage}
            onDeletePage={onDeletePage}
            onAddArticle={onAddArticle}
            onDeleteArticle={onDeleteArticle}
            onAddSubPage={onAddSubPage}
            onAddBlock={onAddBlock}
            onDeleteBlock={onDeleteBlock}
            onAddComponent={onAddComponent}
            onDeleteComponent={onDeleteComponent}
            onUseTemplate={onUseTemplate}
          />
          {isResizingLeftPanel && (
            <div
              className="fixed inset-0 z-[100] cursor-col-resize touch-none"
              onPointerMove={onResizeLeftPanelMove}
              onPointerUp={onResizeLeftPanelEnd}
              onPointerCancel={onResizeLeftPanelEnd}
              aria-hidden="true"
            />
          )}
          <div
            role="separator"
            aria-label="Resize structure panel"
            aria-orientation="vertical"
            aria-valuemin={leftPanelMinWidth}
            aria-valuemax={leftPanelMaxWidth}
            aria-valuenow={leftPanelWidth}
            tabIndex={0}
            title="Drag to resize structure panel"
            onPointerDown={onResizeLeftPanelStart}
            onDoubleClick={onResetLeftPanelWidth}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                onResizeLeftPanelTo(leftPanelWidth + 20);
              } else if (event.key === "ArrowRight") {
                event.preventDefault();
                onResizeLeftPanelTo(leftPanelWidth - 20);
              } else if (event.key === "Home") {
                event.preventDefault();
                onResetLeftPanelWidth();
              }
            }}
            className={`group hidden md:flex absolute inset-y-0 -right-1 z-30 w-2 cursor-col-resize touch-none items-center justify-center outline-none bg-transparent`}
          >
            <span aria-hidden="true" className={`pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 w-[2px] transition-colors ${isResizingLeftPanel ? "bg-[var(--life-primary-500)]" : "bg-transparent group-hover:bg-[var(--life-primary-500)] group-focus-visible:bg-[var(--life-primary-500)]"}`} />
            <span className={`relative flex flex-col items-center gap-[3px] transition-opacity ${isResizingLeftPanel ? "opacity-0" : "group-hover:opacity-0 group-focus-visible:opacity-0"}`} aria-hidden="true">
              <span className="h-[3px] w-[3px] rounded-full bg-[var(--life-neutral-400)]" />
              <span className="h-[3px] w-[3px] rounded-full bg-[var(--life-neutral-400)]" />
              <span className="h-[3px] w-[3px] rounded-full bg-[var(--life-neutral-400)]" />
            </span>
          </div>
        </div>
      )}

      {!leftPanelOpen && (
        <aside className="hidden md:flex h-full w-[56px] bg-white border-r border-[var(--life-neutral-200)] shrink-0 flex-col items-center py-3">
          <div className="w-full flex flex-col items-center pb-3 border-b border-[var(--life-neutral-200)]">
            <button
              type="button"
              onClick={onOpenPanels}
              className="life-icon-btn life-icon-btn--sm"
              aria-label="Expand structure"
              title="Expand structure"
            >
              <MaskIcon file="panel-toggle-icon.svg" className="block w-[16px] h-[16px] shrink-0 bg-current" />
            </button>
          </div>
        </aside>
      )}
    </>
  );
}
