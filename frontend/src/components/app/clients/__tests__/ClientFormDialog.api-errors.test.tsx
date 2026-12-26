import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { render } from "@/test-utils/render-client-form";
import { useState } from "react";
import { createProblemDetails } from "@babyjamjam/shared";
import { api } from "@/lib/api/client";
import { expectNoFieldMessageBelowControl, getFieldMessages } from "@/test-utils/field-message-slot";
import { ClientFormDialog, ClientFormPanel } from "../ClientFormDialog";
import { mockClients } from "@/mocks/mock-data";
import { SERVICE_STATUS_OPTIONS, type Client } from "@/features/clients/types";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const mockCreateClientMutateAsync = jest.fn();
const mockUpdateClientMutateAsync = jest.fn();

jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClientMutateAsync }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClientMutateAsync }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useAvailableClientAreas: () => ({ data: [], isLoading: false }),
  useAreaTemplates: () => ({ data: [], isLoading: false }),
  useOutOfPocketPriceInfos: () => ({ data: [], isError: false, isLoading: false }),
  useVoucherPriceInfos: () => ({ data: [], isLoading: false }),
  useVoucherYears: () => ({ data: [], isLoading: false }),
}));

jest.mock("@/stores/client-dialog-store", () => {
  const state = { prefillName: "", clearPrefillName: jest.fn() };

  return {
    useClientDialogStore: (selector: (value: typeof state) => unknown) => selector(state),
  };
});

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("../EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: ({
    label,
    error,
    describedBy,
    helperText,
    triggerButtonRef,
  }: {
    label: string;
    error?: boolean;
    describedBy?: string;
    helperText?: string;
    triggerButtonRef?: { current: HTMLButtonElement | null };
  }) => (
    <div>
      <div>
        <span>{label}</span>
        {helperText ? (
          <span data-slot={error ? "field-error-message" : "field-message"}>{helperText}</span>
        ) : null}
      </div>
      <button
        ref={triggerButtonRef}
        type="button"
        role="combobox"
        aria-expanded={false}
        aria-controls="employee-autocomplete-options"
        data-testid="employee-autocomplete"
        aria-label={label}
        aria-invalid={error || undefined}
        aria-describedby={describedBy}
      />
    </div>
  ),
}));

jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: () => null,
}));

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
  },
}));

const mockApiGet = api.get as jest.MockedFunction<typeof api.get>;
const serviceDatesRequiredMessage = "대기·진행·완료로 등록하려면 서비스 시작일과 종료일을 먼저 입력해 주세요.";
const serviceStartDate = "2026-11-02";
const serviceEndDate = "2026-11-13";

const flushOpenEffect = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

const fillRequiredFields = () => {
  fireEvent.change(screen.getByLabelText(/이름/), { target: { value: "홍길동" } });
  fireEvent.change(screen.getByLabelText(/생년월일/), { target: { value: "1990-01-01" } });
  fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "서울시 강남구" } });
  fireEvent.change(screen.getByLabelText(/연락처/), { target: { value: "01012345678" } });
};

describe("ClientFormDialog API errors", () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = jest.fn();
    mockApiGet.mockReset();
    mockApiGet.mockResolvedValue({ data: { exists: false } });
    mockCreateClientMutateAsync.mockReset();
    mockUpdateClientMutateAsync.mockReset();
  });

  describe.each(["dialog", "panel"] as const)("booking status on %s", (surface) => {
    const renderForm = (client?: Client) => surface === "dialog"
      ? render(<ClientFormDialog open client={client} onClose={jest.fn()} />)
      : render(<ClientFormPanel open client={client} activeStep={3} onClose={jest.fn()} />);

    const createClient = (overrides: Partial<Client>): Client => ({
      ...mockClients[0], name: "예약고객", birthday: "1990-01-01", phone: "01012345678",
      birthDate: null, hasSigned: false, documentStatus: null,
      startDate: null, endDate: null, duration: null, primaryEmployee: null, secondaryEmployee: null,
      bookingConfirmedAt: null, serviceStatus: "pre_booking", ...overrides,
    });

    const renderCreateForm = async (startDate = "", endDate = "") => {
      const prefill = {
        name: "예약고객", birthday: "1990-01-01", address: "서울시 강남구", phone: "01012345678", startDate, endDate,
      };
      if (surface === "dialog") render(<ClientFormDialog open prefill={prefill} onClose={jest.fn()} />);
      else render(<ClientFormPanel open activeStep={3} prefill={prefill} onClose={jest.fn()} />);
      await flushOpenEffect();
      const submit = screen.getByRole("button", { name: "생성" });
      await waitFor(() => expect(submit).toBeEnabled());
      return submit;
    };

    it("offers five create statuses without termination and defaults to pre-booking", async () => {
      renderForm();
      await flushOpenEffect();
      const status = screen.getByLabelText("계약 상태");
      expect(status).toBeEnabled();
      expect(status).toHaveValue("pre_booking");
      expect(within(status).getAllByRole("option").map((option) => option.getAttribute("value"))).toEqual([
        "pre_booking", "waiting", "replacement_requested", "active", "completed",
      ]);
      expect(screen.queryByText("대기·진행·완료는 고객 상세의 [예약 확정]으로 바뀝니다.")).not.toBeInTheDocument();
    });

    it.each([
      [null, "pre_booking", ["pre_booking", "terminated"]],
      [null, "active", ["pre_booking", "active", "terminated"]],
      [null, "replacement_requested", ["pre_booking", "replacement_requested", "terminated"]],
      [null, "terminated", ["pre_booking", "terminated"]],
      ["2026-10-13T00:00:00.000Z", "waiting", SERVICE_STATUS_OPTIONS.filter((option) => option.value !== "pre_booking").map((option) => option.value)],
      ["2026-10-13T00:00:00.000Z", "pre_booking", SERVICE_STATUS_OPTIONS.map((option) => option.value)],
    ] as const)("keeps allowed options and effective current value (%s, %s)", async (bookingConfirmedAt, serviceStatus, expected) => {
      renderForm(createClient({ bookingConfirmedAt, serviceStatus }));
      await flushOpenEffect();
      const status = screen.getByLabelText("계약 상태");
      expect(status).toBeEnabled();
      expect(status).toHaveValue(serviceStatus);
      expect(within(status).getAllByRole("option").map((option) => option.getAttribute("value"))).toEqual(expected);
      expect(Boolean(screen.queryByText("대기·진행·완료는 고객 상세의 [예약 확정]으로 바뀝니다."))).toBe(bookingConfirmedAt == null);
    });

    it.each([
      { serviceStatus: "pre_booking", startDate: null, endDate: null },
      { serviceStatus: "active", startDate: serviceStartDate, endDate: serviceEndDate },
    ])("creates as $serviceStatus on the first submission with valid input", async ({ serviceStatus, startDate, endDate }) => {
      const submit = await renderCreateForm(startDate ?? "", endDate ?? "");
      fireEvent.change(screen.getByLabelText("계약 상태"), { target: { value: serviceStatus } });
      await act(async () => { fireEvent.click(submit); });
      expect(mockCreateClientMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
        serviceStatus, startDate, endDate,
      }));
    });

    describe.each(["waiting", "active", "completed"])("creating as %s", (serviceStatus) => {
      it.each([
        { missing: "no dates", startDate: "", endDate: "", focusLabel: "시작일" },
        { missing: "no start date", startDate: "", endDate: serviceEndDate, focusLabel: "시작일" },
        { missing: "no end date", startDate: serviceStartDate, endDate: "", focusLabel: "종료일" },
      ])("blocks creation with $missing, focuses the field, and submits after correction", async ({ startDate, endDate, focusLabel }) => {
        const submit = await renderCreateForm(startDate, endDate);
        const start = screen.getByLabelText("시작일");
        const end = screen.getByLabelText("종료일");
        fireEvent.change(screen.getByLabelText("계약 상태"), { target: { value: serviceStatus } });
        expect(screen.queryByText(serviceDatesRequiredMessage)).not.toBeInTheDocument();

        await act(async () => { fireEvent.click(submit); });

        expect(mockCreateClientMutateAsync).not.toHaveBeenCalled();
        const firstMissingDate = screen.getByLabelText(focusLabel);
        expect(firstMissingDate).toHaveFocus();
        expect(firstMissingDate).toHaveAttribute("aria-invalid", "true");
        expect(firstMissingDate).toHaveAccessibleDescription(serviceDatesRequiredMessage);
        expect(screen.getByText(serviceDatesRequiredMessage)).toHaveAttribute("data-slot", "field-error-message");

        if (!startDate) fireEvent.change(start, { target: { value: serviceStartDate } });
        if (!startDate && !endDate) {
          expect(start).not.toHaveAccessibleDescription(serviceDatesRequiredMessage);
          expect(end).toHaveAccessibleDescription(serviceDatesRequiredMessage);
        }
        if (!endDate) fireEvent.change(end, { target: { value: serviceEndDate } });
        expect(screen.queryByText(serviceDatesRequiredMessage)).not.toBeInTheDocument();

        await act(async () => { fireEvent.click(submit); });
        expect(mockCreateClientMutateAsync).toHaveBeenCalledTimes(1);
        expect(mockCreateClientMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
          serviceStatus, startDate: serviceStartDate, endDate: serviceEndDate,
        }));
      });
    });

    it("clears the date error and creates an undated pre-booking", async () => {
      const submit = await renderCreateForm();
      const status = screen.getByLabelText("계약 상태");
      fireEvent.change(status, { target: { value: "waiting" } });
      await act(async () => { fireEvent.click(submit); });
      expect(screen.getByLabelText("시작일")).toHaveAccessibleDescription(serviceDatesRequiredMessage);

      fireEvent.change(status, { target: { value: "pre_booking" } });
      expect(screen.queryByText(serviceDatesRequiredMessage)).not.toBeInTheDocument();
      expect(screen.getByLabelText("시작일")).not.toHaveAttribute("aria-invalid", "true");

      await act(async () => { fireEvent.click(submit); });
      expect(mockCreateClientMutateAsync).toHaveBeenCalledTimes(1);
      expect(mockCreateClientMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
        serviceStatus: "pre_booking", startDate: null, endDate: null,
      }));
    });

    it("puts /serviceStatus refusal on the select with authored copy", async () => {
      const problem = createProblemDetails({
        code: "VALIDATION_FAILED", requestId: "booking-status-refusal", status: 400,
        errors: [{ pointer: "/serviceStatus", code: "INVALID_FORMAT", detail: "ignored" }],
      });
      mockUpdateClientMutateAsync.mockRejectedValue({ response: { status: 400, data: problem } });
      renderForm(createClient({}));
      await flushOpenEffect();
      const submit = screen.getByRole("button", { name: "저장" });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);
      const message = await screen.findByText("이 상태로는 저장할 수 없습니다. 예약 상태는 [예약 확정]으로만 바꿀 수 있습니다.");
      expect(message).toHaveAttribute("data-slot", "field-error-message");
      const status = screen.getByLabelText("계약 상태");
      expect(status).toHaveAttribute("aria-invalid", "true");
      expect(status.getAttribute("aria-describedby")?.split(" ")).toContain(message.id);
      expect(message.closest('[data-source-component="FormField"]')).toContainElement(status);
      fireEvent.change(status, { target: { value: "terminated" } });
      expect(screen.queryByText(message.textContent as string)).not.toBeInTheDocument();
      expect(status).not.toHaveAttribute("aria-invalid", "true");
    });

    it("sends the admin to the schedule dialog when realigning needs manually chosen dates", async () => {
      const problem = {
        ...createProblemDetails({
          code: "REQUEST_CONFLICT", requestId: "manual-schedule-required", status: 409,
        }),
        detail: "raw upstream text",
        scheduleCode: "REALIGNMENT_REQUIRES_MANUAL_SCHEDULE",
      };
      mockUpdateClientMutateAsync.mockRejectedValue({ response: { status: 409, data: problem } });
      renderForm(createClient({}));
      await flushOpenEffect();
      const submit = screen.getByRole("button", { name: "저장" });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      expect(await screen.findByText(/제공기록지 일정 변경에서 날짜를 직접 지정해 주세요/)).toBeInTheDocument();
      expect(screen.queryByText(/raw upstream text/)).not.toBeInTheDocument();
    });

    it("keeps the generic conflict handling when a 409 carries no schedule code", async () => {
      const problem = createProblemDetails({
        code: "REQUEST_CONFLICT", requestId: "plain-conflict", status: 409,
      });
      mockUpdateClientMutateAsync.mockRejectedValue({ response: { status: 409, data: problem } });
      renderForm(createClient({}));
      await flushOpenEffect();
      const submit = screen.getByRole("button", { name: "저장" });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() => expect(mockUpdateClientMutateAsync).toHaveBeenCalled());
      await flushOpenEffect();
      expect(screen.queryByText(/제공기록지 일정 변경에서 날짜를 직접 지정해 주세요/)).not.toBeInTheDocument();
    });
  });

  describe("submitted service-record end date", () => {
    const panelBase = "desktop_clients_page_sections_section-content_list-section_split-layout_detail-panel_form-panel";
    const dialogBase = "desktop_clients_form-dialog";
    const panelEndDate = `${panelBase}_end-date-input`;
    const dialogEndDate = `${dialogBase}_contract-grid_field-end-date`;
    const serverMessage = "제출된 회차의 날짜보다 이전으로 수정할 수 없어요";
    const startDate = "2026-11-03";
    const endDate = "2026-11-05";
    const client: Client = {
      ...mockClients[0], birthday: "1990-01-01", duration: 3, voucherClient: false,
      startDate: "2026-11-02", endDate: "2026-11-10", bookingConfirmedAt: null,
      birthDate: null, primaryEmployee: null, secondaryEmployee: null, hasSigned: false, documentStatus: null,
    };
    const conflict = (code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" | "SERVICE_RECORD_FINALIZED" = "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION") => ({
      response: { status: 409, data: createProblemDetails({ code, requestId: "req-bjj-653", status: 409 }) },
    });
    const fieldError = (field: string) => document.querySelector(
      `[data-component="${field}"] [data-slot="field-error-message"]`,
    );
    const summary = (base: string) => document.querySelector(`[data-component="${base}_error-summary"]`);

    function PanelHarness({ onClose }: { onClose?: () => void }) {
      const [step, setStep] = useState(3);
      const [open, setOpen] = useState(true);
      return (
        <ClientFormPanel
          data-component={panelBase}
          open={open}
          activeStep={step}
          onActiveStepChange={setStep}
          onClose={() => { setOpen(false); onClose?.(); }}
          client={client}
        />
      );
    }

    const enterDates = () => {
      fireEvent.change(screen.getByLabelText("시작일"), { target: { value: startDate } });
      fireEvent.change(screen.getByLabelText("종료일"), { target: { value: endDate } });
    };
    const submit = async (name = "저장") => {
      const button = screen.getByRole("button", { name });
      await waitFor(() => expect(button).toBeEnabled());
      await act(async () => { fireEvent.click(button); });
    };

    const renderPanelWithRejectedEndDate = async () => {
      const onClose = jest.fn();
      const panel = (open: boolean, currentClient: Client = client) => (
        <ClientFormPanel
          data-component={panelBase}
          open={open}
          activeStep={3}
          onClose={onClose}
          client={currentClient}
        />
      );
      mockUpdateClientMutateAsync.mockRejectedValueOnce(conflict());
      const { rerender } = render(panel(true));
      await flushOpenEffect();
      enterDates();
      await submit();
      expect(fieldError(panelEndDate)?.textContent).toBe(serverMessage);
      expect(screen.getByLabelText("종료일")).toHaveAttribute("aria-invalid", "true");
      return { panel, rerender };
    };

    it("returns the panel to the contract step and focuses the rejected end date without a summary", async () => {
      let rejectSave!: (reason: unknown) => void;
      mockUpdateClientMutateAsync.mockReturnValueOnce(new Promise((_, reject) => { rejectSave = reject; }));
      render(<PanelHarness />);
      await flushOpenEffect();
      enterDates();
      await submit();
      expect(mockUpdateClientMutateAsync).toHaveBeenCalledWith({
        id: client.id, dto: expect.objectContaining({ startDate, endDate }),
      });
      // Leave the contract step before the in-flight save returns its error.
      fireEvent.click(screen.getByRole("button", { name: "이전" }));
      expect(screen.queryByLabelText("종료일")).not.toBeInTheDocument();

      await act(async () => { rejectSave(conflict()); });

      const input = screen.getByLabelText("종료일");
      const helper = fieldError(panelEndDate);
      expect(helper).toHaveAttribute("data-component", `${panelEndDate}_helper`);
      expect(helper?.textContent).toBe(serverMessage);
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")).toBe(helper);
      expect(summary(panelBase)).not.toBeInTheDocument();
      expect(input).toHaveFocus();
      expect(input).toHaveValue(endDate);
      expect(screen.getByLabelText("시작일")).toHaveValue(startDate);
    });

    it("clears the end-date server error on edit and restores client-side range validation", async () => {
      mockUpdateClientMutateAsync.mockRejectedValueOnce(conflict());
      render(<PanelHarness />);
      await flushOpenEffect();
      enterDates();
      await submit();

      const input = screen.getByLabelText("종료일");
      expect(fieldError(panelEndDate)).toBeInTheDocument();
      fireEvent.change(input, { target: { value: "2026-11-06" } });
      expect(fieldError(panelEndDate)).not.toBeInTheDocument();
      expect(input).not.toHaveAttribute("aria-invalid");

      fireEvent.change(input, { target: { value: "2026-11-02" } });
      expect(fieldError(panelEndDate)?.textContent).toBe("종료일은 시작일 이후여야 해요");
    });

    it("clears the end-date server error when the open panel switches clients", async () => {
      const { panel, rerender } = await renderPanelWithRejectedEndDate();

      rerender(panel(true, { ...client, id: client.id + 1 }));
      await flushOpenEffect();

      expect(fieldError(panelEndDate)).not.toBeInTheDocument();
      expect(screen.getByLabelText("종료일")).not.toHaveAttribute("aria-invalid");
    });

    it("clears the end-date server error when the panel reopens for the same client", async () => {
      const { panel, rerender } = await renderPanelWithRejectedEndDate();

      rerender(panel(false));
      await flushOpenEffect();
      rerender(panel(true));
      await flushOpenEffect();

      expect(fieldError(panelEndDate)).not.toBeInTheDocument();
      expect(screen.getByLabelText("종료일")).not.toHaveAttribute("aria-invalid");
    });

    it("puts the same rejection in the dialog end-date slot without a summary", async () => {
      mockCreateClientMutateAsync.mockRejectedValueOnce(conflict());
      render(<ClientFormDialog open onClose={jest.fn()} />);
      await flushOpenEffect();
      fillRequiredFields();
      enterDates();
      await submit("생성");

      expect(mockCreateClientMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ startDate, endDate }));
      expect(fieldError(dialogEndDate)?.textContent).toBe(serverMessage);
      expect(summary(dialogBase)).not.toBeInTheDocument();
    });

    it("keeps SERVICE_RECORD_FINALIZED in the summary, not the end-date slot", async () => {
      mockUpdateClientMutateAsync.mockRejectedValueOnce(conflict("SERVICE_RECORD_FINALIZED"));
      render(<PanelHarness />);
      await flushOpenEffect();
      enterDates();
      await submit();

      expect(summary(panelBase)).toHaveTextContent("서비스 기록이 이미 확정되어");
      expect(fieldError(panelEndDate)).not.toBeInTheDocument();
    });

    it("clears the end-date server error at the start of a successful retry", async () => {
      let resolveSave!: (saved: Client) => void;
      mockUpdateClientMutateAsync.mockRejectedValueOnce(conflict())
        .mockReturnValueOnce(new Promise<Client>((resolve) => { resolveSave = resolve; }));
      const onClose = jest.fn();
      render(<PanelHarness onClose={onClose} />);
      await flushOpenEffect();
      enterDates();
      await submit();
      expect(fieldError(panelEndDate)).toBeInTheDocument();

      await submit();
      expect(mockUpdateClientMutateAsync).toHaveBeenCalledTimes(2);
      expect(fieldError(panelEndDate)).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => { resolveSave({ ...client, startDate, endDate }); });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByLabelText("종료일")).not.toBeInTheDocument();
      expect(fieldError(panelEndDate)).not.toBeInTheDocument();
    });
  });

  it("renders every structured field error, preserves values, and links dialog inputs", async () => {
    const requestId = "req-bjj-319-fields";
    const problem = createProblemDetails({
      code: "VALIDATION_FAILED",
      requestId,
      status: 422,
      errors: [
        { pointer: "/name", code: "REQUIRED", detail: "ignored" },
        { pointer: "/phone", code: "INVALID_FORMAT", detail: "ignored" },
        { pointer: "/internalTenantId", code: "OUT_OF_RANGE", detail: "ignored" },
      ],
    });
    mockCreateClientMutateAsync.mockRejectedValue({
      response: { status: 422, data: problem },
    });

    render(<ClientFormDialog open onClose={jest.fn()} />);
    await flushOpenEffect();
    fillRequiredFields();

    const submitButton = screen.getByRole("button", { name: "생성" });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);

    const nameInput = screen.getByLabelText(/이름/);
    const phoneInput = screen.getByLabelText(/연락처/);
    expect(await screen.findByText("필수 항목이에요.")).toHaveAttribute("data-slot", "field-error-message");
    expect(screen.getByText("입력 형식이 올바르지 않아요.")).toHaveAttribute("data-slot", "field-error-message");
    // Field errors live in their field's slot, not in the summary list.
    expect(screen.queryByText("이름: 필수 항목이에요.")).not.toBeInTheDocument();
    expect(screen.queryByText("연락처: 입력 형식이 올바르지 않아요.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /이름: / })).not.toBeInTheDocument();
    // Errors that map to no visible field and the request id stay in the summary.
    expect(screen.getByText(`요청 ID: ${requestId}`)).toBeInTheDocument();
    expect(screen.getByText("입력 항목: 허용 범위를 벗어난 값이에요.")).toBeInTheDocument();
    expect(screen.queryByText(/internalTenantId/)).not.toBeInTheDocument();

    expect(nameInput).toHaveValue("홍길동");
    expect(phoneInput).toHaveValue("010-1234-5678");
    expect(nameInput).toHaveAttribute("aria-invalid", "true");
    expect(phoneInput).toHaveAttribute("aria-invalid", "true");
    const nameMessageId = nameInput.getAttribute("aria-describedby");
    expect(nameMessageId).toBeTruthy();
    expect(document.getElementById(nameMessageId as string)).toHaveTextContent("필수 항목이에요.");
    expectNoFieldMessageBelowControl(document.body);

    // Editing a field clears its server error and nothing else.
    fireEvent.change(nameInput, { target: { value: "김길동" } });
    expect(screen.queryByText("필수 항목이에요.")).not.toBeInTheDocument();
    expect(nameInput).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("입력 형식이 올바르지 않아요.")).toBeInTheDocument();
    expect(phoneInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(`요청 ID: ${requestId}`)).toBeInTheDocument();
  });

  it("moves panel field errors to step zero and shows them in the field slots", async () => {
    const requestId = "req-bjj-319-panel";
    const problem = createProblemDetails({
      code: "VALIDATION_FAILED",
      requestId,
      status: 422,
      errors: [
        { pointer: "/name", code: "REQUIRED", detail: "ignored" },
        { pointer: "/phone", code: "INVALID_FORMAT", detail: "ignored" },
      ],
    });
    mockCreateClientMutateAsync.mockRejectedValue({
      response: { status: 422, data: problem },
    });

    function PanelHarness() {
      const [step, setStep] = useState(3);
      return (
        <ClientFormPanel
          open
          activeStep={step}
          onActiveStepChange={setStep}
          onClose={jest.fn()}
          prefill={{
            name: "홍길동",
            birthday: "1990-01-01",
            address: "서울시 강남구",
            phone: "01012345678",
          }}
        />
      );
    }

    render(<PanelHarness />);
    await flushOpenEffect();
    const submitButton = screen.getByRole("button", { name: "생성" });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);

    expect(await screen.findByText("필수 항목이에요.")).toHaveAttribute("data-slot", "field-error-message");
    expect(screen.getByText("입력 형식이 올바르지 않아요.")).toHaveAttribute("data-slot", "field-error-message");
    expect(screen.getByText(`요청 ID: ${requestId}`)).toBeInTheDocument();
    expect(screen.getByLabelText(/이름/)).toHaveValue("홍길동");
    expect(screen.getByLabelText(/연락처/)).toHaveValue("01012345678");
    expect(screen.getByLabelText(/이름/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/연락처/)).toHaveAttribute("aria-invalid", "true");
    expect(
      getFieldMessages(document.body)
        .filter((message) => message.dataset.slot === "field-error-message")
        .map((message) => message.textContent),
    ).toEqual(["필수 항목이에요.", "입력 형식이 올바르지 않아요."]);
    expectNoFieldMessageBelowControl(document.body);
  });

  it("surfaces a primary-employee pointer error in the employee field slot", async () => {
    const problem = createProblemDetails({
      code: "VALIDATION_FAILED",
      requestId: "req-bjj-319-employee-field",
      status: 422,
      errors: [{ pointer: "/primaryEmployeeId", code: "REQUIRED", detail: "ignored" }],
    });
    mockCreateClientMutateAsync.mockRejectedValue({
      response: { status: 422, data: problem },
    });

    render(<ClientFormDialog open onClose={jest.fn()} />);
    await flushOpenEffect();
    fillRequiredFields();

    const submitButton = screen.getByRole("button", { name: "생성" });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);

    expect(await screen.findByText("필수 항목이에요.")).toHaveAttribute("data-slot", "field-error-message");
    expect(screen.queryByText("주 제공인력: 필수 항목이에요.")).not.toBeInTheDocument();
    expect(screen.getByText("요청 ID: req-bjj-319-employee-field")).toBeInTheDocument();
    const [primaryTrigger, secondaryTrigger] = screen.getAllByTestId("employee-autocomplete");
    expect(primaryTrigger).toHaveAttribute("aria-invalid", "true");
    expect(secondaryTrigger).not.toHaveAttribute("aria-invalid");
    expect(primaryTrigger.parentElement).toHaveTextContent("필수 항목이에요.");
    expect(secondaryTrigger.parentElement).not.toHaveTextContent("필수 항목이에요.");
    expectNoFieldMessageBelowControl(document.body);
  });

  it("shows the assignment eligibility catalog detail at form level without field linkage", async () => {
    const problem = createProblemDetails({
      code: "EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE",
      requestId: "req-bjj-319-not-eligible",
      outcome: "NOT_APPLIED",
      recovery: { action: "NONE", retry: { mode: "NEVER" } },
    });
    mockCreateClientMutateAsync.mockRejectedValue({
      response: { status: 400, data: problem },
    });

    render(<ClientFormDialog open onClose={jest.fn()} />);
    await flushOpenEffect();
    fillRequiredFields();

    const submitButton = screen.getByRole("button", { name: "생성" });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);

    expect(
      await screen.findByText("선택한 제공인력이 해당 지점 소속이 아니거나 배정 가능한 상태가 아니에요."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/주 제공인력:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/보조 제공인력 1:/)).not.toBeInTheDocument();
    for (const trigger of screen.getAllByTestId("employee-autocomplete")) {
      expect(trigger).not.toHaveAttribute("aria-invalid");
      expect(trigger).not.toHaveAttribute("aria-describedby");
    }
  });

  it("moves panel employee-field errors to the assignment step and shows them in the primary slot", async () => {
    const problem = createProblemDetails({
      code: "VALIDATION_FAILED",
      requestId: "req-bjj-319-panel-employee",
      status: 422,
      errors: [{ pointer: "/primaryEmployeeId", code: "REQUIRED", detail: "ignored" }],
    });
    mockCreateClientMutateAsync.mockRejectedValue({
      response: { status: 422, data: problem },
    });

    function PanelHarness() {
      const [step, setStep] = useState(3);
      return (
        <ClientFormPanel
          open
          activeStep={step}
          onActiveStepChange={setStep}
          onClose={jest.fn()}
          prefill={{
            name: "홍길동",
            birthday: "900101",
            address: "서울시 강남구",
            phone: "01012345678",
          }}
        />
      );
    }

    render(<PanelHarness />);
    await flushOpenEffect();
    const submitButton = screen.getByRole("button", { name: "생성" });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);

    expect(await screen.findByText("필수 항목이에요.")).toHaveAttribute("data-slot", "field-error-message");
    expect(screen.queryByText("주 제공인력: 필수 항목이에요.")).not.toBeInTheDocument();
    const [primaryTrigger] = screen.getAllByTestId("employee-autocomplete");
    expect(primaryTrigger).toHaveAttribute("aria-invalid", "true");
    expect(primaryTrigger.parentElement).toHaveTextContent("필수 항목이에요.");
    expectNoFieldMessageBelowControl(document.body);
  });

  it.each([
    ["transport", new Error("transport failed"),
      "에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.", false],
    ["server problem", { response: { status: 500, data: createProblemDetails({
      code: "INTERNAL_ERROR", requestId: "req-unknown", outcome: "UNKNOWN",
    }) } }, "요청을 처리하는 중 예상하지 못한 문제가 발생했어요.", true],
  ] as const)("keeps an unknown %s mutation outcome blocked after edits", async (_kind, failure, message, showGuidance) => {
    mockCreateClientMutateAsync.mockRejectedValue(failure);
    const guidance = "다시 실행하기 전에 작업 상태를 확인해 주세요.";
    const expectErrorCopy = () => {
      expect(screen.getAllByText(message)).toHaveLength(1);
      expect(screen.queryAllByText(guidance)).toHaveLength(showGuidance ? 1 : 0);
    };

    render(<ClientFormDialog open onClose={jest.fn()} />);
    await flushOpenEffect();
    fillRequiredFields();

    const submitButton = screen.getByRole("button", { name: "생성" });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);
    await screen.findByText(message);
    expectErrorCopy();
    expect(submitButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/이름/), { target: { value: "김길동" } });
    expectErrorCopy();
    expect(submitButton).toBeDisabled();
    fireEvent.click(submitButton);
    expect(mockCreateClientMutateAsync).toHaveBeenCalledTimes(1);
  });
});
