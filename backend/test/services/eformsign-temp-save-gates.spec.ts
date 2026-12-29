/**
 * The review-step temp save must only ever click ⋮ and 임시 저장. The fake viewer below also
 * carries 전송 and 반려, and every click on the page is recorded.
 */
import {
    isViewerMenuButton,
    runEformsignTempSaveGates,
} from "infrastructure/automation/eformsign-temp-save-gates";

const TIMINGS = { loadTimeoutMs: 20, settleMs: 0, menuTimeoutMs: 20 };

interface FakeButton {
    name: string;
    text: string;
    attributes?: Record<string, string>;
    width?: number;
}

const MENU: FakeButton = { name: "⋮", text: "" };
const SEND: FakeButton = { name: "전송", text: "전송" };
const REJECT: FakeButton = { name: "반려", text: "반려" };

function fakeViewer(options: {
    atMenuPoint: FakeButton | null;
    menuItems?: string[];
    frameUrls?: string[];
}) {
    const clicks: string[] = [];
    const menuItems = options.menuItems ?? ["임시 저장", "반려"];
    let menuOpen = false;
    const element = (button: FakeButton) => ({
        click: jest.fn(async () => {
            clicks.push(button.name);
            menuOpen = true;
        }),
        evaluate: jest.fn(async (read: (node: unknown) => unknown) => read({
            innerText: button.text,
            getAttribute: (name: string) => button.attributes?.[name] ?? null,
            getBoundingClientRect: () => ({ width: button.width ?? 32, height: 32 }),
        })),
    });
    const items = (text: string) => {
        const matches = menuOpen ? menuItems.filter((item) => item === text) : [];
        return {
            count: async () => matches.length,
            nth: (index: number) => ({
                isVisible: async () => true,
                click: async () => { clicks.push(matches[index]!); },
            }),
        };
    };
    const viewerUrl = "https://vendor.invalid/eform/document/view_service.html";
    const getByText = jest.fn((text: string, config: { exact: boolean }) => {
        expect(config).toEqual({ exact: true });
        return items(text);
    });
    const viewer = {
        url: () => viewerUrl,
        evaluateHandle: jest.fn(async () => ({
            asElement: () => (options.atMenuPoint ? element(options.atMenuPoint) : null),
        })),
        getByText,
        getByRole: jest.fn(),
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
    it("clicks ⋮ and then 임시 저장, and nothing else", async () => {
        const { page, viewer, clicks } = fakeViewer({ atMenuPoint: MENU });
        const onSaveClick = jest.fn(() => expect(clicks).toEqual(["⋮"]));

        await runEformsignTempSaveGates(page, onSaveClick, TIMINGS);

        expect(clicks).toEqual(["⋮", "임시 저장"]);
        expect(onSaveClick).toHaveBeenCalledTimes(1);
        expect(viewer.getByText.mock.calls.map(([text]) => text)).toEqual(["임시 저장"]);
        expect(viewer.getByRole).not.toHaveBeenCalled();
        expect(viewer.locator).not.toHaveBeenCalled();
    });

    it.each([
        ["전송", SEND],
        ["반려", REJECT],
        ["an icon labelled 전송", { name: "send-icon", text: "", attributes: { "aria-label": "전송" } }],
        ["an icon titled 반려", { name: "reject-icon", text: "", attributes: { title: "반려" } }],
        ["a close icon", { name: "close", text: "", attributes: { "aria-label": "Close" } }],
        ["a whole toolbar", { name: "toolbar", text: "", width: 600 }],
        ["nothing", null],
    ])("clicks nothing when the menu position holds %s", async (_label, atMenuPoint) => {
        const { page, clicks } = fakeViewer({ atMenuPoint });
        const onSaveClick = jest.fn();

        await expect(runEformsignTempSaveGates(page, onSaveClick, TIMINGS)).rejects.toThrow("menu button");

        expect(clicks).toEqual([]);
        expect(onSaveClick).not.toHaveBeenCalled();
    });

    it("stops after ⋮ when the menu has no 임시 저장", async () => {
        const { page, clicks } = fakeViewer({ atMenuPoint: MENU, menuItems: ["전송", "반려", "임시 저장 안내"] });
        const onSaveClick = jest.fn();

        await expect(runEformsignTempSaveGates(page, onSaveClick, TIMINGS)).rejects.toThrow("임시 저장");

        expect(clicks).toEqual(["⋮"]);
        expect(onSaveClick).not.toHaveBeenCalled();
    });

    it("clicks nothing while the document has not loaded", async () => {
        const { page, clicks } = fakeViewer({
            atMenuPoint: MENU,
            frameUrls: ["https://vendor.invalid/eform/document/view_service.html"],
        });

        await expect(runEformsignTempSaveGates(page, jest.fn(), TIMINGS)).rejects.toThrow("did not load");

        expect(clicks).toEqual([]);
    });

    it("accepts only a small, unlabelled or menu-labelled button", () => {
        const button = { text: "", label: "", width: 32, height: 32 };

        expect(isViewerMenuButton(button)).toBe(true);
        expect(isViewerMenuButton({ ...button, text: "⋮" })).toBe(true);
        expect(isViewerMenuButton({ ...button, text: "완료" })).toBe(false);
        expect(isViewerMenuButton({ ...button, width: 0 })).toBe(false);
    });
});
