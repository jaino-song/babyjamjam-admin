import { notFound, redirect } from "next/navigation";

export default function DemoIndexPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  redirect("/catalog/demo/list");
}
