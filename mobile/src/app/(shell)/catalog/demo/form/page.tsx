import { notFound } from "next/navigation";
import { DemoFormScreen } from "@/components/app/catalog/demo/DemoFormScreen";

export default function DemoFormPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return <DemoFormScreen />;
}
