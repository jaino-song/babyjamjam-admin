import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";

import * as websiteApi from "@/lib/api/website-admin";

import { WebsiteAdminPage } from "../WebsiteAdminPage";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useSearchParams: () => new URLSearchParams("item=ribbon"),
}));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
// Render list and detail together so one tree shows both the row switch and the detail form.
jest.mock("@/components/app/mobile-redesign/sliding-card", () => ({
  SlidingCard: ({ list, detail, detailHeaderTrailing }: { list: ReactNode; detail: ReactNode; detailHeaderTrailing: ReactNode }) => (
    <div>
      <div data-testid="list">{list}</div>
      <div data-testid="header-trailing">{detailHeaderTrailing}</div>
      <div data-testid="detail">{detail}</div>
    </div>
  ),
}));
jest.mock("@/lib/api/website-admin", () => ({ getRibbonConfig: jest.fn(), updateRibbonConfig: jest.fn() }));

const getRibbonConfig = jest.mocked(websiteApi.getRibbonConfig);
const updateRibbonConfig = jest.mocked(websiteApi.updateRibbonConfig);

const ribbonA: websiteApi.RibbonConfig = {
  enabled: true,
  message: "A 리본 공지",
  backgroundColor: "#112233",
  textColor: "#ABCDEF",
  linkText: "A 자세히",
  linkHref: "https://a.example.test",
  linkColor: "#334455",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><WebsiteAdminPage /></QueryClientProvider>);
  return { client, ...view };
}

const detail = () => within(screen.getByTestId("detail"));
const list = () => within(screen.getByTestId("list"));

beforeEach(() => {
  jest.resetAllMocks();
});

describe("ribbon banner while the saved config is pending", () => {
  it("keeps the frame, waits only on values, and never saves or edits before the config arrives", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    updateRibbonConfig.mockResolvedValue(ribbonA);
    mount();

    // Stable frame: title, labels, input borders and preview area are all there already.
    const title = detail().getByRole("heading", { name: "리본 배너" });
    const message = detail().getByLabelText("메시지");
    const previewArea = screen.getByTestId("detail").querySelector('[data-component$="_preview"]');
    const save = detail().getByRole("button", { name: "설정 저장" });
    for (const label of ["메시지", "링크 문구", "링크 주소"]) expect(detail().getByLabelText(label)).toBeDisabled();
    for (const label of ["배경", "텍스트", "링크"]) {
      expect(detail().getAllByText(label, { selector: "label" })[0]).toBeInTheDocument();
      expect(detail().getByLabelText(`${label} 코드`)).toBeDisabled();
      expect(detail().getByLabelText(`${label} 선택`)).toBeDisabled();
    }
    for (const input of screen.getByTestId("detail").querySelectorAll("input")) {
      const slot = input.parentElement as HTMLElement;
      expect(input.getAttribute("data-component")).toMatch(new RegExp(`^${slot.getAttribute("data-component")}_(picker|input)$`));
    }
    expect(detail().getByText("미리보기")).toBeInTheDocument();
    expect(detail().getByText("현재 상태")).toBeInTheDocument();
    expect(previewArea).toHaveAttribute("data-state", "pending");

    // Only the waiting values are skeletons; no false default is rendered.
    expect(message).toHaveValue("");
    expect(message).not.toHaveAttribute("placeholder");
    expect(detail().queryByText("리본 배너 메시지")).not.toBeInTheDocument();
    expect(detail().queryByText("미입력")).not.toBeInTheDocument();
    expect(detail().queryByText("없음")).not.toBeInTheDocument();
    expect(detail().queryByText("비활성")).not.toBeInTheDocument();
    expect(detail().queryByRole("switch")).not.toBeInTheDocument();
    expect(list().queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.getAllByRole("status", { name: "리본 배너 상태를 불러오는 중" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("detail").querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(5);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Pending controls are inert: nothing is sent, nothing is edited.
    expect(save).toBeDisabled();
    fireEvent.click(save);
    fireEvent.change(message, { target: { value: "먼저 입력" } });
    expect(message).toHaveValue("");
    expect(updateRibbonConfig).not.toHaveBeenCalled();

    await act(async () => pending.resolve(ribbonA));

    // The same DOM nodes now carry the real values (no re-mount, no whole-card swap).
    await waitFor(() => expect(message).toHaveValue("A 리본 공지"));
    expect(detail().getByRole("heading", { name: "리본 배너" })).toBe(title);
    expect(detail().getByLabelText("메시지")).toBe(message);
    expect(screen.getByTestId("detail").querySelector('[data-component$="_preview"]')).toBe(previewArea);
    expect(previewArea).toHaveAttribute("data-state", "ready");
    expect(detail().getByRole("button", { name: "설정 저장" })).toBe(save);
    expect(detail().getByLabelText("배경 코드")).toHaveValue("#112233");
    expect(detail().getByLabelText("링크 문구")).toHaveValue("A 자세히");
    expect(detail().getByLabelText("링크 주소")).toHaveValue("https://a.example.test");
    expect(detail().getByText("A 자세히", { selector: "span.underline" })).toBeInTheDocument();
    expect(detail().getByRole("switch", { name: "리본 배너 활성화" })).toBeChecked();
    expect(list().getByRole("switch", { name: "리본 배너 활성화" })).toBeChecked();
    expect(screen.getByTestId("header-trailing")).toHaveTextContent("활성");
    expect(screen.queryByRole("status", { name: "리본 배너 상태를 불러오는 중" })).not.toBeInTheDocument();

    // Valid and loaded: saving is allowed only after an edit and sends the full loaded config once.
    expect(save).toBeDisabled();
    fireEvent.change(message, { target: { value: "A 수정" } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(updateRibbonConfig).toHaveBeenCalledTimes(1));
    expect(updateRibbonConfig.mock.calls[0][0]).toEqual({ ...ribbonA, message: "A 수정" });
  });

  it("toggles from the list row exactly once with the loaded config, and only once loaded", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    updateRibbonConfig.mockReturnValue(new Promise(() => {}));
    mount();

    fireEvent.click(screen.getAllByRole("status", { name: "리본 배너 상태를 불러오는 중" })[0]);
    expect(updateRibbonConfig).not.toHaveBeenCalled();

    await act(async () => pending.resolve({ ...ribbonA, enabled: false }));
    const rowSwitch = await list().findByRole("switch", { name: "리본 배너 활성화" });
    expect(rowSwitch).not.toBeChecked();
    fireEvent.click(rowSwitch);
    await waitFor(() => expect(updateRibbonConfig).toHaveBeenCalledTimes(1));
    expect(updateRibbonConfig.mock.calls[0][0]).toEqual({ ...ribbonA, enabled: true });
  });

  it("an absent config with a final failure offers retry and never edits or saves a default", async () => {
    getRibbonConfig.mockRejectedValueOnce(new Error("offline"));
    updateRibbonConfig.mockResolvedValue(ribbonA);
    mount();

    const alerts = await screen.findAllByRole("alert");
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) expect(alert).toHaveTextContent("리본 배너 설정을 불러오지 못했습니다");

    const message = detail().getByLabelText("메시지");
    const save = detail().getByRole("button", { name: "설정 저장" });
    expect(message).toBeDisabled();
    expect(message).toHaveValue("");
    expect(detail().queryByText("리본 배너 메시지")).not.toBeInTheDocument();
    expect(detail().queryByRole("switch")).not.toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.click(save);
    fireEvent.change(message, { target: { value: "기본값에서 시작" } });
    expect(message).toHaveValue("");
    expect(updateRibbonConfig).not.toHaveBeenCalled();

    // Failed is not loading: nothing announces or animates a pending load, yet every slot keeps its box.
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/불러오는 중/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/불러오는 중/)).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="skeleton"], .skeleton-base, .animate-pulse')).toHaveLength(0);
    expect(screen.getByTestId("header-trailing").querySelector('[data-slot="unavailable-value"]')).toHaveAttribute("aria-label", "리본 배너 상태를 불러오지 못했어요");
    expect(screen.getByTestId("detail").querySelectorAll('[data-slot="unavailable-value"]').length).toBeGreaterThan(5);
    expect(screen.getByTestId("list").querySelector('[data-state="unavailable"]')).toBeInTheDocument();
    expect(screen.getByTestId("detail").querySelector('[data-component$="_info_values"]')).toHaveAttribute("data-state", "unavailable");
    expect(screen.getByTestId("detail").querySelector('[data-component$="_info_values"]')).not.toHaveAttribute("aria-busy");

    getRibbonConfig.mockResolvedValueOnce(ribbonA);
    fireEvent.click(within(alerts[0]).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(message).toHaveValue("A 리본 공지"));
    expect(getRibbonConfig).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(detail().getByLabelText("메시지")).toBe(message);
    expect(detail().getByRole("switch", { name: "리본 배너 활성화" })).toBeChecked();
  });

  it("keeps unsaved edits and the loaded values when a later refresh fails", async () => {
    getRibbonConfig.mockResolvedValueOnce(ribbonA);
    const { client } = mount();
    const message = await detail().findByDisplayValue("A 리본 공지");

    fireEvent.change(message, { target: { value: "미저장 편집" } });
    getRibbonConfig.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["settings", "ribbon-config"] });
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(detail().getByLabelText("메시지")).toBe(message);
    expect(message).toHaveValue("미저장 편집");
    expect(message).toBeEnabled();
    expect(detail().getByRole("switch", { name: "리본 배너 활성화" })).toBeChecked();
  });

  it("keeps edits typed while a save is in flight and drops only the saved ones", async () => {
    getRibbonConfig.mockResolvedValueOnce(ribbonA);
    const save = deferred<websiteApi.RibbonConfig>();
    updateRibbonConfig.mockReturnValueOnce(save.promise);
    const { client } = mount();
    const message = await detail().findByDisplayValue("A 리본 공지");
    const linkHref = detail().getByLabelText("링크 주소");

    fireEvent.change(message, { target: { value: "저장 리비전 A" } });
    fireEvent.change(linkHref, { target: { value: "https://saved.example.test" } });
    fireEvent.click(detail().getByRole("button", { name: "설정 저장" }));
    await waitFor(() => expect(updateRibbonConfig).toHaveBeenCalledTimes(1));
    expect(updateRibbonConfig.mock.calls[0][0]).toEqual({ ...ribbonA, message: "저장 리비전 A", linkHref: "https://saved.example.test" });

    // Only the message is edited again while the save is in flight; the address is left alone.
    fireEvent.change(message, { target: { value: "저장 중 입력 B" } });
    await act(async () => save.resolve({ ...ribbonA, message: "저장 리비전 A", linkHref: "https://saved.example.test" }));

    await waitFor(() => expect(detail().getByRole("button", { name: "설정 저장" })).toBeEnabled());
    expect(message).toHaveValue("저장 중 입력 B");
    expect(linkHref).toHaveValue("https://saved.example.test");

    // The saved address is no longer a draft, so a newer server value must show through,
    // while the still-unsaved message is preserved.
    getRibbonConfig.mockResolvedValueOnce({ ...ribbonA, message: "저장 리비전 A", linkHref: "https://newer.example.test" });
    await act(async () => {
      await client.refetchQueries({ queryKey: ["settings", "ribbon-config"] });
    });
    await waitFor(() => expect(linkHref).toHaveValue("https://newer.example.test"));
    expect(message).toHaveValue("저장 중 입력 B");
  });

  it("clears the draft when nothing changed during the save", async () => {
    getRibbonConfig.mockResolvedValueOnce(ribbonA);
    updateRibbonConfig.mockResolvedValueOnce({ ...ribbonA, message: "저장됨" });
    mount();
    const message = await detail().findByDisplayValue("A 리본 공지");

    fireEvent.change(message, { target: { value: "저장됨" } });
    fireEvent.click(detail().getByRole("button", { name: "설정 저장" }));
    await waitFor(() => expect(updateRibbonConfig).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(detail().getByRole("button", { name: "설정 저장" })).toBeDisabled());
    expect(message).toHaveValue("저장됨");
  });
});

describe("ribbon banner frame from pending through success", () => {
  const FIXED_CLASSES = ["h-[calc(1.5rem*var(--glint-ui-scale,1))]", "w-[calc(52px*var(--glint-ui-scale,1))]", "min-w-[calc(52px*var(--glint-ui-scale,1))]"];
  const headerOwner = () => screen.getByTestId("header-trailing").firstElementChild as HTMLElement;
  const headerShell = () => headerOwner().firstElementChild as HTMLElement;
  const shellBox = (el: HTMLElement) => FIXED_CLASSES.map((c) => el.className.includes(`!${c}`));
  const previewFrame = () => screen.getByTestId("detail").querySelector('[data-component$="_preview_ribbon_content"]') as HTMLElement;
  const previewViewport = () => screen.getByTestId("detail").querySelector('[data-component$="_preview_ribbon"]') as HTMLElement;
  const viewportBox = (el: HTMLElement) => el.className.split(/\s+/).filter((c) => /^(h-|min-h-|max-h-|overflow)/.test(c));

  it("gives the header status skeleton and loaded badge one identical fixed box", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    mount();

    const skeleton = within(screen.getByTestId("header-trailing")).getByRole("status", { name: "리본 배너 상태를 불러오는 중" });
    expect(shellBox(skeleton)).toEqual([true, true, true]);
    expect(skeleton.className).toContain("!px-0");
    expect(skeleton.className).toContain("!py-0");
    const pendingClasses = skeleton.className.split(/\s+/).filter((c) => c.startsWith("!"));

    await act(async () => pending.resolve({ ...ribbonA, enabled: false }));
    await waitFor(() => expect(screen.getByTestId("header-trailing")).toHaveTextContent("비활성"));
    const pill = headerShell();
    expect(pill).toHaveTextContent("비활성");
    expect(shellBox(pill)).toEqual([true, true, true]);
    expect(pill.className.split(/\s+/).filter((c) => c.startsWith("!") && !c.includes("text-"))).toEqual(pendingClasses);
  });

  it("keeps the preview a fixed scrollable viewport for a long multiline saved message", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    mount();

    const pendingViewport = previewViewport();
    const pendingBox = viewportBox(pendingViewport);
    expect(pendingBox).toContain("h-[calc(72px*var(--glint-ui-scale,1))]");
    expect(pendingBox).toContain("overflow-hidden");
    expect(pendingViewport.className).not.toContain("min-h-");
    const pendingFrame = previewFrame();
    expect(pendingFrame.className).toContain("overflow-y-auto");

    const longMessage = Array.from({ length: 12 }, (_, i) => `긴 리본 공지 ${i + 1}줄 `.repeat(6)).join("\n");
    await act(async () => pending.resolve({ ...ribbonA, message: longMessage }));
    await waitFor(() => expect(previewFrame()).toHaveAttribute("tabindex", "0"));

    const readyViewport = previewViewport();
    expect(readyViewport).toBe(pendingViewport);
    expect(viewportBox(readyViewport)).toEqual(pendingBox);
    expect(previewFrame()).toBe(pendingFrame);
    expect(previewFrame().className).toBe(pendingFrame.className);
    expect(previewFrame()).toHaveAttribute("role", "region");
    expect(previewFrame()).toHaveAccessibleName("리본 미리보기");
    expect(previewFrame()).toHaveTextContent("긴 리본 공지 12줄");
  });

  it("holds the preview content frame, header status owner and hero switch box identical across pending, unavailable and ready", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    mount();

    const hero = () => screen.getByTestId("detail").querySelector('[data-component$="_hero_copy_trailing"]') as HTMLElement;
    const snapshot = () => ({
      frame: previewFrame().className,
      viewport: previewViewport().className,
      frameParent: previewFrame().parentElement,
      hero: hero().className,
      headerOwner: headerOwner().className,
      headerOwnerParent: headerOwner().parentElement,
    });
    const pendingFrame = previewFrame();
    const pendingHero = hero();
    const pendingOwner = headerOwner();
    const before = snapshot();

    // Frame fills the viewport's inner box (no text-sized, centred box) and owns the scroll.
    expect(before.frame).toContain("flex-1");
    expect(before.frame).toContain("min-w-0");
    expect(before.frame).toContain("overflow-y-auto");
    expect(before.frame).not.toMatch(/(^|\s)(m-auto|w-\[|h-\[)/);
    // Block-level fixed boxes: no inline line box can add a strut/descender.
    expect(before.hero).toContain("flex");
    expect(before.hero).toContain("h-[calc(23.4px*var(--glint-ui-scale,1))]");
    expect(before.headerOwner).toContain("flex");
    expect(before.headerOwner).toContain("h-[calc(1.5rem*var(--glint-ui-scale,1))]");
    expect(before.headerOwner).not.toMatch(/inline/);
    expect(pendingOwner).toHaveAttribute("data-state", "pending");

    const longMessage = Array.from({ length: 12 }, (_, i) => `긴 리본 공지 ${i + 1}줄 `.repeat(6)).join("\n");
    await act(async () => pending.resolve({ ...ribbonA, message: longMessage }));
    await waitFor(() => expect(previewFrame()).toHaveAttribute("tabindex", "0"));
    expect(previewFrame()).toBe(pendingFrame);
    expect(hero()).toBe(pendingHero);
    expect(headerOwner()).toBe(pendingOwner);
    expect(headerOwner()).toHaveAttribute("data-state", "ready");
    expect(snapshot()).toEqual(before);

  });

  it("keeps the same frame, header owner and hero box when the load fails", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    const first = mount();
    const pendingClasses = {
      frame: previewFrame().className,
      owner: headerOwner().className,
      hero: (screen.getByTestId("detail").querySelector('[data-component$="_hero_copy_trailing"]') as HTMLElement).className,
    };
    first.unmount();

    getRibbonConfig.mockRejectedValue(new Error("load failed"));
    mount();
    await waitFor(() => expect(screen.getByTestId("detail").querySelector('[data-component$="_preview_ribbon_content_unavailable"]')).toBeInTheDocument());
    expect(previewFrame().className).toBe(pendingClasses.frame);
    expect(headerOwner().className).toBe(pendingClasses.owner);
    expect((screen.getByTestId("detail").querySelector('[data-component$="_hero_copy_trailing"]') as HTMLElement).className).toBe(pendingClasses.hero);
    expect(headerOwner()).toHaveAttribute("data-state", "unavailable");
    expect(previewFrame()).not.toHaveAttribute("tabindex");
    pending.resolve(ribbonA);
  });
  it("bounds the 안내 values to one identical fixed viewport so Save never moves", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    mount();

    const values = () => ["enabled", "message", "link"].map((id) => screen.getByTestId("detail").querySelector(`[data-component$="_info_${id}_value"]`) as HTMLElement);
    const box = (el: HTMLElement) => el.className.split(/\s+/).filter((c) => /^(h-|w-|shrink-|min-w-|max-w-|overflow|whitespace|leading-)/.test(c));
    const pendingValues = values();
    const pendingBoxes = pendingValues.map(box);
    pendingBoxes.forEach((b) => {
      expect(b).toContain("h-[calc(18px*var(--glint-ui-scale,1))]");
      expect(b).toContain("overflow-x-auto");
      expect(b).toContain("whitespace-nowrap");
      expect(b).toContain("w-[60%]");
      expect(b).not.toContain("max-w-[70%]");
    });
    // Short ready values ("활성") keep the same responsive width and x-position as the pending box.

    const longMessage = "긴 리본 공지 ".repeat(40);
    await act(async () => pending.resolve({ ...ribbonA, message: longMessage, linkHref: `https://a.example.test/${"path/".repeat(30)}` }));
    await waitFor(() => expect(values()[1]).toHaveTextContent("긴 리본 공지"));

    const readyValues = values();
    readyValues.forEach((el, i) => {
      expect(el).toBe(pendingValues[i]);
      expect(box(el)).toEqual(pendingBoxes[i]);
      expect(el).toHaveAttribute("tabindex", "0");
      expect(el).toHaveAttribute("role", "group");
    });
    expect(detail().getByRole("group", { name: "메시지 내용" })).toHaveTextContent("긴 리본 공지");
    expect(values()[0]).toHaveTextContent("활성");
    expect(box(values()[0])).toEqual(pendingBoxes[0]);
    expect(screen.getByTestId("detail").querySelector('[data-component$="_info_values"]')?.className ?? "").not.toContain("min-w-");
    expect(detail().getByRole("group", { name: "링크 내용" })).toHaveTextContent("path/");
  });

  it("keeps the pending preview skeleton directly under an unannotated wrapper", () => {
    getRibbonConfig.mockReturnValue(deferred<websiteApi.RibbonConfig>().promise);
    mount();

    const skeleton = screen.getByTestId("detail").querySelector('[data-component$="_preview_ribbon_content_skeleton"]') as HTMLElement;
    expect(skeleton.parentElement).not.toHaveAttribute("data-component");
    expect(skeleton.parentElement?.parentElement).toHaveAttribute("data-component", expect.stringMatching(/_preview_ribbon_content$/));
    expect(skeleton.getAttribute("data-component")).toMatch(/_preview_ribbon_content_skeleton$/);
  });
  it("keeps the failed preview placeholder under the _content owner path", async () => {
    getRibbonConfig.mockRejectedValue(new Error("load failed"));
    mount();

    const placeholder = await waitFor(() => {
      const el = screen.getByTestId("detail").querySelector('[data-component$="_preview_ribbon_content_unavailable"]') as HTMLElement;
      expect(el).toBeInTheDocument();
      return el;
    });
    expect(placeholder.parentElement).not.toHaveAttribute("data-component");
    expect(placeholder.parentElement?.parentElement).toHaveAttribute("data-component", expect.stringMatching(/_preview_ribbon_content$/));
  });

  it("keeps the colour controls and the 안내 card under their owner paths", async () => {
    getRibbonConfig.mockResolvedValue(ribbonA);
    mount();

    await detail().findByLabelText("배경 코드");
    const root = screen.getByTestId("detail");
    for (const id of ["background-color", "text-color", "link-color"]) {
      const field = root.querySelector(`[data-component$="_colors_${id}"]`) as HTMLElement;
      expect(field).toBeInTheDocument();
      expect(field.parentElement?.closest("[data-component]")).toHaveAttribute("data-component", expect.stringMatching(/_ribbon_colors$/));
      for (const part of ["picker", "input"]) {
        const slot = root.querySelector(`[data-component$="_colors_${id}_${part}-slot"]`) as HTMLElement;
        expect(slot).toBeInTheDocument();
        const control = slot.querySelector("input") as HTMLElement;
        expect(control.getAttribute("data-component")).toBe(`${slot.getAttribute("data-component")}_${part}`);
        expect(control.closest("[data-component]:not(input)")).toBe(slot);
      }
    }
    for (const slotSuffix of ["_message_field_slot", "_link_text_slot", "_link_href_slot"]) {
      const slot = root.querySelector(`[data-component$="${slotSuffix}"]`) as HTMLElement;
      const control = slot.querySelector("input") as HTMLElement;
      expect(control.getAttribute("data-component")).toBe(`${slot.getAttribute("data-component")}_input`);
      expect(control.parentElement).toBe(slot);
    }
    const card = root.querySelector('[data-slot="info-card"]') as HTMLElement;
    expect(card.getAttribute("data-component")).toMatch(/_ribbon_info_values_info$/);
    expect(card.parentElement).toHaveAttribute("data-component", expect.stringMatching(/_ribbon_info_values$/));
    expect(root.querySelector('[data-component$="_info_values_info_title"]')).toBeInTheDocument();
  });

  it("nests the message slot and hero trailing switch under their actual owner paths", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    mount();

    const root = screen.getByTestId("detail");
    const slot = root.querySelector('[data-component$="_ribbon_message_field_slot"]') as HTMLElement;
    expect(slot).toBeInTheDocument();
    expect(slot.parentElement).toHaveAttribute("data-component", expect.stringMatching(/_ribbon_message_field$/));
    expect(slot.querySelector("input")?.getAttribute("data-component")).toBe(`${slot.getAttribute("data-component")}_input`);
    expect(root.querySelector('[data-component$="_ribbon_message_slot"]')).toBeNull();
    const trailing = root.querySelector('[data-component$="_hero_copy_trailing"]') as HTMLElement;
    expect(trailing).toBeInTheDocument();
    expect(root.querySelector('[data-component$="_ribbon_hero_trailing"]')).toBeNull();
    expect(trailing.querySelector('[data-component$="_hero_copy_trailing_switch_skeleton"]')).toBeInTheDocument();
    expect(trailing.closest('[data-component$="_hero_copy"]')).toBe(root.querySelector('[data-component$="_ribbon_hero_copy"]'));
    await act(async () => pending.resolve(ribbonA));
  });
});

describe("ribbon list switch with an unsaved detail draft", () => {
  it("shows the server-confirmed saved state, not the retained draft, after a list toggle", async () => {
    getRibbonConfig.mockResolvedValue(ribbonA);
    updateRibbonConfig.mockResolvedValue({ ...ribbonA, enabled: true });
    mount();

    const detailSwitch = await detail().findByRole("switch", { name: "리본 배너 활성화" });
    fireEvent.click(detailSwitch);
    expect(detailSwitch).not.toBeChecked();
    // The list reflects saved state while the draft is only unsaved detail state.
    const rowSwitch = list().getByRole("switch", { name: "리본 배너 활성화" });
    expect(rowSwitch).toBeChecked();
    // Saved-on config toggled from the list sends enabled:false with saved values, not draft values.
    fireEvent.click(rowSwitch);
    await waitFor(() => expect(updateRibbonConfig).toHaveBeenCalledTimes(1));
    expect(updateRibbonConfig.mock.calls[0][0]).toEqual({ ...ribbonA, enabled: false });
    await waitFor(() => expect(list().getByRole("switch", { name: "리본 배너 활성화" })).toBeChecked());
  });

  it("keeps the list ribbon trailing control one identical flex box from the skeleton to the switch", async () => {
    const pending = deferred<websiteApi.RibbonConfig>();
    getRibbonConfig.mockReturnValue(pending.promise);
    mount();

    const control = () => document.querySelector('[data-component$="_item-ribbon_trailing_control"]') as HTMLElement;
    const wrapper = () => control().firstElementChild as HTMLElement;
    const trailing = control();
    const inner = wrapper();
    expect(inner).toHaveClass("flex", "items-center");
    expect(inner.className).toContain("h-[calc(23.4px*var(--glint-ui-scale,1))]");
    const pendingClass = inner.className;

    await act(async () => pending.resolve(ribbonA));
    await waitFor(() => expect(list().getByRole("switch", { name: "리본 배너 활성화" })).toBeInTheDocument());
    expect(control()).toBe(trailing);
    expect(wrapper()).toBe(inner);
    expect(inner.className).toBe(pendingClass);
    expect(within(inner).getByRole("switch").className).toContain("h-[calc(23.4px*var(--v3-ui-scale,1))]");
  });
});
