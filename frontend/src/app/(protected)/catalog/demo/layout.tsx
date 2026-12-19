import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DesktopDemoShell } from "@/components/app/catalog/demo/DesktopDemoShell";

export default function DemoLayout({ children }: { children: ReactNode }) {
  if (process.env.NODE_ENV !== "development") notFound();

  return <DesktopDemoShell>{children}</DesktopDemoShell>;
}
