import { render, screen } from "@testing-library/react";
import { V3MainContent } from "./V3MainContent";
let mockPathname = "/agent";
jest.mock("next/navigation", () => ({ usePathname: () => mockPathname }));
jest.mock("./FloatingQuickActions", () => ({ FloatingQuickActions: () => <div data-testid="quick-actions" /> }));
describe("V3MainContent agent height", () => {
    it("bounds agent within the sole main and reserves mobile bottom navigation space", () => {
        mockPathname = "/agent";
        render(<V3MainContent data-component="desktop_chrome_main"><section>채팅</section></V3MainContent>);
        expect(screen.getAllByRole("main")).toHaveLength(1);
        expect(screen.getByRole("main")).toHaveClass("h-dvh", "max-md:!pb-[calc(96px+env(safe-area-inset-bottom))]");
        expect(screen.getByTestId("quick-actions")).toBeInTheDocument();
    });
    it.each(["/dashboard", "/clients", "/messages", "/contracts"])("preserves existing height/padding and quick actions at %s", (path) => {
        mockPathname = path;
        render(<V3MainContent data-component="desktop_chrome_main">내용</V3MainContent>);
        expect(screen.getByRole("main")).toHaveClass("h-screen", "pb-[calc(80px*var(--glint-ui-scale,1))]");
        expect(screen.getByRole("main")).not.toHaveClass("h-dvh");
        expect(screen.getByRole("main")).toHaveAttribute("data-glint-ui-scale-root", "");
        expect(screen.getByRole("main")).not.toHaveAttribute("style");
        expect(screen.getByTestId("quick-actions")).toBeInTheDocument();
    });
    it("preserves the branch selector's zero-padding exclusion", () => {
        mockPathname = "/select-branch";
        render(<V3MainContent data-component="desktop_chrome_main">지점</V3MainContent>);
        expect(screen.getByRole("main")).toHaveClass("h-screen", "p-0", "md:p-0");
        expect(screen.getByRole("main")).not.toHaveAttribute("data-glint-ui-scale-root");
        expect(screen.queryByTestId("quick-actions")).not.toBeInTheDocument();
    });
    it("clears the root scale when navigating from a shell route to excluded routes", () => {
        const { innerWidth, outerWidth } = window;
        try {
            window.innerWidth = 1280;
            window.outerWidth = 1280;
            const content = () => <V3MainContent data-component="desktop_chrome_main">내용</V3MainContent>;
            const rootStyle = document.documentElement.style;
            mockPathname = "/clients";
            const { rerender } = render(content());

            expect(screen.getByRole("main")).toHaveAttribute("data-glint-ui-scale-root", "");
            expect(rootStyle.getPropertyValue("--glint-ui-scale")).toBe("0.8");

            mockPathname = "/select-branch";
            rerender(content());
            expect(screen.getByRole("main")).not.toHaveAttribute("data-glint-ui-scale-root");
            expect(rootStyle.getPropertyValue("--glint-ui-scale")).toBe("");

            mockPathname = "/clients";
            rerender(content());
            expect(screen.getByRole("main")).toHaveAttribute("data-glint-ui-scale-root", "");
            expect(rootStyle.getPropertyValue("--glint-ui-scale")).toBe("0.8");

            mockPathname = "/admin/branches";
            rerender(content());
            expect(screen.getByRole("main")).not.toHaveAttribute("data-glint-ui-scale-root");
            expect(rootStyle.getPropertyValue("--glint-ui-scale")).toBe("");
        } finally {
            window.innerWidth = innerWidth;
            window.outerWidth = outerWidth;
        }
    });
});
