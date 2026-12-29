"use client";

import { useParams } from "next/navigation";
import { MessageTemplateDetail } from "@/components/app/messages/MessageTemplateDetail";

export default function EditTemplatePage() {
  const { id } = useParams<{ id: string }>();
  return <MessageTemplateDetail id={typeof id === "string" ? id : ""} />;
}
