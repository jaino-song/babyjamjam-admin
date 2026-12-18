"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { setToasterLook } from "@/components/ui/toaster-look";
import { catalogChoiceCopy as copy } from "../catalog-sample-content";
import styles from "../catalog.module.css";
import type { ChoiceRowId } from "../choice-settings";
import type { ChoiceCandidate, ChoiceRowSpec } from "./choice-candidates";
import "./page-choices.css";

function removeChoice(root: HTMLElement, candidate: ChoiceCandidate) {
  for (const name of Object.keys(candidate.values)) root.style.removeProperty(name);
  for (const name of Object.keys(candidate.attributes ?? {})) root.removeAttribute(name);
}

export function PageChoiceSwitcher({ rows, cellRows }: {
  rows: readonly ChoiceRowSpec[];
  cellRows?: Partial<Record<ChoiceRowId, ReactNode>>;
}) {
  const applied = useRef(new Map<ChoiceRowId, ChoiceCandidate>());
  const [active, setActive] = useState<Partial<Record<ChoiceRowId, string>>>({});

  useEffect(() => {
    const root = document.documentElement;
    const appliedChoices = applied.current;
    return () => {
      for (const candidate of appliedChoices.values()) removeChoice(root, candidate);
      appliedChoices.clear();
      setToasterLook(null);
    };
  }, []);

  function select(row: ChoiceRowId, candidate: ChoiceCandidate) {
    const root = document.documentElement;
    const previous = applied.current.get(row);
    if (previous) removeChoice(root, previous);
    if (candidate.id === "today") {
      applied.current.delete(row);
    } else {
      for (const [name, value] of Object.entries(candidate.values)) root.style.setProperty(name, value);
      for (const [name, value] of Object.entries(candidate.attributes ?? {})) root.setAttribute(name, value);
      applied.current.set(row, candidate);
    }
    if (row === "C13") setToasterLook(candidate.toasterLook ?? null);
    setActive((selections) => ({ ...selections, [row]: candidate.id }));
  }

  return (
    <>
      {rows.map(({ id, title, scope, facets }) => {
        if (scope === "cell") return <Fragment key={id}>{cellRows?.[id]}</Fragment>;

        const component = `desktop_catalog_page_choices_${id.toLowerCase()}`;
        const options = [facets[0].candidates[0], ...facets.flatMap(({ candidates }) => candidates.slice(1))];

        return (
          <section
            key={id}
            id={id.toLowerCase()}
            data-component={component}
            data-slot="catalog-choice-row"
            data-choice-row={id}
            aria-labelledby={`${id}-heading`}
            className={styles["catalog-choice-row"]}
          >
            <h3 id={`${id}-heading`} className="text-title-panel">{id} · {title}</h3>
            <p className="text-caption">{copy.wholePage}</p>
            <div
              role="group"
              aria-label={title}
              data-component={`${component}_options`}
              data-slot="catalog-choice-options"
              data-page-choice-row={id}
              className={styles["catalog-choice-options"]}
            >
              {options.map((candidate) => {
                const pressed = (active[id] ?? "today") === candidate.id;
                return (
                  <Button
                    key={candidate.id}
                    type="button"
                    variant={pressed ? "positive" : "outline"}
                    data-component={`${component}_options_${candidate.id}`}
                    data-page-choice-option={candidate.id}
                    aria-pressed={pressed}
                    className="h-auto min-h-(--control-height-md) max-w-full whitespace-normal py-2 text-left"
                    onClick={() => select(id, candidate)}
                  >
                    {candidate.label}
                  </Button>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}
