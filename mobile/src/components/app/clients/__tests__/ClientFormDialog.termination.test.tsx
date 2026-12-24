import type { ComponentProps, ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared/errors/problem-details";
import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { AxiosHeaders } from "axios";

import { clientsApi } from "@/features/clients/api/clients.api";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useOutOfPocketPriceInfos } from "@/hooks/useVoucherData";
import { KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";

import { ClientFormDialog } from "../ClientFormDialog";

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockTerminate = jest.fn();
const mockRefreshAfterStale = jest.fn();
const mockCalendarRefresh = jest.fn();

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/useClients", () => ({
    useCreateClient: () => ({ mutateAsync: mockCreate, isPending: false }),
    useUpdateClient: () => ({ mutateAsync: mockUpdate, isPending: false }),
    useTerminateClient: () => ({ mutateAsync: mockTerminate, isPending: false, refreshAfterStale: mockRefreshAfterStale }),
}));
jest.mock("@/features/clients/api/clients.api", () => ({
    clientsApi: { previewTermination: jest.fn(), previewEndDateChange: jest.fn() },
}));
jest.mock("@/hooks/useVoucherData", () => ({
    useVoucherYears: () => ({ data: [] }),
    useOutOfPocketPriceInfos: jest.fn(),
    useVoucherPriceInfos: () => ({ data: [], isLoading: false }),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("../EmployeeAutocomplete", () => ({
    EmployeeAutocomplete: ({ label, onChange }: { label: string; onChange: (value: null) => void }) => (
        <button type="button" onClick={() => onChange(null)}>{label} 비우기</button>
    ),
}));
jest.mock("../../employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));

// Expose the real Select's value-change contract to jsdom without Radix pointer events.
jest.mock("@/components/ui/select", () => {
    const React = jest.requireActual<typeof import("react")>("react");
    type Selection = { value?: string; disabled?: boolean; onValueChange?: (value: string) => void };
    const SelectionContext = React.createContext<Selection>({});
    return {
        Select: ({ children, ...selection }: Selection & { children: ReactNode }) => (
            <SelectionContext.Provider value={selection}>{children}</SelectionContext.Provider>
        ),
        SelectTrigger: ({ id, "aria-describedby": describedBy, "aria-invalid": invalid }: ComponentProps<"input">) => {
            const { value, disabled, onValueChange } = React.useContext(SelectionContext);
            return <input
                id={id}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                value={value ?? ""}
                disabled={disabled}
                onChange={(event) => onValueChange?.(event.target.value)}
            />;
        },
        SelectContent: () => null,
        SelectItem: () => null,
        SelectValue: () => null,
        SelectGroup: () => null,
        SelectLabel: () => null,
    };
});

type Client = NonNullable<ComponentProps<typeof ClientFormDialog>["client"]>;

const client = {
    id: 77,
    name: "테스트 고객",
    birthday: "1990-01-01",
    dueDate: "2026-10-20",
    address: "인천시 남동구",
    phone: "010-0000-0000",
    primaryEmployee: null,
    secondaryEmployee: null,
    type: null,
    duration: 10,
    fullPrice: "900000",
    grant: "0",
    actualPrice: "900000",
    startDate: "2026-11-02",
    endDate: "2026-11-13",
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: "active",
    bookingConfirmedAt: "2026-10-01T00:00:00Z",
} as Client;

const estimate: Extract<ClientTerminationPreview, { state: "estimate" }> = {
    state: "estimate",
    terminatedOn: "2026-11-10",
    recordWindowClosesAt: "2026-11-10T14:59:59Z",
    endDate: { before: "2026-11-13", estimate: "2026-11-10", basis: "SETTLE" },
    sessionCount: { before: 10, estimate: 7 },
    sessionCut: {
        duration: { before: 10, after: 7 },
        fullPrice: { before: "900000", after: "630000" },
        grant: { before: "400000", after: "280000" },
        actualPrice: { before: "500000", after: "350000" },
    },
    cases: [],
};

const MIXED_MESSAGE = "중단은 다른 수정과 함께 저장할 수 없어요. 다른 수정을 먼저 저장한 뒤 중단해 주세요.";
const TITLE = "서비스를 중단할까요?";
const CONFLICT_MESSAGE = "현재 데이터 상태와 요청이 충돌해 처리할 수 없어요.";
const preview = jest.mocked(clientsApi.previewTermination);

function previewResponse(data: ClientTerminationPreview) {
    return { data, status: 200, statusText: "OK", headers: {}, config: { headers: new AxiosHeaders() } };
}

const status = () => screen.getByLabelText("계약 상태");
const address = () => screen.getByLabelText(/주소/);
const selectStatus = (value: string) => fireEvent.change(status(), { target: { value } });
const saveButton = () => screen.getByRole("button", { name: "저장" });
const save = () => fireEvent.click(saveButton());
const confirmation = () => screen.findByRole("dialog", { name: TITLE });

function conflict() {
    return {
        response: {
            status: 409,
            data: createProblemDetails("REQUEST_CONFLICT", "req-termination", { outcome: "NOT_APPLIED" }),
        },
    };
}

async function renderForm(overrides: Partial<Client> = {}) {
    const onClose = jest.fn();
    const onSuccess = jest.fn();
    const props = { client: { ...client, ...overrides }, onClose, onSuccess };
    const view = render(<ClientFormDialog {...props} open />);
    await waitFor(() => expect(status()).toHaveValue(props.client.serviceStatus));
    return { ...view, props, onClose, onSuccess };
}

function mockCalendar(ready: boolean) {
    jest.mocked(useBusinessDayCalendar).mockReturnValue({
        calendar: KR_BUILTIN_CALENDAR, ready, error: null, retry: jest.fn(),
        refreshForSave: mockCalendarRefresh, version: KR_BUILTIN_CALENDAR.version,
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockCalendarRefresh.mockResolvedValue({ ok: true, calendar: KR_BUILTIN_CALENDAR, changed: false });
    mockCalendar(true);
    (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false, isError: false });
    preview.mockResolvedValue(previewResponse(estimate));
    mockTerminate.mockResolvedValue({ ...client, serviceStatus: "terminated" });
    mockUpdate.mockResolvedValue(client);
});

it("shows the full mixed-edit message below the status with its ARIA link and sends nothing", async () => {
    await renderForm();

    selectStatus("terminated");
    fireEvent.change(address(), { target: { value: "인천시 연수구" } });
    save();

    const message = screen.getByText(MIXED_MESSAGE);
    expect(message).toHaveAttribute("data-slot", "mixed-termination");
    expect(status()).toHaveAccessibleDescription(MIXED_MESSAGE);
    expect(status()).toHaveAttribute("aria-invalid", "true");
    expect(preview).not.toHaveBeenCalled();
    expect(mockTerminate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockCalendarRefresh).not.toHaveBeenCalled();

    fireEvent.change(address(), { target: { value: client.address } });
    expect(screen.queryByText(MIXED_MESSAGE)).not.toBeInTheDocument();
    fireEvent.change(address(), { target: { value: "인천시 연수구" } });
    expect(screen.queryByText(MIXED_MESSAGE)).not.toBeInTheDocument();
    save();
    selectStatus("completed");
    expect(screen.queryByText(MIXED_MESSAGE)).not.toBeInTheDocument();
});

it("previews SETTLE using the opening table prices as baseline and the exact confirmation copy", async () => {
    (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({
        data: [{ id: 1, duration: 10, fullPrice: "1,000,000" }], isLoading: false, isError: false,
    });
    await renderForm({ fullPrice: null, grant: null, actualPrice: null });
    await waitFor(() => expect(document.getElementById("fullPrice")).toHaveValue("1,000,000"));
    selectStatus("terminated");
    save();

    const modal = await confirmation();
    await within(modal).findByText("지금 기준 예상");
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith(77);
    expect(mockCalendarRefresh).not.toHaveBeenCalled();
    expect(within(modal).getByRole("heading", { name: TITLE })).toBeVisible();
    const copy = [
        "지금: 상태가 '중단'으로 바뀌고 남은 제공인력 일정이 닫혀요. 서비스 종료 문자(영수증·설문)는 보내지 않아요.",
        "오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.",
        "자정: 마지막 기록 날짜로 종료일·일수·금액이 확정되고 기록 링크가 닫혀요.",
        "자정 전에 종료일·일수·금액이나 제공인력을 직접 고치면 자동으로 확정하지 않아요.",
        "지금 기준 예상",
        "상태를 다시 바꿔도 닫힌 일정은 다시 열리지 않아요.",
    ];
    for (const [index, line] of copy.entries()) {
        const element = within(modal).getByText(line);
        if (index > 0) {
            const previous = within(modal).getByText(copy[index - 1]);
            expect(previous.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
    }
    for (const value of ["2026.11.10", "7일", "630,000원", "280,000원", "350,000원"]) {
        expect(within(modal).getByText(value)).toBeVisible();
    }
    expect(mockTerminate).not.toHaveBeenCalled();
});

it("blocks a termination if the primary provider was cleared", async () => {
    await renderForm({ primaryEmployee: { id: 42, name: "테스트 제공인력" } as NonNullable<Client["primaryEmployee"]> });
    selectStatus("terminated");
    fireEvent.click(screen.getAllByRole("button", { name: /비우기/ })[0]);
    save();

    expect(status()).toHaveAccessibleDescription(MIXED_MESSAGE);
    expect(preview).not.toHaveBeenCalled();
    expect(mockTerminate).not.toHaveBeenCalled();
});

it("previews a status-only termination with both providers unchanged", async () => {
    await renderForm({
        primaryEmployee: { id: 42, name: "주 제공인력" },
        secondaryEmployee: { id: 43, name: "보조 제공인력" },
    });

    selectStatus("terminated");
    save();

    expect(screen.queryByText(MIXED_MESSAGE)).not.toBeInTheDocument();
    const modal = await confirmation();
    await within(modal).findByText("지금 기준 예상");
    expect(preview).toHaveBeenCalledTimes(1);
});

it("previews a status-only termination with no stored birthday or address", async () => {
    await renderForm({ birthday: null, address: null });

    selectStatus("terminated");
    save();

    const modal = await confirmation();
    await within(modal).findByText("지금 기준 예상");
    expect(preview).toHaveBeenCalledTimes(1);
});

it("allows termination but disables ordinary saves while the calendar is loading", async () => {
    mockCalendar(false);
    await renderForm();

    selectStatus("completed");
    expect(status()).toHaveValue("completed");
    expect(saveButton()).toBeDisabled();

    selectStatus("terminated");
    expect(saveButton()).toBeEnabled();
    save();

    const modal = await confirmation();
    await within(modal).findByText("지금 기준 예상");
    expect(preview).toHaveBeenCalledTimes(1);
    expect(mockCalendarRefresh).not.toHaveBeenCalled();
});

it("shows no provider window and the NO_RECORD sentence without an estimate block", async () => {
    preview.mockResolvedValueOnce(previewResponse({
        ...estimate, recordWindowClosesAt: null, endDate: { ...estimate.endDate, basis: "NO_RECORD" }, sessionCut: null,
    }));
    await renderForm();
    selectStatus("terminated");
    save();

    const modal = within(await confirmation());
    expect(await modal.findByText("담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요.")).toBeVisible();
    expect(modal.getByText("지금은 제출된 기록이 없어요. 자정까지 기록이 없으면 종료일·일수·금액은 그대로예요.")).toBeVisible();
    expect(modal.queryByText("지금 기준 예상")).not.toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(1);
});

it("shows BEFORE_START with unknown date and days and without amounts", async () => {
    preview.mockResolvedValueOnce(previewResponse({
        ...estimate, endDate: { ...estimate.endDate, estimate: null, basis: "BEFORE_START" },
        sessionCount: { ...estimate.sessionCount, estimate: null }, sessionCut: null,
    }));
    await renderForm();
    selectStatus("terminated");
    save();

    const modal = within(await confirmation());
    expect(await modal.findByText("지금 기준 예상")).toBeVisible();
    expect(modal.getAllByText("미정")).toHaveLength(2);
    for (const label of ["총금액", "정부지원금", "본인부담금"]) {
        expect(modal.queryByText(label)).not.toBeInTheDocument();
    }
    expect(preview).toHaveBeenCalledTimes(1);
});

it("cancels without writing or changing the chosen status", async () => {
    const { onClose } = await renderForm();
    selectStatus("terminated");
    save();

    const modal = within(await confirmation());
    await modal.findByText("지금 기준 예상");
    fireEvent.click(modal.getByRole("button", { name: "취소" }));

    expect(screen.queryByRole("dialog", { name: TITLE })).not.toBeInTheDocument();
    expect(status()).toHaveValue("terminated");
    expect(mockTerminate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
});

it("sends the client id once on a double tap, emits success, and closes", async () => {
    const { onClose, onSuccess } = await renderForm();
    selectStatus("terminated");
    save();
    const modal = within(await confirmation());
    await modal.findByText("지금 기준 예상");
    const button = modal.getByRole("button", { name: "중단하기" });

    await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
    });

    expect(mockTerminate).toHaveBeenCalledTimes(1);
    expect(mockTerminate).toHaveBeenCalledWith(77);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledWith({ ...client, serviceStatus: "terminated" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: TITLE })).not.toBeInTheDocument();
});

it.each(["failure", "stale"])("closes a %s preview and shows the catalog error without writing", async (kind) => {
    if (kind === "failure") preview.mockRejectedValueOnce(conflict());
    else preview.mockResolvedValueOnce(previewResponse({ state: "settled", resolvedAt: "2026-11-11T00:00:00Z", details: null }));
    const { onClose } = await renderForm();
    selectStatus("terminated");
    save();

    expect(await screen.findByRole("alert")).toHaveTextContent(CONFLICT_MESSAGE);
    expect(screen.queryByRole("dialog", { name: TITLE })).not.toBeInTheDocument();
    expect(status()).toHaveValue("terminated");
    expect(mockTerminate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    if (kind === "stale") expect(mockRefreshAfterStale).toHaveBeenCalledWith(77);
    else expect(mockRefreshAfterStale).not.toHaveBeenCalled();
});

it("keeps the form and selected status after a mutation refusal", async () => {
    mockTerminate.mockRejectedValueOnce(conflict());
    const { onClose, onSuccess } = await renderForm();
    selectStatus("terminated");
    save();
    const modal = within(await confirmation());
    await modal.findByText("지금 기준 예상");
    fireEvent.click(modal.getByRole("button", { name: "중단하기" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(CONFLICT_MESSAGE);
    expect(screen.queryByRole("dialog", { name: TITLE })).not.toBeInTheDocument();
    expect(status()).toHaveValue("terminated");
    expect(onClose).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
});

it("drops a mutation answer after the form closes and reopens", async () => {
    let resolveWrite!: (updated: Client) => void;
    mockTerminate.mockReturnValueOnce(new Promise<Client>((resolve) => { resolveWrite = resolve; }));
    const { rerender, props, onClose, onSuccess } = await renderForm();
    selectStatus("terminated");
    save();
    const modal = within(await confirmation());
    await modal.findByText("지금 기준 예상");
    fireEvent.click(modal.getByRole("button", { name: "중단하기" }));

    await act(async () => { rerender(<ClientFormDialog {...props} open={false} />); });
    await act(async () => { rerender(<ClientFormDialog {...props} open />); });
    await act(async () => { resolveWrite({ ...client, serviceStatus: "terminated" }); });

    expect(onClose).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(status()).toHaveValue("active");
});

it.each(["address edit", "revert"])("uses the ordinary save for a stored-terminated client's %s", async (edit) => {
    await renderForm({ serviceStatus: "terminated" });
    if (edit === "revert") selectStatus("active");
    else fireEvent.change(address(), { target: { value: "인천시 연수구" } });
    save();

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({
        id: 77, dto: edit === "revert" ? { serviceStatus: "active" } : { address: "인천시 연수구" },
    }));
    expect(preview).not.toHaveBeenCalled();
    expect(mockTerminate).not.toHaveBeenCalled();
});
