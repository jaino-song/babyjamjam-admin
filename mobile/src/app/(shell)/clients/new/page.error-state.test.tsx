import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared/errors/problem-details";

import type { Client } from "@/lib/client/types";
import { api } from "@/lib/api/client";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockPush = jest.fn();
let mockSearchParams = new URLSearchParams();
let mockEditingClient: Client | undefined;
const mockOutOfPocketPrices = [{ id: 1, duration: 15, fullPrice: "1" }];
const mockEmptyPrices: never[] = [];

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({ data: mockEditingClient }),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));

jest.mock("@/hooks/useServiceRecords", () => ({
  useClientServiceRecords: () => ({ data: undefined, isPlaceholderData: false }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [], isLoading: false, refetch: jest.fn() }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useOutOfPocketPriceInfos: () => ({
    data: mockOutOfPocketPrices,
    isLoading: false,
    isError: false,
  }),
  useVoucherPriceInfos: () => ({ data: mockEmptyPrices, isLoading: false }),
  useVoucherYears: () => ({ data: mockEmptyPrices }),
}));

jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: () => null,
}));

jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: () => null,
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/lib/i18n/translations", () => ({
  t: (locale: string, key: string) => {
    if (key.startsWith("validation.")) {
      return jest.requireActual("@/lib/i18n/translations").t(locale, key);
    }
    const labels: Record<string, string> = {
      "clients.form.name": "이름",
      "clients.form.phone": "연락처",
      "clients.form.birthday": "생년월일",
      "clients.form.due-date": "출산 예정일",
      "clients.form.address": "주소",
      "clients.form.primary-employee": "주 담당 인력",
      "clients.form.secondary-employee": "보조 담당 인력",
      "clients.form.voucher-type": "바우처 유형",
      "clients.form.duration": "서비스 기간",
      "clients.form.full-price": "총 서비스 금액",
      "clients.form.grant": "정부지원금",
      "clients.form.actual-price": "본인부담금",
      "clients.form.start-date": "시작일",
      "clients.form.end-date": "종료일",
      "clients.form.care-center": "산후조리원",
      "clients.form.voucher-client": "바우처 고객",
      "clients.form.breast-pump": "유축기 대여",
      "clients.form.contract-status": "계약 상태",
    };
    return labels[key] ?? key;
  },
}));

jest.mock("@/hooks/use-toast", () => ({
  toast: jest.fn(),
}));

jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));

jest.mock("@/lib/api/client", () => ({
  api: { get: jest.fn() },
}));

const initialForm = {
  name: "등록 고객",
  birthday: "1958-03-03",
  dueDate: "2026-08-01",
  birthDate: "",
  address: "인천시",
  phone: "010-1234-5678",
  primaryEmployeeId: null,
  secondaryEmployeeId: null,
  type: "",
  duration: 15,
  fullPrice: "1",
  grant: "0",
  actualPrice: "1",
  startDate: "2026-09-03",
  endDate: "2026-09-23",
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  serviceStatus: "pre_booking" as const,
  areaId: "",
  currentStep: 2,
  pricesManuallyEdited: false,
  voucherYear: null,
};

function seedForm() {
  act(() => {
    useClientWizardStore.setState(initialForm);
  });
}

function renderCreate() {
  mockSearchParams = new URLSearchParams();
  mockEditingClient = undefined;
  render(<NewClientPage />);
  seedForm();
}

function editClient(): Client {
  return {
    id: 7,
    name: initialForm.name,
    birthday: initialForm.birthday,
    dueDate: initialForm.dueDate,
    birthDate: null,
    address: initialForm.address,
    phone: initialForm.phone,
    primaryEmployee: null,
    secondaryEmployee: null,
    type: null,
    duration: initialForm.duration,
    fullPrice: initialForm.fullPrice,
    grant: initialForm.grant,
    actualPrice: initialForm.actualPrice,
    startDate: initialForm.startDate,
    endDate: initialForm.endDate,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: "pre_booking",
    bookingConfirmedAt: null,
    eDocId: null,
    areaId: null,
    hasSigned: false,
    documentStatus: null,
  };
}

function renderEdit() {
  mockSearchParams = new URLSearchParams("clientId=7");
  mockEditingClient = editClient();
  return render(<NewClientPage />);
}

function clickSubmit() {
  fireEvent.click(screen.getByRole("button", { name: /^(등록|저장)$/ }));
}

function getPhoneInput() {
  return screen.getByRole("textbox", { name: /^연락처/ });
}

function validationProblem() {
  return createProblemDetails({
    code: "VALIDATION_FAILED",
    requestId: "request-bjj-319-wizard-fields",
    outcome: "NOT_APPLIED",
    errors: [
      { pointer: "/name", code: "REQUIRED", detail: "raw name value", location: "body" },
      { pointer: "/phone", code: "INVALID_FORMAT", detail: "raw phone value", location: "body" },
      { pointer: "/internalTenantId", code: "OUT_OF_RANGE", detail: "raw internal value", location: "body" },
    ],
  });
}

async function getLinkAfterFailedCreate(field: "endDate" | "fullPrice" | "name") {
  const linkNames = {
    endDate: /^종료일:/,
    fullPrice: /^총 서비스 금액:/,
    name: /^이름:/,
  };
  mockCreateClient.mockRejectedValueOnce({
    response: {
      status: 400,
      data: createProblemDetails({
        code: "VALIDATION_FAILED",
        requestId: "request-bjj-704-wizard-jump",
        outcome: "NOT_APPLIED",
        errors: [{ pointer: `/${field}`, code: "REQUIRED", detail: "Required", location: "body" }],
      }),
    },
  });
  renderCreate();
  clickSubmit();
  return screen.findByRole("link", { name: linkNames[field] });
}

describe("mobile client wizard mutation error presentation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    useClientWizardStore.getState().reset();
    (api.get as jest.Mock).mockResolvedValue({ data: { exists: false } });
    mockCreateClient.mockReset().mockResolvedValue({ id: 1 });
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
  });

  it("keeps two structured field errors, preserves input, and focuses a linked field", async () => {
    mockCreateClient.mockRejectedValueOnce({
      response: { status: 400, data: validationProblem() },
    });
    renderCreate();

    clickSubmit();
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert).toHaveFocus());
    expect(alert).toHaveTextContent("입력 내용을 확인해 주세요.");
    expect(alert).toHaveTextContent("이름: 필수 항목이에요.");
    expect(alert).toHaveTextContent("연락처: 입력 형식이 올바르지 않아요.");
    expect(alert).toHaveTextContent("입력 항목: 허용 범위를 벗어난 값이에요.");
    expect(alert).toHaveTextContent("요청 ID: request-bjj-319-wizard-fields");
    expect(alert).not.toHaveTextContent("raw name value");
    expect(alert).not.toHaveTextContent("internalTenantId");

    expect(screen.getByRole("link", { name: "이름: 필수 항목이에요." })).toHaveAttribute("href", "#name");
    expect(screen.getByRole("link", { name: "연락처: 입력 형식이 올바르지 않아요." })).toHaveAttribute("href", "#phone");

    fireEvent.click(screen.getByRole("link", { name: "이름: 필수 항목이에요." }));
    const nameInput = await screen.findByRole("textbox", { name: /^이름/ });
    expect(nameInput).toHaveValue(initialForm.name);
    expect(nameInput).toHaveFocus();
    expect(nameInput).toHaveAttribute("aria-invalid", "true");
    expect(nameInput).toHaveAttribute(
      "aria-describedby",
      "name-message mobile_clients-new_screen_root_error-summary_item-0",
    );
    expect(getPhoneInput()).toHaveAttribute("aria-invalid", "true");
    expect(getPhoneInput()).toHaveValue(initialForm.phone);
  });

  it.each([
    ["address", "주소", "주소를 입력해 주세요"],
    ["name", "이름", "이름을 입력해 주세요"],
  ] as const)("blocks a forward error link when %s is cleared and follows it after correction", async (field, label, message) => {
    const endDateLink = await getLinkAfterFailedCreate("endDate");
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    const input = screen.getByRole("textbox", { name: new RegExp(`^${label}`) });
    expect(input).toHaveValue(initialForm[field]);
    fireEvent.change(input, { target: { value: "" } });

    fireEvent.click(endDateLink);

    expect(screen.getByRole("heading", { name: "기본 정보" })).toBeVisible();
    expect(useClientWizardStore.getState().currentStep).toBe(0);
    expect(input).toHaveAccessibleDescription(message);
    expect(input).toHaveFocus();
    expect(screen.queryByRole("button", { name: "등록" })).not.toBeInTheDocument();
    expect(mockCreateClient).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: initialForm[field] } });
    fireEvent.click(endDateLink);

    const endDate = await screen.findByRole("textbox", { name: "종료일" });
    await waitFor(() => expect(endDate).toHaveFocus());
    expect(useClientWizardStore.getState().currentStep).toBe(2);
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
  });

  it("blocks a forward error link to the middle step until the address is corrected", async () => {
    const fullPriceLink = await getLinkAfterFailedCreate("fullPrice");
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    const address = screen.getByRole("textbox", { name: /^주소/ });
    fireEvent.change(address, { target: { value: "" } });

    fireEvent.click(fullPriceLink);

    expect(useClientWizardStore.getState().currentStep).toBe(0);
    expect(screen.getByRole("heading", { name: "기본 정보" })).toBeVisible();
    expect(address).toHaveAccessibleDescription("주소를 입력해 주세요");
    expect(address).toHaveFocus();
    expect(mockCreateClient).toHaveBeenCalledTimes(1);

    fireEvent.change(address, { target: { value: initialForm.address } });
    fireEvent.click(fullPriceLink);

    expect(useClientWizardStore.getState().currentStep).toBe(1);
    expect(screen.getByRole("heading", { name: "서비스 설정" })).toBeVisible();
    const fullPrice = screen.getByRole("textbox", { name: "총 서비스 금액" });
    await waitFor(() => expect(fullPrice).toHaveFocus());
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
  });

  it("opens the skipped allocation step and focuses its error when allocation is invalid", async () => {
    const endDateLink = await getLinkAfterFailedCreate("endDate");
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
    fireEvent.change(screen.getByRole("combobox", { name: "바우처 유형" }), {
      target: { value: "B가2형" },
    });
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    expect(screen.getByRole("heading", { name: "기본 정보" })).toBeVisible();

    fireEvent.click(endDateLink);

    expect(screen.getByRole("heading", { name: "서비스 설정" })).toBeVisible();
    expect(useClientWizardStore.getState().currentStep).toBe(1);
    const voucherType = screen.getByRole("combobox", { name: "바우처 유형" });
    expect(voucherType).toHaveAccessibleDescription("해당 연도에 등록된 바우처 유형을 선택해 주세요.");
    await waitFor(() => expect(voucherType).toHaveFocus());
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
  });

  it("follows a backward error link even when the current step is invalid", async () => {
    const nameLink = await getLinkAfterFailedCreate("name");
    const endDate = screen.getByRole("textbox", { name: "종료일" });
    fireEvent.change(endDate, { target: { value: "2026-09-01" } });
    expect(endDate).toHaveValue("2026-09-01");

    fireEvent.click(nameLink);

    const nameInput = await screen.findByRole("textbox", { name: /^이름/ });
    await waitFor(() => expect(nameInput).toHaveFocus());
    expect(useClientWizardStore.getState().currentStep).toBe(0);
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      label: "PARTIALLY_APPLIED problem",
      cause: () => ({ response: { status: 500, data: createProblemDetails({ code: "INTERNAL_ERROR", requestId: "request-bjj-319-partial", outcome: "PARTIALLY_APPLIED" }) } }),
      showGuidance: true,
    },
    {
      label: "UNKNOWN problem",
      cause: () => ({ response: { status: 500, data: createProblemDetails({ code: "INTERNAL_ERROR", requestId: "request-bjj-319-unknown", outcome: "UNKNOWN" }) } }),
      showGuidance: true,
    },
    {
      label: "malformed response",
      cause: () => ({ response: { status: 502, data: "<html>gateway failure</html>" } }),
      showGuidance: false,
    },
    {
      label: "no response",
      cause: () => new Error("local callback failed after sending"),
      showGuidance: false,
    },
  ])("blocks repeated $label mutation after input and step changes", async ({ cause, showGuidance }) => {
    mockCreateClient.mockRejectedValueOnce(cause());
    renderCreate();

    clickSubmit();
    await screen.findByRole("alert");
    const registerButton = screen.getByRole("button", { name: "등록" });
    await waitFor(() => expect(registerButton).toBeDisabled());
    const message = showGuidance
      ? "요청을 처리하는 중 예상하지 못한 문제가 발생했어요."
      : "에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.";
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(screen.queryAllByText("다시 실행하기 전에 작업 상태를 확인해 주세요.")).toHaveLength(showGuidance ? 1 : 0);

    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    const nameInput = await screen.findByRole("textbox", { name: /^이름/ });
    fireEvent.change(nameInput, { target: { value: "수정한 이름" } });
    expect(nameInput).toHaveValue("수정한 이름");
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
  });

  it("keeps an UNKNOWN edit blocked through a same-customer refetch and dirty draft", async () => {
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        status: 500,
        data: createProblemDetails({ code: "INTERNAL_ERROR", requestId: "request-bjj-319-edit-unknown", outcome: "UNKNOWN" }),
      },
    });
    const view = renderEdit();
    await waitFor(() => expect(useClientWizardStore.getState().name).toBe(initialForm.name));
    act(() => useClientWizardStore.getState().setCurrentStep(2));

    clickSubmit();
    await screen.findByRole("alert");
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeDisabled());

    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    const nameInput = await screen.findByRole("textbox", { name: /^이름/ });
    fireEvent.change(nameInput, { target: { value: "보존할 수정값" } });
    mockEditingClient = { ...editClient(), name: "서버에서 다시 불러온 이름" };
    view.rerender(<NewClientPage />);

    await waitFor(() => expect(screen.getByRole("textbox", { name: /^이름/ })).toHaveValue("보존할 수정값"));
    expect(screen.getByRole("alert")).toHaveTextContent("요청 ID: request-bjj-319-edit-unknown");
    expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("allows a NOT_APPLIED validation correction and retries with ordinary success", async () => {
    mockCreateClient
      .mockRejectedValueOnce({ response: { status: 400, data: validationProblem() } })
      .mockResolvedValueOnce({ id: 1 });
    renderCreate();

    clickSubmit();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("link", { name: "이름: 필수 항목이에요." }));
    const nameInput = await screen.findByRole("textbox", { name: /^이름/ });
    fireEvent.change(nameInput, { target: { value: "수정한 이름" } });
    act(() => useClientWizardStore.getState().setCurrentStep(2));

    clickSubmit();
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(2));
    expect(mockPush).toHaveBeenCalledWith("/clients");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("sends only the edited field on a successful edit", async () => {
    renderEdit();
    await waitFor(() => expect(useClientWizardStore.getState().name).toBe(initialForm.name));
    act(() => useClientWizardStore.getState().setField("name", "고친 이름"));
    act(() => useClientWizardStore.getState().setCurrentStep(2));

    clickSubmit();
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: { name: "고친 이름" } });
    expect(mockPush).toHaveBeenCalledWith("/clients?id=7");
  });

  it("sends an empty update when nothing was edited", async () => {
    renderEdit();
    await waitFor(() => expect(useClientWizardStore.getState().name).toBe(initialForm.name));
    act(() => useClientWizardStore.getState().setCurrentStep(2));

    clickSubmit();
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: {} });
    expect(mockPush).toHaveBeenCalledWith("/clients?id=7");
  });
});
