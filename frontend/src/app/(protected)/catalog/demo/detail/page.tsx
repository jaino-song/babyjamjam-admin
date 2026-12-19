import { notFound } from "next/navigation";
import { DemoDetailScreen } from "@/components/app/catalog/demo/DemoDetailScreen";

export default function DemoDetailPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return <DemoDetailScreen />;
}
