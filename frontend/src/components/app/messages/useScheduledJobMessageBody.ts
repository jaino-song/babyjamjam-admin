"use client";

import { useSystemTemplate } from "@/features/system-templates/hooks";
import { useActiveBranchId } from "@/features/system-templates/branch-context";
import { SMS_TRIGGER_TO_SYSTEM_TEMPLATE } from "@/features/message-triggers/channel";
import type { UpcomingMessageTriggerJob } from "@/features/message-triggers/types";
import { serviceInfoMsgTemplate } from "@/components/app/messages/templates/messageTemplate/serviceInfoMsg";
import { renderTemplate } from "@/lib/template-utils";

/**
 * What the 메시지 내용 body of a scheduled job can show right now.
 * - ready: text is known (payload text, rendered template, or the built-in default).
 * - pending: the linked template is still being fetched; only the body waits.
 * - failed: the template fetch ended in an error; retryable.
 * - unsupported: this job type has no template to render a body from.
 */
export type ScheduledJobMessageBodyState =
  | { status: "ready"; body: string }
  | { status: "pending" }
  | { status: "failed"; retry: () => void; isRetrying: boolean }
  | { status: "unsupported" };

type ScheduledJobPayloadWithMessageBody = UpcomingMessageTriggerJob["payload"] & {
  messageBody?: string | null;
};

function getPayloadMessageBody(job: UpcomingMessageTriggerJob) {
  const messageBody = (job.payload as ScheduledJobPayloadWithMessageBody | undefined)?.messageBody;

  return typeof messageBody === "string" ? messageBody.trim() : "";
}

function getTemplateVariables(job: UpcomingMessageTriggerJob) {
  return {
    name: job.payload.recipientName,
    clientName: job.payload.recipientName,
    phone: job.payload.recipientPhone,
    ...job.payload.templateVariables,
  };
}

/**
 * Resolves the message body of the selected scheduled job. The linked system template is
 * only waited for when nothing else can supply the text, so a body that already exists
 * (payload text, or SERVICE_INFO's built-in default) never flashes a "cannot load" message.
 */
export function useScheduledJobMessageBody(
  job: UpcomingMessageTriggerJob | null,
): ScheduledJobMessageBodyState {
  const activeBranchId = useActiveBranchId();
  const systemTemplateKey = job ? SMS_TRIGGER_TO_SYSTEM_TEMPLATE[job.templateKey] ?? "" : "";
  const query = useSystemTemplate(systemTemplateKey, {
    scope: "branch",
    branchId: activeBranchId,
  });

  if (!job) return { status: "ready", body: "" };

  const payloadBody = getPayloadMessageBody(job);
  if (payloadBody) return { status: "ready", body: payloadBody };

  const variables = getTemplateVariables(job);
  // A response for another template key is another identity's text: never render it here.
  const template =
    query.data && (!query.data.templateKey || query.data.templateKey === systemTemplateKey)
      ? query.data
      : undefined;
  const templateContent = template?.content?.trim() ? template.content : "";
  if (templateContent) return { status: "ready", body: renderTemplate(templateContent, variables) };

  if (job.templateKey === "SERVICE_INFO") {
    return { status: "ready", body: serviceInfoMsgTemplate({ name: variables.name?.trim() || "{{name}}" }) };
  }

  if (!systemTemplateKey) return { status: "unsupported" };

  // A resolved template with no text is as unusable as a failed fetch: say so, offer a retry.
  if (query.isError || template) {
    return {
      status: "failed",
      retry: () => void query.refetch(),
      isRetrying: query.isFetching,
    };
  }

  return { status: "pending" };
}
