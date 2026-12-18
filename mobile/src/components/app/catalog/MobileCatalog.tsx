"use client";

import { CatalogReadout } from "./CatalogReadout";
import { catalogCopy } from "./catalog-sample-content";
import styles from "./catalog.module.css";
import { CatalogChoices } from "./choices/CatalogChoices";
import { InventoryBadges } from "./inventory/InventoryBadges";
import { InventoryButtons } from "./inventory/InventoryButtons";
import { InventoryCards } from "./inventory/InventoryCards";
import { InventoryInputs } from "./inventory/InventoryInputs";
import { InventoryToasts } from "./inventory/InventoryToasts";

export function MobileCatalog() {
  return (
    <div
      data-component="mobile_catalog_page"
      data-source-component="MobileCatalog"
      className="flex h-[calc(100dvh-176px)] min-h-0 flex-col"
    >
      <div data-slot="catalog-scroll" className="min-h-0 flex-1 overflow-y-auto">
        <div data-slot="catalog-layout" className={styles["catalog-layout"]}>
          <CatalogReadout />
          <CatalogChoices />
          <div
            id="catalog-inventory"
            data-component="mobile_catalog_page_inventory"
            data-slot="catalog-inventory"
            data-catalog-part="inventory"
            className={styles["catalog-inventory"]}
          >
            <h2 data-component="mobile_catalog_page_inventory_heading" className="text-title-panel">
              {catalogCopy.inventory}
            </h2>
            <InventoryButtons />
            <InventoryInputs />
            <InventoryCards />
            <InventoryBadges />
            <InventoryToasts />
          </div>
        </div>
      </div>
    </div>
  );
}
