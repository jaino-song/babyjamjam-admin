import { useFormStore } from "./form-store";

const kept = () => useFormStore.getState().keptEndDateInputs;

const prefilled = {
    clientId: 7,
    startDate: "2026-09-07",
    endDate: "2026-09-29",
    voucherDuration: "15",
};

const client = {
    id: 7,
    name: "산모",
    startDate: "2026-09-07",
    endDate: "2026-09-29",
    duration: 15,
};

describe("form store kept end date", () => {
    it("is null before anything was written", () => {
        expect(kept()).toBeNull();
    });

    describe("after a reset", () => {
        beforeEach(() => {
            useFormStore.getState().resetAll();
        });

        function keepPresentEndDate() {
            const state = useFormStore.getState();
            state.setStartDate("2026-09-07");
            state.setVoucherDuration("15");
            state.setEndDate("2026-09-29");
            state.setKeptEndDateInputs({ startDate: "2026-09-07", voucherDuration: "15" });
        }

        it("remembers the start date and duration of a kept end date", () => {
            keepPresentEndDate();

            expect(kept()).toEqual({ startDate: "2026-09-07", voucherDuration: "15" });
        });

        it.each([
            ["another date", "2026-10-02"],
            ["the same date", "2026-09-29"],
            ["an empty date", ""],
        ])("forgets it when the end date is written with %s", (_case, endDate) => {
            keepPresentEndDate();

            useFormStore.getState().setEndDate(endDate);

            expect(kept()).toBeNull();
        });

        it("forgets it on a full reset", () => {
            keepPresentEndDate();

            useFormStore.getState().resetAll();

            expect(kept()).toBeNull();
        });

        it("keeps it through writes of other fields, the start date and duration included", () => {
            keepPresentEndDate();
            const state = useFormStore.getState();

            state.setStartDate("2026-09-08");
            state.setVoucherDuration("16");
            state.setVoucherType("A가1형");
            state.setName("산모");
            state.setFullPrice("100000");
            state.setClientId(8);

            expect(kept()).toEqual({ startDate: "2026-09-07", voucherDuration: "15" });
        });

        it("keeps a prefilled contract's end date", () => {
            useFormStore.getState().prefillFromContract(prefilled);

            expect(kept()).toEqual({ startDate: "2026-09-07", voucherDuration: "15" });
        });

        it("keeps a prefilled end date whose duration is missing", () => {
            useFormStore.getState().prefillFromContract({ ...prefilled, voucherDuration: undefined });

            expect(kept()).toEqual({ startDate: "2026-09-07", voucherDuration: "" });
        });

        it.each([
            ["a client id", { clientId: null }],
            ["a start date", { startDate: undefined }],
            ["an end date", { endDate: undefined }],
        ])("forgets an earlier draft's value for a contract prefill without %s", (_case, missing) => {
            keepPresentEndDate();

            useFormStore.getState().prefillFromContract({ ...prefilled, ...missing });

            expect(kept()).toBeNull();
        });

        it("keeps a prefilled client's end date", () => {
            useFormStore.getState().prefillFromClient(client);

            expect(kept()).toEqual({ startDate: "2026-09-07", voucherDuration: "15" });
        });

        it.each([
            ["a start date", { startDate: null }],
            ["an end date", { endDate: null }],
        ])("forgets an earlier draft's value for a client prefill without %s", (_case, missing) => {
            keepPresentEndDate();

            useFormStore.getState().prefillFromClient({ ...client, ...missing });

            expect(kept()).toBeNull();
        });
    });
});
