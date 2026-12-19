import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ComponentProps } from "react";

import type { EmployeeFormDialog } from "@/components/app/employees/EmployeeFormDialog";
import type { Employee } from "@/hooks/useEmployees";
import { api } from "@/lib/api/client";
import { AUTH_USER_QUERY_KEY } from "@/lib/auth/query-keys";
import { useEmployeeDialogStore } from "@/stores/employee-dialog-store";

import { ClientFormDialog } from "../ClientFormDialog";

const mockDialogMount = jest.fn();

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
    useRouter: () => ({ replace: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), post: jest.fn() } }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => {
    const { EmployeeFormDialog: RealDialog } = jest.requireActual<typeof import("@/components/app/employees/EmployeeFormDialog")>(
        "@/components/app/employees/EmployeeFormDialog",
    );
    return {
        EmployeeFormDialog: function TrackedEmployeeFormDialog(props: ComponentProps<typeof EmployeeFormDialog>) {
            // The form owns one pre-mounted dialog. A picker fallback would mount another.
            useEffect(() => { mockDialogMount(); }, []);
            return <RealDialog {...props} />;
        },
    };
});

const primary: Employee = {
    id: 17, name: "김제공", phone: "010-1111-2222", workArea: ["인천 연수구"],
    grade: "스탠다드", openToNextWork: true, registeredDate: null, status: "available",
};
const registered: Employee = { ...primary, id: 18, name: "홍길", phone: "010-2222-3333" };
const primaryLabel = "주 제공인력";
const secondaryLabel = "보조 제공인력 1";
const registrationTitle = "새 제공인력 등록";

function picker(label: string) {
    return screen.getByRole("combobox", { name: label });
}

async function openRegistration(label: string, typed?: string) {
    fireEvent.click(picker(label));
    const search = await screen.findByRole("combobox", { name: `${label} 검색` });
    if (typed !== undefined) fireEvent.change(search, { target: { value: typed } });
    fireEvent.click(screen.getByRole("button", { name: registrationTitle }));

    const dialog = await screen.findByRole("dialog", { name: registrationTitle });
    expect(mockDialogMount).toHaveBeenCalledTimes(1);
    return dialog;
}

describe("ClientFormDialog provider registration", () => {
    let queryClient: QueryClient;
    let employees: Employee[];

    beforeAll(() => {
        global.ResizeObserver = class ResizeObserver {
            observe() {}
            unobserve() {}
            disconnect() {}
        };
        HTMLElement.prototype.scrollIntoView = jest.fn();
    });

    beforeEach(async () => {
        jest.clearAllMocks();
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        employees = [primary];
        document.cookie = "selected_branch_id=qa-branch; path=/";
        queryClient.setQueryData(AUTH_USER_QUERY_KEY, { id: "qa-user", branchId: "qa-branch" });
        jest.mocked(api.get).mockImplementation(async (url) => {
            if (url === "/employees") return { data: employees };
            if (url === "/employees/check-phone") return { data: { exists: false } };
            return { data: [] };
        });

        render(
            <QueryClientProvider client={queryClient}>
                <ClientFormDialog open onClose={jest.fn()} prefill={{ primaryEmployeeId: primary.id }} />
            </QueryClientProvider>,
        );
        await waitFor(() => expect(picker(primaryLabel)).toHaveTextContent(primary.name));
    });

    afterEach(() => {
        queryClient.clear();
        useEmployeeDialogStore.getState().reset();
        document.cookie = "selected_branch_id=; max-age=0; path=/";
    });

    it("opens registration with an empty name after typing with a selected provider", async () => {
        const dialog = await openRegistration(primaryLabel, `${primary.name}길`);
        expect(within(dialog).getByPlaceholderText("홍길동")).toHaveValue("");
    });

    it.each(["취소", "Close", "Escape"])("clears the typed name on %s without closing the client form", async (exit) => {
        function close(dialog: HTMLElement) {
            if (exit === "Escape") fireEvent.keyDown(dialog, { key: "Escape" });
            else fireEvent.click(within(dialog).getByRole("button", { name: exit }));
        }

        const selected = await openRegistration(primaryLabel);
        expect(within(selected).getByPlaceholderText("홍길동")).toHaveValue("");
        close(selected);

        const typed = await openRegistration(secondaryLabel, "홍길");
        await waitFor(() => expect(within(typed).getByPlaceholderText("홍길동")).toHaveValue("홍길"));
        close(typed);

        expect(screen.queryByRole("dialog", { name: registrationTitle })).not.toBeInTheDocument();
        expect(screen.getByRole("dialog", { name: "새 고객 등록" })).toBeInTheDocument();
        expect(picker(primaryLabel)).toHaveTextContent(primary.name);
        // Snapshot the state before a new picker writes its own empty prefill.
        const prefillAfterClose = useEmployeeDialogStore.getState().prefillName;
        const other = await openRegistration(primaryLabel);
        expect(within(other).getByPlaceholderText("홍길동")).toHaveValue("");
        expect(prefillAfterClose).toBe("");
        close(other);
    });

    it("clears the name after registration and assigns the new provider to the opening slot", async () => {
        jest.mocked(api.post).mockImplementationOnce(async () => {
            employees = [...employees, registered];
            return { data: registered };
        });
        const dialog = await openRegistration(secondaryLabel, registered.name);
        const form = within(dialog);
        await waitFor(() => expect(form.getByPlaceholderText("홍길동")).toHaveValue(registered.name));
        fireEvent.change(form.getByPlaceholderText("010-1234-5678"), { target: { value: registered.phone } });
        fireEvent.click(form.getByRole("combobox", { name: /근무 지역 선택/ }));
        fireEvent.click(await screen.findByRole("checkbox", { name: "연수구" }));
        fireEvent.click(screen.getByRole("button", { name: "완료" }));
        await form.findByText("등록 가능한 번호입니다.");
        fireEvent.click(form.getByRole("button", { name: "생성" }));

        await waitFor(() => expect(picker(secondaryLabel)).toHaveTextContent(registered.name));
        expect(screen.queryByRole("dialog", { name: registrationTitle })).not.toBeInTheDocument();
        expect(picker(primaryLabel)).toHaveTextContent(primary.name);
        expect(useEmployeeDialogStore.getState().prefillName).toBe("");
    });
});
