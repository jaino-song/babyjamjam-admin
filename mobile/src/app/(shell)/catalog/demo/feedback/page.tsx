import { notFound } from "next/navigation";
import { DemoFeedbackScreen } from "@/components/app/catalog/demo/DemoFeedbackScreen";

export default function DemoFeedbackPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return <DemoFeedbackScreen />;
}
