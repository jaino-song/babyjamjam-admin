import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { fetchServiceRecordFormPages } from "@/features/service-records/form/form-pages.api";
import { encodeTestPng } from "@/features/service-records/form/form-pixels.testing";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import type { useClientServiceRecords } from "@/hooks/useServiceRecords";
import type { Client } from "@/lib/client/types";
import type { ServiceRecordAssignment, ServiceRecordCase, ServiceRecordOverview } from "@babyjamjam/shared/types/service-record";

import { ClientServiceRecords } from "../client-service-records";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/use-back-closes-layer");

const mockUseGetAuthUser = jest.fn();
const mockUseClientServiceRecords = jest.fn<ServiceRecordOverview | undefined, Parameters<typeof useClientServiceRecords>>();
const mockMutateAsync = jest.fn();
const mockKeep = jest.fn();
const mockFit = jest.fn();

jest.mock("@/hooks/useServiceRecords", () => ({
    useClientServiceRecords: (...args: Parameters<typeof useClientServiceRecords>) => ({
        data: mockUseClientServiceRecords(...args), isLoading: false, isError: false,
    }),
    useKeepPeriodMismatch: () => ({ isPending: false, mutateAsync: mockKeep }),
    useFitPeriodMismatch: () => ({ isPending: false, mutateAsync: mockFit }),
    useSendServiceRecordLink: () => ({ isPending: false, mutateAsync: mockMutateAsync }),
}));
jest.mock("@/hooks/useGetAuthUser", () => ({
    useGetAuthUser: () => mockUseGetAuthUser(),
}));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/features/service-records/form/form-pages.api", () => ({
    ...jest.requireActual("@/features/service-records/form/form-pages.api"),
    fetchServiceRecordFormPages: jest.fn(),
}));
jest.mock("@/features/service-records/form/form-pdf");

const fetchPages = jest.mocked(fetchServiceRecordFormPages);
const BASE = "mobile_clients_detail-sheet_stack_detail-page_content_tab-panel_service-records_content";
const VIEW_LABEL = "문서로 보기";
const EDIT_LABEL = "제공기록지 수정";
const CASE_A = "1e4327df-7ec0-4623-ad03-76a047322948";
const CASE_B = "2e4327df-7ec0-4623-ad03-76a047322948";
const client = { id: 100, name: "테스트 고객" } as Client;
const startDate = "2026-07-16T00:00:00+09:00";
const endDate = "2026-07-30T00:00:00+09:00";
const manager = {
    data: { role: "user", branchRole: "manager" },
    isPending: false, isLoading: false, isFetching: false, isError: false,
};
const page = encodeTestPng(2, 2, (x, y) => [x, y, 30]);

function assignment(scheduleId: number): ServiceRecordAssignment {
    return {
        scheduleId, startDate, endDate, replaced: false,
        employee: { id: scheduleId, name: `제공${scheduleId}`, phone: "" },
        link: { status: "none", scheduledFor: null, sentCount: 0, lastSentAt: null, token: null },
        header: null, totalSessions: 1, sessions: [], signatureDoc: null,
    };
}

function record(id: string): ServiceRecordCase {
    return {
        id, status: "IN_PROGRESS", startDate, endDate, totalSessions: 1,
        completedAt: null, finalizationDueAt: null, finalizedAt: null,
        documentsCompletedAt: null, lastError: null, header: null, sessions: [], signatureDocs: [],
    };
}

const firstAssignment = assignment(1);
const defaultOverview: ServiceRecordOverview = { record: record(CASE_A), assignments: [firstAssignment] };
const cases: NonNullable<ServiceRecordOverview["cases"]> = [CASE_A, CASE_B].map((caseId, index) => ({
    caseId, babyId: `baby-${index + 1}`, rank: index + 1, babyCount: 2, legacyName: null,
    retired: false, status: "IN_PROGRESS", assignees: [firstAssignment.employee],
    linkAssignments: [{ scheduleId: 1, employeeId: 1, assignmentVersion: index + 1 }],
    totalSessions: 1, submittedSessions: 0,
}));
const overviewA = { ...defaultOverview, cases };
const overviewB = { ...overviewA, record: record(CASE_B) };

function tab(overview: ServiceRecordOverview = defaultOverview) {
    return (
        <ClientServiceRecords
            data-component={BASE}
            client={client}
            activeTab="serviceRecords"
            overview={overview}
            isLoading={false}
            isError={false}
        />
    );
}

const viewButton = () => screen.getByRole("button", { name: VIEW_LABEL });
const noViewButton = () => expect(screen.queryByRole("button", { name: VIEW_LABEL })).not.toBeInTheDocument();
const editLink = () => screen.getByRole("link", { name: EDIT_LABEL });
const viewer = () => screen.getByRole("dialog", { name: "제공기록지 양식" });

it("closes the form viewer on Back and keeps the service records tab", async () => {
    const viewerBack = () => jest.mocked(useBackClosesLayer).mock.calls.at(-2)!;
    render(tab());
    expect(viewerBack()).toEqual([false, expect.any(Function)]);
    fireEvent.click(viewButton());
    expect(viewerBack()).toEqual([true, expect.any(Function)]);
    expect(viewer()).toBeVisible();
    await screen.findByRole("img", { name: "제공기록지 1쪽" });

    act(() => viewerBack()[1]());
    expect(viewerBack()[0]).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(viewButton()).toBeVisible();
});

function componentNames(root: Element) {
    const elements = [root, ...root.querySelectorAll("*")];
    return new Set(elements.flatMap((element) => {
        const value = element.getAttribute("data-component");
        return value === null ? [] : [value];
    }));
}

const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
beforeAll(() => {
    Object.defineProperties(URL, {
        createObjectURL: { configurable: true, value: jest.fn(() => "blob:tab-form") },
        revokeObjectURL: { configurable: true, value: jest.fn() },
    });
});
afterAll(() => {
    if (originalCreate) Object.defineProperty(URL, "createObjectURL", originalCreate);
    else Reflect.deleteProperty(URL, "createObjectURL");
    if (originalRevoke) Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
    else Reflect.deleteProperty(URL, "revokeObjectURL");
});
beforeEach(() => {
    mockUseGetAuthUser.mockReset().mockReturnValue(manager);
    mockUseClientServiceRecords.mockReset();
    fetchPages.mockReset().mockResolvedValue([page]);
});

it.each([
    { role: "user", branchRole: "manager" },
    { role: "user", branchRole: "admin" },
    { role: "owner", branchRole: "user" },
])("places the form button immediately after edit for $role/$branchRole", (data) => {
    mockUseGetAuthUser.mockReturnValue({ ...manager, data });
    render(tab());

    expect(viewButton()).toHaveAttribute("type", "button");
    expect(editLink().nextElementSibling).toBe(viewButton());
});

it.each([
    ["global admin with branch user access", { ...manager, data: { role: "admin", branchRole: "user" } },
        { ...manager, data: { role: "admin", branchRole: "manager" } }],
    ["manager with auth fetching", { ...manager, isFetching: true }, manager],
] as const)("hides the form button for %s but shows it once eligible", (_name, denied, allowed) => {
    mockUseGetAuthUser.mockReturnValue(denied);
    const { rerender } = render(tab());
    noViewButton();
    expect(screen.queryByRole("link", { name: EDIT_LABEL })).not.toBeInTheDocument();

    mockUseGetAuthUser.mockReturnValue(allowed);
    rerender(tab());
    expect(viewButton()).toBeEnabled();
    expect(editLink()).toBeInTheDocument();
});

it("keeps edit with an assignment and no record, and adds view when a record exists", () => {
    const { rerender } = render(tab({ ...defaultOverview, record: null }));
    noViewButton();
    expect(editLink()).toBeInTheDocument();

    rerender(tab());
    expect(viewButton()).toBeEnabled();
    expect(editLink()).toBeInTheDocument();
});

it("keeps the status card with a record and no assignment, and adds actions with an assignment", () => {
    const { rerender } = render(tab({ ...defaultOverview, assignments: [] }));
    expect(screen.getByText("제공기록지 진행 상태")).toBeInTheDocument();
    noViewButton();
    expect(screen.queryByRole("link", { name: EDIT_LABEL })).not.toBeInTheDocument();

    rerender(tab());
    expect(screen.getByText("제공기록지 진행 상태")).toBeInTheDocument();
    expect(viewButton()).toBeEnabled();
    expect(editLink()).toBeInTheDocument();
});

it("shows only the picker until an eligible case is selected", () => {
    const pickerOnly = { cases, record: null, assignments: [] };
    mockUseClientServiceRecords.mockImplementation((_clientId, options) =>
        options?.caseId === CASE_B ? overviewB : pickerOnly,
    );
    const { container } = render(tab(pickerOnly));
    const picker = container.querySelector('[data-slot="case-picker"]') as HTMLElement;
    expect(within(picker).getAllByRole("button")).toHaveLength(2);
    noViewButton();

    fireEvent.click(within(picker).getByRole("button", { name: /^둘째 ·/ }));
    expect(viewButton()).toBeEnabled();
});

it("opens with the default record id when no picker case was selected", async () => {
    render(tab(overviewA));
    expect(editLink().getAttribute("href")).not.toContain("?caseId=");
    fireEvent.click(viewButton());

    expect(await screen.findByRole("img", { name: "제공기록지 1쪽" })).toBeInTheDocument();
    expect(fetchPages).toHaveBeenCalledTimes(1);
    expect(fetchPages).toHaveBeenCalledWith(client.id, CASE_A, expect.any(AbortSignal));
});

it("uses the new overview's record id after the real picker selects case B", async () => {
    expect(CASE_A).not.toBe(CASE_B);
    const namedOverviewB = { ...overviewB, record: { ...overviewB.record, header: {
        momName: null, momBirth: null, babyName: "이애기", babyBirth: null,
        deliveryType: null, babyWeight: null, createdAt: startDate, updatedAt: startDate,
    } } };
    mockUseClientServiceRecords.mockImplementation((_clientId, options) =>
        options?.caseId === CASE_B ? namedOverviewB : overviewA,
    );
    render(tab(overviewA));
    fireEvent.click(viewButton());
    expect(await screen.findByRole("img", { name: "제공기록지 1쪽" })).toBeInTheDocument();
    expect(fetchPages).toHaveBeenLastCalledWith(client.id, CASE_A, expect.any(AbortSignal));
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^둘째 ·/ }));
    expect(mockUseClientServiceRecords).toHaveBeenLastCalledWith(client.id, { caseId: CASE_B, enabled: true });
    expect(editLink().getAttribute("href")).toMatch(new RegExp(`\\?caseId=${CASE_B}$`));
    fireEvent.click(viewButton());

    expect(screen.getByRole("dialog", { name: "둘째(이애기) 제공기록지 양식" })).toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "제공기록지 1쪽" })).toBeInTheDocument();
    expect(fetchPages).toHaveBeenCalledTimes(2);
    expect(fetchPages).toHaveBeenLastCalledWith(client.id, CASE_B, expect.any(AbortSignal));
});

it("isolates the two caregiver DOM scopes, opens each viewer, and restores focus to card two", async () => {
    const user = userEvent.setup();
    const { container } = render(tab({ record: record(CASE_A), assignments: [firstAssignment, assignment(2)] }));
    const wrappers = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="client-service-records-assignment"]'));
    expect(wrappers).toHaveLength(2);

    const cards = wrappers.map((wrapper) => within(wrapper).getByText("제공기록지 작성 링크").parentElement!);
    const buttons = wrappers.map((wrapper) => within(wrapper).getByRole("button", { name: VIEW_LABEL }));
    const [firstNames, secondNames] = cards.map(componentNames);
    expect([...firstNames].filter((name) => secondNames.has(name))).toEqual([]);
    expect(cards[0].getAttribute("data-component")).not.toBe(cards[1].getAttribute("data-component"));
    expect(wrappers[0].getAttribute("data-component")).not.toBe(wrappers[1].getAttribute("data-component"));
    for (const [index, wrapper] of wrappers.entries()) {
        const wrapperName = `${BASE}_assignment-${index + 1}`;
        const cardName = `${wrapperName}_link-card`;
        expect(wrapper).toHaveAttribute("data-component", wrapperName);
        expect(cards[index]).toHaveAttribute("data-component", cardName);
        expect(buttons[index]).toHaveAttribute("data-component", `${cardName}_actions_view-form`);
        expect(wrapper).toContainElement(cards[index]);
        expect(cards[index]).toContainElement(buttons[index]);
    }

    const firstViewer = `${BASE}_assignment-1_link-card_form-viewer`;
    const secondViewer = `${BASE}_assignment-2_link-card_form-viewer`;
    await user.click(buttons[1]);
    expect(await screen.findByRole("img", { name: "제공기록지 1쪽" })).toBeInTheDocument();
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(viewer()).toHaveAttribute("data-component", secondViewer);
    expect(fetchPages).toHaveBeenCalledTimes(1);
    expect(fetchPages).toHaveBeenLastCalledWith(client.id, CASE_A, expect.any(AbortSignal));

    await user.click(within(viewer()).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(document.activeElement).toBe(buttons[1]));
    expect(document.activeElement).not.toBe(buttons[0]);

    await user.click(buttons[0]);
    expect(await screen.findByRole("img", { name: "제공기록지 1쪽" })).toBeInTheDocument();
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    expect(viewer()).toHaveAttribute("data-component", firstViewer);
    expect(fetchPages).toHaveBeenCalledTimes(2);
    expect(fetchPages).toHaveBeenLastCalledWith(client.id, CASE_A, expect.any(AbortSignal));
});
