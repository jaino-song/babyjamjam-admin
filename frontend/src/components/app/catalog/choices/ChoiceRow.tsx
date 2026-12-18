import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { catalogChoiceCopy as copy } from "../catalog-sample-content";
import styles from "../catalog.module.css";
import { ChoiceCell } from "./ChoiceCell";
import { catalogPretendard } from "./catalog-fonts";
import type { ChoiceRowSpec } from "./choice-candidates";

export function ChoiceRow({ row, renderSamples }: {
  row: ChoiceRowSpec;
  renderSamples: (facetIndex: number, base: string) => ReactNode;
}) {
  const { id, title, facets } = row;
  const component = `desktop_catalog_page_choices_${id.toLowerCase()}`;
  const note = id === "C14" ? `${copy.minimumSamples} ${copy.portalToday}`
    : id === "C15" || id === "C16" ? copy.portalToday
    : undefined;
  return (
    <section
      id={id.toLowerCase()}
      data-component={component}
      data-source-component="ChoiceRow"
      data-slot="catalog-choice-row"
      data-choice-row={id}
      aria-labelledby={`${id}-heading`}
      className={cn(styles["catalog-choice-row"], id === "C15" && catalogPretendard.variable)}
    >
      <h3 id={`${id}-heading`} className="text-title-panel">{id} · {title}</h3>
      {facets.map((facet, index) => (
        <div
          key={facet.title}
          data-component={`${component}_facet-${index + 1}`}
          data-slot="catalog-choice-facet"
          data-choice-facet={index}
          className={styles["catalog-choice-facet"]}
        >
          <h4 className="text-label font-semibold">{facet.title}</h4>
          <div data-slot="catalog-choice-cells" className={styles["catalog-choice-cells"]}>
            {facet.candidates.map((candidate) => {
              const base = `${component}_facet-${index + 1}_${candidate.id}`;
              return (
                <ChoiceCell key={candidate.id} candidate={candidate} component={base} note={note}>
                  {renderSamples(index, base)}
                </ChoiceCell>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}
