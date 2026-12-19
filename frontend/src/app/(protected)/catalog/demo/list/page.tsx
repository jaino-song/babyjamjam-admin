import { notFound } from "next/navigation";
import { DemoListScreen } from "@/components/app/catalog/demo/DemoListScreen";

export default function DemoListPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return <DemoListScreen />;
}
