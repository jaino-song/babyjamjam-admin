import { useFormStore } from "./form-store";

const draftToken = () => useFormStore.getState().draftToken;

describe("form store draft token", () => {
  beforeEach(() => {
    useFormStore.getState().resetAll();
  });

  it("changes the draft token every time the whole draft is reset", () => {
    const first = draftToken();
    useFormStore.getState().resetAll();
    const second = draftToken();
    useFormStore.getState().resetAll();

    expect(second).not.toBe(first);
    expect(draftToken()).not.toBe(second);
    expect(draftToken()).not.toBe(first);
  });

  it("changes the draft token when a new draft is started without a reset", () => {
    const before = draftToken();
    useFormStore.getState().startNewDraft();

    expect(draftToken()).not.toBe(before);
  });

  it("keeps the draft token when fields are set", () => {
    const before = draftToken();
    const store = useFormStore.getState();
    store.setName("김하늘");
    store.setVoucherType("A가1형");
    store.setFullPrice("1000000");
    store.setVoucherYear(2027);
    store.resetClientFields();
    store.resetEmployeeFields();
    store.resetEmployee2Fields();

    expect(draftToken()).toBe(before);
  });

  it("keeps the draft token when only the client id is set", () => {
    const before = draftToken();
    useFormStore.getState().setClientId(501);
    useFormStore.getState().setClientId(null);

    expect(draftToken()).toBe(before);
  });
});
