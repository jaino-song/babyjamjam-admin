import {
    CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS,
    evaluateAutoFinalize,
    resolveAutoFinalizeEndDate,
} from "application/services/contract-auto-finalize.policy";

describe("evaluateAutoFinalize", () => {
    const context = { sinceDate: "2026-08-08", todayKst: "2026-08-10" };

    function verdict(
        contractEndDate: string | null,
        attempts = 0,
        ctx: { sinceDate: string; todayKst: string; graceDays?: number; maxAttempts?: number } = context,
    ) {
        return evaluateAutoFinalize(
            { contractEndDate, autoFinalizeAttempts: attempts, expired: false },
            ctx,
        );
    }

    it("excludes expired contracts and keeps otherwise identical live contracts eligible", () => {
        const due = { contractEndDate: "2026-08-10", autoFinalizeAttempts: 0 };
        const run = { sinceDate: "2026-08-08", todayKst: "2026-08-20" };

        expect(evaluateAutoFinalize({ ...due, expired: true }, run)).toEqual({ eligible: false, reason: "expired" });
        expect(evaluateAutoFinalize({ ...due, expired: false }, run)).toEqual({ eligible: true });
    });

    it("checks expiry before the attempt limit", () => {
        expect(evaluateAutoFinalize(
            { contractEndDate: "2026-08-10", autoFinalizeAttempts: 3, expired: true },
            { sinceDate: "2026-08-08", todayKst: "2026-08-20" },
        )).toEqual({ eligible: false, reason: "expired" });
    });

    it("is due on the end date for the 17:00 KST run, with no grace period configured", () => {
        expect(verdict("2026-08-10", 0, { ...context, graceDays: 0 })).toEqual({ eligible: true });
    });

    it("catches up a contract whose end-date run was missed, with no grace period configured", () => {
        expect(verdict("2026-08-09", 0, { ...context, graceDays: 0 })).toEqual({ eligible: true });
    });

    it("is not due for a future end date", () => {
        expect(verdict("2026-08-11")).toEqual({
            eligible: false,
            reason: "end-date-not-passed",
        });
    });

    it("fences out contracts that ended before the activation date", () => {
        expect(verdict("2026-08-07")).toEqual({
            eligible: false,
            reason: "before-activation",
        });
    });

    it("includes a contract ending exactly on the activation date, with no grace period configured", () => {
        expect(verdict("2026-08-08", 0, { ...context, graceDays: 0 })).toEqual({ eligible: true });
    });

    it("skips contracts without a recoverable end date", () => {
        expect(verdict(null)).toEqual({ eligible: false, reason: "no-end-date" });
    });

    it("rejects a malformed end date rather than comparing it as a string", () => {
        expect(verdict("09/08/2026")).toEqual({ eligible: false, reason: "no-end-date" });
    });

    it("excludes contracts that exhausted their retry budget", () => {
        expect(verdict("2026-08-09", CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS)).toEqual({
            eligible: false,
            reason: "attempts-exhausted",
        });
    });

    it("keeps retrying below the budget, with no grace period configured", () => {
        expect(verdict("2026-08-09", CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS - 1, { ...context, graceDays: 0 })).toEqual({
            eligible: true,
        });
    });

    it("waits until the grace period has passed", () => {
        expect(verdict("2026-08-10", 0, { ...context, todayKst: "2026-08-11", graceDays: 2 })).toEqual({
            eligible: false,
            reason: "end-date-not-passed",
        });
        expect(verdict("2026-08-10", 0, { ...context, todayKst: "2026-08-12", graceDays: 2 })).toEqual({ eligible: true });
    });

    it("defaults to a 7-day grace period when the branch config omits graceDays", () => {
        expect(verdict("2026-08-10", 0, { sinceDate: context.sinceDate, todayKst: "2026-08-16" })).toEqual({
            eligible: false,
            reason: "end-date-not-passed",
        });
        expect(verdict("2026-08-10", 0, { sinceDate: context.sinceDate, todayKst: "2026-08-17" })).toEqual({ eligible: true });
    });

    it("uses a branch-specific attempt budget", () => {
        expect(verdict("2026-08-09", 1, { ...context, maxAttempts: 1 })).toEqual({
            eligible: false,
            reason: "attempts-exhausted",
        });
    });

    describe("client's final end date", () => {
        const contract = { contractEndDate: "2026-12-18", autoFinalizeAttempts: 0, expired: false };
        const run = { sinceDate: "2026-12-01", todayKst: "2026-12-25", graceDays: 7 };

        it("judges the client's current contract by the client's end date, later or earlier", () => {
            // Signed for 12-18, ended 12-21: 7 days of grace run from 12-21.
            const later = { ...contract, clientEndDate: "2026-12-21", isCurrentContract: true };
            expect(evaluateAutoFinalize(later, run)).toEqual({ eligible: false, reason: "end-date-not-passed" });
            expect(evaluateAutoFinalize(later, { ...run, todayKst: "2026-12-28" })).toEqual({ eligible: true });

            const earlier = { ...contract, contractEndDate: "2026-12-28", clientEndDate: "2026-12-18", isCurrentContract: true };
            expect(evaluateAutoFinalize(earlier, run)).toEqual({ eligible: true });
            expect(evaluateAutoFinalize(earlier, { ...run, sinceDate: "2026-12-19" }))
                .toEqual({ eligible: false, reason: "before-activation" });
        });

        it.each([
            ["an older contract of the same client", { clientEndDate: "2026-12-31", isCurrentContract: false }],
            ["a client without an end date", { clientEndDate: null, isCurrentContract: true }],
            ["a contract without a linked client", {}],
        ])("keeps the contract's own date for %s", (_label, client) => {
            expect(resolveAutoFinalizeEndDate({ ...contract, ...client })).toBe("2026-12-18");
            expect(evaluateAutoFinalize({ ...contract, ...client }, run)).toEqual({ eligible: true });
        });

        it("still leaves a contract whose own end date cannot be read for manual handling", () => {
            expect(evaluateAutoFinalize(
                { ...contract, contractEndDate: null, clientEndDate: "2026-12-10", isCurrentContract: true },
                run,
            )).toEqual({ eligible: false, reason: "no-end-date" });
        });
    });

    describe("client service record", () => {
        const due = { contractEndDate: "2026-12-10", autoFinalizeAttempts: 0, expired: false };
        const run = { sinceDate: "2026-08-08", todayKst: "2026-12-20", graceDays: 0 };

        it("refuses a due contract while the client has an open record case under the completion rule", () => {
            expect(evaluateAutoFinalize(
                { ...due, clientEndDate: "2026-12-10", clientRecordCompletion: "incomplete" },
                run,
            )).toEqual({ eligible: false, reason: "client-record-incomplete" });
        });

        it("allows the contract once the record is complete", () => {
            expect(evaluateAutoFinalize(
                { ...due, clientEndDate: "2026-12-10", clientRecordCompletion: "complete" },
                run,
            )).toEqual({ eligible: true });
        });

        it("allows a client whose completion was latched", () => {
            expect(evaluateAutoFinalize(
                { ...due, clientEndDate: "2026-12-10", clientRecordCompletion: "latched" },
                run,
            )).toEqual({ eligible: true });
        });

        it("allows a client with no in-house record case, or no linked client", () => {
            expect(evaluateAutoFinalize(
                { ...due, clientEndDate: "2026-12-10", clientRecordCompletion: "none" },
                run,
            )).toEqual({ eligible: true });
            expect(evaluateAutoFinalize(
                { ...due, clientEndDate: null, clientRecordCompletion: "none" },
                run,
            )).toEqual({ eligible: true });
            expect(evaluateAutoFinalize(due, run)).toEqual({ eligible: true });
        });

        it("allows a client whose end date is before the rule start date even with an open case", () => {
            expect(evaluateAutoFinalize(
                { ...due, clientEndDate: "2026-11-30", clientRecordCompletion: "incomplete" },
                run,
            )).toEqual({ eligible: true });
            expect(evaluateAutoFinalize(
                { ...due, clientEndDate: null, clientRecordCompletion: "incomplete" },
                run,
            )).toEqual({ eligible: true });
        });

        it("applies the rule on its first day", () => {
            expect(evaluateAutoFinalize(
                { ...due, clientEndDate: "2026-12-01", clientRecordCompletion: "incomplete" },
                run,
            )).toEqual({ eligible: false, reason: "client-record-incomplete" });
        });

        it("reports the date refusals before the record refusal", () => {
            const open = { clientEndDate: "2026-12-10", clientRecordCompletion: "incomplete" as const };
            expect(evaluateAutoFinalize({ ...due, ...open, expired: true }, run))
                .toEqual({ eligible: false, reason: "expired" });
            expect(evaluateAutoFinalize({ ...due, ...open, autoFinalizeAttempts: CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS }, run))
                .toEqual({ eligible: false, reason: "attempts-exhausted" });
            expect(evaluateAutoFinalize({ ...due, ...open, contractEndDate: "2026-12-25" }, run))
                .toEqual({ eligible: false, reason: "end-date-not-passed" });
        });
    });
});
