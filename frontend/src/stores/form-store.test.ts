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

  const isDiscarded = (token: number) => useFormStore.getState().discardedDraftTokens.includes(token);

  it("reads a token as discarded after a staff discard, which also resets the draft", () => {
    useFormStore.getState().setName("김하늘");
    const captured = draftToken();
    useFormStore.getState().discardDraft();

    expect(draftToken()).not.toBe(captured);
    expect(useFormStore.getState().name).toBe("");
    expect(isDiscarded(captured)).toBe(true);
    expect(isDiscarded(draftToken())).toBe(false);
  });

  it.each(["resetAll", "startNewDraft"] as const)("reads a token as replaced but not discarded after %s", (action) => {
    const captured = draftToken();
    useFormStore.getState()[action]();

    expect(draftToken()).not.toBe(captured);
    expect(isDiscarded(captured)).toBe(false);
  });

  it("keeps a token replaced by a reset as not discarded when a later draft is discarded", () => {
    const captured = draftToken();
    useFormStore.getState().resetAll();
    useFormStore.getState().discardDraft();

    expect(isDiscarded(captured)).toBe(false);
  });

  it("keeps a discarded token as discarded after later resets and new drafts", () => {
    const captured = draftToken();
    useFormStore.getState().discardDraft();
    useFormStore.getState().resetAll();
    useFormStore.getState().startNewDraft();
    useFormStore.getState().discardDraft();

    expect(isDiscarded(captured)).toBe(true);
  });
});
