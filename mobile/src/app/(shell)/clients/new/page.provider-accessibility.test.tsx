import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";

import { useClientWizardStore as store } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockSearchParams = new URLSearchParams();
const mockEmployees = [
  { id: 11, name: "박주", phone: "01000000011", workArea: [] },
  { id: 12, name: "김보조", phone: "01000000012", workArea: [] },
];
const mockYears = [2026];
const mockEmpty: never[] = [];
const mockPrice = [{ type: "C가2형", duration: "10", fullPrice: "100", grant: "75", actualPrice: "25" }];
const mockRefetch = jest.fn();

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
  }),
}));
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@tanstack/react-query", () => ({ useQuery: () => ({}) }));
jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({}),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: mockEmployees, isLoading: false, refetch: mockRefetch }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPrices: () => ({ data: mockEmpty }),
  useOutOfPocketPriceInfos: () => ({ data: mockEmpty }),
  useVoucherPriceInfos: () => ({ data: mockPrice }),
  useVoucherYears: () => ({ data: mockYears }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/services/api", () => ({ eformsignApi: { getDocument: jest.fn() } }));
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));

it("names each real C-grade provider input and describes the affected input after a server error", async () => {
  store.getState().reset();
  mockCreateClient.mockRejectedValueOnce({ response: { status: 400, data: createProblemDetails({
    code: "VALIDATION_FAILED", requestId: "qa-provider-input", outcome: "NOT_APPLIED",
    errors: [{ pointer: "/providers/1/employeeId", code: "INVALID_VALUE", detail: "제공인력을 확인해 주세요.", location: "body" }],
  }) } });
  render(<NewClientPage />);
  act(() => store.setState({
    currentStep: 1, name: "테스트 고객", endDate: "2026-12-15", voucherClient: true,
    type: "C가2형", primaryEmployeeId: 11, secondaryEmployeeId: 12,
  }));
  fireEvent.change(screen.getByRole("combobox", { name: "태아 유형" }), { target: { value: "TRIPLETS" } });

  const secondary = screen.getByRole("combobox", { name: "보조 제공인력 1" });
  const inputs = [
    screen.getByRole("combobox", { name: "주 제공인력" }),
    secondary,
    screen.getByRole("combobox", { name: "보조 제공인력 2" }),
  ];
  expect(screen.getAllByRole("combobox").filter((element) => element instanceof HTMLInputElement)).toEqual(inputs);
  expect(inputs.map(({ id }) => id)).not.toContain("");
  expect(new Set(inputs.map(({ id }) => id)).size).toBe(inputs.length);
  expect(screen.queryByRole("group", { name: "보조 제공인력 1" })).not.toBeInTheDocument();
  expect(secondary.tabIndex).toBe(0);
  expect(secondary).not.toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  fireEvent.click(screen.getByRole("button", { name: "등록" }));

  const detail = "허용되지 않는 값이에요.";
  const errorLink = await screen.findByRole("link", { name: `보조 제공인력 1: ${detail}` });
  const invalidSecondary = screen.getByRole("combobox", { name: "보조 제공인력 1" });
  expect(invalidSecondary).toHaveAttribute("aria-invalid", "true");
  expect(invalidSecondary).toHaveAccessibleDescription(detail);
  expect(errorLink).toHaveAttribute("href", `#${invalidSecondary.id}`);
  fireEvent.click(errorLink);
  await waitFor(() => expect(invalidSecondary).toHaveFocus());
});
