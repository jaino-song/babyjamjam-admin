import { notFound } from "next/navigation";
import { DesktopCatalog } from "@/components/app/catalog/DesktopCatalog";

export default function CatalogPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return <DesktopCatalog />;
}
