"use client";

import React from "react";

const SOURCE_COMPONENT = "InfoRow";
interface InfoRowProps {
  "data-component"?: string;
  label: string;
  value: React.ReactNode;
  wrap?: "auto" | "value";
}

export function InfoRow({
  "data-component": dataComponent,
  label,
  value,
  wrap = "auto",
}: InfoRowProps) {
  const wrapValue = wrap === "value";

  return (
    <div
      data-component={dataComponent}
      data-source-component={SOURCE_COMPONENT}
      className={`flex items-center justify-between py-2.5 border-b border-v3-border last:border-b-0${wrapValue ? " gap-3" : ""}`}
    >
      <span className={`text-[0.8rem] text-v3-text-muted${wrapValue ? " max-w-[55%] shrink-0 break-keep [overflow-wrap:anywhere]" : ""}`}>{label}</span>
      <span className={`text-[0.8rem] font-semibold text-v3-dark${wrapValue ? " min-w-0 break-keep text-right" : ""}`}>{value}</span>
    </div>
  );
}
