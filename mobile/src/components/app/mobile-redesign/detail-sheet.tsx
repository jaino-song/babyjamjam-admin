"use client";

import {
  Children,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  CSSProperties,
  MouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import { ChevronLeft, Search, X } from "lucide-react";
import Link from "next/link";

import { ActionRow } from "@/components/ui/action-row";
import { ButtonLoadingContent } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export type AvatarTone = "primary" | "green" | "burgundy" | "orange" | "purple" | "muted";
export type InfoTone = "green" | "burgundy" | "muted" | "primary" | "orange";
export type DocRowTone = "green" | "muted" | "primary" | "burgundy" | "orange";
export type BadgeTone = DocRowTone | "kakao" | "purple" | "burgundy-solid";
export type DetailTab = { id: string; label: string };
export type DetailHeaderBadge = {
  label: ReactNode;
  tone: BadgeTone;
  dataComponent?: string;
  className?: string;
};
export type DetailAction = {
  label: ReactNode;
  variant?: "primary" | "secondary";
  href?: string;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  ariaLabel?: string;
  dataComponent?: string;
  dataSlot?: string;
  className?: string;
};

const MOBILE_DETAIL_STACK_SOURCE_COMPONENT = "MobileDetailStack";
const MOBILE_DETAIL_SHEET_SOURCE_COMPONENT = "MobileDetailSheet";
const MOBILE_DETAIL_PAGE_SOURCE_COMPONENT = "MobileDetailPage";
const MOBILE_DETAIL_HEADER_SOURCE_COMPONENT = "MobileDetailHeader";
const MOBILE_DETAIL_ACTIONS_SOURCE_COMPONENT = "MobileDetailActions";
const MOBILE_DETAIL_TAB_PANEL_SOURCE_COMPONENT = "MobileDetailTabPanel";
const INFO_CARD_SOURCE_COMPONENT = "InfoCard";
const INFO_ROW_SOURCE_COMPONENT = "InfoRow";
const SHEET_DRAG_CLAIM_DISTANCE_PX = 8;
const SHEET_DRAG_COMMIT_DISTANCE_RATIO = 0.28;
const SHEET_DRAG_COMMIT_VELOCITY_PX_PER_MS = 0.5;
const SHEET_DRAG_VELOCITY_RECENCY_MS = 100;
const SHEET_DRAG_INTERACTIVE_SELECTOR =
  'button,a,input,select,textarea,[role="button"]';
const SHEET_LEVEL_FADE_FALLBACK_MS = 450;

/** A level of the sheet's content with its own way back, shown in the sheet header. */
export type MobileDetailHeaderBack = {
  /** The level's heading, centred in the header. It names the sheet while shown. */
  title: string;
  label: string;
  ariaLabel: string;
  onClick: () => void;
};

/** What the header still draws of a level. "fade" leaves within the sheet, "sheet" goes down with it. */
type SheetHeaderLevel = Omit<MobileDetailHeaderBack, "onClick"> & { exit: "fade" | "sheet" | null };

const RADIX_MODAL_SELECTOR = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';
const SHEET_OVERLAY_SELECTOR = [
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="dropdown-menu-sub-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="select-content"]',
  '[data-slot="dialog-content"]',
  '[data-slot="alert-dialog-content"]',
].map((selector) => `${selector}:not([data-state="closed"])`).concat("dialog[open]", RADIX_MODAL_SELECTOR).join(",");
const TOAST_LIVE_REGION_SELECTOR = '[role="status"][aria-live]';
const TOAST_CLOSE_SELECTOR = '[data-slot="toast-close"]';
const SHEET_ANNOUNCEMENT_SELECTOR = `${TOAST_LIVE_REGION_SELECTOR}, [data-sonner-toaster]`;
const ACTIVE_TOAST_CLOSE_SELECTOR = `${TOAST_LIVE_REGION_SELECTOR} > :not(.animate-out) > ${TOAST_CLOSE_SELECTOR}`;
const SHEET_OVERLAY_SUPPORT_SELECTOR = [
  '[data-radix-focus-guard]',
  '[data-slot="dialog-overlay"][data-state="open"]',
  '[data-slot="alert-dialog-overlay"][data-state="open"]',
].join(",");
const SHEET_TABBABLE_SELECTOR =
  'a[href], button, input:not([type="hidden"]), select, textarea, [contenteditable="true"], [tabindex]';

type ModalSheet = {
  sheet: HTMLDivElement;
  scrim: HTMLButtonElement | null;
  lastFocused: HTMLElement | null;
};
const modalSheets: ModalSheet[] = [];
const sheetInertElements = new Set<HTMLElement>();

function syncSheetIsolation() {
  const top = modalSheets.at(-1);
  const nextInert = new Set<HTMLElement>();
  if (top) {
    // Radix menus, popovers, selects and dialogs may mount beside the app.
    // Keep their portal branches and live regions available to the top sheet.
    const allowed = new Set<Element>([
      top.sheet,
      ...document.body.querySelectorAll(
        `${SHEET_OVERLAY_SELECTOR}, ${SHEET_ANNOUNCEMENT_SELECTOR}, ${SHEET_OVERLAY_SUPPORT_SELECTOR}`,
      ),
    ]);
    if (top.scrim) allowed.add(top.scrim);

    // Direct Radix dialogs, such as MobileTwoButtonModal, have an unlabelled
    // overlay immediately before the content in the body portal.
    for (const dialog of document.body.querySelectorAll(RADIX_MODAL_SELECTOR)) {
      const overlay = dialog.previousElementSibling;
      if (dialog.parentElement === document.body && overlay?.matches('[data-state="open"]:not([role])')) {
        allowed.add(overlay);
      }
    }

    const paths = new Set<Element>();
    for (const target of allowed) {
      for (let parent = target.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        paths.add(parent);
      }
    }
    const visit = (parent: Element) => {
      for (const child of parent.children) {
        if (allowed.has(child)) continue;
        if (paths.has(child)) visit(child);
        else if (child instanceof HTMLElement) nextInert.add(child);
      }
    };
    visit(document.body);
  }
  for (const element of sheetInertElements) {
    if (nextInert.has(element)) continue;
    element.removeAttribute("inert");
    sheetInertElements.delete(element);
  }
  for (const element of nextInert) {
    if (element.hasAttribute("inert")) continue;
    element.setAttribute("inert", "");
    sheetInertElements.add(element);
  }
}

function getTabStops(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(SHEET_TABBABLE_SELECTOR))
    .filter((element) => {
      if (element.tabIndex < 0 || element.matches(":disabled") || element.closest('[inert], [hidden], [aria-hidden="true"]')) {
        return false;
      }
      if (typeof element.checkVisibility === "function") {
        return element.checkVisibility({ visibilityProperty: true });
      }
      for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") return false;
      }
      return true;
    })
    .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
}

function focusSheet(sheet: HTMLElement) {
  const target = getTabStops(sheet)[0] ?? sheet;
  target.focus({ preventScroll: true });
}

function restoreSheetFocus(sheet: HTMLElement, opener: HTMLElement | null) {
  const parent = modalSheets.at(-1)?.sheet;
  if (opener?.isConnected && !opener.closest("[inert]") && (!parent || parent.contains(opener))) {
    opener.focus({ preventScroll: true });
  }
  if (sheet.contains(document.activeElement) && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  if (parent && !parent.contains(document.activeElement)) focusSheet(parent);
}

interface SheetDragState {
  pointerId: number | null;
  startX: number;
  startY: number;
  claimed: boolean;
  lastY: number;
  lastT: number;
  prevY: number;
  prevT: number;
  height: number;
  candidate: boolean;
}

export function MobileDetailStack({
  "data-component": dataComponent,
  sourceComponent = MOBILE_DETAIL_STACK_SOURCE_COMPONENT,
  isOpen,
  onClose,
  list,
  children,
  sectionDataComponent,
  sectionClassName,
  sectionStyle,
  sectionAriaHidden,
  stackDataComponent,
  stackClassName,
  listDataComponent,
  listClassName,
  scrimDataComponent,
  scrimClassName,
  scrimDisabled,
  detailDataComponent,
  detailClassName,
  detailRole,
  detailAriaModal,
  detailAriaLabelledBy,
  detailAriaDescribedBy,
  sheetHeaderDataComponent,
  sheetHeaderClassName,
  sheetTitle,
  closeLabel = "상세 닫기",
  closeDisabled,
  onEscape,
  headerBack,
}: {
  "data-component": string;
  /** @internal Zero-DOM wrapper identity; route callers must not override this. */
  sourceComponent?: typeof MOBILE_DETAIL_STACK_SOURCE_COMPONENT | typeof MOBILE_DETAIL_SHEET_SOURCE_COMPONENT;
  name: string;
  isOpen: boolean;
  onClose: () => void;
  list: ReactNode;
  children: ReactNode;
  sectionDataComponent?: string;
  sectionClassName?: string;
  sectionStyle?: CSSProperties;
  sectionAriaHidden?: boolean;
  stackDataComponent?: string;
  stackClassName?: string;
  listDataComponent?: string;
  listClassName?: string;
  scrimDataComponent?: string;
  scrimClassName?: string;
  scrimDisabled?: boolean;
  detailDataComponent?: string;
  detailClassName?: string;
  detailRole?: "dialog" | "region";
  detailAriaModal?: boolean;
  detailAriaLabelledBy?: string;
  detailAriaDescribedBy?: string;
  sheetHeaderDataComponent?: string;
  sheetHeaderClassName?: string;
  sheetTitle?: ReactNode;
  closeLabel?: string;
  closeDisabled?: boolean;
  /** Takes Escape instead of closing, for content with a level of its own to go back from. */
  onEscape?: () => void;
  /** Puts a back control and a heading in the header. `closeDisabled` holds the control too. */
  headerBack?: MobileDetailHeaderBack;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const pendingRestoreRef = useRef<{ opener: HTMLElement | null } | null>(null);
  const sheetTitleId = useId();
  const isModal = detailRole === "dialog" && detailAriaModal === true;
  const closeFromKeyboard = useEffectEvent(() => {
    if (!closeDisabled) (onEscape ?? onClose)();
  });
  const headerDataComponent =
    sheetHeaderDataComponent ?? `${detailDataComponent ?? `${dataComponent}_stack_detail-page`}_header`;
  const levelTitleId = `${sheetTitleId}-level`;
  const backRef = useRef<HTMLButtonElement>(null);
  // It outlives the prop, so the control and heading can fade out.
  const [level, setLevel] = useState<SheetHeaderLevel | null>(null);
  const isLevelLeaving = level?.exit === "fade";
  if (headerBack) {
    const { title, label, ariaLabel } = headerBack;
    if (!level || level.exit || level.title !== title || level.label !== label || level.ariaLabel !== ariaLabel) {
      setLevel({ title, label, ariaLabel, exit: null });
    }
  } else if (level && !level.exit) {
    setLevel({ ...level, exit: isOpen ? "fade" : "sheet" });
  } else if (level?.exit === "sheet" && isOpen) {
    setLevel(null);
  }

  useEffect(() => {
    if (!isLevelLeaving) return;
    const timeout = setTimeout(() => setLevel(null), SHEET_LEVEL_FADE_FALLBACK_MS);
    return () => clearTimeout(timeout);
  }, [isLevelLeaving]);

  // Runs after the content's own focus handling, as effects run inside out, so the control keeps it.
  const hasHeaderBack = Boolean(headerBack);
  useEffect(() => {
    if (hasHeaderBack) backRef.current?.focus({ preventScroll: true });
  }, [hasHeaderBack]);

  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet || !isModal || !isOpen || detailAriaLabelledBy) return;

    const updateLabel = () => {
      const title = Array.from(sheet.querySelectorAll<HTMLElement>("[data-slot='sheet-title'], .client-detail-name, h1, h2, h3"))
        .find((element) => !element.closest(".sheet-level.is-leaving"));
      if (!title) {
        sheet.removeAttribute("aria-labelledby");
        return;
      }
      if (!title.id) title.id = sheetTitleId;
      sheet.setAttribute("aria-labelledby", title.id);
    };
    updateLabel();
    const observer = new MutationObserver(updateLabel);
    observer.observe(sheet, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [detailAriaLabelledBy, isLevelLeaving, isModal, isOpen, sheetTitleId]);

  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    const pendingRestore = pendingRestoreRef.current;
    pendingRestoreRef.current = null;

    if (!isOpen) {
      if (pendingRestore) restoreSheetFocus(sheet, pendingRestore.opener);
      sheet.setAttribute("inert", "");
      sheet.setAttribute("aria-hidden", "true");
      return;
    }

    const active = document.activeElement;
    const parent = modalSheets.at(-1);
    const previousFocus = parent && !parent.sheet.contains(active) ? parent.lastFocused : active;
    const opener = pendingRestore?.opener ?? triggerRef.current ??
      (previousFocus instanceof HTMLElement && !sheet.contains(previousFocus) ? previousFocus : null);
    triggerRef.current = null;
    sheet.removeAttribute("inert");
    sheet.setAttribute("aria-hidden", "false");
    const modal: ModalSheet = { sheet, scrim: scrimRef.current, lastFocused: null };
    let focusedOverlay: Element | null = null;
    let focusedToastTarget: HTMLElement | null = null;
    const isTop = () => modalSheets.at(-1) === modal;

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!isTop() || !(target instanceof HTMLElement)) return;
      focusedToastTarget = null;
      if (sheet.contains(target)) {
        modal.lastFocused = target;
        focusedOverlay = null;
        return;
      }
      const overlay = target.closest(SHEET_OVERLAY_SELECTOR);
      if (overlay) {
        focusedOverlay = overlay;
        return;
      }
      if (target.closest(`${SHEET_ANNOUNCEMENT_SELECTOR}, [data-radix-focus-guard]`)) {
        const toast = target.closest(`${TOAST_LIVE_REGION_SELECTOR} > *`);
        if (toast?.querySelector(`:scope > ${TOAST_CLOSE_SELECTOR}`)) focusedToastTarget = target;
        return;
      }
      focusSheet(sheet);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTop() || event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (target instanceof Element && target.closest(SHEET_OVERLAY_SELECTOR)) return;

      if (event.key === "Escape") {
        event.preventDefault();
        closeFromKeyboard();
      }
      if (event.key === "Tab") {
        const sheetStops = getTabStops(sheet);
        const sheetEdge = event.shiftKey ? sheetStops[0] : sheetStops.at(-1);
        const current = document.activeElement;
        if (current instanceof HTMLElement && current !== sheetEdge && sheetStops.includes(current)) return;

        // The live region is outside the sheet. Visit its active toast after the sheet controls.
        const toastStops = Array.from(document.body.querySelectorAll(ACTIVE_TOAST_CLOSE_SELECTOR))
          .flatMap(({ parentElement: toast }) => toast && !sheet.contains(toast) ? getTabStops(toast) : []);
        const stops = [...sheetStops, ...toastStops];
        const currentIndex = stops.findIndex((stop) => stop === current);
        const step = event.shiftKey ? -1 : 1;
        const next = currentIndex === -1 ? undefined : stops[currentIndex + step];
        const wrap = event.shiftKey ? stops.at(-1) : stops[0];
        event.preventDefault();
        (next ?? wrap ?? sheet).focus({ preventScroll: true });
      }
    };

    const observer = isModal ? new MutationObserver(() => {
      if (!isTop()) return;
      syncSheetIsolation();
      // A controlled Radix dialog or a departing toast may leave focus on the body.
      const overlayRemoved = focusedOverlay && !focusedOverlay.isConnected;
      const toastTargetRemoved = focusedToastTarget && !focusedToastTarget.isConnected;
      if ((!overlayRemoved && !toastTargetRemoved) || document.activeElement !== document.body ||
        sheet.closest('[aria-hidden="true"]')) return;
      focusedOverlay = null;
      focusedToastTarget = null;
      if (modal.lastFocused?.isConnected && !modal.lastFocused.closest("[inert]")) {
        modal.lastFocused.focus({ preventScroll: true });
      }
      if (!sheet.contains(document.activeElement)) focusSheet(sheet);
    }) : null;
    if (isModal) {
      // Layout effects run inside-out. Keep a sheet mounted in this sheet above its parent.
      const nestedIndex = modalSheets.findIndex((item) => sheet.contains(item.sheet));
      modalSheets.splice(nestedIndex === -1 ? modalSheets.length : nestedIndex, 0, modal);
      syncSheetIsolation();
      document.addEventListener("focusin", onFocusIn);
      document.addEventListener("keydown", onKeyDown);
      if (isTop() && !sheet.contains(document.activeElement)) focusSheet(sheet);
      observer?.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-state", "open", "aria-hidden"],
      });
    }

    return () => {
      const restoreFocus = isTop() || (!isModal && sheet.contains(document.activeElement));
      if (isModal) {
        observer?.disconnect();
        document.removeEventListener("focusin", onFocusIn);
        document.removeEventListener("keydown", onKeyDown);
        modalSheets.splice(modalSheets.indexOf(modal), 1);
        syncSheetIsolation();
      }
      if (restoreFocus) {
        // React can restore the old focused node during commit. On a controlled
        // close, the next layout effect restores the trigger after that step.
        const pending = { opener };
        pendingRestoreRef.current = pending;
        queueMicrotask(() => {
          // Route changes can unmount the sheet instead of rendering it closed.
          if (pendingRestoreRef.current !== pending || sheet.isConnected) return;
          pendingRestoreRef.current = null;
          if (document.activeElement === document.body) restoreSheetFocus(sheet, opener);
        });
      }
    };
  }, [isModal, isOpen]);

  const [isSheetDragging, setIsSheetDragging] = useState(false);
  const dragRef = useRef<SheetDragState>({
    pointerId: null,
    startX: 0,
    startY: 0,
    claimed: false,
    lastY: 0,
    lastT: 0,
    prevY: 0,
    prevT: 0,
    height: 0,
    candidate: false,
  });

  const handleSheetPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!isOpen || closeDisabled || !event.isPrimary) {
      return;
    }

    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(SHEET_DRAG_INTERACTIVE_SELECTOR) !== null
    ) {
      return;
    }

    const sheet = sheetRef.current;
    if (sheet === null) {
      return;
    }

    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      claimed: false,
      lastY: event.clientY,
      lastT: event.timeStamp,
      prevY: event.clientY,
      prevT: event.timeStamp,
      height: sheet.getBoundingClientRect().height,
      candidate: true,
    };
  };

  const handleSheetPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag.candidate || drag.pointerId !== event.pointerId) {
      return;
    }

    const dx = event.clientX - drag.startX;
    const rawDy = event.clientY - drag.startY;

    if (!drag.claimed) {
      if (
        rawDy > SHEET_DRAG_CLAIM_DISTANCE_PX &&
        Math.abs(rawDy) > Math.abs(dx)
      ) {
        drag.claimed = true;
        setIsSheetDragging(true);
      } else if (
        Math.abs(rawDy) > SHEET_DRAG_CLAIM_DISTANCE_PX ||
        Math.abs(dx) > SHEET_DRAG_CLAIM_DISTANCE_PX
      ) {
        drag.candidate = false;
        return;
      }
    }

    if (!drag.claimed || drag.height <= 0) {
      return;
    }

    const dy = Math.min(Math.max(rawDy, 0), drag.height);
    if (sheetRef.current !== null) {
      sheetRef.current.style.transform = `translateY(${dy}px)`;
    }

    drag.prevY = drag.lastY;
    drag.prevT = drag.lastT;
    drag.lastY = event.clientY;
    drag.lastT = event.timeStamp;
  };

  const finishSheetDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean,
  ) => {
    const drag = dragRef.current;
    if (drag.pointerId !== event.pointerId) {
      return;
    }

    dragRef.current = {
      ...drag,
      pointerId: null,
      claimed: false,
      candidate: false,
    };
    event.currentTarget.releasePointerCapture?.(event.pointerId);

    if (!drag.claimed) {
      return;
    }

    const dy = Math.min(
      Math.max(event.clientY - drag.startY, 0),
      drag.height,
    );
    const velocitySampleDuration = drag.lastT - drag.prevT;
    const velocity =
      velocitySampleDuration > 0
        ? (drag.lastY - drag.prevY) / velocitySampleDuration
        : 0;
    const hasRecentVelocitySample =
      event.timeStamp - drag.lastT < SHEET_DRAG_VELOCITY_RECENCY_MS;
    const shouldClose =
      !cancelled &&
      (dy > SHEET_DRAG_COMMIT_DISTANCE_RATIO * drag.height ||
        (hasRecentVelocitySample &&
          velocity > SHEET_DRAG_COMMIT_VELOCITY_PX_PER_MS));

    sheetRef.current?.style.removeProperty("transform");
    setIsSheetDragging(false);

    if (shouldClose && !closeDisabled) {
      onClose();
    }
  };

  return (
    <section
      data-component={sectionDataComponent ?? dataComponent}
      data-slot="mobile-detail-stack"
      data-source-component={sourceComponent}
      className={sectionClassName}
      style={sectionStyle}
      aria-hidden={sectionAriaHidden}
    >
      <div
        className={cn("nav-stack", isOpen && "show-detail", stackClassName)}
        data-component={stackDataComponent ?? `${dataComponent}_stack`}
        data-slot="mobile-detail-stack-track"
      >
        <div
          className={cn("nav-page list", listClassName)}
          data-component={listDataComponent ?? `${dataComponent}_stack_list-page`}
          data-slot="mobile-detail-stack-list-page"
          aria-hidden={list == null}
          onClick={(event) => {
            const opener = event.target instanceof Element
              ? event.target.closest<HTMLElement>(SHEET_TABBABLE_SELECTOR)
              : null;
            if (isOpen || !opener || !event.currentTarget.contains(opener)) return;
            // A pointer click on a button can leave focus on the body in Safari.
            // Clear the candidate after the discrete update has committed.
            triggerRef.current = opener;
            queueMicrotask(() => {
              if (triggerRef.current === opener) triggerRef.current = null;
            });
          }}
        >
          {list}
        </div>
        <button
          ref={scrimRef}
          type="button"
          aria-label={closeLabel}
          className={cn("scrim", scrimClassName)}
          data-component={scrimDataComponent ?? `${dataComponent}_stack_scrim`}
          data-slot="mobile-detail-stack-scrim"
          onClick={onClose}
          disabled={!isOpen || scrimDisabled || closeDisabled}
          tabIndex={isModal ? -1 : undefined}
          aria-hidden={isModal || undefined}
        />
        <div
          ref={sheetRef}
          className={cn(
            "nav-page detail",
            isSheetDragging && "sheet-dragging",
            detailClassName,
          )}
          data-component={detailDataComponent ?? `${dataComponent}_stack_detail-page`}
          data-slot="mobile-detail-stack-detail-page"
          role={detailRole}
          aria-modal={detailAriaModal}
          aria-label={isModal ? "상세 정보" : undefined}
          aria-labelledby={detailAriaLabelledBy}
          aria-describedby={detailAriaDescribedBy}
          tabIndex={isModal ? -1 : undefined}
        >
          <div
            data-component={`${detailDataComponent ?? `${dataComponent}_stack_detail-page`}_handle`}
            data-slot="sheet-handle"
            className="sheet-handle"
            onPointerDown={handleSheetPointerDown}
            onPointerMove={handleSheetPointerMove}
            onPointerUp={(event) => finishSheetDrag(event, false)}
            onPointerCancel={(event) => finishSheetDrag(event, true)}
          />
          <div
            data-component={headerDataComponent}
            data-slot="sheet-header"
            className={cn("sheet-header", sheetHeaderClassName)}
            onPointerDown={handleSheetPointerDown}
            onPointerMove={handleSheetPointerMove}
            onPointerUp={(event) => finishSheetDrag(event, false)}
            onPointerCancel={(event) => finishSheetDrag(event, true)}
          >
            {level ? (
              <div
                data-slot="sheet-level"
                className={cn("sheet-level", isLevelLeaving && "is-leaving")}
                inert={isLevelLeaving || undefined}
                aria-hidden={isLevelLeaving || undefined}
                onAnimationEnd={(event) => {
                  if (isLevelLeaving && event.target === event.currentTarget) setLevel(null);
                }}
              >
                <button
                  ref={backRef}
                  type="button"
                  data-component={`${headerDataComponent}_back`}
                  data-slot="sheet-level-back"
                  className="sheet-level-back"
                  aria-label={level.ariaLabel}
                  disabled={!isLevelLeaving && closeDisabled}
                  onClick={headerBack?.onClick}
                >
                  <ChevronLeft aria-hidden="true" size={20} />
                  <span>{level.label}</span>
                </button>
                <h2
                  id={levelTitleId}
                  data-component={`${headerDataComponent}_title`}
                  data-slot="sheet-title"
                  className="sheet-level-title"
                >
                  {level.title}
                </h2>
              </div>
            ) : null}
            {sheetTitle ? (
              <span data-slot="sheet-title" className="sheet-title">
                {sheetTitle}
              </span>
            ) : null}
            <button
              data-component={`${headerDataComponent}_close`}
              data-slot="sheet-close"
              type="button"
              className="sheet-close"
              aria-label={closeLabel}
              onClick={onClose}
              disabled={closeDisabled}
              style={{ marginLeft: "auto" }}
            >
              <X aria-hidden="true" size={22} strokeWidth={2.5} />
            </button>
          </div>
          {children}
        </div>
      </div>
    </section>
  );
}

export function MobileDetailSheet({
  "data-component": dataComponent,
  name,
  isOpen,
  onClose,
  list,
  detail,
  detailDataComponent,
  sheetTitle,
  closeDisabled,
  onEscape,
  headerBack,
}: {
  "data-component": string;
  name: string;
  isOpen: boolean;
  onClose: () => void;
  list: ReactNode;
  detail: ReactNode;
  sheetTitle?: ReactNode;
  /**
   * Explicit name for the sliding detail pane. Pass it when the page also
   * annotates its own detail body, so the two elements do not end up sharing
   * one generated `data-component` value.
   */
  detailDataComponent?: string;
  closeDisabled?: boolean;
  onEscape?: () => void;
  headerBack?: MobileDetailHeaderBack;
}) {
  return (
    <MobileDetailStack
      data-component={dataComponent}
      sourceComponent={MOBILE_DETAIL_SHEET_SOURCE_COMPONENT}
      name={name}
      isOpen={isOpen}
      onClose={onClose}
      list={list}
      detailDataComponent={detailDataComponent}
      detailRole="dialog"
      detailAriaModal
      sheetTitle={sheetTitle}
      closeDisabled={closeDisabled}
      onEscape={onEscape}
      headerBack={headerBack}
      sectionClassName="mobile-detail-sheet relative flex flex-col flex-1 min-h-0 overflow-hidden -mx-4 -mb-24"
      sectionStyle={{ minHeight: "var(--mobile-detail-sheet-min-height, calc(100dvh - 80px))" }}
    >
      {detail}
    </MobileDetailStack>
  );
}

export function MobileDetailPage({
  "data-component": dataComponent,
  children,
  className,
  style,
}: {
  "data-component": string;
  name: string;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      className={cn("detail-body detail-column", className)}
      data-component={dataComponent}
      data-source-component={MOBILE_DETAIL_PAGE_SOURCE_COMPONENT}
      style={style}
    >
      {children}
    </div>
  );
}

export type MobileDetailHeaderNotice = { icon?: ReactNode; content: ReactNode };

export function MobileDetailHeader({
  "data-component": dataComponent,
  avatar,
  avatarTone = "primary",
  avatarClassName,
  title,
  titleClassName,
  titleStyle,
  badges,
  notice,
  menu,
  className,
}: {
  "data-component": string;
  name: string;
  avatar: ReactNode;
  avatarTone?: AvatarTone;
  avatarClassName?: string;
  title: ReactNode;
  titleClassName?: string;
  titleStyle?: CSSProperties;
  badges?: DetailHeaderBadge[];
  notice?: MobileDetailHeaderNotice | null;
  menu?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("client-detail-header pop-up", className)}
      data-component={dataComponent}
      data-source-component={MOBILE_DETAIL_HEADER_SOURCE_COMPONENT}
    >
      <div
        className={cn("client-detail-avatar-lg", `av-${avatarTone}`, avatarClassName)}
        data-component={`${dataComponent}_avatar`}
      >
        {avatar}
      </div>
      <div className="client-detail-title" data-component={`${dataComponent}_title-group`}>
        <div
          className={cn("client-detail-name", titleClassName)}
          data-component={`${dataComponent}_title-group_name`}
          style={titleStyle}
        >
          {title}
        </div>
        {badges && badges.length > 0 ? (
          <div className="client-detail-badges" data-component={`${dataComponent}_title-group_badges`}>
            {badges.map((badge, index) => (
              <span
                key={`${badge.tone}-${index}`}
                className={cn("badge-mini", badge.tone, badge.className)}
                data-component={badge.dataComponent}
              >
                {badge.label}
              </span>
            ))}
          </div>
        ) : null}
        {notice ? (
          <p
            className="client-detail-notice"
            data-component={`${dataComponent}_title-group_notice`}
            data-slot="client-detail-notice"
            data-tone="warning"
            role="status"
          >
            {notice.icon}
            <span className="client-detail-notice-text" data-slot="client-detail-notice-text">{notice.content}</span>
          </p>
        ) : null}
      </div>
      {menu}
    </div>
  );
}

export function MobileDetailActions({
  "data-component": dataComponent,
  name,
  actions,
  children,
  className,
}: {
  "data-component": string;
  name: string;
  actions?: DetailAction[];
  children?: ReactNode;
  className?: string;
}) {
  const isActionPair = (actions?.length ?? 0) + Children.toArray(children).length === 2
    && !className?.split(/\s+/).includes("flex-col");
  const Container = isActionPair ? ActionRow : "div";
  return (
    <Container
      className={cn("detail-actions", className)}
      data-component={dataComponent}
      data-slot="detail-actions"
      data-source-component={MOBILE_DETAIL_ACTIONS_SOURCE_COMPONENT}
    >
      {actions?.map((action, index) => {
        const actionClassName = cn("btn", `btn-${action.variant ?? "secondary"}`, action.className);
        const key = action.dataComponent ?? `${name}-action-${index}`;
        const isDisabled = action.disabled ?? (!action.href && !action.onClick);

        if (action.href) {
          return (
            <Link
              key={key}
              href={action.href}
              className={actionClassName}
              aria-label={action.ariaLabel}
              data-component={action.dataComponent ?? `${dataComponent}_action-${index + 1}`}
              data-slot={action.dataSlot}
            >
              {action.label}
            </Link>
          );
        }

        return (
          <button
            key={key}
            className={cn(action.busy && "relative", actionClassName)}
            type="button"
            onClick={action.onClick}
            disabled={action.busy || isDisabled}
            aria-busy={action.busy}
            aria-label={action.ariaLabel}
            data-loading={action.busy ? "" : undefined}
            data-component={action.dataComponent ?? `${dataComponent}_action-${index + 1}`}
            data-slot={action.dataSlot}
          >
            <ButtonLoadingContent loading={action.busy} loadingLabel={action.busyLabel ?? "처리 중"}>
              {action.label}
            </ButtonLoadingContent>
          </button>
        );
      })}
      {children}
    </Container>
  );
}

export function MobileDetailTabPanel({
  "data-component": dataComponent,
  tabId,
  activeTab,
  children,
  className,
}: {
  "data-component": string;
  name: string;
  tabId: string;
  activeTab: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("tab-content", activeTab === tabId && "active", className)}
      data-tab-content={tabId}
      data-component={dataComponent}
      data-source-component={MOBILE_DETAIL_TAB_PANEL_SOURCE_COMPONENT}
    >
      {children}
    </div>
  );
}

const InfoCardDataComponentContext = createContext<string | null>(null);
const InfoCardLoadingContext = createContext(false);

export function InfoCard({
  "data-component": dataComponent,
  title,
  children,
  delay,
  padded = false,
  isLoading = false,
}: {
  "data-component": string;
  title: string;
  children: ReactNode;
  delay?: number;
  padded?: boolean;
  isLoading?: boolean;
}) {
  return (
    <InfoCardDataComponentContext.Provider value={dataComponent}>
      <InfoCardLoadingContext.Provider value={isLoading}>
        <div
          data-component={dataComponent}
          data-source-component={INFO_CARD_SOURCE_COMPONENT}
          className={cn("info-card pop-up", padded && "info-card-padded")}
          style={delay ? { animationDelay: `${delay}ms` } : undefined}
        >
          <div data-component={`${dataComponent}_title`} className="info-card-title">{title}</div>
          {children}
        </div>
      </InfoCardLoadingContext.Provider>
    </InfoCardDataComponentContext.Provider>
  );
}

export function InfoRow({
  "data-component": explicitDataComponent,
  label,
  value,
  tone,
  isLoading,
}: {
  "data-component"?: string;
  label?: string;
  value: ReactNode;
  tone?: InfoTone;
  isLoading?: boolean;
}) {
  const ownerDataComponent = useContext(InfoCardDataComponentContext);
  const cardIsLoading = useContext(InfoCardLoadingContext);
  const effectiveIsLoading = isLoading ?? cardIsLoading;
  const dataComponent =
    explicitDataComponent ?? (ownerDataComponent ? `${ownerDataComponent}_row` : undefined);
  const displayedValue =
    value === null || value === undefined || (typeof value === "string" && value.trim() === "")
      ? "-"
      : value;
  return (
    <div
      data-component={dataComponent}
      data-source-component={INFO_ROW_SOURCE_COMPONENT}
      className={cn("info-row", !label && "info-row-no-label")}
    >
      {label ? <span data-component={dataComponent ? `${dataComponent}_label` : undefined} className="info-row-label">{label}</span> : null}
      <span
        data-component={dataComponent ? `${dataComponent}_value` : undefined}
        className={cn("info-row-value", tone && `info-row-value-${tone}`)}
        aria-busy={effectiveIsLoading}
      >
        {effectiveIsLoading ? (
          <Skeleton
            data-component={dataComponent ? `${dataComponent}_value_skeleton` : undefined}
            className="h-3 w-20"
            aria-hidden="true"
          />
        ) : displayedValue}
      </span>
    </div>
  );
}

export function Avatar({
  initial,
  tone,
  large = false,
}: {
  initial: string;
  tone: AvatarTone;
  large?: boolean;
}) {
  return <div className={cn(large ? "client-detail-avatar-lg" : "list-avatar", `av-${tone}`)}>{initial}</div>;
}

export function DetailTabPills({
  "data-component": dataComponent,
  tabs,
  activeTab,
  onTabChange,
}: {
  "data-component": string;
  tabs: DetailTab[];
  activeTab: string;
  onTabChange: (tab: string) => void;
}) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const updateIndicatorBounds = useCallback(() => {
    const indicator = indicatorRef.current;
    const activeButton = buttonRefs.current[activeTab];
    if (!indicator || !activeButton) {
      indicator?.style.setProperty("opacity", "0");
      return;
    }

    indicator.style.setProperty("--detail-tab-indicator-x", `${activeButton.offsetLeft}px`);
    indicator.style.setProperty("--detail-tab-indicator-width", `${activeButton.offsetWidth}px`);
    indicator.style.setProperty("opacity", "1");
  }, [activeTab]);

  useLayoutEffect(() => {
    updateIndicatorBounds();

    const tabsElement = tabsRef.current;
    const activeButton = buttonRefs.current[activeTab];
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(updateIndicatorBounds);

    if (tabsElement) resizeObserver?.observe(tabsElement);
    if (activeButton) resizeObserver?.observe(activeButton);

    window.addEventListener("resize", updateIndicatorBounds);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateIndicatorBounds);
    };
  }, [activeTab, tabs.length, updateIndicatorBounds]);

  const handleTabClick = (event: MouseEvent<HTMLButtonElement>, tabId: string) => {
    if (tabId === activeTab) return;

    const scrollContainer = event.currentTarget.closest(".detail-body");
    if (scrollContainer instanceof HTMLElement && scrollContainer.scrollTop > 0) {
      scrollContainer.scrollTop = 0;
      window.requestAnimationFrame(() => onTabChange(tabId));
      return;
    }

    onTabChange(tabId);
  };

  return (
    <div
      ref={tabsRef}
      className="filter-row detail-tabs"
      data-component={dataComponent}
      data-slot="detail-tabs"
      data-source-component="DetailTabPills"
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            ref={(button) => {
              buttonRefs.current[tab.id] = button;
            }}
            className={cn("filter-pill", isActive && "active")}
            data-component={`${dataComponent}_tab`}
            data-slot="detail-tab"
            data-tab={tab.id}
            aria-pressed={isActive}
            onClick={(event) => handleTabClick(event, tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
      <span
        ref={indicatorRef}
        className="detail-tabs-indicator"
        data-component={`${dataComponent}_indicator`}
        data-slot="detail-tab-indicator"
      />
    </div>
  );
}

export function DocRow({
  initial,
  title,
  meta,
  badge,
  tone,
}: {
  initial: string;
  title: string;
  meta: string;
  badge: string;
  tone: DocRowTone;
}) {
  const iconToneClass: Record<DocRowTone, string> = {
    green: "bg-v3-green-light text-v3-green",
    primary: "bg-v3-primary-light text-v3-primary",
    burgundy: "bg-v3-burgundy-light text-v3-burgundy",
    orange: "bg-v3-orange-light text-v3-orange",
    muted: "bg-v3-dim-white text-v3-text-muted",
  };
  return (
    <div className="doc-row">
      <div className={cn("doc-icon", iconToneClass[tone])}>{initial}</div>
      <div className="doc-info">
        <div className="doc-title">{title}</div>
        <div className="doc-meta">{meta}</div>
      </div>
      <span className={cn("badge-mini", tone)}>{badge}</span>
    </div>
  );
}

export function DocRowsSkeleton({
  "data-component": dataComponent,
  rowCount = 2,
  wrapped = false,
}: {
  "data-component": string;
  rowCount?: number;
  /**
   * Wrap each row in a plain div, mirroring loaded rows that are wrapped for
   * their data-component. The wrapper decides which row matches
   * `:first-of-type`/`:last-child` — `.doc-row`'s padding and border rules key
   * off those — so a direct-child skeleton would get different insets than the
   * loaded list.
   */
  wrapped?: boolean;
}) {
  return (
    <>
      {Array.from({ length: rowCount }).map((_, index) => {
        const row = (
          <div
            key={`${dataComponent}-${index}`}
            className="doc-row"
            data-component={`${dataComponent}_row`}
            aria-hidden="true"
          >
            {/* The placeholders reuse the real `.doc-icon/.doc-title/.doc-meta`
                boxes with invisible copy so the row keeps the loaded height and
                rhythm; only the paint is replaced. */}
            <div className="doc-icon skeleton-base" />
            <div className="doc-info">
              <div className="doc-title">
                <span className="invisible">이름</span>
                <span className="skeleton-base ml-1 inline-block h-[0.75em] w-20 rounded-[4px] align-middle" />
              </div>
              <div className="doc-meta">
                <span className="invisible">기간</span>
                <span className="skeleton-base ml-1 inline-block h-[0.75em] w-28 rounded-[4px] align-middle" />
              </div>
            </div>
            <span className="badge-mini skeleton-base">
              <span className="invisible">주담당</span>
            </span>
          </div>
        );
        if (!wrapped) return row;
        return <div key={`${dataComponent}-${index}-wrap`}>{row}</div>;
      })}
    </>
  );
}

export function MobileSearchBar({
  "data-component": dataComponent,
  placeholder,
  label,
  value,
  onChange,
}: {
  "data-component": string;
  placeholder: string;
  label: string;
  value?: string;
  onChange?: (value: string) => void;
}) {
  return (
    <div
      data-component={dataComponent}
      data-slot="search-bar"
      className="search-bar"
    >
      <Search size={14} strokeWidth={2.5} />
      <input
        name={`${label}Search`}
        autoComplete="off"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value ?? ""}
        onChange={(e) => onChange?.(e.target.value)}
      />
    </div>
  );
}
