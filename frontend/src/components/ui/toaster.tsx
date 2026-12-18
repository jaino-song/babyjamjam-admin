"use client";

import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { STATUS_SURFACE } from "@/components/app/ui/status-surface";
import { Check, X } from "lucide-react";
import { usePathname } from "next/navigation";

import { useToasterLook } from "./toaster-look";

/**
 * Desktop toasts sit in the bottom-right corner, out of the way of the sidebar
 * and the primary content column. Mobile centres them above the tab bar
 * instead — see the mobile Toaster.
 */
const TOASTER_POSITION = "fixed bottom-6 right-6 w-[calc(100vw-48px)] max-w-[calc(420px*var(--glint-ui-scale,1))]";

/**
 * Above the dialog layer (z-50). At the same z-index a dialog portalled to the
 * end of the body wins on DOM order, which hid every toast raised from inside a
 * modal.
 */
const TOASTER_LAYER = "z-[1000]";
const SERVICE_RECORD_ADMIN_PREFIX = "/service-record-admin";

const VARIANT_SURFACE = {
  // A plain toast is a floating surface rather than a state, so it keeps the
  // white card colour. The neutral status tint is close enough to the page
  // background that it would read as a smudge rather than a card.
  default: "bg-card border-v3-border text-v3-text",
  success: STATUS_SURFACE.success,
  destructive: STATUS_SURFACE.danger,
} as const;

const BAR_VARIANT_ICON = {
  default: null,
  success: {
    disc: "bg-green-500",
    glyph: <Check className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))]" strokeWidth={3} />,
  },
  destructive: {
    disc: "bg-red-500",
    glyph: <span className="text-[length:calc(14px*var(--glint-ui-text-scale,1))] font-bold leading-none">!</span>,
  },
} as const;

export interface ToasterProps {
  closeSize?: "touch" | "compact";
}

export function Toaster({ closeSize = "touch" }: ToasterProps = {}) {
  const { toasts, dismiss } = useToast();
  const look = useToasterLook();
  const pathname = usePathname();
  const isServiceRecordAdmin = pathname === SERVICE_RECORD_ADMIN_PREFIX ||
    pathname?.startsWith(`${SERVICE_RECORD_ADMIN_PREFIX}/`);
  const compact = isServiceRecordAdmin || closeSize === "compact";

  return (
    <div
      // The container is the live region, not the individual toast: a region
      // has to exist before content lands in it to be announced reliably.
      role="status"
      aria-live="polite"
      data-slot="toaster-viewport"
      className={cn(
        TOASTER_POSITION,
        TOASTER_LAYER,
        "pointer-events-none flex flex-col gap-2",
      )}
    >
      {toasts.map((toast) => {
        if (look === "bar") {
          const variant = toast.variant ?? "default";
          const icon = BAR_VARIANT_ICON[variant];

          return (
            <div
              data-slot="toast"
              data-variant={variant}
              key={toast.id}
              className={cn(
                "group pointer-events-auto relative flex items-center gap-[calc(12px*var(--glint-ui-scale,1))] rounded-[calc(14px*var(--glint-ui-scale,1))] bg-v3-dark px-[calc(16px*var(--glint-ui-scale,1))] py-[calc(13px*var(--glint-ui-scale,1))] text-white shadow-[0_8px_24px_rgba(15,28,51,0.28)] transition-all duration-300",
                "animate-in slide-in-from-bottom-2 fade-in-0",
              )}
            >
              {icon && (
                <span
                  data-slot="toast-icon"
                  aria-hidden="true"
                  className={cn(
                    "flex h-[calc(24px*var(--glint-ui-scale,1))] w-[calc(24px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-full text-white",
                    icon.disc,
                  )}
                >
                  {icon.glyph}
                </span>
              )}
              <div className="grid min-w-0 flex-1 gap-[calc(2px*var(--glint-ui-scale,1))] break-keep">
                {toast.title && (
                  <p data-slot="toast-title" className="text-[length:calc(14.5px*var(--glint-ui-text-scale,1))] font-semibold leading-snug">
                    {toast.title}
                  </p>
                )}
                {toast.description && (
                  <p data-slot="toast-description" className="text-[length:calc(13px*var(--glint-ui-text-scale,1))] leading-snug text-white/75">
                    {toast.description}
                  </p>
                )}
              </div>
              {toast.action}
              <button
                data-slot="toast-close"
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label="알림 닫기"
                className={cn(
                  "absolute flex items-center justify-center rounded-full border border-white/20 bg-v3-dark text-white opacity-0 transition-opacity focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-[#9cc3ff] group-hover:opacity-100",
                  compact
                    ? "-right-[calc(8px*var(--glint-ui-scale,1))] -top-[calc(8px*var(--glint-ui-scale,1))] h-[calc(24px*var(--glint-ui-scale,1))] w-[calc(24px*var(--glint-ui-scale,1))]"
                    : "-right-[calc(12px*var(--glint-ui-scale,1))] -top-[calc(12px*var(--glint-ui-scale,1))] h-[calc(32px*var(--glint-ui-scale,1))] w-[calc(32px*var(--glint-ui-scale,1))] after:absolute after:left-1/2 after:top-1/2 after:h-[calc(44px*var(--glint-ui-touch-scale,1))] after:w-[calc(44px*var(--glint-ui-touch-scale,1))] after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']",
                )}
              >
                <X className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))]" />
              </button>
            </div>
          );
        }

        return (
          <div
            key={toast.id}
            className={cn(
              "group pointer-events-auto relative flex items-center justify-between gap-4 rounded-[calc(var(--choice-toast-card-radius)*var(--glint-ui-scale,1))] border p-4 shadow-lg transition-all duration-300",
              compact ? "pr-8" : "pr-12",
              "animate-in slide-in-from-bottom-2 fade-in-0",
              VARIANT_SURFACE[toast.variant ?? "default"],
            )}
          >
            <div className="grid gap-1">
              {toast.title && (
                <p className="text-sm font-semibold">{toast.title}</p>
              )}
              {toast.description && (
                <p className="text-sm opacity-90">{toast.description}</p>
              )}
            </div>
            {toast.action}
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              aria-label="알림 닫기"
              className={cn(
                "absolute rounded-md opacity-0 transition-opacity focus:opacity-100 focus:outline-none focus:ring-2 group-hover:opacity-100",
                compact
                  ? "right-2 top-2 p-1"
                  : "right-1 top-1 inline-flex items-center justify-center h-[calc(32px*var(--glint-ui-scale,1))] w-[calc(32px*var(--glint-ui-scale,1))] p-0 after:absolute after:left-1/2 after:top-1/2 after:h-[calc(44px*var(--glint-ui-touch-scale,1))] after:w-[calc(44px*var(--glint-ui-touch-scale,1))] after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']",
              )}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
