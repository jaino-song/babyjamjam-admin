/**
 * The review-step temp save must only ever click 추가 메뉴 and 임시 저장. The fake viewer below
 * carries the buttons the live viewer showed on 2026-12-29, both 전송 included, and every click
 * on the page is recorded.
 */
import { runEformsignTempSaveGates } from "infrastructure/automation/eformsign-temp-save-gates";

const TIMINGS = { loadTimeoutMs: 20, settleMs: 0, menuTimeoutMs: 20 };

/** `id` is what the click log records; `name` is the accessible name or text. */
interface FakeElement {
    id: string;
    name: string;
    visible?: boolean;
    /** No text or attributes of its own: the name comes from a nested `<img alt>`. */
    iconOnly?: boolean;
}

const MENU: FakeElement = { id: "menu", name: "추가 메뉴" };
const TOP_SEND: FakeElement = { id: "btn_unstructured_active", name: "전송" };
const GUIDE_SEND: FakeElement = { id: "guideBtn", name: "전송" };
const HIDDEN_SAVE: FakeElement = { id: "hidden-save", name: "임시 저장", visible: false };
const SAVE: FakeElement = { id: "save", name: "임시 저장" };
const REJECT: FakeElement = { id: "reject", name: "반려" };

function fakeViewer(options: {
    buttons?: FakeElement[];
    menuItems?: FakeElement[];
    frameUrls?: string[];
    /** What a lookup by screen position would land on at the top right. */
    atMenuPosition?: FakeElement;
} = {}) {
    const clicks: string[] = [];
    const buttons = options.buttons ?? [TOP_SEND, MENU, GUIDE_SEND];
    // The hidden match comes first, so "first match" is not good enough.
    const menuItems = options.menuItems ?? [HIDDEN_SAVE, SAVE, REJECT];
    const atMenuPosition = options.atMenuPosition ?? MENU;
    let menuOpen = false;

    const click = (element: FakeElement) => {
        clicks.push(element.id);
        if (element.name === MENU.name) menuOpen = true;
    };
    const locatorOf = (matches: () => FakeElement[]) => ({
        count: async () => matches().length,
        nth: (index: number) => ({
            isVisible: async () => matches()[index]?.visible ?? true,
            click: async () => click(matches()[index]!),
        }),
    });

    const viewerUrl = "https://vendor.invalid/eform/document/view_service.html";
    const viewer = {
        url: () => viewerUrl,
        getByRole: jest.fn((role: string, config: { name: string; exact: boolean }) => {
            expect(role).toBe("button");
            expect(config.exact).toBe(true);
            return locatorOf(() => buttons.filter((button) => button.name === config.name));
        }),
        getByText: jest.fn((text: string, config: { exact: boolean }) => {
            expect(config).toEqual({ exact: true });
            return locatorOf(() => (menuOpen ? menuItems.filter((item) => item.name === text) : []));
        }),
        // A lookup by screen position lands on the menu button, as it did live.
        evaluateHandle: jest.fn(async () => ({
            asElement: () => ({
                click: async () => click(atMenuPosition),
                evaluate: async (read: (node: unknown) => unknown) => read({
                    innerText: atMenuPosition.iconOnly ? "" : atMenuPosition.name,
                    getAttribute: (name: string) =>
                        name === "title" && !atMenuPosition.iconOnly ? atMenuPosition.name : null,
                    getBoundingClientRect: () => ({ width: 26, height: 26 }),
                }),
            }),
        })),
        locator: jest.fn(),
    };
    const frames = (options.frameUrls ?? [viewerUrl, "https://vendor.invalid/view_iframe_pc.html"])
        .map((url) => (url === viewerUrl ? viewer : { url: () => url }));
    const page = {
        frames: () => frames,
        evaluate: jest.fn().mockResolvedValue({ hasSuccess: false, hasError: false }),
        waitForTimeout: jest.fn(async () => new Promise((resolve) => setTimeout(resolve, 5))),
    };
    return { page: page as never, viewer, clicks };
}

describe("review-step temp save gates", () => {
    it("clicks 추가 메뉴 and then the visible 임시 저장, and nothing else", async () => {
        const { page, viewer, clicks } = fakeViewer();
        const onSaveClick = jest.fn(() => expect(clicks).toEqual(["menu"]));

        await runEformsignTempSaveGates(page, onSaveClick, TIMINGS);

        expect(clicks).toEqual(["menu", "save"]);
        expect(onSaveClick).toHaveBeenCalledTimes(1);
        expect(viewer.getByRole.mock.calls.every(([, config]) => config.name === "추가 메뉴")).toBe(true);
        expect(viewer.getByText.mock.calls.every(([text]) => text === "임시 저장")).toBe(true);
        expect(viewer.evaluateHandle).not.toHaveBeenCalled();
        expect(viewer.locator).not.toHaveBeenCalled();
    });

    it.each([
        ["is not there", [TOP_SEND, GUIDE_SEND], "was not found"],
        ["is hidden", [TOP_SEND, { ...MENU, visible: false }, GUIDE_SEND], "was not found"],
        ["only has a similar name", [TOP_SEND, { id: "other", name: "추가 메뉴 더보기" }], "was not found"],
        ["is visible more than once", [MENU, TOP_SEND, { ...MENU, id: "second-menu" }], "more than once"],
    ])("clicks nothing when the menu button %s", async (_label, buttons, reason) => {
        const { page, clicks } = fakeViewer({ buttons });
        const onSaveClick = jest.fn();

        await expect(runEformsignTempSaveGates(page, onSaveClick, TIMINGS))
            .rejects.toThrow(new RegExp(`menu button.*${reason}`));

        expect(clicks).toEqual([]);
        expect(onSaveClick).not.toHaveBeenCalled();
    });

    it.each([
        ["has no 임시 저장", [REJECT, { id: "note", name: "임시 저장 안내" }], "was not found"],
        ["only has a hidden 임시 저장", [HIDDEN_SAVE, REJECT], "was not found"],
        ["shows 임시 저장 more than once", [SAVE, { ...SAVE, id: "second-save" }], "more than once"],
    ])("stops after the menu button when the menu %s", async (_label, menuItems, reason) => {
        const { page, clicks } = fakeViewer({ menuItems });
        const onSaveClick = jest.fn();

        await expect(runEformsignTempSaveGates(page, onSaveClick, TIMINGS))
            .rejects.toThrow(new RegExp(`임시 저장.*${reason}`));

        expect(clicks).toEqual(["menu"]);
        expect(onSaveClick).not.toHaveBeenCalled();
    });

    // The same viewer completes and rejects contracts. An icon button at the top right carries
    // no text, so only its accessible name says what it does.
    describe.each([
        ["an icon-only 전송 button", { id: "icon-send", name: "전송", iconOnly: true }],
        ["an icon-only 반려 button", { id: "icon-reject", name: "반려", iconOnly: true }],
        ["btn_unstructured_process_request", { id: "btn_unstructured_process_request", name: "전송", iconOnly: true }],
        ["btn_unstructured_active", { id: "btn_unstructured_active", name: "전송", iconOnly: true }],
    ])("with %s at the top right", (_label, sender: FakeElement) => {
        it("saves without clicking it", async () => {
            const { page, clicks } = fakeViewer({
                buttons: [sender, MENU, GUIDE_SEND],
                atMenuPosition: sender,
            });

            await runEformsignTempSaveGates(page, jest.fn(), TIMINGS);

            expect(clicks).toEqual(["menu", "save"]);
        });

        it("clicks nothing when the menu button is not there", async () => {
            const { page, clicks } = fakeViewer({
                buttons: [sender, GUIDE_SEND],
                atMenuPosition: sender,
            });

            await expect(runEformsignTempSaveGates(page, jest.fn(), TIMINGS))
                .rejects.toThrow(/menu button was not found/);

            expect(clicks).toEqual([]);
        });
    });

    it("clicks nothing while the document has not loaded", async () => {
        const { page, clicks } = fakeViewer({
            frameUrls: ["https://vendor.invalid/eform/document/view_service.html"],
        });

        await expect(runEformsignTempSaveGates(page, jest.fn(), TIMINGS)).rejects.toThrow("did not load");

        expect(clicks).toEqual([]);
    });

    it("gives up on a viewer that never loads after 45 seconds by default", async () => {
        jest.useFakeTimers();
        try {
            const { page } = fakeViewer({
                frameUrls: ["https://vendor.invalid/eform/document/view_service.html"],
            });
            (page as { waitForTimeout: jest.Mock }).waitForTimeout.mockImplementation(async (ms: number) => {
                jest.advanceTimersByTime(ms);
            });
            const startedAt = Date.now();

            await expect(runEformsignTempSaveGates(page, jest.fn())).rejects.toThrow("did not load");

            expect(Date.now() - startedAt).toBeGreaterThanOrEqual(45_000);
            expect(Date.now() - startedAt).toBeLessThan(46_000);
        } finally {
            jest.useRealTimers();
        }
    });
});
