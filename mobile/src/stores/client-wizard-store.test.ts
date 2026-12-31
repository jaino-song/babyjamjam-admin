import { openClientBabyDraft, type ClientBabyDraft } from "@/components/app/clients/client-baby-allocation";

import { useClientWizardStore } from "./client-wizard-store";

const draft: ClientBabyDraft = {
    fetalType: "QUADRUPLETS_PLUS",
    count: "4",
    extraProviders: { 2: 21, 3: 22 },
    owners: { "baby-2": 2 },
};

describe("client wizard baby draft", () => {
    afterEach(() => useClientWizardStore.getState().reset());

    it("accepts a value and then passes it to a functional update", () => {
        const { setBabyDraft } = useClientWizardStore.getState();
        setBabyDraft(draft);
        expect(useClientWizardStore.getState().babyDraft).toBe(draft);
        setBabyDraft((previous) => ({ ...previous, count: "5" }));
        expect(useClientWizardStore.getState().babyDraft).toStrictEqual({ ...draft, count: "5" });
    });

    it("resets the whole draft without reusing the prior nested maps", () => {
        const { setBabyDraft, reset } = useClientWizardStore.getState();
        setBabyDraft(draft);
        reset();
        const cleared = useClientWizardStore.getState().babyDraft;
        expect(cleared).toStrictEqual(openClientBabyDraft());
        reset();
        expect(useClientWizardStore.getState().babyDraft.owners).not.toBe(cleared.owners);
        expect(useClientWizardStore.getState().babyDraft.extraProviders).not.toBe(cleared.extraProviders);
    });
});
