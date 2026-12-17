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
  it("keeps the brand title for wide windows and shows it only from 1152 px", () => {
    mockUser = { ...defaultUser, branchName: "개발QA점" };
    render(<V3Sidebar />);

    const title = screen.getByText("아가잼잼");
    expect(title).toHaveAttribute("data-component", "desktop_chrome_sidebar_brand_logo-group_title");
    expect(title).toHaveClass("hidden", "min-[1152px]:block");

    const logo = screen.getByRole("img", { name: "아가잼잼 로고" });
    expect(logo).toBeInTheDocument();
    const name = screen.getByText("개발QA점");
    expect(name).toHaveAttribute("title", "개발QA점");
    expect(title.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(title.parentElement).toBe(name.parentElement);
    expect(title.parentElement).toBe(logo.parentElement?.nextElementSibling);
    const group = logo.parentElement?.parentElement;
    if (!group) throw new Error("The logo group is missing");
    expect(group).toHaveClass("flex-col", "items-center", "min-[1152px]:flex-row");
    expect(Array.from(group.classList).filter((c) => c.startsWith("gap-"))).toEqual([]);
    expect(name).toHaveClass(
      "mt-[calc(6px*var(--glint-ui-scale,1))]",
      "min-[1152px]:mt-[calc(2px*var(--glint-ui-scale,1))]",
    );
    expect(logo.closest('[data-component="desktop_chrome_sidebar_brand"]')).toHaveClass(
      "items-start",
      "min-[1152px]:items-center",
    );
  });

  it("shows no caption when the user has no branch name", () => {
    render(<V3Sidebar />);

    const logo = screen.getByRole("img", { name: "아가잼잼 로고" });
    expect(logo.closest('[data-component="desktop_chrome_sidebar_brand"]')?.textContent).toBe("아가잼잼");
    expect(document.querySelector('[data-component="desktop_chrome_sidebar_brand_logo-group_branch-name"]')).toBeNull();
    const group = logo.parentElement?.parentElement;
    if (!group) throw new Error("The logo group is missing");
    expect(Array.from(group.classList).filter((c) => c.startsWith("gap-"))).toEqual([]);
  });

  it("keeps a long branch name inside the centered compact brand", () => {
    mockUser = { ...defaultUser, branchName: "개발QA점" };
    render(<V3Sidebar />);

    const name = screen.getByText("개발QA점");
    expect(name.parentElement).toHaveClass("min-w-0", "max-w-full");
    expect(name).toHaveClass("block", "truncate");
  });
});
