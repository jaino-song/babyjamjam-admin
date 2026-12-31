import { render } from "@testing-library/react";

import { ClientLikeRow, ListCountSkeleton, ListRowsSkeleton } from "../primitives";

describe("mobile redesign list skeletons", () => {
  it("uses the provided data-component prefix for count and row skeletons", () => {
    const { container } = render(
      <>
        <ListCountSkeleton data-component="mobile_tests_list-skeletons_count" />
        <ListRowsSkeleton data-component="mobile_tests_list-skeletons_rows" rowCount={2} />
      </>
    );

    expect(container.querySelector('[data-component="mobile_tests_list-skeletons_count"]')).toBeInTheDocument();
    expect(container.querySelector('[data-component="mobile_tests_list-skeletons_rows"]')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-component="mobile_tests_list-skeletons_rows_row"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-component="mobile_tests_list-skeletons_rows_row_info"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-component="mobile_tests_list-skeletons_rows_row_right"]')).toHaveLength(2);
  });

  it("matches the shared list row structure", () => {
    const { container } = render(<ListRowsSkeleton data-component="mobile_tests_list-skeletons_rows" rowCount={1} />);
    const row = container.querySelector('[data-component="mobile_tests_list-skeletons_rows_row"]');
    const info = container.querySelector('[data-component="mobile_tests_list-skeletons_rows_row_info"]');
    const right = container.querySelector('[data-component="mobile_tests_list-skeletons_rows_row_right"]');

    expect(row).toHaveClass("list-item");
    expect(info).toHaveClass("list-info", "flex", "flex-col");
    expect(right).toHaveClass("list-right");
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(4);
    expect(container.querySelector(".section-header, .section-header-variant")).not.toBeInTheDocument();
  });

  it("reserves the grouped headers the loaded prices list renders", () => {
    const { container } = render(
      <ListRowsSkeleton
        data-component="mobile_tests_list-skeletons_grouped"
        rowCount={6}
        metaClassName="price-row-meta"
        groupHeader
        variantHeader
      />
    );

    expect(container.querySelector('[data-component="mobile_tests_list-skeletons_grouped"]')).toHaveClass("variant-block");
    expect(
      container.querySelector('[data-component="mobile_tests_list-skeletons_grouped_header"]')
    ).toHaveClass("section-header-variant");
    const sections = container.querySelectorAll('[data-component="mobile_tests_list-skeletons_grouped_section"]');
    expect(sections).toHaveLength(2);
    sections.forEach((section) => {
      expect(section).toHaveClass("section-block");
      expect(section).toHaveAttribute("data-slot", "section-block");
      expect(section.firstElementChild).toHaveAttribute("data-slot", "section-header");
      expect(section.firstElementChild).toHaveAttribute("data-component", "mobile_tests_list-skeletons_grouped_section_header");
      expect(section.querySelectorAll('[data-component="mobile_tests_list-skeletons_grouped_section_row"]')).toHaveLength(3);
    });

    // The meta placeholder replaces `.list-meta` exactly like the loaded row,
    // so both states are styled from the same class set.
    const metas = container.querySelectorAll(".price-row-meta");
    expect(metas).toHaveLength(6);
    expect(metas[0]).toHaveClass("price-row-meta");
    expect(metas[0]?.className).toBe("price-row-meta");
  });

  it("keeps two-line call skeletons from shrinking inside a bounded list", () => {
    const { container } = render(
      <ListRowsSkeleton data-component="mobile_tests_call-list_skeleton" rowCount={6} rightLines={2} />,
    );

    const rows = container.querySelectorAll('[data-component="mobile_tests_call-list_skeleton_row"]');
    expect(rows).toHaveLength(6);
    rows.forEach((row) => {
      expect(row).toHaveClass("shrink-0");
      expect(row.querySelector(".list-right")?.children).toHaveLength(2);
    });
  });

  it("keeps both price subgroups but omits the variant header while a type filter is active", () => {
    const { container } = render(
      <ListRowsSkeleton
        data-component="mobile_tests_list-skeletons_filtered"
        rowCount={6}
        metaClassName="price-row-meta"
        groupHeader
      />
    );

    expect(container.querySelector('[data-slot="section-header-variant"]')).not.toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="section-header"]')).toHaveLength(2);
  });

  it("keeps a single group header for nonprice grouped rows", () => {
    const { container } = render(
      <ListRowsSkeleton data-component="mobile_tests_list-skeletons_filtered" rowCount={6} groupHeader />
    );

    expect(
      container.querySelector('[data-component="mobile_tests_list-skeletons_filtered_variant_header"]')
    ).not.toBeInTheDocument();
    expect(
      container.querySelectorAll('[data-component="mobile_tests_list-skeletons_filtered_section_header"]')
    ).toHaveLength(1);
    expect(container.querySelectorAll('[data-slot="list-item"]')).toHaveLength(6);
  });

  it("compacts multiple client row badges to the frontend status pattern", () => {
    const { container } = render(
      <ClientLikeRow
        data-component="mobile_tests_client-like-row_root"
        row={{
          name: "가나안덕",
          meta: "A통합1형 · 최가나",
          initial: "가",
          badge: "진행중",
          badgeTone: "primary",
          badges: [
            { label: "계약서 필요", tone: "burgundy" },
            { label: "유축기 대여", tone: "primary" },
            { label: "진행중", tone: "primary" },
          ],
          due: "서비스 종료 5 영업일 남음",
        }}
      />
    );

    const badgeGroup = container.querySelector<HTMLElement>('[data-component="mobile_tests_client-like-row_root_badges"]');
    const statusBadges = badgeGroup?.querySelectorAll('[data-component="mobile_tests_client-like-row_root_badges_primary"]');
    const more = container.querySelector('[data-component="mobile_tests_client-like-row_root_badges_more"]');
    const meta = container.querySelector(".list-meta");
    const right = container.querySelector<HTMLElement>(".list-right");

    const name = container.querySelector('[data-slot="list-name-text"]');
    expect(name).toHaveTextContent("가나안덕");
    expect(name).toHaveAttribute("data-component", "mobile_tests_client-like-row_root_name");
    expect(name?.parentElement).toHaveClass("list-name");
    expect(badgeGroup).toBeInTheDocument();
    expect(right).toContainElement(badgeGroup);
    expect(meta).toHaveTextContent("서비스 종료 5 영업일 남음");
    expect(statusBadges).toHaveLength(1);
    expect(statusBadges?.[0]).toHaveTextContent("계약서 필요");
    expect(more).toHaveTextContent("+2");
    expect(badgeGroup).not.toHaveTextContent("유축기 대여");
    expect(badgeGroup).not.toHaveTextContent("진행중");
  });
});
