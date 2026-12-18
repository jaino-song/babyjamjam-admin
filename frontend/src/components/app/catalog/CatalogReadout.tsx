import { useEffect, useState } from "react";
import { useGlintUiScaleValue } from "@/components/app/v3/useGlintUiScale";
import { catalogCopy } from "./catalog-sample-content";
import styles from "./catalog.module.css";

function resolveScale(value: string, probeWidth: string) {
  const trimmed = value.trim();
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return Number(trimmed);

  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  Object.assign(probe.style, {
    position: "fixed",
    visibility: "hidden",
    width: probeWidth,
  });
  document.body.append(probe);
  const width = getComputedStyle(probe).width;
  probe.remove();

  return /^\d+(?:\.\d+)?px$/.test(width) ? Number.parseFloat(width) / 1000 : undefined;
}

export function CatalogReadout() {
  const publishedScale = useGlintUiScaleValue();
  const [viewport, setViewport] = useState<{ width: number; pointer: "coarse" | "fine" }>();
  const [scales, setScales] = useState<{ scale?: number; textScale?: number }>();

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

  useEffect(() => {
    function readScales() {
      setScales({
        scale: resolveScale(
          getComputedStyle(document.documentElement).getPropertyValue("--glint-ui-scale"),
          "calc(var(--glint-ui-scale) * 1000px)",
        ),
        textScale: resolveScale(
          getComputedStyle(document.documentElement).getPropertyValue("--glint-ui-text-scale"),
          "calc(var(--glint-ui-text-scale) * 1000px)",
        ),
      });
    }

    readScales();
  }, [publishedScale]);

  const readings = [
    ["viewport", catalogCopy.viewport, viewport?.width],
    ["scale", catalogCopy.scale, scales?.scale],
    ["text-scale", catalogCopy.textScale, scales?.textScale],
    ["pointer", catalogCopy.pointer, viewport?.pointer],
  ] as const;

  return (
    <header data-component="desktop_catalog_page_readout" data-source-component="CatalogReadout">
      <h1 data-component="desktop_catalog_page_readout_title" className="text-title-page">
        {catalogCopy.title}
      </h1>
      <dl data-slot="catalog-readout-values" className={styles["catalog-readout-values"]}>
        {readings.map(([key, label, value]) => (
          <div key={key} data-component={`desktop_catalog_page_readout_${key}`}>
            <dt className="text-caption">{label}</dt>
            <dd className="text-label tabular-nums">{value ?? catalogCopy.unavailable}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}
