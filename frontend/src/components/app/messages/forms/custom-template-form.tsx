"use client";

import { useEffect } from "react";
import { MessageTemplate, TemplateVariable } from "@/lib/template/types";
import { renderTemplate } from "@/lib/template/variable-parser";
import { useMessageFormStore } from "@/stores/message-form-store";
import { useTemplateStore } from "@/stores/template-store";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { AutoFillMsgCard } from "../templates/AutoFillMsgCard";
import { DynamicInput } from "./form-components/dynamic-input";
import { TemplateFieldGridItem } from "./form-components/TemplateFieldGrid";
import { useMessageEdit } from "./form-components/useMessageEdit";
import {
    TemplateMessageFormFrame,
    type TemplateMessageFormLayout,
} from "./form-components/TemplateMessageFormLayout";

interface CustomTemplateFormProps {
    template: MessageTemplate;
    onPreviewMessageChange?: (message: string) => void;
    renderLayout?: TemplateMessageFormLayout;
    showMessageSide?: boolean;
}

// 숫자 칸이 받지 않는 값(범위 밖, 정수 단위가 아닌 값)인지 봐요.
function isRefusedByBox({ type, min, max }: TemplateVariable, value: string) {
    if (type !== "number") return false;
    const number = Number(value);
    const steps = min === undefined ? 0 : number - min;
    return number < (min ?? -Infinity) || number > (max ?? Infinity) || Math.abs(steps - Math.round(steps)) > 1e-9;
}

export const CustomTemplateForm = ({
    template,
    onPreviewMessageChange,
    renderLayout,
    showMessageSide = true,
}: CustomTemplateFormProps) => {
    const locale = useLocale();
    const formStore = useMessageFormStore();
    const { variableValues, setVariableValue } = useTemplateStore();

    const formStoreSetters: Partial<Record<keyof typeof FORM_STORE_MAPPING, (value: string) => void>> = {
        name: formStore.setName,
        phone: formStore.setPhone,
        address: formStore.setAddress,
        birthday: formStore.setBirthday,
        employeeName: formStore.setEmployeeName,
        employeePhone: formStore.setEmployeePhone,
        employee2Name: formStore.setEmployee2Name,
        employee2Phone: formStore.setEmployee2Phone,
        startDate: formStore.setStartDate,
        endDate: formStore.setEndDate,
        fullPrice: formStore.setFullPrice,
        grant: formStore.setGrant,
        actualPrice: formStore.setActualPrice,
        area: formStore.setArea,
        voucherType: formStore.setVoucherType,
        voucherDuration: formStore.setVoucherDuration,
    };

    const FORM_STORE_MAPPING: Record<string, keyof typeof formStore> = {
        name: "name",
        phone: "phone",
        address: "address",
        birthday: "birthday",
        employeeName: "employeeName",
        employeePhone: "employeePhone",
        employee2Name: "employee2Name",
        employee2Phone: "employee2Phone",
        startDate: "startDate",
        endDate: "endDate",
        fullPrice: "fullPrice",
        grant: "grant",
        actualPrice: "actualPrice",
        area: "area",
        voucherType: "voucherType",
        voucherDuration: "voucherDuration",
    };

    const getVariableValue = (key: string): string => {
        const storeKey = FORM_STORE_MAPPING[key];
        // 링크 화면에서 고른 고객의 번호는 메시지 화면에서는 비어 있어요.
        if (storeKey === "phone" && formStore.isLinkPhone) return "";
        if (storeKey && typeof formStore[storeKey] === "string") {
            return formStore[storeKey] as string;
        }
        return variableValues[key] || "";
    };

    const handleVariableChange = (key: string, value: string) => {
        const storeKey = FORM_STORE_MAPPING[key];
        if (storeKey) {
            const setter = formStoreSetters[storeKey];
            if (typeof setter === "function") {
                setter(value);
                return;
            }
        }
        setVariableValue(key, value);
    };

    const templateValues = template.variables.reduce<Record<string, string>>((acc, variable) => {
        const value = getVariableValue(variable.key);
        // 그런 값으로는 글을 만들지 않아요. 빈 칸처럼 두면 목록에도 오르지 않아요.
        acc[variable.key] = isRefusedByBox(variable, value) ? "" : value;
        return acc;
    }, {});
    const templateMessage = renderTemplate(template.content, templateValues);
    const requiresRecipientName = template.variables.some((variable) => variable.key === "name");
    const [generatedMessage, editMessage] = useMessageEdit(templateMessage, requiresRecipientName);

    const handleCopy = () => {
        return navigator.clipboard.writeText(generatedMessage);
    };

    const variableItems = template.variables
        .map((variable) => ({
            token: `{{${variable.key}}}`,
            label: variable.label,
            value: getVariableValue(variable.key).trim() || "-",
        }));

    // 비워 둔 본문도 알려야 해요. 그러지 않으면 앞 사람의 본문이 그대로 남아요.
    useEffect(() => {
        onPreviewMessageChange?.(generatedMessage);
    }, [generatedMessage, onPreviewMessageChange]);

    const visibleVariables = renderLayout
        ? template.variables.filter((variable) => variable.key !== "name" && variable.key !== "phone")
        : template.variables;

    const fields = (
        <>
            {visibleVariables.map((variable) => (
                <TemplateFieldGridItem key={variable.key}>
                    <DynamicInput
                        variable={variable}
                        value={getVariableValue(variable.key)}
                        onChange={(value) => handleVariableChange(variable.key, value)}
                        forceRequired={Boolean(renderLayout)}
                    />
                </TemplateFieldGridItem>
            ))}
        </>
    );

    const messageCard = (
        <AutoFillMsgCard
            title={t(locale, "common.generated-message-title")}
            copyButtonText={t(locale, "common.copy-button")}
            copySuccessMessage={t(locale, "common.copy-success-message")}
            message={generatedMessage}
            bodyDescription={`${template.name} 템플릿의 본문과 변수를 함께 검토할 수 있습니다.`}
            metaItems={[
                { label: "템플릿 유형", value: "사용자 템플릿" },
                { label: "템플릿 이름", value: template.name },
                { label: "활성 변수", value: `${variableItems.length}개` },
            ]}
            variableItems={variableItems}
            variableEmptyText="입력된 변수 값이 없습니다."
            onMessageChange={editMessage}
            handleCopy={handleCopy}
            showSide={showMessageSide}
        />
    );

    return (
        <TemplateMessageFormFrame
            dataComponent="desktop_messages_sections_custom-template-form"
            fields={fields}
            messageCard={messageCard}
            requiresRecipientName={requiresRecipientName}
            renderLayout={renderLayout}
        />
    );
};
