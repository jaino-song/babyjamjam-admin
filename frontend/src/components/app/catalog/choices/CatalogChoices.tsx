import { catalogChoiceCopy as copy } from "../catalog-sample-content";
import styles from "../catalog.module.css";
import { ChoiceRow } from "./ChoiceRow";
import { renderChoiceSamples } from "./ChoiceSamples";
import { PageChoiceSwitcher } from "./PageChoiceSwitcher";
import { DESKTOP_CHOICE_ROWS } from "./choice-candidates";

export function CatalogChoices() {
  const cellRows = Object.fromEntries(
    DESKTOP_CHOICE_ROWS.filter(({ scope }) => scope === "cell").map((row) => [
      row.id,
      <ChoiceRow
        key={row.id}
        row={row}
        renderSamples={(facetIndex, base) => renderChoiceSamples(row.id, facetIndex, base)}
      />,
    ]),
  );

  return (
    <div
      data-component="desktop_catalog_page_choices"
      data-source-component="CatalogChoices"
      data-slot="catalog-choices"
      data-catalog-part="choices"
      className={styles["catalog-choices"]}
    >
      <h2 className="text-title-panel">{copy.title}</h2>
      <PageChoiceSwitcher rows={DESKTOP_CHOICE_ROWS} cellRows={cellRows} />
    </div>
  );
}
