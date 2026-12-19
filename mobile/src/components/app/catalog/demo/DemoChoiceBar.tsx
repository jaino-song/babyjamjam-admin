"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { catalogChoiceCopy } from "../catalog-sample-content";
import type { ChoiceRowId } from "../choice-settings";
import { MOBILE_CHOICE_ROWS } from "../choices/choice-candidates";
import { demoContent } from "./demo-content";
import type { DemoPicks } from "./demo-picks";
import styles from "./demo.module.css";

function optionTitle(label: string) {
  const segments = label.split(" · ");
  const detail = segments.findIndex((segment) =>
    segment === catalogChoiceCopy.drawn || segment.includes(": ") || segment.includes("="));
  return (detail < 0 ? segments : segments.slice(0, detail)).join(" · ");
}

export function DemoChoiceBar({
  picks,
  onPick,
  onReset,
  "data-component": component,
}: {
  picks: DemoPicks;
  onPick: (row: ChoiceRowId, facet: number, candidate: string) => void;
  onReset: () => void;
  "data-component": string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const copy = demoContent.bar;
  const panel = `${component}_panel`;

  return (
    <section
      data-component={component}
      data-slot="choice-bar"
      data-source-component="DemoChoiceBar"
      className={styles["choice-bar"]}
      aria-label={copy.label}
    >
      <Button type="button" size="sm" variant="outline" data-component={`${component}_toggle`}
        data-demo-bar-toggle="" aria-controls={panelId} aria-expanded={open} onClick={() => setOpen(!open)}>
        {copy.label} ({Object.keys(picks).length})
      </Button>
      <div id={panelId} hidden={!open} data-component={panel} data-slot="choice-panel"
        className={styles["choice-panel"]}>
        <p>{copy.notice}</p>
        <Button type="button" size="sm" variant="outline" data-demo-reset=""
          data-component={`${panel}_reset`} onClick={onReset}>
          {copy.reset}
        </Button>
        <div data-slot="choice-rows" className={styles["choice-rows"]}>
          {MOBILE_CHOICE_ROWS.map((row) => {
            const rowBase = `${panel}_${row.id.toLowerCase()}`;
            return (
              <section key={row.id} data-component={rowBase} data-slot="choice-row" className={styles["choice-row"]}>
                <h2>{row.id} · {row.title}</h2>
                {row.facets.map((facet, index) => {
                  const facetBase = `${rowBase}_facet-${index}`;
                  const picked = picks[`${row.id}/${index}`] ?? "today";
                  const active = facet.candidates.find(({ id }) => id === picked);
                  return (
                    <div
                      key={facet.title}
                      role="group"
                      aria-label={`${row.title} ${facet.title}`}
                      data-demo-choice-row={row.id}
                      data-demo-choice-facet={index}
                      data-component={facetBase}
                      data-slot="choice-group"
                      className={styles["choice-group"]}
                    >
                      <p>{facet.title}</p>
                      <div data-slot="choice-options" className={styles["choice-options"]}>
                        {facet.candidates.map((candidate) => {
                          const pressed = picked === candidate.id;
                          const marked = row.id === "C15" || (row.scope === "cell" && !!candidate.attributes);
                          return (
                            <Button
                              type="button"
                              size="sm"
                              variant={pressed ? "default" : "outline"}
                              key={candidate.id}
                              title={candidate.label}
                              data-component={`${facetBase}_${candidate.id}`}
                              data-demo-choice-option={candidate.id}
                              aria-pressed={pressed}
                              className="h-auto min-h-(--control-height-md) max-w-full whitespace-normal py-2 text-left"
                              onClick={() => onPick(row.id, index, candidate.id)}
                            >
                              {optionTitle(candidate.label)}
                              {marked && <span aria-hidden="true">{copy.scopeMark}</span>}
                            </Button>
                          );
                        })}
                      </div>
                      {active && active.id !== "today" && <p data-slot="choice-label">{active.label}</p>}
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>
      </div>
    </section>
  );
}
