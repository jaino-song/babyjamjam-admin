import { render } from "@testing-library/react";

import { useAllConsultationInquiries, useConsultationInquiries } from "@/hooks/useConsultationInquiries";
import type { ConsultationInquiryListResponse } from "@/services/api";
import ConsultationsPage from "./page";

jest.mock("next/navigation", () => ({
  ...jest.requireActual("next/navigation"),
  usePathname: () => "/consultations",
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock("@/hooks/useConsultationInquiries", () => ({
  useConsultationInquiries: jest.fn(),
  useAllConsultationInquiries: jest.fn(),
  useMarkConsultationInquiryRead: () => ({ mutate: jest.fn() }),
}));

const empty: ConsultationInquiryListResponse = { data: [], total: 0, page: 1, limit: 50, totalPages: 1 };
const query = {
  data: empty, isError: false, isLoading: false, isFetching: false, refetch: jest.fn(),
};

describe("ConsultationsPage narrow viewport layout (below md)", () => {
  beforeEach(() => {
    jest.mocked(useConsultationInquiries).mockReturnValue(query as unknown as ReturnType<typeof useConsultationInquiries>);
    jest.mocked(useAllConsultationInquiries).mockReturnValue(query as unknown as ReturnType<typeof useAllConsultationInquiries>);
  });

  it("scrolls the page content below md around a real-box split area", () => {
    const { container } = render(<ConsultationsPage />);
    const region = container.querySelector('[data-slot="page-scroll-region"]') as HTMLElement;
    const splitArea = container.querySelector('[data-slot="split-area"]') as HTMLElement;
    const split = container.querySelector('[data-slot="split-layout"]') as HTMLElement;

    expect(region).toBeInTheDocument();
    expect(region).toHaveClass("contents", "max-md:flex", "max-md:min-h-0", "max-md:flex-1", "max-md:flex-col", "max-md:overflow-y-auto");
    expect(region.className).not.toContain("[&>[data-slot=split-layout]]");
    expect(region.parentElement).toHaveAttribute("data-component", "desktop_consultations_page");
    const root = container.querySelector('[data-component="desktop_consultations_page"]');
    expect(root?.getAttribute("data-component")).toMatch(/^(desktop|mobile)_[a-z0-9]+(?:-[a-z0-9]+)*(?:_[a-z0-9]+(?:-[a-z0-9]+)*){1,}$/);
    const stats = root?.querySelector('[data-component="desktop_consultations_page_stats"]');
    expect(stats).toHaveAttribute("data-component", `${root?.getAttribute("data-component")}_stats`);
    for (const child of (stats?.querySelectorAll("[data-component]") ?? [])) {
      expect(child.getAttribute("data-component")).toMatch(/^desktop_consultations_page_stats_/);
    }
    const bar = container.querySelector('[data-component="desktop_consultations_page_stats"]');
    expect(bar).toBeInTheDocument();
    expect(region.firstElementChild).toBe(bar);
    expect(region.lastElementChild).toBe(splitArea);

    // SplitLayout sizes its compact panels from its parent's box width, so that parent
    // must never be the `display: contents` scroll region (0px-wide panels at 768-1279px).
    expect(splitArea).toBeInTheDocument();
    expect(splitArea).toHaveClass("flex", "min-h-0", "flex-1", "flex-col", "max-md:min-h-[calc(100vh-calc(160px*var(--glint-ui-scale,1)))]");
    expect(splitArea.className).not.toMatch(/(^|\s)contents(\s|$)/);
    expect(split.parentElement).toBe(splitArea);
    expect(split.parentElement).not.toBe(region);
  });

  it("opts the split layout into compact-below-1280 CSS so 1024px never paints a 306px list first", () => {
    const { container } = render(<ConsultationsPage />);
    const split = container.querySelector('[data-slot="split-layout"]') as HTMLElement;
    const panels = container.querySelectorAll('[data-slot="split-layout-panel"]');

    expect(split).toHaveClass("max-[1280px]:block", "max-[1280px]:w-full", "max-[1280px]:overflow-hidden");
    expect(panels).toHaveLength(2);
    for (const panel of panels) expect(panel).toHaveClass("max-[1280px]:w-full", "max-[1280px]:shrink-0");
  });
});
