"use client";

import { useState } from "react";
import type { ReactNode, RefObject, UIEvent } from "react";

const SOURCE_COMPONENT = "ListCardBody";
export interface ListCardBodyProps {
  "data-component": string;
  children: ReactNode;
  scrollRef?: RefObject<HTMLDivElement | null>;
}

export function ListCardBody({
  "data-component": dataComponent,
  children,
  scrollRef,
}: ListCardBodyProps) {
  const [hasTopOverflow, setHasTopOverflow] = useState(false);
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    setHasTopOverflow(event.currentTarget.scrollTop > 1);
  };

  return (
    <div
      ref={scrollRef}
      className={`list-card-scroll${hasTopOverflow ? " has-top-overflow" : ""}`}
      data-slot="list-card-scroll"
      data-component={dataComponent}
      data-source-component={SOURCE_COMPONENT}
      onScroll={handleScroll}
    >
      {children}
    </div>
  );
}


export function ContractListLoadingRows({
  "data-component": dataComponent,
  rowCount,
  serviceRecords,
}: {
  "data-component": string;
  rowCount: number;
  serviceRecords: boolean;
}) {
  return Array.from({ length: rowCount }, (_, index) => (
    <div
      key={index}
      className={`list-item contracts-loading-row${serviceRecords ? " service-record-list-item" : ""}`}
      data-component={dataComponent}
      data-slot="list-item"
      data-source-component="ContractListLoadingRows"
      aria-hidden="true"
    >
      <span className="contracts-loading-avatar skeleton-base" data-slot="contracts-loading-avatar" />
      <span className="contracts-loading-text" data-slot="contracts-loading-text">
        <span className="contracts-loading-name skeleton-base" data-slot="contracts-loading-name" />
        <span className="contracts-loading-meta skeleton-base" data-slot="contracts-loading-meta" />
      </span>
      <span className="contracts-loading-badge skeleton-base" data-slot="contracts-loading-badge" />
    </div>
  ));
}
