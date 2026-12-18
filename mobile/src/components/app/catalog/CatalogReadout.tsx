import { useEffect, useState } from "react";
import { catalogCopy } from "./catalog-sample-content";
import styles from "./catalog.module.css";

export function CatalogReadout() {
  const [viewport, setViewport] = useState<{ width: number; pointer: "coarse" | "fine" }>();

  useEffect(() => {
    function readViewport() {
      setViewport({
        width: window.innerWidth,
        pointer: window.matchMedia("(pointer: coarse)").matches ? "coarse" : "fine",
      });
    }

    readViewport();
    window.addEventListener("resize", readViewport);
    return () => window.removeEventListener("resize", readViewport);
  }, []);

  const readings = [
    ["viewport", catalogCopy.viewport, viewport?.width],
    ["pointer", catalogCopy.pointer, viewport?.pointer],
    ["scale", catalogCopy.scale, catalogCopy.noScale],
  ] as const;

  return (
    <header data-component="mobile_catalog_page_readout" data-source-component="CatalogReadout">
      <h1 data-component="mobile_catalog_page_readout_title" className="text-title-page">
        {catalogCopy.title}
      </h1>
      <dl data-slot="catalog-readout-values" className={styles["catalog-readout-values"]}>
        {readings.map(([key, label, value]) => (
          <div key={key} data-component={`mobile_catalog_page_readout_${key}`}>
            <dt className="text-caption">{label}</dt>
            <dd className="text-label tabular-nums">{value ?? catalogCopy.unavailable}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}
