/**
 * The review-step temp save ("문서 수정"): open the viewer's ⋮ menu and click 임시 저장.
 * Those two elements are the only things this gate ever clicks. The same viewer carries
 * 전송 (completes the contract) and 반려 (rejects it), so the menu button is checked before
 * it is clicked and the menu item is matched by its exact text. Anything unexpected ends
 * the run without a further click.
 */
import type { ElementHandle, Frame, Page } from "playwright-core";
import {
    EFORMSIGN_CLICK_TIMEOUT_MS,
    EFORMSIGN_GATE_POLL_MS,
    findVisibleLocator,
    throwIfEformsignErrorLatched,
} from "./eformsign-gate-utils";

export const EFORMSIGN_TEMP_SAVE_ITEM_TEXT = "임시 저장";
const VIEWER_FRAME_URL_PART = "view_service";
const DOCUMENT_FRAME_URL_PART = "view_iframe_pc";
// The ⋮ button has no known stable selector. It sits at the top right of the viewer frame,
// where the live run on 2026-12-29 clicked it (1245,22 in a 1280px wide page).
const MENU_BUTTON_POINT = { fromRight: 35, fromTop: 22 };
const MENU_BUTTON_MAX_SIZE = 80;
const MENU_BUTTON_TEXTS: ReadonlySet<string> = new Set(["", "⋮", "︙", "더보기", "메뉴"]);
const NEVER_CLICK_PATTERN = /전송|반려|거부|거절|완료|승인|삭제|취소|닫기|send|reject|decline|submit|approve|close/i;

export interface EformsignTempSaveGateTimings {
    loadTimeoutMs: number;
    /** Time the loaded viewer needs before the prefilled values are part of what it saves. */
    settleMs: number;
    menuTimeoutMs: number;
}

const DEFAULT_TIMINGS: EformsignTempSaveGateTimings = {
    loadTimeoutMs: 70_000,
    settleMs: 9_000,
    menuTimeoutMs: 10_000,
};

export interface MenuButtonDescription {
    text: string;
    label: string;
    width: number;
    height: number;
}

export function isViewerMenuButton({ text, label, width, height }: MenuButtonDescription): boolean {
    return width > 0 && width <= MENU_BUTTON_MAX_SIZE
        && height > 0 && height <= MENU_BUTTON_MAX_SIZE
        && MENU_BUTTON_TEXTS.has(text)
        && !NEVER_CLICK_PATTERN.test(label);
}

async function poll<T>(
    page: Page,
    timeoutMs: number,
    attempt: () => Promise<T | null>,
): Promise<T | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        await throwIfEformsignErrorLatched(page);
        const value = await attempt();
        if (value !== null || Date.now() >= deadline) return value;
        await page.waitForTimeout(EFORMSIGN_GATE_POLL_MS);
    }
}

async function findMenuButton(viewer: Frame): Promise<ElementHandle<Element> | null> {
    const handle = await viewer.evaluateHandle((point) => {
        const hit = document.elementFromPoint(window.innerWidth - point.fromRight, point.fromTop);
        return hit?.closest("button, a, [role=button]") ?? hit;
    }, MENU_BUTTON_POINT);
    const element = handle.asElement() as ElementHandle<Element> | null;
    if (!element) return null;
    const description = await element.evaluate((node): MenuButtonDescription => {
        const box = node.getBoundingClientRect();
        return {
            text: ((node as HTMLElement).innerText ?? "").trim(),
            label: ["aria-label", "title", "value", "alt"]
                .map((name) => node.getAttribute(name) ?? "")
                .join(" "),
            width: box.width,
            height: box.height,
        };
    });
    return isViewerMenuButton(description) ? element : null;
}

/** `onSaveClick` runs right before 임시 저장 is clicked: from then on a save may have happened. */
export async function runEformsignTempSaveGates(
    page: Page,
    onSaveClick: () => void,
    timings: EformsignTempSaveGateTimings = DEFAULT_TIMINGS,
): Promise<void> {
    const viewer = await poll(page, timings.loadTimeoutMs, async () => {
        const frames = page.frames();
        const found = frames.find((frame) => frame.url().includes(VIEWER_FRAME_URL_PART));
        return found && frames.some((frame) => frame.url().includes(DOCUMENT_FRAME_URL_PART))
            ? found
            : null;
    });
    if (!viewer) throw new Error("eformsign temp save: the document viewer did not load");
    await page.waitForTimeout(timings.settleMs);

    const menuButton = await poll(page, timings.menuTimeoutMs, () => findMenuButton(viewer));
    if (!menuButton) throw new Error("eformsign temp save: the viewer menu button was not found");
    await menuButton.click({ timeout: EFORMSIGN_CLICK_TIMEOUT_MS });

    const items = viewer.getByText(EFORMSIGN_TEMP_SAVE_ITEM_TEXT, { exact: true });
    const saveItem = await poll(page, timings.menuTimeoutMs, () => findVisibleLocator(items));
    if (!saveItem) throw new Error("eformsign temp save: the menu did not offer 임시 저장");
    onSaveClick();
    await saveItem.click({ timeout: EFORMSIGN_CLICK_TIMEOUT_MS });
}
