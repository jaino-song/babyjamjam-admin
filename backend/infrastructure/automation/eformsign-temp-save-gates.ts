/**
 * The review-step temp save ("문서 수정"): open the viewer's 추가 메뉴 and click 임시 저장.
 * Those two elements are the only things this gate ever clicks. The same viewer carries
 * 전송 (completes the contract) and 반려 (rejects it), so both elements are found by their
 * exact accessible name or text and must be the only visible match. Anything else ends the
 * run without a further click.
 */
import type { Locator, Page } from "playwright-core";
import {
    EFORMSIGN_CLICK_TIMEOUT_MS,
    EFORMSIGN_GATE_POLL_MS,
    throwIfEformsignErrorLatched,
} from "./eformsign-gate-utils";

export const EFORMSIGN_TEMP_SAVE_ITEM_TEXT = "임시 저장";
/** The viewer's ⋮ button, as the live viewer named it on 2026-12-29. */
export const EFORMSIGN_VIEWER_MENU_BUTTON_NAME = "추가 메뉴";
const VIEWER_FRAME_URL_PART = "view_service";
const DOCUMENT_FRAME_URL_PART = "view_iframe_pc";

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

async function visibleMatches(locator: Locator): Promise<Locator[]> {
    const count = await locator.count();
    const visible: Locator[] = [];
    for (let index = 0; index < count; index += 1) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible().catch(() => false)) visible.push(candidate);
    }
    return visible;
}

/** Waits for a visible match and refuses to choose when there is more than one. */
async function requireOnlyVisible(
    page: Page,
    locator: Locator,
    timeoutMs: number,
    what: string,
): Promise<Locator> {
    const matches = await poll(page, timeoutMs, async () => {
        const visible = await visibleMatches(locator);
        return visible.length > 0 ? visible : null;
    });
    if (!matches) throw new Error(`eformsign temp save: ${what} was not found`);
    if (matches.length > 1) throw new Error(`eformsign temp save: ${what} was visible more than once`);
    return matches[0]!;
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

    const menuButton = await requireOnlyVisible(
        page,
        viewer.getByRole("button", { name: EFORMSIGN_VIEWER_MENU_BUTTON_NAME, exact: true }),
        timings.menuTimeoutMs,
        "the viewer menu button",
    );
    await menuButton.click({ timeout: EFORMSIGN_CLICK_TIMEOUT_MS });

    const saveItem = await requireOnlyVisible(
        page,
        viewer.getByText(EFORMSIGN_TEMP_SAVE_ITEM_TEXT, { exact: true }),
        timings.menuTimeoutMs,
        EFORMSIGN_TEMP_SAVE_ITEM_TEXT,
    );
    onSaveClick();
    await saveItem.click({ timeout: EFORMSIGN_CLICK_TIMEOUT_MS });
}
