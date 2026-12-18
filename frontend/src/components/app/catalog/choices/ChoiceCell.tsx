import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import styles from "../catalog.module.css";
import type { ChoiceCandidate } from "./choice-candidates";
import drawn from "./choices.module.css";

function candidateStyle(values: ChoiceCandidate["values"]): CSSProperties | undefined {
  const { "font-family": fontFamily, "font-variant-numeric": fontVariantNumeric, ...custom } = values;
  if (Object.keys(values).length === 0) return undefined;
  return { ...custom, fontFamily, fontVariantNumeric };
}

export function ChoiceCell({ candidate, children, note, component = "desktop_catalog_page_choices_cell" }: {
  candidate: ChoiceCandidate;
  children: ReactNode;
  note?: string;
  component?: string;
}) {
  return (
    <div
      data-component={component}
      data-source-component="ChoiceCell"
      data-slot="catalog-choice-cell"
      data-choice-cell={candidate.id}
      style={candidateStyle(candidate.values)}
      className={cn(drawn.cell, styles["catalog-choice-cell"])}
      {...candidate.attributes}
    >
      <p data-slot="catalog-choice-label" className={cn("text-label", styles["catalog-choice-label"])}>
        {candidate.label}
      </p>
      {note && <p className="text-caption">{note}</p>}
      <div data-slot="catalog-grid" className={styles["catalog-grid"]}>{children}</div>
    </div>
  );
}
