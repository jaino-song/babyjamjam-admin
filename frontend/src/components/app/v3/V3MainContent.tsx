"use client";

import { usePathname } from "next/navigation";
import { isLayoutExcluded } from "@/lib/constants/v3-layout";
import { cn } from "@/lib/utils";
import { FloatingQuickActions } from "./FloatingQuickActions";
import { useGlintUiScaleStyle } from "./useGlintUiScale";

const SOURCE_COMPONENT = "V3MainContent";

/**
 * The desktop quick-actions rail is hidden for now (David, 2027-01-02: no
 * clear use yet). Set this back to true to show it again on every page.
 */
const QUICK_ACTIONS_VISIBLE: boolean = false;

interface V3MainContentProps {
  children: React.ReactNode;
  "data-component": string;
}

export function V3MainContent({
  children,
  "data-component": dataComponent,
}: V3MainContentProps) {
  const pathname = usePathname();
  const excluded = isLayoutExcluded(pathname);
  const isAgentPage = pathname === "/agent";
  const isSelectBranchPage = pathname === "/select-branch";
  const shouldApplyGlintUiScale = !excluded && !isSelectBranchPage;
  const scaledStyle = useGlintUiScaleStyle(shouldApplyGlintUiScale);
  const shouldWrapBody = !excluded && !isSelectBranchPage;
  const shouldRenderQuickActions = shouldWrapBody && QUICK_ACTIONS_VISIBLE;
  const paddingClassName = isSelectBranchPage
    ? "p-0 md:p-0"
    : excluded
      ? "px-[calc(16px*var(--glint-ui-scale,1))] py-[calc(16px*var(--glint-ui-scale,1))] md:px-[calc(32px*var(--glint-ui-scale,1))]"
      : "px-[calc(16px*var(--glint-ui-scale,1))] pb-[calc(80px*var(--glint-ui-scale,1))] pt-[calc(80px*var(--glint-ui-scale,1))] md:pb-[calc(32px*var(--glint-ui-scale,1))] md:pl-[calc(min(20vw,240px)*var(--glint-ui-scale,1)+16px*var(--glint-ui-scale,1))] md:pr-[calc(16px*var(--glint-ui-scale,1))] md:pt-[calc(32px*var(--glint-ui-scale,1))]";

  return (
    <main
      data-component={dataComponent}
      data-slot="main-content"
      data-source-component={SOURCE_COMPONENT}
      data-mode="desktop"
      style={scaledStyle}
      className={cn(
        isAgentPage ? "h-dvh overflow-hidden bg-v3-dim-white max-md:!pb-[calc(96px+env(safe-area-inset-bottom))]" : "h-screen overflow-hidden bg-v3-dim-white",
        shouldWrapBody && "md:flex md:flex-row md:items-stretch md:gap-[calc(16px*var(--glint-ui-scale,1))]",
        paddingClassName,
      )}
    >
      {shouldWrapBody ? (
        <>
          <div
            data-component={`${dataComponent}_body`}
            data-slot="main-content-body"
            className="h-full min-h-0 min-w-0 flex-1 overflow-hidden"
          >
            {children}
          </div>
          {shouldRenderQuickActions ? (
            <FloatingQuickActions data-component={`${dataComponent}_quick-actions`} />
          ) : null}
        </>
      ) : (
        children
      )}
    </main>
  );
}
