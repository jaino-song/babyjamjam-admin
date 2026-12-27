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

describe("form store registered client id", () => {
  const store = () => useFormStore.getState();
  const attach = (id: number) => {
    store().setClientId(id);
    store().setRegisteredClientId(id);
  };

  beforeEach(() => {
    store().resetAll();
  });

  it("is set only by its own write", () => {
    expect(store().registeredClientId).toBeNull();
    store().setClientId(999);
    store().setName("김하늘");

    expect(store().registeredClientId).toBeNull();
    store().setRegisteredClientId(999);
    expect(store().registeredClientId).toBe(999);
  });

  it("is kept when the same client id is set again", () => {
    attach(999);
    store().setClientId(999);

    expect(store().registeredClientId).toBe(999);
  });

  it.each([501, null])("is cleared when the client id changes to %s", (next) => {
    attach(999);
    store().setClientId(next);

    expect(store().registeredClientId).toBeNull();
  });

  it.each(["startNewDraft", "discardDraft", "resetAll"] as const)("is cleared by %s", (action) => {
    attach(999);
    store()[action]();

    expect(store().registeredClientId).toBeNull();
  });
});

describe("form store form-attached client id", () => {
  const store = () => useFormStore.getState();

  beforeEach(() => {
    store().resetAll();
  });

  it("is set only by the form's own write, with or without a registration", () => {
    store().setClientId(999);
    expect(store().formAttachedClientId).toBeNull();

    store().setClientIdKeepingEndDate(73);

    expect(store()).toMatchObject({ clientId: 73, formAttachedClientId: 73, registeredClientId: null });
  });

  it("is cleared when the same client id is set again", () => {
    store().setClientIdKeepingEndDate(73);
    store().setClientId(73);

    expect(store()).toMatchObject({ clientId: 73, formAttachedClientId: null });
  });

  it.each([501, null])("is cleared when the client id changes to %s", (next) => {
    store().setClientIdKeepingEndDate(73);
    store().setClientId(next);

    expect(store().formAttachedClientId).toBeNull();
    store().setClientId(73);
    expect(store().formAttachedClientId).toBeNull();
  });

  it("is cleared when the form removes the client", () => {
    store().setClientIdKeepingEndDate(73);
    store().setClientIdKeepingEndDate(null);

    expect(store().formAttachedClientId).toBeNull();
  });

  it.each(["resetClientFields", "startNewDraft", "discardDraft", "resetAll"] as const)("is cleared by %s", (action) => {
    store().setClientIdKeepingEndDate(73);
    store()[action]();

    expect(store().formAttachedClientId).toBeNull();
  });
});

describe("form store kept end date inputs", () => {
  beforeEach(() => {
    useFormStore.getState().resetAll();
    useFormStore.getState().setStartDate("2026-09-07");
    useFormStore.getState().setVoucherDuration("15");
  });

  const kept = () => useFormStore.getState().keptEndDateInputs;
  const INPUTS = { startDate: "2026-09-07", voucherDuration: "15" };

  it("is empty at first and is set only by its own write, to the present start date and duration", () => {
    expect(kept()).toBeNull();

    useFormStore.getState().markEndDateKept();

    expect(kept()).toEqual(INPUTS);
  });

  it.each([
    ["a plain end date write", () => useFormStore.getState().setEndDate("2026-09-29")],
    ["its clearing action", () => useFormStore.getState().clearKeptEndDateInputs()],
    ["discardDraft", () => useFormStore.getState().discardDraft()],
    ["resetAll", () => useFormStore.getState().resetAll()],
    ["resetClientFields", () => useFormStore.getState().resetClientFields()],
  ])("is empty after %s", (_name, write) => {
    useFormStore.getState().markEndDateKept();

    write();

    expect(kept()).toBeNull();
  });

  it("stays through a new draft and through writes of other fields", () => {
    useFormStore.getState().markEndDateKept();

    useFormStore.getState().startNewDraft();
    useFormStore.getState().setName("박하늘");
    useFormStore.getState().setStartDate("2026-09-08");
    useFormStore.getState().setVoucherDuration("16");

    expect(kept()).toEqual(INPUTS);
  });

  it("stays when the same client id is written again", () => {
    useFormStore.getState().setClientId(501);
    useFormStore.getState().markEndDateKept();

    useFormStore.getState().setClientId(501);

    expect(kept()).toEqual(INPUTS);
  });

  it("is empty after a customer is written without an id over none", () => {
    useFormStore.getState().markEndDateKept();

    useFormStore.getState().setClientId(null);

    expect(kept()).toBeNull();
  });

  it("is empty after a first client id is written over none", () => {
    useFormStore.getState().markEndDateKept();

    useFormStore.getState().setClientId(501);

    expect(kept()).toBeNull();
  });

  it.each([null, 502])("is empty after the registered client's id changes to %s", (next) => {
    useFormStore.getState().setClientId(999);
    useFormStore.getState().setRegisteredClientId(999);
    useFormStore.getState().markEndDateKept();

    useFormStore.getState().setClientId(next);

    expect(kept()).toBeNull();
  });

  it("stays when the form attaches the client it registered, and when it removes that client", () => {
    useFormStore.getState().markEndDateKept();

    useFormStore.getState().setClientIdKeepingEndDate(999);
    useFormStore.getState().setRegisteredClientId(999);
    expect(kept()).toEqual(INPUTS);
    expect(useFormStore.getState().clientId).toBe(999);

    useFormStore.getState().setClientIdKeepingEndDate(null);
    expect(kept()).toEqual(INPUTS);
    expect(useFormStore.getState()).toMatchObject({ clientId: null, registeredClientId: null });
  });

  it.each([null, 502])("is empty after a selected client's id changes to %s", (next) => {
    useFormStore.getState().setClientId(501);
    useFormStore.getState().markEndDateKept();

    useFormStore.getState().setClientId(next);

    expect(kept()).toBeNull();
  });
});

describe("form store pending amount fill", () => {
  const store = () => useFormStore.getState();
  const pending = () => store().amountFillPending;
  const start = () => {
    store().setClientId(501);
    store().setFullPrice("1");
    store().setGrant("2");
    store().setActualPrice("3");
    store().startAmountFill();
  };

  beforeEach(() => {
    store().resetAll();
  });

  it("empties the amounts and waits", () => {
    start();

    expect(pending()).toBe(true);
    expect(store()).toMatchObject({ fullPrice: "", grant: "", actualPrice: "" });
  });

  it.each([
    ["a full price is written", () => store().setFullPrice("")],
    ["a grant is written", () => store().setGrant("")],
    ["an actual price is written", () => store().setActualPrice("")],
    ["a type is written", () => store().setVoucherType("A가1형")],
    ["a duration is written", () => store().setVoucherDuration("15")],
    ["another client is set", () => store().setClientId(502)],
    ["the client is cleared", () => store().setClientId(null)],
    ["the client fields are reset", () => store().resetClientFields()],
    ["the draft is discarded", () => store().discardDraft()],
    ["everything is reset", () => store().resetAll()],
  ])("stops waiting when %s", (_label, write) => {
    start();

    write();

    expect(pending()).toBe(false);
  });

  it.each([
    ["the same client is set again", () => store().setClientId(501)],
    ["the start date changes", () => store().setStartDate("2027-03-02")],
    ["the price year changes", () => store().setVoucherYear(2027)],
  ])("keeps waiting when %s", (_label, write) => {
    start();

    write();

    expect(pending()).toBe(true);
  });
});
