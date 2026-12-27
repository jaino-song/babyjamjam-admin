"use client";
import { useEffect, useState } from "react";
import { t } from "@/lib/i18n/translations";
import { useMessageFormStore } from "@/stores/message-form-store";
import { useLocale } from "@/providers/LocaleProvider";
import { useSystemTemplate } from "@/features/system-templates/hooks";
import { renderTemplate } from "@/lib/template-utils";
import { AutoFillMsgCard } from "../templates/AutoFillMsgCard";
import { NameInput } from "./form-components/NameInput";
import { TemplateFieldGridItem } from "./form-components/TemplateFieldGrid";
import {
  TemplateMessageFormFrame,
  type TemplateMessageFormLayout,
} from "./form-components/TemplateMessageFormLayout";

interface ReminderMessageFormProps {
  onPreviewMessageChange?: (message: string) => void;
  renderLayout?: TemplateMessageFormLayout;
  showMessageSide?: boolean;
}

export const ReminderMessageForm = ({
  onPreviewMessageChange,
  renderLayout,
  showMessageSide = true,
}: ReminderMessageFormProps) => {
  const locale = useLocale();
  const [messageOverride, setMessageOverride] = useState<string | null>(null);
  const { name, setName } = useMessageFormStore();
  const {
    data: systemTemplate,
    isError: isSystemTemplateError,
    isFetching: isSystemTemplateFetching,
    isLoading: isSystemTemplateLoading,
  } = useSystemTemplate("REMINDER");
  const templateReady = Boolean(
    systemTemplate?.content
    && !isSystemTemplateError
    && !isSystemTemplateFetching
    && !isSystemTemplateLoading,
  );
  const normalizedName = name.trim();
  const templateMessage = systemTemplate?.content
    ? renderTemplate(systemTemplate.content, { name: normalizedName })
    : "";
  const generatedMessage = messageOverride ?? templateMessage;

  const handleCopy = () => {
    return navigator.clipboard.writeText(generatedMessage);
  };

  const variableItems = [
    { token: "{{name}}", label: t(locale, "reminder-msg.name-label"), value: name.trim() || "-" },
  ];

  useEffect(() => {
    onPreviewMessageChange?.(generatedMessage);
  }, [generatedMessage, onPreviewMessageChange]);

  const fields = renderLayout ? null : (
    <TemplateFieldGridItem>
      <NameInput
        name={name}
        setName={(value) => {
          setName(value);
          setMessageOverride(null);
        }}
        label={t(locale, "reminder-msg.name-label")}
        placeholder={t(locale, "reminder-msg.name-placeholder")}
      />
    </TemplateFieldGridItem>
  );

  const messageCard = (
    <AutoFillMsgCard
      title={t(locale, "common.generated-message-title")}
      copyButtonText={t(locale, "common.copy-button")}
      copySuccessMessage={t(locale, "common.copy-success-message")}
      message={generatedMessage}
      bodyDescription={systemTemplate?.description || "리마인더 메시지를 검토하고 개인화된 문구를 조정할 수 있습니다."}
      metaItems={[
        { label: "템플릿 유형", value: "리마인드" },
        { label: t(locale, "reminder-msg.name-label"), value: name.trim() || "-" },
      ]}
      variableItems={variableItems}
      onMessageChange={setMessageOverride}
      handleCopy={handleCopy}
      showSide={showMessageSide}
    />
  );

  return (
    <TemplateMessageFormFrame
      dataComponent="desktop_messages_sections_reminder-form"
      fields={fields}
      messageCard={messageCard}
      requiresRecipientName
      templateReady={templateReady}
      renderLayout={renderLayout}
    />
  );
};
