import { notFound } from "next/navigation";
import "@/components/app/mobile-redesign/redesign.css";
import type { ReactNode } from "react";
import { MobileDemoShell } from "@/components/app/catalog/demo/MobileDemoShell";

export default function DemoLayout({ children }: { children: ReactNode }) {
  if (process.env.NODE_ENV !== "development") notFound();

  return <MobileDemoShell>{children}</MobileDemoShell>;
}
