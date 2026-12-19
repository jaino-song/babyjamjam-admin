import type { ReactElement } from "react";

export function DemoMark({ kind, children }: {
  kind: "content-card" | "status-badge" | "tag-pill" | "error-field";
  children: ReactElement;
}) {
  return <div data-demo-kind={kind} data-source-component="DemoMark" style={{ display: "contents" }}>{children}</div>;
}
