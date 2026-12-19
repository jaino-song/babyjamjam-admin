"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { setToasterLook } from "@/components/ui/toaster-look";
import { cn } from "@/lib/utils";
import { catalogPretendard } from "../choices/catalog-fonts";
import { DESKTOP_CHOICE_ROWS } from "../choices/choice-candidates";
import choices from "../choices/choices.module.css";
import "../choices/page-choices.css";
import { DemoChoiceBar } from "./DemoChoiceBar";
import { demoContent } from "./demo-content";
import { applyPick, resolveDemoPicks, type DemoPageId, type DemoPicks } from "./demo-picks";
import styles from "./demo.module.css";

const component = "desktop_catalog_demo";
const pages: readonly DemoPageId[] = ["list", "detail", "form", "feedback"];

export function DesktopDemoShell({ children }: { children: ReactNode }) {
  const [picks, setPicks] = useState<DemoPicks>({});
  const applied = useMemo(() => resolveDemoPicks(DESKTOP_CHOICE_ROWS, picks), [picks]);

  useEffect(() => {
    const root = document.documentElement;
    const properties = Object.entries(applied.rootValues);
    const attributes = Object.entries(applied.rootAttributes);

    for (const [name, value] of properties) root.style.setProperty(name, value);
    for (const [name, value] of attributes) root.setAttribute(name, value);
    setToasterLook(applied.toasterLook);

    return () => {
      for (const [name] of properties) root.style.removeProperty(name);
      for (const [name] of attributes) root.removeAttribute(name);
      setToasterLook(null);
    };
  }, [applied]);

  return (
    <div data-component={component} data-source-component="DesktopDemoShell" className="relative h-full min-h-0 overflow-y-auto">
      <div className={styles["demo-layout"]} data-slot="demo-layout">
        <nav
          aria-label={demoContent.navigation.label}
          data-component={`${component}_navigation`}
          data-slot="navigation"
          className={styles.navigation}
        >
          {pages.map((page) => (
            <Button key={page} asChild size="sm" variant="secondary">
              <Link href={`/catalog/demo/${page}`} prefetch={false} data-component={`${component}_navigation_${page}`}>
                {demoContent.navigation[page]}
              </Link>
            </Button>
          ))}
          <Button asChild size="sm" variant="outline">
            <Link href="/catalog" prefetch={false} data-component={`${component}_navigation_catalog`}>
              {demoContent.navigation.catalog}
            </Link>
          </Button>
        </nav>
        <DemoChoiceBar
          data-component={`${component}_choice-bar`}
          picks={picks}
          onPick={(row, facet, candidate) => setPicks((previous) =>
            applyPick(DESKTOP_CHOICE_ROWS, previous, row, facet, candidate))}
          onReset={() => setPicks({})}
        />
        <div
          data-demo-scope=""
          className={cn(choices.cell, catalogPretendard.variable)}
          style={applied.scopeStyle}
          {...applied.scopeAttributes}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
