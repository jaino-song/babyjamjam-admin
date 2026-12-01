import { getStartDateChangeStep } from "./start-date-change-step";

const options = { today: "2026-11-27" };

describe("getStartDateChangeStep", () => {
    it("asks the started question while the service is running, through its end date", () => {
        const lock = { serviceStarted: true, recordedSessionCount: 0 };
        expect(getStartDateChangeStep(lock, "2026-12-01", options)).toBe("started");
        expect(getStartDateChangeStep(lock, "2026-11-27", options)).toBe("started");
        expect(getStartDateChangeStep(lock, "2026-11-27T00:00:00.000Z", options)).toBe("started");
    });

    it("skips the started question when another confirmation was shown", () => {
        const lock = { serviceStarted: true, recordedSessionCount: 0 };
        expect(getStartDateChangeStep(lock, "2026-12-01", { ...options, otherConfirmationShown: true })).toBeNull();
    });

    it("asks about recorded sessions directly while the service is running", () => {
        const lock = { serviceStarted: true, recordedSessionCount: 3 };
        expect(getStartDateChangeStep(lock, "2026-12-01", options)).toBe("records");
        expect(getStartDateChangeStep(lock, "2026-12-01", { ...options, otherConfirmationShown: true })).toBe("records");
    });

    it("treats a started service without an end date as running", () => {
        expect(getStartDateChangeStep({ serviceStarted: true, recordedSessionCount: 0 }, null, options)).toBe("started");
    });

    it("skips the started question once the service has ended, asking only about written sessions", () => {
        expect(getStartDateChangeStep({ serviceStarted: true, recordedSessionCount: 3 }, "2026-11-26", options)).toBe("records");
        expect(getStartDateChangeStep({ serviceStarted: true, recordedSessionCount: 0 }, "2026-11-26", options)).toBeNull();
    });

    it("asks only about written sessions before the service starts", () => {
        expect(getStartDateChangeStep({ serviceStarted: false, recordedSessionCount: 2 }, "2026-12-10", options)).toBe("records");
        expect(getStartDateChangeStep({ serviceStarted: false, recordedSessionCount: 0 }, "2026-12-10", options)).toBeNull();
    });

    it("sends a finalized household straight to the records question", () => {
        const finalized = { serviceStarted: true, recordedSessionCount: 0, finalized: true as const };
        expect(getStartDateChangeStep(finalized, "2026-12-01", options)).toBe("records");
        expect(getStartDateChangeStep(finalized, "2026-11-20", options)).toBe("records");
        expect(getStartDateChangeStep({ ...finalized, serviceStarted: false }, "2026-12-10", options)).toBe("records");
    });
});
