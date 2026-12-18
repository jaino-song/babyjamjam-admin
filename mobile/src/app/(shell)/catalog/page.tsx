import { notFound } from "next/navigation";
import { MobileCatalog } from "@/components/app/catalog/MobileCatalog";
import "@/components/app/mobile-redesign/redesign.css";

export default function CatalogPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return <MobileCatalog />;
}
