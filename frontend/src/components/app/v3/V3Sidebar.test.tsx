import { render, screen, within } from "@testing-library/react";

import { V3Sidebar } from "./V3Sidebar";

let mockPathname = "/dashboard";
const defaultUser = { name: "테스트", role: "owner" };
let mockUser: typeof defaultUser & { branchName?: string } = defaultUser;

jest.mock("next/navigation", () => ({ usePathname: () => mockPathname }));
jest.mock("@/providers/UserProvider", () => ({
  useInitialUser: () => mockUser,
}));
jest.mock("@/hooks/useConsultationInquiries", () => ({
  useConsultationInquiries: () => ({ data: { total: 0 } }),
}));
jest.mock("./SidebarNotifications", () => ({ SidebarNotifications: () => null }));
jest.mock("./SidebarAccountMenu", () => ({ SidebarAccountMenu: () => null }));

beforeEach(() => {
  mockPathname = "/dashboard";
  mockUser = defaultUser;
});

describe("V3Sidebar agent navigation", () => {
  it("renders the agent link directly after dashboard in the main group", () => {
    mockPathname = "/dashboard";
    render(<V3Sidebar />);
    expect(screen.getByRole("complementary")).not.toHaveAttribute("style");

    const mainGroup = screen.getByRole("heading", { name: "메인" }).parentElement;
    if (!mainGroup) throw new Error("The main navigation group is missing");
    const links = within(mainGroup).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["대시보드", "에이전트"]);
    expect(links[1]).toHaveAttribute("href", "/agent");
    expect(links[1]).toHaveAttribute("data-component", "sidebar-nav-agent");
    expect(links[1]).not.toHaveAttribute("aria-current");
  });

  it("marks the agent link active on /agent and leaves dashboard inactive", () => {
    mockPathname = "/agent";
    render(<V3Sidebar />);

    const agent = screen.getByRole("link", { name: "에이전트" });
    expect(agent).toHaveAttribute("href", "/agent");
    expect(agent).toHaveAttribute("aria-current", "page");
    expect(agent).toHaveClass("bg-v3-primary", "text-white");
    expect(screen.getByRole("link", { name: "대시보드" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "대시보드" })).not.toHaveClass("bg-v3-primary");
  });
});

describe("V3Sidebar brand", () => {
  it("shows the branch name under the logo instead of the brand title", () => {
    mockUser = { ...defaultUser, branchName: "개발QA점" };
    render(<V3Sidebar />);

    expect(screen.queryByText("아가잼잼")).toBeNull();
    const logo = screen.getByRole("img", { name: "아가잼잼 로고" });
    expect(logo).toBeInTheDocument();
    const name = screen.getByText("개발QA점");
    expect(name).toHaveAttribute("title", "개발QA점");
    expect(logo.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(name.parentElement).toBe(logo.parentElement?.parentElement);
  });

  it("shows only the logo when the user has no branch name", () => {
    render(<V3Sidebar />);

    expect(screen.queryByText("아가잼잼")).toBeNull();
    const logo = screen.getByRole("img", { name: "아가잼잼 로고" });
    expect(logo).toBeInTheDocument();
    expect(logo.closest('[data-component="desktop_chrome_sidebar_brand"]')?.textContent).toBe("");
  });
});
