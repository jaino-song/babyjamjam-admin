"use client";

import { Button } from "@/components/ui/button";
import { catalogChoiceCopy } from "../catalog-sample-content";
import type { ChoiceRowId } from "../choice-settings";
import { DESKTOP_CHOICE_ROWS } from "../choices/choice-candidates";
import { demoContent } from "./demo-content";
import type { DemoPicks } from "./demo-picks";
import styles from "./demo.module.css";

function optionTitle(label: string) {
  const segments = label.split(" · ");
  const detail = segments.findIndex((segment) =>
    segment === catalogChoiceCopy.drawn || segment.includes(": ") || segment.includes('="'));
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
  return (
    <section
      data-component={component}
      data-source-component="DemoChoiceBar"
      data-slot="choice-bar"
      className={styles["choice-bar"]}
      aria-label={demoContent.bar.label}
    >
      <p>{demoContent.bar.notice}</p>
      <div>
        <Button type="button" size="sm" variant="outline" data-demo-reset="" data-component={`${component}_reset`} onClick={onReset}>
          {demoContent.bar.reset}
        </Button>
      </div>
      <div data-slot="choice-rows" className={styles["choice-rows"]}>
        {DESKTOP_CHOICE_ROWS.map((row) => {
          const rowBase = `${component}_${row.id.toLowerCase()}`;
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
                            variant={pressed ? "positive" : "outline"}
                            key={candidate.id}
                            title={candidate.label}
                            data-component={`${facetBase}_${candidate.id}`}
                            data-demo-choice-option={candidate.id}
                            aria-pressed={pressed}
                            className={styles["choice-option"]}
                            data-slot="choice-option"
                            onClick={() => onPick(row.id, index, candidate.id)}
                          >
                            {optionTitle(candidate.label)}
                            {marked && <span aria-hidden="true">{demoContent.bar.scopeMark}</span>}
                          </Button>
                        );
                      })}
                    </div>
                    {active && active.id !== "today" && (
                      <p
                        data-slot={row.id === "C14" ? "long-choice-label" : "choice-label"}
                        className={row.id === "C14" ? styles["long-choice-label"] : undefined}
                        tabIndex={row.id === "C14" ? 0 : undefined}
                      >
                        {active.label}
                      </p>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </section>
  );
}
