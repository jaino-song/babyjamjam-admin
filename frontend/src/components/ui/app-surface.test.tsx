import { render } from "@testing-library/react";
import { AppContentCard } from "./app-surface";

describe("AppContentCard heading DOM", () => {
  const base = "desktop_clients_page_card";

  it("renders an h2 title with a caption by default", () => {
    const { container } = render(
      <AppContentCard data-component={base} title="Title" description="Description" />,
    );
    expect(container.firstElementChild?.firstElementChild).toMatchInlineSnapshot(`
<div
  class="grid gap-[calc(3px*var(--glint-ui-scale,1))]"
  data-component="desktop_clients_page_card_head"
>
  <div
    class="flex items-center gap-[calc(8px*var(--glint-ui-scale,1))]"
    data-component="desktop_clients_page_card_head_title-row"
  >
    <h2
      class="m-0 text-[calc(12px*var(--glint-ui-text-scale,1))] font-bold leading-[1.3] text-v3-text"
      data-component="desktop_clients_page_card_head_title-row_title"
    >
      Title
    </h2>
  </div>
  <p
    class="m-0 text-[calc(11.2px*var(--glint-ui-text-scale,1))] font-semibold leading-[1.4] text-v3-text-muted"
    data-component="desktop_clients_page_card_head_caption"
  >
    Description
  </p>
</div>
`);
  });

  it("renders a title-only h2", () => {
    const { container } = render(<AppContentCard data-component={base} title="Title" />);
    expect(container.firstElementChild?.firstElementChild).toMatchInlineSnapshot(`
<div
  class="grid gap-[calc(3px*var(--glint-ui-scale,1))]"
  data-component="desktop_clients_page_card_head"
>
  <div
    class="flex items-center gap-[calc(8px*var(--glint-ui-scale,1))]"
    data-component="desktop_clients_page_card_head_title-row"
  >
    <h2
      class="m-0 text-[calc(12px*var(--glint-ui-text-scale,1))] font-bold leading-[1.3] text-v3-text"
      data-component="desktop_clients_page_card_head_title-row_title"
    >
      Title
    </h2>
  </div>
</div>
`);
  });

  it("renders an h3 with heading overrides and trailing content", () => {
    const { container } = render(
      <AppContentCard
        data-component={base}
        title="Title"
        titleElement="h3"
        titleVariant="eyebrow"
        titleTrailing={<span>Trailing</span>}
        description="Description"
        headerDataComponent={`${base}_custom-head`}
        titleDataComponent={`${base}_title`}
        descriptionDataComponent={`${base}_caption`}
        headerClassName="header-class"
        titleClassName="title-class"
        descriptionClassName="caption-class"
      />,
    );
    expect(container.firstElementChild?.firstElementChild).toMatchInlineSnapshot(`
<div
  class="grid gap-[calc(3px*var(--glint-ui-scale,1))] header-class"
  data-component="desktop_clients_page_card_custom-head"
>
  <div
    class="flex items-center gap-[calc(8px*var(--glint-ui-scale,1))]"
    data-component="desktop_clients_page_card_head_title-row"
  >
    <h3
      class="m-0 text-[calc(12px*var(--glint-ui-text-scale,1))] font-semibold uppercase tracking-[0.1em] text-v3-text-muted title-class"
      data-component="desktop_clients_page_card_title"
    >
      Title
    </h3>
    <span>
      Trailing
    </span>
  </div>
  <p
    class="m-0 text-[calc(11.2px*var(--glint-ui-text-scale,1))] font-semibold leading-[1.4] text-v3-text-muted caption-class"
    data-component="desktop_clients_page_card_caption"
  >
    Description
  </p>
</div>
`);
  });

  it("renders a title-only h3", () => {
    const { container } = render(<AppContentCard data-component={base} title="Title" titleElement="h3" />);
    expect(container.firstElementChild?.firstElementChild).toMatchInlineSnapshot(`
<div
  class="grid gap-[calc(3px*var(--glint-ui-scale,1))]"
  data-component="desktop_clients_page_card_head"
>
  <div
    class="flex items-center gap-[calc(8px*var(--glint-ui-scale,1))]"
    data-component="desktop_clients_page_card_head_title-row"
  >
    <h3
      class="m-0 text-[calc(12px*var(--glint-ui-text-scale,1))] font-bold leading-[1.3] text-v3-text"
      data-component="desktop_clients_page_card_head_title-row_title"
    >
      Title
    </h3>
  </div>
</div>
`);
  });
});
