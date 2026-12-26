import { MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { SERVICE_RECORD_LINK_RULE_ID } from "domain/constants/service-record-link-message";
import { SERVICE_RECORD_MISSED_DATES_RULE_ID, SERVICE_RECORD_REMINDER_RULE_ID } from "domain/constants/service-record-reminder-message";
import {
    isAgentAutomationCoverageScopeValid,
    isAgentAutomationEffectVariantValid,
    isAgentAutomationOperationValid,
    type AgentAutomationCoverageScope,
    type AgentAutomationEffect,
    type AgentAutomationScope,
} from "domain/entities/agent-automation-consent";

type Kind = AgentAutomationScope["kind"];
type Recipient = AgentAutomationScope["recipientType"];

const REMINDER_RULES = [SERVICE_RECORD_REMINDER_RULE_ID, SERVICE_RECORD_MISSED_DATES_RULE_ID];
const OTHER_KINDS: Kind[] = ["employee-assignment", "caregiver-service", "client-rule", "service-record-link"];
const ORDINARY_RULE = "30000000-0000-4000-8000-000000009999";

const operation = (kind: Kind, ruleId: string, scheduleId: number | null, recipientType: Recipient) => ({ kind, ruleId, scheduleId, recipientType });
const coverage = (kind: Kind, scheduleId: number | null, recipientType: Recipient): AgentAutomationCoverageScope => ({
    branchId: "20000000-0000-4000-8000-000000009161", clientId: 7, clientIdentity: "a".repeat(64), kind,
    scheduleId, scheduleIdentity: scheduleId === null ? null : "b".repeat(64), recipientType,
});

describe("service-record-reminder scope kind", () => {
    describe("isAgentAutomationOperationValid", () => {
        it.each(REMINDER_RULES.flatMap((rule) => (["primary-employee", "secondary-employee"] as const).map((who) => [rule, who] as const)))(
            "accepts %s for the %s with a schedule", (rule, who) => {
                expect(isAgentAutomationOperationValid(operation("service-record-reminder", rule, 55, who))).toBe(true);
            });

        it.each(REMINDER_RULES)("refuses %s with no schedule or a client recipient", (rule) => {
            expect(isAgentAutomationOperationValid(operation("service-record-reminder", rule, null, "primary-employee"))).toBe(false);
            expect(isAgentAutomationOperationValid(operation("service-record-reminder", rule, 55, "client"))).toBe(false);
        });

        it.each(["system:review-other", SERVICE_RECORD_LINK_RULE_ID, ORDINARY_RULE, "agent-sms:something"])(
            "refuses %s under the reminder kind", (rule) => {
                expect(isAgentAutomationOperationValid(operation("service-record-reminder", rule, 55, "primary-employee"))).toBe(false);
            });

        it.each(REMINDER_RULES.flatMap((rule) => OTHER_KINDS.map((kind) => [rule, kind] as const)))(
            "still refuses %s under the %s kind", (rule, kind) => {
                const recipient: Recipient = kind === "client-rule" ? "client" : "primary-employee";
                expect(isAgentAutomationOperationValid(operation(kind, rule, kind === "client-rule" ? null : 55, recipient))).toBe(false);
            });

        it.each(OTHER_KINDS.filter((kind) => kind !== "service-record-link"))("still refuses another system rule id under %s", (kind) => {
            const recipient: Recipient = kind === "client-rule" ? "client" : "primary-employee";
            expect(isAgentAutomationOperationValid(operation(kind, "system:review-other", kind === "client-rule" ? null : 55, recipient))).toBe(false);
        });

        it("keeps the caregiver-link kind as it was", () => {
            expect(isAgentAutomationOperationValid(operation("service-record-link", SERVICE_RECORD_LINK_RULE_ID, 55, "primary-employee"))).toBe(true);
            expect(isAgentAutomationOperationValid(operation("service-record-link", SERVICE_RECORD_LINK_RULE_ID, 55, "secondary-employee"))).toBe(false);
        });

        it("keeps an ordinary rule valid under the ordinary kinds", () => {
            expect(isAgentAutomationOperationValid(operation("employee-assignment", ORDINARY_RULE, 55, "primary-employee"))).toBe(true);
            expect(isAgentAutomationOperationValid(operation("client-rule", ORDINARY_RULE, null, "client"))).toBe(true);
        });
    });

    describe("isAgentAutomationCoverageScopeValid", () => {
        it.each(["primary-employee", "secondary-employee"] as const)("accepts a schedule with the %s", (who) => {
            expect(isAgentAutomationCoverageScopeValid(coverage("service-record-reminder", 55, who))).toBe(true);
        });
        it("refuses no schedule and a client recipient", () => {
            expect(isAgentAutomationCoverageScopeValid(coverage("service-record-reminder", null, "primary-employee"))).toBe(false);
            expect(isAgentAutomationCoverageScopeValid(coverage("service-record-reminder", 55, "client"))).toBe(false);
        });
        it("keeps the other kinds as they were", () => {
            expect(isAgentAutomationCoverageScopeValid(coverage("client-rule", null, "client"))).toBe(true);
            expect(isAgentAutomationCoverageScopeValid(coverage("service-record-link", 55, "secondary-employee"))).toBe(false);
            expect(isAgentAutomationCoverageScopeValid(coverage("employee-assignment", 55, "secondary-employee"))).toBe(true);
        });
    });

    describe("isAgentAutomationEffectVariantValid", () => {
        const effect = (templateKey: string): AgentAutomationEffect => ({
            kind: "service-record-reminder", ruleId: SERVICE_RECORD_REMINDER_RULE_ID, scheduleId: 55, recipientType: "primary-employee", templateKey,
        } as unknown as AgentAutomationEffect);

        it.each([MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER, MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES, MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED, "INFO"])(
            "never accepts an effect of this kind (template %s)", (templateKey) => {
                expect(isAgentAutomationEffectVariantValid(effect(templateKey))).toBe(false);
            });
    });
});
