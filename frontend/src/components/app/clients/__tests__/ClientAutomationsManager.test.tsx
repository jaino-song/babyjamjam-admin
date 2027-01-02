import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ClientAutomationsManager } from "@/components/app/clients/ClientAutomationsManager";
import { settingsApi } from "@/services/api";

jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/services/api", () => ({
    settingsApi: {
        getClientRegistrationPolicy: jest.fn(),
        updateClientRegistrationPolicy: jest.fn(),
        getContractAutomationPolicies: jest.fn(),
        updateContractAutoFinalizeConfig: jest.fn(),
    },
}));

const api = settingsApi as jest.Mocked<typeof settingsApi>;

beforeEach(() => {
    jest.clearAllMocks();
    api.getClientRegistrationPolicy.mockResolvedValue({ clientAutoRegistration: true } as never);
    api.updateClientRegistrationPolicy.mockResolvedValue({ clientAutoRegistration: false } as never);
    api.getContractAutomationPolicies.mockResolvedValue({ autoFinalize: { enabled: true, graceDays: 0, maxAttempts: 3 } } as never);
    api.updateContractAutoFinalizeConfig.mockResolvedValue({ enabled: false, graceDays: 0, maxAttempts: 3 } as never);
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ClientAutomationsManager dataComponent="automations" />
        </QueryClientProvider>,
    );
});

it("lists both rules and opens the contract completion settings", async () => {
    expect(await screen.findByText("전자문서 자동 고객 등록")).toBeInTheDocument();
    fireEvent.click(await screen.findByText("계약 종료일 자동 완료"));
    expect(await screen.findByRole("button", { name: "저장" })).toBeInTheDocument();
});

it("turns each rule off on its own", async () => {
    await screen.findByText("계약 종료일 자동 완료");
    await waitFor(() => expect(screen.getAllByRole("switch")).toHaveLength(2));
    await waitFor(() => screen.getAllByRole("switch").forEach((item) => expect(item).toBeEnabled()));
    fireEvent.click(screen.getAllByRole("switch")[1]);
    await waitFor(() => expect(api.updateContractAutoFinalizeConfig).toHaveBeenCalled());
    expect(api.updateClientRegistrationPolicy).not.toHaveBeenCalled();
});
