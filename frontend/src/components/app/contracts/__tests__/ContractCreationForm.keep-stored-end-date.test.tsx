/**
 * Picking an existing client keeps that client's stored end date as-is. The end
 * date is recalculated (branch calendar) only once the user edits the start
 * date or the duration, and a client with no stored end date is auto-calculated.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { UseBusinessDayCalendarResult } from "@/hooks/useBusinessDayCalendar";
import { createKrBusinessDayCalendar, KR_BUILTIN_CALENDAR, KR_BUILTIN_HOLIDAYS } from "@/lib/date/business-days";

import type { Client } from "@/lib/client/types";
import { useFormStore } from "@/stores/form-store";
import { ContractCreationForm } from "../ContractCreationForm";

const mockCreateClientMutateAsync = jest.fn();
const mockUpdateClientMutateAsync = jest.fn();
const mockDeleteClientMutateAsync = jest.fn();
const mockEnqueueMutateAsync = jest.fn();
const mockDispatchHeadless = jest.fn();

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: ({ onChange }: { onChange: (id: number | null, client: unknown) => void }) => {
    const clients = (globalThis as { __keepEndDateClients?: Array<{ id: number; name: string }> }).__keepEndDateClients ?? [];
    return (
      <div>
        {clients.map((client) => (
          <button key={client.id} type="button" onClick={() => onChange(client.id, client)}>
            {`고객 선택 ${client.id}`}
          </button>
        ))}
        <button type="button" onClick={() => onChange(null, null)}>고객 선택 해제</button>
      </div>
    );
  },
}));
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

// Read while the contract payload is built, which is where a test can make a submission fail
// between registering the client and enqueuing the contract.
let mockIssuerPhoneError: Error | null = null;
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: {
      get phone() {
        if (mockIssuerPhoneError) throw mockIssuerPhoneError;
        return "010-1234-5678";
      },
    },
  }),
}));

jest.mock("@/hooks/useEformsign", () => ({
  useEformsign: () => ({
    isLoaded: true,
    isLoading: false,
    error: null,
    openDocument: jest.fn(),
  }),
}));

jest.mock("@/services/api", () => ({
  eformsignApi: {
    enqueueDocumentCreation: (...args: unknown[]) => mockEnqueueMutateAsync(...args),
    dispatchHeadless: (...args: unknown[]) => mockDispatchHeadless(...args),
    generateDocument: jest.fn(),
    createDocRecord: jest.fn().mockResolvedValue({}),
    adoptDocument: jest.fn().mockResolvedValue({}),
  },
}));

let mockLoadedClients: Client[] = [];
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: (...args: unknown[]) => mockCreateClientMutateAsync(...args), isPending: false }),
  useUpdateClient: () => ({ mutateAsync: (...args: unknown[]) => mockUpdateClientMutateAsync(...args), isPending: false }),
  useDeleteClient: () => ({ mutateAsync: (...args: unknown[]) => mockDeleteClientMutateAsync(...args), isPending: false }),
  useAllClients: () => ({ data: mockLoadedClients, isLoading: false }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({
    data: [{ id: 7, name: "최가나", phone: "010-0000-5787", workArea: [] }],
    isLoading: false,
  }),
  useCreateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));

jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: () => ({
    data: [{ duration: "15", fullPrice: 1000000, grant: 800000, actualPrice: 200000 }],
    isLoading: false,
  }),
  useVoucherYears: () => ({ data: [2026], isLoading: false }),
  useAreaTemplates: () => ({
    data: [{ id: "area-template-1", areaId: "인천", templateId: "template-1", templateName: "인천 산모 계약서" }],
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));

jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const CONTACT_STEP_INDEX = 0;
const CONTRACT_INFO_STEP_INDEX = 3;
const DIALOG_TITLE = "고객 정보와 다른 내용이 있어요";
const UNSUPPORTED_YEAR_NOTICE = "이 기간의 공휴일 정보가 아직 없어요. 종료일을 계산할 수 없어요.";

// 2026-09-14 (Mon) is a normal weekday in the built-in list; the branch makes it a holiday, so
// 2026-09-07 + 15 business days is 2026-09-30 here while the stored client says 2026-09-29.
const BRANCH_CALENDAR = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2026-09-14"], {
  version: "kr-db-test-keep-end",
  supportedYears: [2026, 2027],
});
const mockedHook = useBusinessDayCalendar as jest.MockedFunction<typeof useBusinessDayCalendar>;

function hookResult(overrides: Partial<UseBusinessDayCalendarResult> = {}): UseBusinessDayCalendarResult {
  const calendar = overrides.calendar ?? BRANCH_CALENDAR;
  return { calendar, ready: true, error: null, retry: jest.fn(), refreshForSave: async () => ({ ok: true, calendar, changed: false }), version: calendar.version, ...overrides };
}

const STORED_CLIENT: Client = {
  id: 501,
  name: "김민지",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: "인천시 남동구",
  phone: "010-1111-2222",
  primaryEmployee: { id: 7, name: "최가나", phone: "010-0000-5787" },
  secondaryEmployee: null,
  type: "일반",
  duration: 15,
  fullPrice: "1000000",
  grant: "800000",
  actualPrice: "200000",
  startDate: "2026-09-07",
  endDate: "2026-09-29",
  careCenter: false,
  voucherClient: true,
  breastPump: false,
  serviceStatus: null,
  bookingConfirmedAt: null,
  eDocId: null,
  areaId: "인천",
  hasSigned: false,
  documentStatus: null,
};

const OTHER_CLIENT: Client = {
  ...STORED_CLIENT,
  id: 502,
  name: "이서연",
  phone: "010-3333-4444",
  duration: 10,
  startDate: "2026-10-05",
  endDate: "2026-10-16",
};

const CLIENT_WITHOUT_END_DATE: Client = { ...STORED_CLIENT, id: 503, name: "박지우", endDate: null };

// The stored period reaches 2028, a year the branch calendar does not cover.
const UNSUPPORTED_YEAR_CLIENT: Client = {
  ...STORED_CLIENT,
  id: 504,
  name: "최하늘",
  duration: 40,
  startDate: "2027-12-01",
  endDate: "2028-01-26",
};

const CLIENT_WITHOUT_VOUCHER: Client = {
  ...STORED_CLIENT,
  id: 505,
  name: "정다은",
  phone: "010-5555-6666",
  type: null,
  duration: null,
  fullPrice: null,
  grant: null,
  actualPrice: null,
  startDate: "2026-10-05",
  endDate: "2026-10-16",
};

const CLIENT_WITH_OWN_VOUCHER: Client = { ...OTHER_CLIENT, id: 506, type: "프리미엄" };

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

function buildUi(props: { initialClient?: Client; activeStep?: number } = {}) {
  return (
    <QueryClientProvider client={queryClient}>
      <ContractCreationForm
        initialClient={props.initialClient}
        activeStep={props.activeStep ?? CONTRACT_INFO_STEP_INDEX}
        onActiveStepChange={jest.fn()}
      />
    </QueryClientProvider>
  );
}

// Picks the client on the first step, then moves to the contract-info step like the wizard does.
function pickClient(view: ReturnType<typeof render>, clientId: number) {
  view.rerender(buildUi({ activeStep: CONTACT_STEP_INDEX }));
  fireEvent.click(screen.getByRole("button", { name: `고객 선택 ${clientId}` }));
  view.rerender(buildUi({ activeStep: CONTRACT_INFO_STEP_INDEX }));
}

function renderForm(clients: Client[]) {
  (globalThis as { __keepEndDateClients?: Client[] }).__keepEndDateClients = clients;
  return render(buildUi({ activeStep: CONTACT_STEP_INDEX }));
}

function submit() {
  fireEvent.click(screen.getByTestId("contract-creation-submit"));
}

describe("ContractCreationForm — a picked client keeps its stored end date", () => {
  beforeAll(() => {
    class ResizeObserverMock {
      observe = jest.fn();
      unobserve = jest.fn();
      disconnect = jest.fn();
    }
    global.ResizeObserver = ResizeObserverMock;
    Element.prototype.scrollIntoView = jest.fn();
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    mockCreateClientMutateAsync.mockReset().mockResolvedValue({ id: 999 });
    mockUpdateClientMutateAsync.mockReset().mockResolvedValue({});
    mockDeleteClientMutateAsync.mockReset().mockResolvedValue({});
    mockEnqueueMutateAsync.mockReset().mockResolvedValue({});
    mockLoadedClients = [];
    mockIssuerPhoneError = null;
    useFormStore.getState().resetAll();
    mockedHook.mockImplementation(() => hookResult());
  });

  it("guards the fixture: the branch calendar would calculate a different end date than the stored one", () => {
    expect(BRANCH_CALENDAR.calcEndDateBusinessDays("2026-09-07", 15)).toBe("2026-09-30");
    expect(KR_BUILTIN_CALENDAR.calcEndDateBusinessDays("2026-09-07", 15)).toBe("2026-09-29");
  });

  it("restores the stored start date after reselecting the same client with a partly typed date", () => {
    const view = renderForm([STORED_CLIENT]);
    pickClient(view, 501);

    fireEvent.change(screen.getByLabelText("계약 시작일"), { target: { value: "2027-01" } });
    expect(screen.getByLabelText("계약 시작일")).toHaveValue("2027-01");
    expect(useFormStore.getState().startDate).toBe(STORED_CLIENT.startDate);

    pickClient(view, 501);
    expect(screen.getByLabelText("계약 시작일")).toHaveValue(STORED_CLIENT.startDate);
  });

  it("shows the stored end date, submits it, and raises no end-date diff", async () => {
    const view = renderForm([STORED_CLIENT]);
    pickClient(view, 501);

    expect(useFormStore.getState().endDate).toBe("2026-09-29");
    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2026-09-29");

    act(() => {
      useFormStore.getState().setPaymentDate("2026-09-07");
      useFormStore.getState().setArea("인천");
    });
    submit();

    await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument();
    expect(mockEnqueueMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        contractData: expect.objectContaining({ endDate: "2026-09-29" }),
      }),
    );
    expect(mockUpdateClientMutateAsync).not.toHaveBeenCalled();
  });

  it("keeps the stored end date for a client opened from the client detail page", async () => {
    render(buildUi({ initialClient: STORED_CLIENT }));
    act(() => {
      useFormStore.getState().setPaymentDate("2026-09-07");
    });

    expect(useFormStore.getState().endDate).toBe("2026-09-29");
    submit();

    await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument();
  });

  it("recalculates on the branch calendar once the duration is edited, and still shows the diff", async () => {
    const view = renderForm([STORED_CLIENT]);
    pickClient(view, 501);
    expect(useFormStore.getState().endDate).toBe("2026-09-29");

    act(() => {
      useFormStore.getState().setVoucherDuration("16");
    });

    const recalculated = BRANCH_CALENDAR.calcEndDateBusinessDays("2026-09-07", 16);
    expect(recalculated).not.toBe("2026-09-29");
    expect(useFormStore.getState().endDate).toBe(recalculated);
    expect(screen.getByLabelText("계약 종료일")).toHaveValue(recalculated);

    act(() => {
      useFormStore.getState().setPaymentDate("2026-09-07");
      useFormStore.getState().setArea("인천");
    });
    submit();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("계약 종료일")).toBeInTheDocument();
    expect(within(dialog).getByText(new RegExp(`2026-09-29 → ${recalculated}`))).toBeInTheDocument();
    expect(mockEnqueueMutateAsync).not.toHaveBeenCalled();
  });

  it("recalculates when the start date is edited, and again when the duration goes back to the stored value", () => {
    const view = renderForm([STORED_CLIENT]);
    pickClient(view, 501);

    act(() => {
      useFormStore.getState().setStartDate("2026-09-08");
    });
    expect(useFormStore.getState().endDate).toBe(BRANCH_CALENDAR.calcEndDateBusinessDays("2026-09-08", 15));

    act(() => {
      useFormStore.getState().setStartDate("2026-09-07");
    });
    // The stored end date is not restored by returning to the stored inputs: the user edited them.
    expect(useFormStore.getState().endDate).toBe("2026-09-30");
  });

  it("keeps the stored end date when the client is picked while the calendar is loading and it becomes ready", () => {
    mockedHook.mockImplementation(() => hookResult({ ready: false }));
    const view = renderForm([STORED_CLIENT]);
    pickClient(view, 501);
    expect(useFormStore.getState().endDate).toBe("2026-09-29");

    mockedHook.mockImplementation(() => hookResult());
    view.rerender(buildUi());

    expect(useFormStore.getState().endDate).toBe("2026-09-29");
    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2026-09-29");
  });

  it("keeps a stored end date in a year the calendar does not cover, with no notice and submit allowed", () => {
    const view = renderForm([UNSUPPORTED_YEAR_CLIENT]);
    pickClient(view, 504);
    act(() => {
      useFormStore.getState().setPaymentDate("2027-12-01");
      useFormStore.getState().setArea("인천");
    });

    expect(useFormStore.getState().endDate).toBe("2028-01-26");
    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2028-01-26");
    expect(screen.queryByText(UNSUPPORTED_YEAR_NOTICE)).not.toBeInTheDocument();
    expect(screen.getByTestId("contract-creation-submit")).not.toBeDisabled();
  });

  it("still clears the end date and blocks submit when an edit makes the calculation reach an unsupported year", () => {
    const view = renderForm([UNSUPPORTED_YEAR_CLIENT]);
    pickClient(view, 504);

    act(() => {
      useFormStore.getState().setVoucherDuration("41");
    });

    expect(useFormStore.getState().endDate).toBe("");
    expect(screen.getByText(UNSUPPORTED_YEAR_NOTICE)).toBeInTheDocument();
    expect(screen.getByTestId("contract-creation-submit")).toBeDisabled();
  });

  it("auto-calculates for a client with no stored end date", () => {
    const view = renderForm([CLIENT_WITHOUT_END_DATE]);
    pickClient(view, 503);

    expect(useFormStore.getState().endDate).toBe("2026-09-30");
  });

  it("shows the next client's stored end date after switching, and auto-calculates after switching to one without", () => {
    const view = renderForm([STORED_CLIENT, OTHER_CLIENT, CLIENT_WITHOUT_END_DATE]);
    pickClient(view, 501);
    expect(useFormStore.getState().endDate).toBe("2026-09-29");

    pickClient(view, 502);
    expect(useFormStore.getState().endDate).toBe("2026-10-16");
    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2026-10-16");

    pickClient(view, 503);
    expect(useFormStore.getState().endDate).toBe("2026-09-30");
  });

  it("stops keeping a cleared client's end date: a fresh start and duration are calculated", () => {
    const view = renderForm([STORED_CLIENT]);
    pickClient(view, 501);

    view.rerender(buildUi({ activeStep: CONTACT_STEP_INDEX }));
    fireEvent.click(screen.getByRole("button", { name: "고객 선택 해제" }));
    view.rerender(buildUi());
    act(() => {
      useFormStore.getState().setStartDate("2026-09-07");
      useFormStore.getState().setVoucherDuration("15");
    });

    expect(useFormStore.getState().endDate).toBe("2026-09-30");
  });

  it("leaves type and duration empty for the next client who has none, keeping that client's stored end date", async () => {
    const view = renderForm([STORED_CLIENT, CLIENT_WITHOUT_VOUCHER]);
    pickClient(view, 501);
    pickClient(view, 505);

    expect(useFormStore.getState()).toMatchObject({
      voucherType: "",
      voucherDuration: "",
      fullPrice: "",
      grant: "",
      actualPrice: "",
    });
    expect(useFormStore.getState().endDate).toBe("2026-10-16");
    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2026-10-16");

    // Amounts alone cannot send the previous client's type and duration.
    act(() => {
      const store = useFormStore.getState();
      store.setFullPrice("900000");
      store.setGrant("700000");
      store.setActualPrice("200000");
      store.setPaymentDate("2026-10-05");
      store.setArea("인천");
    });
    await act(async () => {
      submit();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockEnqueueMutateAsync).not.toHaveBeenCalled();

    // Only what staff choose for this client is offered and sent.
    act(() => {
      useFormStore.getState().setVoucherType("프리미엄");
      useFormStore.getState().setVoucherDuration("10");
    });
    submit();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("(없음) → 프리미엄")).toBeInTheDocument();
    expect(within(dialog).getByText("(없음) → 10일")).toBeInTheDocument();
    expect(within(dialog).queryByText(/일반|15일/)).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "계약서에만 반영" }));
    });
    await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockEnqueueMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: 505,
        contractData: expect.objectContaining({ type: "프리미엄", days: "10" }),
      }),
    );
  });

  it("takes the next client's own type and duration", () => {
    const view = renderForm([STORED_CLIENT, CLIENT_WITH_OWN_VOUCHER]);
    pickClient(view, 501);
    pickClient(view, 506);

    expect(useFormStore.getState()).toMatchObject({
      voucherType: "프리미엄",
      voucherDuration: "10",
      endDate: "2026-10-16",
    });
  });

  // The draft lives in the store, so it is still there when the form is unmounted and mounted again.
  describe("when the form is opened again", () => {
    // Gives a later end date than BRANCH_CALENDAR for the same start date and duration.
    const LATER_CALENDAR = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2026-09-14", "2026-09-15"], {
      version: "kr-db-test-keep-end-later",
      supportedYears: [2026, 2027],
    });

    function setCalendar(overrides: Partial<UseBusinessDayCalendarResult> = {}) {
      mockedHook.mockImplementation(() => hookResult(overrides));
    }

    function reopen(view: ReturnType<typeof render>) {
      view.unmount();
      return render(buildUi());
    }

    function typeEndDate(value: string) {
      fireEvent.change(screen.getByLabelText("계약 종료일"), { target: { value } });
    }

    function typeStartDate(value: string) {
      fireEvent.change(screen.getByLabelText("계약 시작일"), { target: { value } });
    }

    function expectEndDate(value: string) {
      expect(screen.getByLabelText("계약 종료일")).toHaveValue(value);
      expect(useFormStore.getState().endDate).toBe(value);
    }

    function openHandTypedDraft() {
      const view = render(buildUi());
      act(() => {
        useFormStore.getState().setName("정다라");
        useFormStore.getState().setStartDate("2026-09-07");
        useFormStore.getState().setVoucherDuration("15");
      });
      expectEndDate("2026-09-30");
      return view;
    }

    it("keeps a picked client's stored end date and submits it", async () => {
      const view = renderForm([STORED_CLIENT]);
      pickClient(view, 501);

      reopen(view);

      expectEndDate("2026-09-29");
      act(() => {
        useFormStore.getState().setPaymentDate("2026-09-07");
        useFormStore.getState().setArea("인천");
      });
      submit();
      await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
      expect(mockEnqueueMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          contractData: expect.objectContaining({ endDate: "2026-09-29" }),
        }),
      );
    });

    it("keeps an end date typed after a start date change, until the duration changes", () => {
      const view = renderForm([STORED_CLIENT]);
      pickClient(view, 501);
      typeStartDate("2026-09-08");
      expectEndDate(BRANCH_CALENDAR.calcEndDateBusinessDays("2026-09-08", 15));
      typeEndDate("2026-10-23");

      reopen(view);

      expectEndDate("2026-10-23");
      act(() => {
        useFormStore.getState().setVoucherDuration("16");
      });
      expectEndDate(BRANCH_CALENDAR.calcEndDateBusinessDays("2026-09-08", 16));
    });

    it("leaves an emptied end date empty", () => {
      const view = renderForm([STORED_CLIENT]);
      pickClient(view, 501);
      typeEndDate("");

      reopen(view);

      expectEndDate("");
    });

    it("keeps a hand-typed client's typed end date", () => {
      const view = openHandTypedDraft();
      typeEndDate("2026-10-02");

      reopen(view);

      expectEndDate("2026-10-02");
    });

    it("calculates again when the form had calculated the end date", () => {
      const view = renderForm([STORED_CLIENT]);
      pickClient(view, 501);
      typeStartDate("2026-09-08");
      const before = BRANCH_CALENDAR.calcEndDateBusinessDays("2026-09-08", 15);
      const after = LATER_CALENDAR.calcEndDateBusinessDays("2026-09-08", 15);
      expect(after).not.toBe(before);
      expectEndDate(before);

      setCalendar({ calendar: LATER_CALENDAR });
      reopen(view);

      expectEndDate(after);
    });

    it("calculates when something else wrote the end date after the form was closed", () => {
      const view = renderForm([STORED_CLIENT]);
      pickClient(view, 501);
      view.unmount();
      // The message form writes a client's end date into the same store.
      useFormStore.getState().setEndDate("2026-12-24");

      render(buildUi());

      expectEndDate("2026-09-30");
    });

    it("calculates when the duration is chosen again after a successful submission", async () => {
      const view = renderForm([STORED_CLIENT]);
      pickClient(view, 501);
      act(() => {
        useFormStore.getState().setPaymentDate("2026-09-07");
        useFormStore.getState().setArea("인천");
      });
      submit();
      await waitFor(() => expect(useFormStore.getState().voucherDuration).toBe(""));

      reopen(view);
      act(() => {
        useFormStore.getState().setVoucherType("일반");
        useFormStore.getState().setVoucherDuration("15");
      });

      expectEndDate("2026-09-30");
    });

    it("calculates for a duration changed while the calendar was loading", () => {
      const view = renderForm([STORED_CLIENT]);
      pickClient(view, 501);
      setCalendar({ ready: false });
      view.rerender(buildUi());
      act(() => {
        useFormStore.getState().setVoucherDuration("16");
      });

      setCalendar();
      reopen(view);

      expectEndDate(BRANCH_CALENDAR.calcEndDateBusinessDays("2026-09-07", 16));
    });

    it.each([
      ["duration", () => useFormStore.getState().setVoucherDuration("16"), "2026-09-07", 16],
      ["start date", () => useFormStore.getState().setStartDate("2026-09-08"), "2026-09-08", 15],
    ] as const)("calculates when another screen wrote the %s after the form was closed", (_field, write, startDate, days) => {
      const view = renderForm([STORED_CLIENT]);
      pickClient(view, 501);
      view.unmount();
      write();

      render(buildUi());

      expectEndDate(BRANCH_CALENDAR.calcEndDateBusinessDays(startDate, days));
    });

    it("keeps a calculated end date whose last digit staff typed again", () => {
      const view = openHandTypedDraft();
      typeEndDate("2026-09-3");
      typeEndDate("2026-09-30");

      setCalendar({ calendar: LATER_CALENDAR });
      expect(LATER_CALENDAR.calcEndDateBusinessDays("2026-09-07", 15)).not.toBe("2026-09-30");
      reopen(view);

      expectEndDate("2026-09-30");
    });

    it.each([
      ["a picked client's stored end date", STORED_CLIENT, null],
      ["an end date typed for a client without a stored one", CLIENT_WITHOUT_END_DATE, "2026-10-23"],
    ] as const)("calculates over %s once the duration was changed and changed back", (_case, client, typed) => {
      const view = renderForm([client]);
      pickClient(view, client.id);
      if (typed) typeEndDate(typed);
      setCalendar({ ready: false });
      view.rerender(buildUi());
      act(() => {
        useFormStore.getState().setVoucherDuration("16");
      });
      act(() => {
        useFormStore.getState().setVoucherDuration("15");
      });

      setCalendar();
      reopen(view);

      expectEndDate("2026-09-30");
    });

    it("keeps a typed end date across the client id being attached and removed", () => {
      const view = openHandTypedDraft();
      typeEndDate("2026-10-02");
      act(() => {
        useFormStore.getState().setClientIdKeepingEndDate(999);
        useFormStore.getState().setRegisteredClientId(999);
      });
      act(() => {
        useFormStore.getState().setClientIdKeepingEndDate(null);
      });

      reopen(view);

      expectEndDate("2026-10-02");
    });

    // The message screens write the client of the same draft through the store's general setter.
    describe("and a message screen changed the client", () => {
      function openHandTypedContract(endDate: string) {
        const view = openHandTypedDraft();
        act(() => {
          const store = useFormStore.getState();
          store.setPhone("010-5555-6666");
          store.setArea("인천");
          store.setEmployeeSelection(7, "최가나", "010-0000-5787");
          store.setVoucherType("일반");
          store.setFullPrice("1000000");
          store.setGrant("800000");
          store.setActualPrice("200000");
          store.setPaymentDate("2026-09-07");
        });
        typeEndDate(endDate);
        return view;
      }

      // The form registers the hand-typed client, then the contract request is rejected.
      async function registerThenFail(endDate: string) {
        const view = openHandTypedContract(endDate);
        mockEnqueueMutateAsync.mockRejectedValueOnce(
          Object.assign(new Error("HTTP 503"), { isAxiosError: true, response: { status: 503, data: {} } }),
        );
        submit();
        await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.getByTestId("contract-creation-submit")).toBeEnabled());
        expect(useFormStore.getState().clientId).toBe(999);
        return view;
      }

      it.each([
        ["typed", "2026-10-02"],
        ["emptied", ""],
      ])("calculates for the customer typed after the registered one was removed, whose end date was %s", async (_case, endDate) => {
        const view = await registerThenFail(endDate);
        view.unmount();
        useFormStore.getState().setClientId(null);
        render(buildUi());
        act(() => {
          useFormStore.getState().setName("박하늘");
          useFormStore.getState().setPhone("010-7777-8888");
        });
        mockCreateClientMutateAsync.mockResolvedValueOnce({ id: 1000 });

        submit();

        await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(2));
        expect(mockCreateClientMutateAsync).toHaveBeenLastCalledWith(
          expect.objectContaining({ name: "박하늘", endDate: "2026-09-30" }),
        );
        expect(mockEnqueueMutateAsync.mock.calls[1][0]).toMatchObject({
          clientId: 1000,
          contractData: { customerName: "박하늘", endDate: "2026-09-30" },
        });
      });

      it.each([
        {
          written: "with that client's dates",
          write: (client: Client) => {
            const store = useFormStore.getState();
            store.setClientId(client.id);
            store.setName(client.name);
            store.setPhone(client.phone ?? "");
            store.setStartDate(client.startDate ?? "");
            store.setEndDate(client.endDate ?? "");
            store.setVoucherType(client.type ?? "");
            store.setVoucherDuration(String(client.duration));
          },
          startDate: "2026-10-05",
          days: 10,
        },
        {
          written: "without dates",
          write: (client: Client) => useFormStore.getState().setClientId(client.id),
          startDate: "2026-09-07",
          days: 15,
        },
      ])("does not keep a typed end date for a stored client attached $written", async ({ write, startDate, days }) => {
        mockLoadedClients = [OTHER_CLIENT];
        const view = openHandTypedContract("2026-10-02");
        view.unmount();
        write(OTHER_CLIENT);
        render(buildUi());
        const calculated = BRANCH_CALENDAR.calcEndDateBusinessDays(startDate, days);

        expectEndDate(calculated);
        submit();
        const dialog = await screen.findByRole("dialog");
        await act(async () => {
          fireEvent.click(within(dialog).getByRole("button", { name: "계약서에만 반영" }));
        });
        await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
        expect(mockEnqueueMutateAsync.mock.calls[0][0]).toMatchObject({
          clientId: OTHER_CLIENT.id,
          contractData: { endDate: calculated },
        });
      });

      // A hand-typed recipient has no id, so the write leaves the draft's id as it was: none.
      it.each([
        ["typed", "2026-10-02"],
        ["emptied", ""],
      ])("calculates for a hand-typed recipient taken over another hand-typed customer, whose end date was %s", async (_case, endDate) => {
        const view = openHandTypedContract(endDate);
        view.unmount();
        const store = useFormStore.getState();
        store.setClientId(null);
        store.setName("박하늘");
        store.setPhone("010-7777-8888");
        render(buildUi());
        mockCreateClientMutateAsync.mockResolvedValueOnce({ id: 1000 });

        submit();

        await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(1));
        expect(mockCreateClientMutateAsync).toHaveBeenCalledWith(
          expect.objectContaining({ name: "박하늘", endDate: "2026-09-30" }),
        );
        expect(mockEnqueueMutateAsync.mock.calls[0][0]).toMatchObject({
          clientId: 1000,
          contractData: { customerName: "박하늘", endDate: "2026-09-30" },
        });
      });

      it("keeps the typed end date of a client the form registered when the send is retried", async () => {
        const view = await registerThenFail("2026-10-02");
        reopen(view);

        expectEndDate("2026-10-02");
        submit();

        await waitFor(() => expect(mockEnqueueMutateAsync).toHaveBeenCalledTimes(2));
        expect(mockEnqueueMutateAsync.mock.calls[1][0]).toMatchObject({
          clientId: 999,
          contractData: { endDate: "2026-10-02" },
        });
      });

      it("keeps the typed end date after the registered client is deleted on request", async () => {
        const view = openHandTypedContract("2026-10-02");
        mockIssuerPhoneError = new Error("issuer");
        submit();
        const dialog = await screen.findByRole("dialog");
        await act(async () => {
          fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));
        });
        await waitFor(() => expect(useFormStore.getState().clientId).toBeNull());
        expect(mockDeleteClientMutateAsync).toHaveBeenCalledWith(999);
        expectEndDate("2026-10-02");

        mockIssuerPhoneError = null;
        reopen(view);

        expectEndDate("2026-10-02");
      });
    });
  });
});
