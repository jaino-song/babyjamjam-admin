import { Buffer } from "node:buffer";

import { expect, test, type Page, type Route, type TestInfo } from "@playwright/test";
import type { ServiceRecordScheduleProjection } from "@babyjamjam/shared/types/service-record";
import { moveServiceRecordSessionDate } from "@babyjamjam/shared/utils/service-record-schedule";

import { KR_BUILTIN_CALENDAR, KR_BUILTIN_HOLIDAYS } from "../src/lib/date/business-days";

const LOCAL_ORIGIN = "http://127.0.0.1:3107";
const CLIENT_ID = "42";
const CASE_ID = "case-phase6-42";
const DRAFT_ID = "draft-phase6-42";

const plannedDates = [
    "2026-07-01",
    "2026-07-02",
    "2026-07-03",
    "2026-07-06",
    "2026-07-07",
    "2026-07-08",
    "2026-07-09",
    "2026-07-10",
    "2026-07-13",
    "2026-07-14",
    "2026-07-15",
    "2026-07-16",
    "2026-07-20",
] as const;

const answers = {
    perineum: ["이상없음"],
    breast: ["이상없음"],
    excretion: ["이상없음"],
    sitzBath: "실시",
    meals_meal: "3",
    meals_snack: "1",
    temperature_temp: "36.5",
    sleep: "잘 잠",
    breastFeeding_count: "3",
    formulaFeeding_count: "2",
    formulaFeeding_ml: "90",
    stool: "정상변",
    bath: "실시",
    paymentConfirmed: true,
};

type SessionChange = {
    sessionIndex: number;
    serviceDate?: string;
    answers?: Record<string, unknown>;
    etcService?: string;
    notes?: string;
    paymentConfirmed?: boolean;
};

type Draft = {
    id: string;
    branchId: string;
    serviceRecordCaseId: string;
    sourceCaseVersion: number;
    sourceFingerprint: string;
    sourceSnapshot: Record<string, unknown>;
    changes: { header?: Record<string, string>; sessions?: SessionChange[] };
    draftVersion: number;
    status: "ACTIVE" | "DISCARDED";
    createdByUserId: string;
    updatedByUserId: string;
    discardedByUserId: string | null;
    createdAt: string;
    updatedAt: string;
    discardedAt: string | null;
};

type DraftState = {
    draft: Draft | null;
    sourceChanged: boolean;
    sourceCaseVersion: number;
    sourceFingerprint: string;
};

type DateMove = { sessionIndex: number; toDate: string; shiftFollowing?: boolean };

type DraftUpdate = {
    expectedDraftVersion?: number;
    changes?: Draft["changes"];
    dateMove?: DateMove;
    dateMoves?: DateMove[];
};

/**
 * How the next confirm request fails (it fails once, then confirms normally):
 * - "closed-by-other-tab": 409 without a blockingOperation; the server draft is
 *   gone but the case source is unchanged.
 * - "source-changed": 409 without a blockingOperation; the case moved on (new
 *   version and fingerprint), so the editor must refresh.
 * - "contract_period" / "receipt_refresh": 409 carrying a blockingOperation.
 */
type ConfirmConflict = "closed-by-other-tab" | "source-changed" | "contract_period" | "receipt_refresh";

type MockOptions = {
    initialDraft?: DraftState;
    confirmConflict?: ConfirmConflict;
    generationFailure?: boolean;
};

type MockEvidence = {
    state: DraftState;
    requests: Array<{ method: string; pathname: string; body: unknown }>;
    unsafeRequests: string[];
    unhandledApiRequests: string[];
    /** Draft writes in the order they were sent: start, update, preview, confirm, discard. */
    writeSteps: () => string[];
    /** Another admin confirmed the case: announce `caseVersion` on the event stream, then serve it to later reads. */
    announceCaseChange: (caseVersion: number) => Promise<void>;
    assertSafe: () => void;
};

const CONFIRMED_AT = "2026-09-09T01:02:03.000Z";
const CONFIRMED_FINGERPRINT = "phase6-confirmed-fingerprint";
const EVENTS_PATHNAME = "/api/admin/service-records/events";

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function stableValue(value: unknown): string | undefined {
    if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
    if (value !== null && typeof value === "object") {
        return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stableValue(item)}`).join(",")}}`;
    }
    return JSON.stringify(value);
}

function makeSession(sessionIndex: number, serviceDate: string): Record<string, unknown> {
    return {
        sessionIndex,
        serviceDate,
        locked: sessionIndex === 1,
        submittedAt: sessionIndex === 1 ? "2026-07-01T12:00:00.000Z" : null,
        updatedAt: "2026-07-01T00:00:00.000Z",
        answers: clone(answers),
        etcService: "",
        notes: "",
        paymentConfirmed: true,
        hasMomApproval: sessionIndex === 1,
        employeeId: 501,
        employeeName: "김제공",
        formVersion: 1,
        ...(sessionIndex === 1
            ? {
                clientSignature: "data:image/png;base64,phase6-signature",
                clientSignedAt: "2026-07-01T12:00:00.000Z",
            }
            : {}),
    };
}

function makeOverview(): Record<string, unknown> {
    const header = {
        momName: "김산모",
        momBirth: "900101",
        babyName: "김아기",
        babyBirth: "260614",
        deliveryType: "자연분만",
        babyWeight: "3.2",
        createdAt: "2026-06-30T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z",
    };
    const sessions = plannedDates.map((serviceDate, index) => makeSession(index + 1, serviceDate));
    return {
        record: {
            id: CASE_ID,
            status: "IN_PROGRESS",
            startDate: plannedDates[0],
            endDate: "2026-07-31",
            totalSessions: plannedDates.length,
            completedAt: null,
            finalizationDueAt: null,
            finalizedAt: null,
            documentsCompletedAt: null,
            lastError: null,
            header,
            sessions,
            signatureDocs: [],
        },
        assignments: [],
        scheduleProjection: {
            entries: plannedDates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: "assignment-phase6",
                scheduleId: 601,
                employeeId: 501,
                provenanceVersion: "projection-phase6-1",
            })),
            blockingReasons: [],
        },
    };
}

function makeDraftState(
    changes: Draft["changes"] = {},
    draftVersion = 1,
): DraftState {
    const now = "2026-09-09T00:00:00.000Z";
    return {
        draft: {
            id: DRAFT_ID,
            branchId: "branch-phase6",
            serviceRecordCaseId: CASE_ID,
            sourceCaseVersion: 7,
            sourceFingerprint: "phase6-source-fingerprint",
            sourceSnapshot: {},
            changes: clone(changes),
            draftVersion,
            status: "ACTIVE",
            createdByUserId: "admin-phase6",
            updatedByUserId: "admin-phase6",
            discardedByUserId: null,
            createdAt: now,
            updatedAt: now,
            discardedAt: null,
        },
        sourceChanged: false,
        sourceCaseVersion: 7,
        sourceFingerprint: "phase6-source-fingerprint",
    };
}

/** The server holds no draft: what a case with no earlier edit session reports. */
function makeEmptyDraftState(): DraftState {
    return {
        draft: null,
        sourceChanged: false,
        sourceCaseVersion: 7,
        sourceFingerprint: "phase6-source-fingerprint",
    };
}

function mergeChanges(
    current: Draft["changes"],
    incoming: Draft["changes"],
    dateMove?: DateMove,
): Draft["changes"] {
    const byIndex = new Map<number, SessionChange>();
    for (const session of [...(current.sessions ?? []), ...(incoming.sessions ?? [])]) {
        const content = clone(session);
        if (dateMove) delete content.serviceDate;
        const previous = byIndex.get(session.sessionIndex);
        byIndex.set(session.sessionIndex, {
            ...(previous ?? { sessionIndex: session.sessionIndex }),
            ...content,
        });
    }
    if (dateMove) {
        const previousDates = new Map(
            (current.sessions ?? [])
                .filter((session) => typeof session.serviceDate === "string")
                .map((session) => [session.sessionIndex, session.serviceDate as string]),
        );
        const effective = plannedDates.map((serviceDate, index) => ({
            sessionIndex: index + 1,
            serviceDate: previousDates.get(index + 1) ?? serviceDate,
            originalDate: serviceDate,
            assignmentId: "assignment-phase6",
            scheduleId: 601,
            employeeId: 501,
            provenanceVersion: "projection-phase6-1",
        }));
        const shifted = moveServiceRecordSessionDate(
            effective,
            dateMove.sessionIndex,
            dateMove.toDate,
            dateMove.shiftFollowing ?? true,
            KR_BUILTIN_CALENDAR,
        );
        for (const entry of shifted.entries) {
            if (
                entry.sessionIndex >= dateMove.sessionIndex
                || previousDates.has(entry.sessionIndex)
                || entry.serviceDate !== plannedDates[entry.sessionIndex - 1]
            ) {
                byIndex.set(entry.sessionIndex, {
                    ...(byIndex.get(entry.sessionIndex) ?? { sessionIndex: entry.sessionIndex }),
                    serviceDate: entry.serviceDate,
                });
            }
        }
    }
    const sessions = [...byIndex.values()].sort((left, right) => left.sessionIndex - right.sessionIndex);
    return {
        ...(current.header || incoming.header
            ? { header: { ...(current.header ?? {}), ...(incoming.header ?? {}) } }
            : {}),
        ...(sessions.length > 0 ? { sessions } : {}),
    };
}

/**
 * Mirrors AdminServiceRecordEditService.updateDraft (:678-690) and the date-move
 * branch of normalizeServiceRecordEditChanges (policy.ts :1952-2014).
 * Both content inputs omit serviceDate; only stored overrides feed each move.
 * This mock does not model server validation/rejection responses (date window,
 * business-day, ordering, DATE_MOVE_REQUIRED); the shared helper still validates.
 */
function foldDraftUpdate(changes: Draft["changes"], patch: DraftUpdate): Draft["changes"] {
    let folded = changes;
    for (const [index, move] of (patch.dateMoves ?? [patch.dateMove]).entries()) {
        folded = mergeChanges(folded, index === 0 ? patch.changes ?? {} : {}, move);
    }
    return folded;
}

function previewFor(state: DraftState): Record<string, unknown> {
    const dateOverrides = new Map(
        (state.draft?.changes.sessions ?? [])
            .filter((session) => typeof session.serviceDate === "string")
            .map((session) => [session.sessionIndex, session.serviceDate as string]),
    );
    const before = plannedDates.map((serviceDate, index) => ({
        sessionIndex: index + 1,
        serviceDate,
        originalDate: serviceDate,
        assignmentId: "assignment-phase6",
        scheduleId: 601,
        employeeId: 501,
        provenanceVersion: "projection-phase6-1",
    }));
    const after = before.map((session) => ({
        ...session,
        serviceDate: dateOverrides.get(session.sessionIndex) ?? session.serviceDate,
    }));
    const changedSessionIndexes = new Set<number>();
    for (const change of state.draft?.changes.sessions ?? []) {
        const sourceSession = makeSession(change.sessionIndex, plannedDates[change.sessionIndex - 1]);
        for (const [key, value] of Object.entries(change)) {
            if (key === "sessionIndex" || key === "serviceDate") continue;
            // Mirrors mergeSparseAnswers: undefined keeps the source; objects merge
            // shallowly, including null values; non-object patches replace it.
            if (key === "answers" && value === undefined) continue;
            const effectiveValue = key === "answers" && value !== null && typeof value === "object" && !Array.isArray(value)
                ? { ...(sourceSession.answers as Record<string, unknown>), ...value }
                : value;
            if (stableValue(sourceSession[key]) !== stableValue(effectiveValue)) {
                changedSessionIndexes.add(change.sessionIndex);
                break;
            }
        }
    }
    for (const entry of after) {
        if (entry.serviceDate !== plannedDates[entry.sessionIndex - 1]) changedSessionIndexes.add(entry.sessionIndex);
    }
    return {
        previewId: "preview-phase6-1",
        draftId: DRAFT_ID,
        draftVersion: state.draft?.draftVersion ?? 1,
        sourceCaseVersion: 7,
        sourceFingerprint: "phase6-source-fingerprint",
        requiredSessionCount: plannedDates.length,
        calendarVersion: "kr-2026",
        before: { startDate: plannedDates[0], endDate: plannedDates[plannedDates.length - 1], sessions: before },
        after: { startDate: plannedDates[0], endDate: "2026-08-10", sessions: after },
        provenance: [{
            assignmentId: "assignment-phase6",
            scheduleId: 601,
            employeeId: 501,
            startDate: "2026-07-01",
            endDate: "2026-08-10",
            provenanceVersion: "projection-phase6-1",
        }],
        contentChanges: {
            headerChanged: Boolean(state.draft?.changes.header),
            changedSessionIndexes: [...changedSessionIndexes].sort((left, right) => left - right),
        },
        impactedAssignments: ["assignment-phase6"],
        impactedAssignmentDetails: [
            { assignmentId: "assignment-phase6", employeeName: "관리사", startDate: "2026-08-03", endDate: "2026-08-10" },
        ],
        blockingReasons: [],
        signatureMetadata: {
            treatment: "preserve_existing",
            evidence: "observed",
            sessions: [{
                sessionIndex: 1,
                hasSignature: true,
                signedAt: "2026-07-01T12:00:00.000Z",
                submittedAt: "2026-07-01T12:00:00.000Z",
            }],
        },
        documentScope: {
            evidence: "observed",
            serviceRecordSnapshot: { documentIds: ["record-doc-phase6"], snapshotVersion: 1, chunks: [] },
            currentRevision: { id: null, revisionNumber: null, formVersion: null },
            form: { version: 1 },
            contract: { currentDocumentId: "contract-doc-phase6", stage: "in_progress" },
        },
    };
}

function confirmResponse(state: DraftState, generationFailure: boolean): Record<string, unknown> {
    return {
        status: "confirmed",
        caseId: CASE_ID,
        clientId: Number(CLIENT_ID),
        draftId: DRAFT_ID,
        draftVersion: state.draft?.draftVersion ?? 1,
        caseVersion: 8,
        revisionId: "revision-phase6-1",
        revisionNumber: 1,
        documentStatus: generationFailure ? "capability_unverified" : "waiting_for_completion",
        confirmedAt: CONFIRMED_AT,
    };
}

function json(route: Route, status: number, body: unknown): Promise<void> {
    return route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
    });
}

async function installMocks(page: Page, options: MockOptions = {}): Promise<MockEvidence> {
    const state = clone(options.initialDraft ?? makeEmptyDraftState());
    const requests: MockEvidence["requests"] = [];
    const unsafeRequests: string[] = [];
    const unhandledApiRequests: string[] = [];
    let confirmConflict = options.confirmConflict ?? null;
    const generationFailure = options.generationFailure === true;
    let previewSequence = 0;
    // The app keeps one EventSource open; its request stays pending until a test announces a case change.
    const heldEventStreams: Route[] = [];
    let confirmedChanges: Draft["changes"] = {};
    let adminEditConfirmedAtBySession: Array<{ sessionIndex: number; confirmedAt: string }> = [];

    page.on("request", (request) => {
        const url = new URL(request.url());
        if (
            url.origin !== LOCAL_ORIGIN
            || url.pathname === "/api/auth/login"
            || /eformsign|vendor|external/i.test(url.hostname + url.pathname)
        ) {
            unsafeRequests.push(request.url());
        }
    });

    // This guard is registered first; the API handler below is registered
    // later so Playwright gives known fixtures precedence. Any unknown API or
    // non-loopback request is aborted and recorded as a test failure.
    await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== LOCAL_ORIGIN || url.pathname.startsWith("/api/")) {
            return route.abort();
        }
        return route.continue();
    });

    await page.route("**/api/**", async (route) => {
        const request = route.request();
        const method = request.method();
        const url = new URL(request.url());
        const pathname = url.pathname;
        let body: unknown = undefined;
        try {
            body = request.postDataJSON();
        } catch {
            body = undefined;
        }
        requests.push({ method, pathname, body });

        if (pathname === "/api/auth/me" && method === "GET") {
            return json(route, 200, {
                id: "e2e-user",
                name: "Phase6 관리자",
                email: "phase6@example.test",
                role: "admin",
                branchId: "branch-phase6",
                branchName: "Phase6 격리 지점",
            });
        }
        if (pathname === "/api/auth/session" && method === "GET") {
            return json(route, 200, { user: { id: "e2e-user", role: "admin" } });
        }
        if (pathname === "/api/auth/refresh" && method === "POST") {
            return json(route, 200, { ok: true });
        }
        if (pathname === `/api/admin/service-records/client/${CLIENT_ID}/editor` && method === "GET") {
            const overview: Record<string, unknown> = { ...makeOverview(), adminEditConfirmedAtBySession };
            const record = overview.record as { sessions: Record<string, unknown>[] };
            record.sessions = record.sessions.map((session) => {
                const change = confirmedChanges.sessions?.find((entry) => entry.sessionIndex === session.sessionIndex);
                return change ? { ...session, ...change, answers: { ...(session.answers as object), ...change.answers } } : session;
            });
            return json(route, 200, overview);
        }
        if (pathname === EVENTS_PATHNAME && method === "GET") {
            heldEventStreams.push(route);
            return;
        }
        if (pathname === `/api/admin/service-records/client/${CLIENT_ID}/draft` && method === "GET") {
            return json(route, 200, state);
        }
        if (pathname === `/api/admin/service-records/client/${CLIENT_ID}/draft` && method === "POST") {
            const requestedChanges = (body as { changes?: Draft["changes"] } | undefined)?.changes ?? {};
            const next = makeDraftState(requestedChanges, 1);
            state.draft = next.draft;
            state.sourceChanged = next.sourceChanged;
            state.sourceCaseVersion = next.sourceCaseVersion;
            state.sourceFingerprint = next.sourceFingerprint;
            return json(route, 201, state);
        }
        if (pathname === `/api/admin/service-records/drafts/${DRAFT_ID}` && method === "PATCH") {
            if (!state.draft) return json(route, 404, { code: "DRAFT_NOT_FOUND" });
            const patch = (body ?? {}) as DraftUpdate;
            if (patch.expectedDraftVersion !== state.draft.draftVersion) {
                return json(route, 409, {
                    code: "SERVICE_RECORD_EDIT_DRAFT_CONFLICT",
                    latestDraft: state.draft,
                    sourceChanged: state.sourceChanged,
                });
            }
            state.draft.changes = foldDraftUpdate(state.draft.changes, patch);
            state.draft.draftVersion += 1;
            state.draft.updatedAt = "2026-09-09T01:03:00.000Z";
            return json(route, 200, state);
        }
        if (pathname === `/api/admin/service-records/drafts/${DRAFT_ID}/preview` && method === "POST") {
            if (!state.draft) return json(route, 404, { code: "DRAFT_NOT_FOUND" });
            previewSequence += 1;
            return json(route, 200, { ...previewFor(state), previewId: `preview-phase6-${previewSequence}` });
        }
        if (pathname === `/api/admin/service-records/drafts/${DRAFT_ID}/discard` && method === "POST") {
            state.draft = null;
            return json(route, 200, state);
        }
        if (pathname === `/api/admin/service-records/drafts/${DRAFT_ID}/confirm` && method === "POST") {
            if (confirmConflict) {
                const conflict = confirmConflict;
                confirmConflict = null;
                if (conflict === "contract_period" || conflict === "receipt_refresh") {
                    return json(route, 409, {
                        code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
                        blockingOperation: { operation: conflict, status: "RUNNING", lastErrorCode: null },
                    });
                }
                // Either way the server no longer has this draft open.
                state.draft = null;
                if (conflict === "source-changed") {
                    state.sourceCaseVersion = 8;
                    state.sourceFingerprint = CONFIRMED_FINGERPRINT;
                }
                return json(route, 409, { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" });
            }
            if (!state.draft) return json(route, 404, { code: "DRAFT_NOT_FOUND" });
            const result = confirmResponse(state, generationFailure);
            confirmedChanges = clone(state.draft.changes);
            adminEditConfirmedAtBySession = [{ sessionIndex: 1, confirmedAt: CONFIRMED_AT }];
            state.draft = null;
            state.sourceCaseVersion = 8;
            state.sourceFingerprint = CONFIRMED_FINGERPRINT;
            return json(route, 200, result);
        }
        unhandledApiRequests.push(`${method} ${pathname}`);
        return route.abort();
    });

    // Branch holiday calendar for the apps' business-day maths (built-in list, no branch changes).
    await page.route("**/api/branches/*/holidays**", async (route) => {
        const year = Number(new URL(route.request().url()).searchParams.get("year"));
        const holidays = KR_BUILTIN_HOLIDAYS
            .filter((date) => date.startsWith(`${year}-`))
            .map((date) => ({ date, name: "공휴일", source: "builtin", excluded: false, overrideId: null }));
        return json(route, 200, { year, revision: 1, supported: holidays.length > 0, synced: true, lastSyncedAt: null, holidays, inactiveOverrides: [] });
    });

    const evidence: MockEvidence = {
        state,
        requests,
        unsafeRequests,
        unhandledApiRequests,
        writeSteps: () => requests
            .filter((request) => request.method !== "GET")
            .map((request) => {
                if (request.pathname.endsWith("/preview")) return "preview";
                if (request.pathname.endsWith("/confirm")) return "confirm";
                if (request.pathname.endsWith("/discard")) return "discard";
                if (request.method === "POST" && request.pathname.endsWith("/draft")) return "start";
                if (request.method === "PATCH") return "update";
                return `${request.method} ${request.pathname}`;
            }),
        announceCaseChange: async (caseVersion) => {
            const draftReads = () => requests.filter((request) => request.method === "GET" && request.pathname.endsWith("/draft")).length;
            const readsBefore = draftReads();
            await expect.poll(() => heldEventStreams.length, { message: "the editor opens the case event stream" }).toBeGreaterThan(0);
            // The server still reports the old version while the stream opens, so the editor's catch-up read
            // on open finds nothing new and only the `case-changed` event itself can raise the refresh modal.
            // A development double-mount leaves one closed stream in the list; fulfilling it throws and is skipped.
            for (const stream of heldEventStreams.splice(0)) {
                await stream.fulfill({
                    status: 200,
                    contentType: "text/event-stream",
                    headers: { "cache-control": "no-cache" },
                    body: `event: case-changed\ndata: ${JSON.stringify({ caseId: CASE_ID, caseVersion })}\n\n`,
                }).catch(() => undefined);
            }
            // The catch-up read is answered the moment it arrives; only later reads see the new version.
            await expect.poll(draftReads, { message: "the editor catches up when the stream opens" }).toBeGreaterThan(readsBefore);
            state.sourceCaseVersion = caseVersion;
            state.sourceFingerprint = CONFIRMED_FINGERPRINT;
        },
        assertSafe: () => {
            expect(unhandledApiRequests, "unexpected API route").toEqual([]);
            expect(unsafeRequests, "live auth/vendor/external request").toEqual([]);
        },
    };
    return evidence;
}

async function enableLocalAdminAuth(page: Page): Promise<void> {
    const tokenPayload = Buffer.from(JSON.stringify({
        exp: 4_102_444_800,
        sub: "e2e-user",
        sid: "phase6-session",
        type: "access",
        branchId: "branch-phase6",
        role: "admin",
    })).toString("base64url");
    const authToken = `eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.${tokenPayload}.phase6`;
    await page.context().addCookies([
        { name: "auth_token", value: authToken, url: LOCAL_ORIGIN, sameSite: "Lax" },
        { name: "e2e_auth", value: "1", url: LOCAL_ORIGIN, sameSite: "Lax" },
    ]);
    await page.addInitScript(() => {
        window.sessionStorage.clear();
    });
}

async function openEditor(page: Page): Promise<void> {
    await page.goto(`/service-record-admin/${CLIENT_ID}`, { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-component="desktop_service-record-admin_wizard"]')).toBeVisible();
    await expect(page.locator('[data-slot="day"]')).toHaveCount(plannedDates.length);
}

async function openDay(page: Page, sessionIndex: number): Promise<void> {
    await page.locator('[data-slot="day"]').nth(sessionIndex - 1).click();
    await expect(page.locator('[data-component="desktop_service-record-admin_wizard_body_day-title"]')).toHaveText(`${sessionIndex}회차 기록`);
}


async function goToServicePage(page: Page): Promise<void> {
    await page.locator('[data-slot="review"] [data-slot="sec-edit"]').nth(2).click();
}

async function applyDateMove(page: Page, dayAccessibleName: string): Promise<void> {
    await page.getByRole("button", { name: "제공일 수정", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "1회차 서비스 제공일 수정" });
    await dialog.getByRole("button", { name: dayAccessibleName, exact: true }).click();
    await dialog.getByRole("button", { name: "선택", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).toHaveCount(0);
}

const REFRESH_MODAL_TITLE = "새로운 수정 사항이 있어서 새로고침이 필요해요";
const PREVIEW_TITLE = "수정 내용 확인";
const CLOSED_DRAFT_MESSAGE = "다른 화면에서 수정 확정을 시작해서 이 확인이 취소되었어요. 수정 확정을 다시 눌러 주세요.";

/** From an open day screen: change the service note and keep it with 수정 확인 (browser only). */
async function editNoteAndAccept(page: Page, note: string): Promise<void> {
    await goToServicePage(page);
    await page.getByRole("textbox", { name: "특이사항 (필요 시 기재)", exact: true }).fill(note);
    await page.getByRole("button", { name: "다음" }).click();
    await page.getByRole("button", { name: "수정 확인", exact: true }).click();
    await expect(page.locator('[data-slot="day"]')).toHaveCount(plannedDates.length);
    await expect(page.locator('[data-slot="day"]').first()).toContainText("수정중");
}

async function stageNote(page: Page, note: string): Promise<void> {
    await openDay(page, 1);
    await editNoteAndAccept(page, note);
}

function commitButton(page: Page) {
    return page.locator('[data-component$="_body_overview-commit_confirm"]');
}

/** 수정 확정 on the overview: starts the server draft and opens its preview. */
async function startCommit(page: Page) {
    await commitButton(page).click();
    const preview = page.getByRole("dialog", { name: PREVIEW_TITLE });
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-side", "bottom");
    await expect(preview.getByRole("button", { name: "수정 확정", exact: true })).toBeEnabled();
    return preview;
}

test.beforeEach(async ({ page }) => {
    await enableLocalAdminAuth(page);
});

const DECEMBER_CASE_ID = "eae25b1f-5f44-4aa2-95d8-827847ee95df";
const DECEMBER_TOTAL_SESSIONS = 40;
const MISSING_DATE = "2026-12-15";
const MISSING_SESSION_INDEX = 7;
const DECEMBER_SOURCE_VERSION = 5;
const DECEMBER_PREVIEW_FINGERPRINT = "december-insertion-preview";
const DECEMBER_SIGNATURE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lTkAAAAASUVORK5CYII=";
// The isolated Next server compiles the editor on its first navigation.
const DECEMBER_BROWSER_TIMEOUT = 120_000;
const DECEMBER_EDITOR = `/service-record-admin/${CLIENT_ID}?caseId=${DECEMBER_CASE_ID}`;
const DECEMBER_API = `/api/admin/service-records/client/${CLIENT_ID}`;
const INSERTION_API = `${DECEMBER_API}/cases/${DECEMBER_CASE_ID}/missing-session`;
const PREVIEW_INSERTION = { serviceDate: MISSING_DATE, expectedVersion: DECEMBER_SOURCE_VERSION, confirm: false };
const CONFIRM_INSERTION = { ...PREVIEW_INSERTION, confirm: true, fingerprint: DECEMBER_PREVIEW_FINGERPRINT };
const DECEMBER_MOVES = [16, 17, 18, 21, 22, 23].map((day, index) => ({
    serviceDate: `2026-12-${day}`, from: 7 + index, to: 8 + index,
}));

async function installDecemberInsertionMocks(page: Page) {
    const evidence = await installMocks(page);
    const base = makeOverview();
    const submitted = [7, 8, 9, 10, 11, 14, 16, 17, 18, 21, 22, 23].map((day, index) => {
        const serviceDate = `2026-12-${String(day).padStart(2, "0")}`;
        return {
            ...makeSession(index + 1, serviceDate),
            id: `december-session-${index + 1}`,
            sessionIndex: index + 1,
            serviceDate,
            locked: true,
            submittedAt: `${serviceDate}T06:15:00.000Z`,
            updatedAt: `${serviceDate}T06:15:00.000Z`,
            clientSignature: DECEMBER_SIGNATURE,
            clientSignedAt: `${serviceDate}T06:10:00.000Z`,
            hasMomApproval: true,
            notes: `제공 기록 ${day}일`,
        };
    });
    const inserted = {
        ...makeSession(MISSING_SESSION_INDEX, MISSING_DATE),
        id: "december-inserted-session",
        serviceDate: MISSING_DATE,
        updatedAt: "2026-12-24T00:00:00.000Z",
        answers: {},
        paymentConfirmed: false,
        clientSignature: null,
        clientSignedAt: null,
    };
    const preview = {
        caseId: DECEMBER_CASE_ID, serviceDate: MISSING_DATE, sessionIndex: MISSING_SESSION_INDEX,
        fingerprint: DECEMBER_PREVIEW_FINGERPRINT, moves: DECEMBER_MOVES,
    };
    const lastSubmittedDate = submitted[submitted.length - 1].serviceDate;
    let confirmed = false;

    await page.route((url) => url.origin === LOCAL_ORIGIN && url.pathname === "/monitoring", (route) => route.abort());
    await page.route(
        (url) => url.origin === LOCAL_ORIGIN && [`${DECEMBER_API}/editor`, `${DECEMBER_API}/draft`].includes(url.pathname),
        async (route) => {
            const request = route.request();
            if (request.method() !== "GET") return route.fallback();
            const url = new URL(request.url());
            expect(url.searchParams.getAll("caseId")).toEqual([DECEMBER_CASE_ID]);
            if (url.pathname.endsWith("/draft")) {
                return json(route, 200, {
                    ...evidence.state,
                    sourceCaseVersion: confirmed ? DECEMBER_SOURCE_VERSION + 1 : DECEMBER_SOURCE_VERSION,
                    sourceFingerprint: confirmed ? "december-inserted" : "december-original",
                });
            }
            const sessions = confirmed ? [
                ...submitted.slice(0, MISSING_SESSION_INDEX - 1),
                inserted,
                ...submitted.slice(MISSING_SESSION_INDEX - 1).map((session) => ({
                    ...session, sessionIndex: session.sessionIndex + 1,
                })),
            ] : submitted;
            const scheduleProjection: ServiceRecordScheduleProjection = {
                entries: Array.from({ length: DECEMBER_TOTAL_SESSIONS }, (_, index) => {
                    const serviceDate = sessions[index]?.serviceDate
                        ?? KR_BUILTIN_CALENDAR.addBusinessDays(lastSubmittedDate, index + 1 - sessions.length);
                    return {
                        sessionIndex: index + 1,
                        serviceDate,
                        originalDate: serviceDate,
                        assignmentId: "assignment-december",
                        scheduleId: 601,
                        employeeId: 501,
                        provenanceVersion: "projection-december-1",
                    };
                }),
                blockingReasons: [],
            };
            return json(route, 200, {
                ...base,
                scheduleProjection,
                record: {
                    ...(base.record as object),
                    id: DECEMBER_CASE_ID,
                    startDate: "2026-12-07",
                    endDate: "2027-02-03",
                    totalSessions: DECEMBER_TOTAL_SESSIONS,
                    sessions,
                },
            });
        },
    );
    await page.route(`${LOCAL_ORIGIN}${INSERTION_API}`, async (route) => {
        const request = route.request();
        const method = request.method();
        const body: unknown = request.postDataJSON();
        evidence.requests.push({ method, pathname: INSERTION_API, body });
        if (method === "GET") {
            return json(route, 200, {
                caseId: DECEMBER_CASE_ID, expectedVersion: DECEMBER_SOURCE_VERSION,
                eligibleDates: [MISSING_DATE], totalSessions: DECEMBER_TOTAL_SESSIONS,
                sessions: submitted.map(({ serviceDate, sessionIndex, locked }) => ({ serviceDate, sessionIndex, locked })),
                history: [],
            });
        }
        expect(method).toBe("POST");
        if (stableValue(body) === stableValue(PREVIEW_INSERTION)) return json(route, 200, preview);
        expect(body).toEqual(CONFIRM_INSERTION);
        confirmed = true;
        return json(route, 200, preview);
    });
    return evidence;
}

async function openDecemberInsertionPreview(page: Page, requests: MockEvidence["requests"]) {
    await page.goto(DECEMBER_EDITOR, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "누락 회차 삽입", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "누락 회차 삽입", exact: true });
    const review = picker.getByRole("button", { name: "변경 내용 확인", exact: true });
    await expect(review).toBeDisabled();
    await expect(picker.getByRole("button", { name: /^12\/16.*#7 제출완료$/ })).toBeDisabled();
    await picker.getByRole("button", { name: /^12\/15.*삽입 가능$/ }).click();
    expect(requests.filter(({ method }) => method !== "GET")).toEqual([]);
    await review.click();
    const preview = page.getByRole("dialog", { name: "누락된 회차를 삽입할까요?", exact: true });
    await expect(preview.getByRole("table", { name: "회차 번호 변경" })).toBeVisible();
    return preview;
}

test("missing-session insertion shows six December moves before explicit confirmation", async ({ page }) => {
    test.setTimeout(DECEMBER_BROWSER_TIMEOUT);
    const evidence = await installDecemberInsertionMocks(page);
    const preview = await openDecemberInsertionPreview(page, evidence.requests);
    const rows = preview.getByRole("table", { name: "회차 번호 변경" }).getByRole("row");
    await expect(rows).toHaveCount(8);
    await expect(rows.nth(1).getByRole("cell")).toHaveText(["12월 15일(화)", "—", "", /^7회차\s*미제출$/]);
    for (const [index, { serviceDate, from, to }] of DECEMBER_MOVES.entries()) {
        const row = rows.nth(index + 2);
        await expect(row).toBeVisible();
        await expect(row.getByRole("cell")).toHaveText([
            new RegExp(`^12월 ${serviceDate.slice(-2)}일`), `${from}회차`, "", `${to}회차`,
        ]);
    }
    await expect(preview.getByText(/계약 회차는 총 40회로 동일합니다/)).toBeVisible();
    const mutations = () => evidence.requests.filter(({ method }) => method !== "GET");
    expect(mutations()).toEqual([{ method: "POST", pathname: INSERTION_API, body: PREVIEW_INSERTION }]);
    await preview.getByRole("button", { name: "삽입하기", exact: true }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: /12월 15일.*7회차를 삽입했어요/ })).toBeVisible();
    expect(mutations()).toEqual([
        { method: "POST", pathname: INSERTION_API, body: PREVIEW_INSERTION },
        { method: "POST", pathname: INSERTION_API, body: CONFIRM_INSERTION },
    ]);
    await expect(page).toHaveURL(`${LOCAL_ORIGIN}${DECEMBER_EDITOR}`);

    const cards = page.locator('[data-slot="day"]');
    await expect(cards).toHaveCount(DECEMBER_TOTAL_SESSIONS);
    await expect(cards.nth(5)).toContainText(/2026\.12\.14.*제출완료/);
    await expect(cards.nth(6)).toContainText(/2026\.12\.15.*미제출/);
    for (const { serviceDate, to } of DECEMBER_MOVES) {
        const moved = cards.nth(to - 1);
        await expect(moved.getByText(String(to), { exact: true })).toBeVisible();
        await expect(moved).toContainText(serviceDate.replaceAll("-", "."));
        await expect(moved.getByText("제출완료", { exact: true })).toBeVisible();
    }
    await expect(cards.nth(13)).toContainText("편집 가능");
    await openDay(page, 7);
    await expect(page.getByText("저장된 서명이 없어요", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "이전", exact: true }).click();
    await openDay(page, 8);
    await expect(page.getByRole("img", { name: "산모 서명" })).toHaveAttribute("src", DECEMBER_SIGNATURE);
    await expect(page.getByText("제공 기록 16일", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "이전", exact: true }).click();
    await openDay(page, 14);
    await expect(page.getByRole("group", { name: "서비스 제공일", exact: true })
        .getByText("2026.12.24(목)", { exact: true })).toBeVisible();
    evidence.assertSafe();
});

test("missing-session insertion can be canceled from preview without writing", async ({ page }) => {
    test.setTimeout(DECEMBER_BROWSER_TIMEOUT);
    const evidence = await installDecemberInsertionMocks(page);
    const preview = await openDecemberInsertionPreview(page, evidence.requests);
    await preview.getByRole("button", { name: "이전", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "누락 회차 삽입", exact: true });
    await picker.getByRole("button", { name: "취소", exact: true }).click();
    await expect(picker).toBeHidden();
    await expect(page.getByRole("button", { name: "누락 회차 삽입", exact: true })).toBeFocused();
    await expect(page.locator('[data-slot="day"]').nth(6)).toContainText(/2026\.12\.16.*제출완료/);
    expect(evidence.requests.filter(({ method }) => method !== "GET")).toEqual([
        { method: "POST", pathname: INSERTION_API, body: PREVIEW_INSERTION },
    ]);
    evidence.assertSafe();
});

test("mock draft fold uses effective dates and shifts following sessions by default", () => {
    const batch = foldDraftUpdate({}, {
        dateMoves: [
            { sessionIndex: 13, toDate: "2026-07-22", shiftFollowing: false },
            { sessionIndex: 2, toDate: "2026-07-03", shiftFollowing: true },
        ],
    });
    expect.soft(batch.sessions, "A: the second move shifts the earlier override").toEqual([
        { sessionIndex: 2, serviceDate: "2026-07-03" },
        { sessionIndex: 3, serviceDate: "2026-07-06" },
        { sessionIndex: 4, serviceDate: "2026-07-07" },
        { sessionIndex: 5, serviceDate: "2026-07-08" },
        { sessionIndex: 6, serviceDate: "2026-07-09" },
        { sessionIndex: 7, serviceDate: "2026-07-10" },
        { sessionIndex: 8, serviceDate: "2026-07-13" },
        { sessionIndex: 9, serviceDate: "2026-07-14" },
        { sessionIndex: 10, serviceDate: "2026-07-15" },
        { sessionIndex: 11, serviceDate: "2026-07-16" },
        { sessionIndex: 12, serviceDate: "2026-07-20" },
        { sessionIndex: 13, serviceDate: "2026-07-23" },
    ]);
    const kept = foldDraftUpdate(batch, {
        dateMove: { sessionIndex: 1, toDate: "2026-07-01" },
    });
    expect(kept.sessions?.[0], "A: a keep-move still rewrites the unchanged first session").toEqual({
        sessionIndex: 1,
        serviceDate: "2026-07-01",
    });
    expect.soft(previewFor(makeDraftState(kept)).contentChanges, "A: unchanged session 1 is absent from the preview").toEqual({
        headerChanged: false,
        changedSessionIndexes: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    });
    const restored = foldDraftUpdate(kept, {
        dateMove: { sessionIndex: 2, toDate: "2026-07-02" },
    });
    expect.soft(previewFor(makeDraftState(restored)).contentChanges, "A: dates restored to planned are absent too").toEqual({
        headerChanged: false,
        changedSessionIndexes: [13],
    });

    const defaultShift = foldDraftUpdate({}, {
        dateMove: { sessionIndex: 2, toDate: "2026-07-03" },
    });
    expect.soft(defaultShift.sessions, "B: omitted shiftFollowing defaults to true").toEqual([
        { sessionIndex: 2, serviceDate: "2026-07-03" },
        { sessionIndex: 3, serviceDate: "2026-07-06" },
        { sessionIndex: 4, serviceDate: "2026-07-07" },
        { sessionIndex: 5, serviceDate: "2026-07-08" },
        { sessionIndex: 6, serviceDate: "2026-07-09" },
        { sessionIndex: 7, serviceDate: "2026-07-10" },
        { sessionIndex: 8, serviceDate: "2026-07-13" },
        { sessionIndex: 9, serviceDate: "2026-07-14" },
        { sessionIndex: 10, serviceDate: "2026-07-15" },
        { sessionIndex: 11, serviceDate: "2026-07-16" },
        { sessionIndex: 12, serviceDate: "2026-07-20" },
        { sessionIndex: 13, serviceDate: "2026-07-21" },
    ]);
    expect(previewFor(makeDraftState(defaultShift)).contentChanges, "B: date-only changes count every moved session").toEqual({
        headerChanged: false,
        changedSessionIndexes: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    });

    const unchangedContent = foldDraftUpdate({}, {
        changes: { sessions: [{
            sessionIndex: 2,
            answers: Object.fromEntries(Object.entries(answers).reverse()),
            etcService: "",
            notes: "",
            paymentConfirmed: true,
        }] },
    });
    expect(previewFor(makeDraftState(unchangedContent)).contentChanges, "equal content ignores object key order").toEqual({
        headerChanged: false,
        changedSessionIndexes: [],
    });
    expect(previewFor(makeDraftState({ sessions: [{
        sessionIndex: 2,
        answers: { temperature_temp: answers.temperature_temp },
    }] })).contentChanges, "equal sparse answers are merged onto the source before comparison").toEqual({
        headerChanged: false,
        changedSessionIndexes: [],
    });
    expect(previewFor(makeDraftState({ sessions: [{
        sessionIndex: 2,
        answers: { temperature_temp: "36.7" },
    }] })).contentChanges, "a changed sparse answer counts the session").toEqual({
        headerChanged: false,
        changedSessionIndexes: [2],
    });
    const mixedChanges = foldDraftUpdate(defaultShift, {
        changes: { sessions: [{ sessionIndex: 13, notes: "QA-last" }, { sessionIndex: 1, notes: "QA-first" }] },
    });
    expect(previewFor(makeDraftState(mixedChanges)).contentChanges, "content and date changes form one sorted union").toEqual({
        headerChanged: false,
        changedSessionIndexes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    });

    const mergedAnswers = foldDraftUpdate({
        sessions: [{ sessionIndex: 2, answers: { sitzBath: "미실시", details: { old: true } } }],
    }, {
        changes: { sessions: [{ sessionIndex: 2, answers: { temperature_temp: "36.7", details: { replacement: true } } }] },
    });
    expect(mergedAnswers.sessions, "the server replaces the whole answers value on the no-move path").toEqual([{
        sessionIndex: 2,
        answers: { temperature_temp: "36.7", details: { replacement: true } },
    }]);
});

test("session review retains all fields and dates and writes only after confirmation", async ({ page }, testInfo: TestInfo) => {
    const evidence = await installMocks(page);
    await openEditor(page);
    await expect(page.locator('[data-slot="admin-toolbar"]')).toHaveCount(0);
    await openDay(page, 1);
    await expect(page.locator('[data-component$="_body_review_section"]')).toHaveCount(3);
    await expect(page.locator('[data-component$="_body_review_section_row"], [data-component$="_body_review_section_note"]')).toHaveCount(14);
    await expect(page.getByRole("img", { name: "산모 서명" })).toHaveAttribute("src", /phase6-signature/);
    await applyDateMove(page, "2026.07.20(월) 13회차");
    const dateRow = page.locator('[data-component$="_body_service-date_row"]');
    await expect(dateRow).toContainText("서비스 제공일");
    await expect(dateRow.locator('[data-slot="old-value"]')).toHaveText("2026.07.01(수)");
    await expect(dateRow.locator('[data-slot="new-value"]')).toHaveText("2026.07.20(월)");
    await page.locator('[data-slot="review"] [data-slot="sec-edit"]').nth(1).click();
    await page.getByLabel("체온").fill("36.7");
    await page.getByRole("button", { name: "다음" }).click();
    await goToServicePage(page);
    await page.getByRole("textbox", { name: "특이사항 (필요 시 기재)", exact: true }).fill("회차 수정 테스트 메모");
    await page.getByRole("button", { name: "다음" }).click();
    expect(evidence.writeSteps()).toEqual([]);

    // 수정 확인 keeps the edit in the browser: no request of any kind leaves the page.
    const requestsBeforeAccept = evidence.requests.length;
    await page.getByRole("button", { name: "수정 확인", exact: true }).click();
    await expect(page.locator('[data-slot="day"]')).toHaveCount(plannedDates.length);
    await expect(page.locator('[data-slot="day"]').first()).toContainText("수정중");
    await expect(page.locator('[data-slot="day"]').first()).toContainText("2026.07.20");
    await expect(page.getByRole("button", { name: "수정 이력 보기", exact: true })).toHaveCount(0);
    expect(evidence.requests).toHaveLength(requestsBeforeAccept);
    expect(evidence.writeSteps()).toEqual([]);

    // 수정 확정 writes the staged edits and previews them; nothing is confirmed yet.
    const preview = await startCommit(page);
    const session1 = preview.locator('[data-component$="_content_dates_session-1"]');
    await expect(session1).toContainText("1회차");
    await expect(session1).toContainText("07.01(수) → 07.20(월)");
    expect(evidence.writeSteps()).toEqual(["start", "update", "preview"]);

    await preview.getByRole("button", { name: "수정 확정", exact: true }).click();
    await expect(preview).toBeHidden();
    await expect(page.locator('[data-slot="day"]')).toHaveCount(plannedDates.length);
    await expect(commitButton(page)).toHaveCount(0);
    expect(evidence.writeSteps()).toEqual(["start", "update", "preview", "confirm"]);
    const update = evidence.requests.find((request) => request.method === "PATCH");
    expect(update?.body).toMatchObject({
        expectedDraftVersion: 1,
        dateMoves: [{ sessionIndex: 1, toDate: "2026-07-20", shiftFollowing: true }],
    });
    expect(update?.body).not.toHaveProperty("dateMove");
    await expect(page.locator('[data-slot="day"]').first()).toContainText("수정 완료");
    await expect(page.getByRole("button", { name: "수정 이력 보기", exact: true })).toBeVisible();

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-slot="day"]').first()).toContainText("2026.07.20");
    await expect(page.locator('[data-slot="day"]').first()).toContainText("수정 완료");
    await openDay(page, 1);
    await expect(page.locator('[data-slot="review"]')).toContainText("회차 수정 테스트 메모");
    await expect(page.locator('[data-slot="review"]')).toContainText("36.7");
    await page.screenshot({ path: testInfo.outputPath("admin-desktop-confirmed.png"), fullPage: true });
    evidence.assertSafe();
});

test("a durable previous draft is ignored at load and discarded before the new edits are saved", async ({ page }) => {
    const evidence = await installMocks(page, { initialDraft: makeDraftState({ sessions: [{ sessionIndex: 1, notes: "재개된 초안 메모" }] }) });
    await openEditor(page);
    await expect(page.getByRole("button", { name: "이전 수정사항 검토" })).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator('[data-slot="day"]').filter({ hasText: "수정중" })).toHaveCount(0);
    await expect(page.locator('[data-slot="day"]').first()).toContainText("제출완료");
    await expect(commitButton(page)).toHaveCount(0);
    await openDay(page, 1);
    await expect(page.locator('[data-slot="review"]')).not.toContainText("재개된 초안 메모");

    await editNoteAndAccept(page, "새로 입력한 메모");
    expect(evidence.writeSteps()).toEqual([]);

    const preview = await startCommit(page);
    expect(evidence.writeSteps()).toEqual(["discard", "start", "preview"]);
    const discard = evidence.requests.find((request) => request.pathname.endsWith("/discard"));
    expect(discard?.body).toMatchObject({ expectedDraftVersion: 1 });
    const start = evidence.requests.find((request) => request.method === "POST" && request.pathname.endsWith("/draft"));
    expect((start?.body as { changes: { sessions: unknown[] } }).changes.sessions).toMatchObject([{ sessionIndex: 1, notes: "새로 입력한 메모" }]);
    expect(JSON.stringify(start?.body)).not.toContain("재개된 초안 메모");

    await preview.getByRole("button", { name: "수정 확정", exact: true }).click();
    await expect(preview).toBeHidden();
    await expect(page.locator('[data-slot="day"]')).toHaveCount(plannedDates.length);
    expect(evidence.writeSteps()).toEqual(["discard", "start", "preview", "confirm"]);
    evidence.assertSafe();
});

test("closing the preview discards the server draft and keeps the local edits", async ({ page }) => {
    const evidence = await installMocks(page);
    await openEditor(page);
    await stageNote(page, "닫아도 남는 메모");
    const preview = await startCommit(page);
    await preview.locator('[data-component$="_commit-preview_actions_close"]').click();
    await expect(preview).toBeHidden();
    await expect.poll(() => evidence.writeSteps()).toEqual(["start", "preview", "discard"]);
    expect(evidence.state.draft).toBeNull();
    await expect(page.locator('[data-slot="day"]').first()).toContainText("수정중");
    await expect(commitButton(page)).toBeEnabled();
    await openDay(page, 1);
    await expect(page.locator('[data-slot="review"]')).toContainText("닫아도 남는 메모");
    evidence.assertSafe();
});

test("a confirm conflict on an unchanged source keeps the edits and asks to confirm again", async ({ page }) => {
    const evidence = await installMocks(page, { confirmConflict: "closed-by-other-tab" });
    await openEditor(page);
    await stageNote(page, "내 입력 보존");
    const preview = await startCommit(page);
    await preview.getByRole("button", { name: "수정 확정", exact: true }).click();
    await expect(preview).toBeHidden();
    await expect(page.locator('[data-slot="commit-error"]')).toContainText(CLOSED_DRAFT_MESSAGE);
    await expect(page.getByRole("dialog", { name: REFRESH_MODAL_TITLE })).toHaveCount(0);
    await expect(page.locator('[data-slot="day"]').first()).toContainText("수정중");
    await expect(commitButton(page)).toBeEnabled();
    await openDay(page, 1);
    await expect(page.locator('[data-slot="review"]')).toContainText("내 입력 보존");
    await page.getByRole("button", { name: "확인", exact: true }).click();

    // Pressing 수정 확정 again saves the same edits from scratch.
    const retryPreview = await startCommit(page);
    await retryPreview.getByRole("button", { name: "수정 확정", exact: true }).click();
    await expect(retryPreview).toBeHidden();
    await expect(commitButton(page)).toHaveCount(0);
    await expect(page.locator('[data-slot="commit-error"]')).toHaveCount(0);
    expect(evidence.writeSteps()).toEqual(["start", "preview", "confirm", "start", "preview", "confirm"]);
    evidence.assertSafe();
});

test("a confirm conflict on a changed source requires a refresh that drops the local edits", async ({ page }) => {
    const evidence = await installMocks(page, { confirmConflict: "source-changed" });
    await openEditor(page);
    await stageNote(page, "곧 사라질 입력");
    const preview = await startCommit(page);
    await preview.getByRole("button", { name: "수정 확정", exact: true }).click();
    const refreshModal = page.getByRole("dialog", { name: REFRESH_MODAL_TITLE });
    await expect(refreshModal).toBeVisible();
    await expect(preview).toBeHidden();
    // The modal is blocking: Escape does not close it.
    await page.keyboard.press("Escape");
    await expect(refreshModal).toBeVisible();
    expect(evidence.writeSteps().filter((step) => step === "confirm")).toHaveLength(1);

    await refreshModal.getByRole("button", { name: "확인", exact: true }).click();
    await expect(refreshModal).toBeHidden();
    await expect(page.locator('[data-slot="day"]')).toHaveCount(plannedDates.length);
    await expect(page.locator('[data-slot="day"]').filter({ hasText: "수정중" })).toHaveCount(0);
    await expect(page.locator('[data-slot="day"]').first()).toContainText("제출완료");
    await expect(commitButton(page)).toHaveCount(0);
    await openDay(page, 1);
    await expect(page.locator('[data-slot="review"]')).not.toContainText("곧 사라질 입력");
    expect(evidence.writeSteps().filter((step) => step === "confirm")).toHaveLength(1);
    evidence.assertSafe();
});

test("unverified document generation does not become a false document completion claim", async ({ page }) => {
    const evidence = await installMocks(page, { generationFailure: true });
    await openEditor(page);
    await stageNote(page, "문서 처리 확인");
    const preview = await startCommit(page);
    await preview.getByRole("button", { name: "수정 확정", exact: true }).click();
    await expect(preview).toBeHidden();
    expect(evidence.writeSteps().filter((step) => step === "confirm")).toHaveLength(1);
    await expect(page.getByText("전자문서 처리 완료")).toHaveCount(0);
    evidence.assertSafe();
});

for (const [operation, message] of [
    ["contract_period", "이전 수정의 계약서 반영이 아직 진행 중이라 저장할 수 없어요. 잠시 후 다시 시도해 주세요."],
    ["receipt_refresh", "이전 수정의 영수증 반영이 아직 진행 중이라 저장할 수 없어요. 잠시 후 다시 시도해 주세요."],
] as const) {
    test(`a confirm blocked by ${operation} explains itself without asking for a refresh`, async ({ page }) => {
        const evidence = await installMocks(page, { confirmConflict: operation });
        await openEditor(page);
        await stageNote(page, "반영 대기 중 메모");
        const preview = await startCommit(page);
        await preview.getByRole("button", { name: "수정 확정", exact: true }).click();
        await expect(preview.getByText(message)).toBeVisible();
        await expect(page.getByRole("dialog", { name: REFRESH_MODAL_TITLE })).toHaveCount(0);

        // Closing the preview leaves the line on the overview and the edits in place.
        await preview.locator('[data-component$="_commit-preview_actions_close"]').click();
        await expect(preview).toBeHidden();
        await expect(page.locator('[data-slot="commit-error"]')).toContainText(message);
        await expect(page.locator('[data-slot="day"]').first()).toContainText("수정중");
        await expect(commitButton(page)).toBeEnabled();

        // Once the earlier follow-up work is done, the same edits go through.
        const retryPreview = await startCommit(page);
        await retryPreview.getByRole("button", { name: "수정 확정", exact: true }).click();
        await expect(retryPreview).toBeHidden();
        await expect(commitButton(page)).toHaveCount(0);
        await expect(page.locator('[data-slot="commit-error"]')).toHaveCount(0);
        expect(evidence.writeSteps()).toEqual(["start", "preview", "confirm", "discard", "start", "preview", "confirm"]);
        evidence.assertSafe();
    });
}

test("a case change announced on the event stream blocks the editor until it is refreshed", async ({ page }) => {
    const evidence = await installMocks(page);
    await openEditor(page);
    await stageNote(page, "다른 관리자가 먼저 확정");
    await evidence.announceCaseChange(8);
    const refreshModal = page.getByRole("dialog", { name: REFRESH_MODAL_TITLE });
    await expect(refreshModal).toBeVisible();
    await refreshModal.getByRole("button", { name: "확인", exact: true }).click();
    await expect(refreshModal).toBeHidden();
    await expect(page.locator('[data-slot="day"]').filter({ hasText: "수정중" })).toHaveCount(0);
    await expect(page.locator('[data-slot="day"]').first()).toContainText("제출완료");
    await expect(commitButton(page)).toHaveCount(0);
    expect(evidence.writeSteps()).toEqual([]);
    evidence.assertSafe();
});

test("mobile date editing uses a bottom sheet and cancellation leaves data unchanged", async ({ page }, testInfo: TestInfo) => {
    const evidence = await installMocks(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await openEditor(page);
    await openDay(page, 1);
    await page.getByRole("button", { name: "제공일 수정", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "1회차 서비스 제공일 수정" });
    await expect(dialog).toBeVisible();
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const bounds = await dialog.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeCloseTo(0, 0);
    expect(bounds!.width).toBeCloseTo(375, 0);
    expect(bounds!.y + bounds!.height).toBeCloseTo(812, 0);
    await expect(dialog.getByRole("button", { name: "2026.07.01(수) 현재", exact: true })).toHaveAttribute("data-day-state", "current");
    await expect(dialog.getByRole("button", { name: "선택", exact: true })).toBeDisabled();
    const selectedDay = dialog.getByRole("button", { name: "2026.07.20(월) 13회차", exact: true });
    await selectedDay.click();
    await expect(selectedDay).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: testInfo.outputPath("admin-mobile-date-sheet.png"), fullPage: true });
    await dialog.getByRole("button", { name: "취소", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "확인", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "제공일 수정", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "선택", exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: "취소", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(evidence.requests.filter((request) => request.method !== "GET")).toHaveLength(0);
    evidence.assertSafe();
});

test("second case direct deep link retains the selected record after browser refresh", async ({ page }) => {
    const evidence = await installMocks(page);
    const firstId = "b5817ff5-219d-434a-93d1-6d735b856f44";
    const secondId = "c5817ff5-219d-434a-93d1-6d735b856f44";
    const firstName = "이아기";
    const initialSecondName = "김별";
    const savedSecondName = "이애기";
    let persistedSecondName = initialSecondName;
    const cases = [firstId, secondId].map((caseId, index) => ({
        caseId, babyId: caseId, rank: index + 1, babyCount: 2, legacyName: null,
        babyName: index === 0 ? firstName : initialSecondName, retired: false, status: "IN_PROGRESS", assignees: [{ id: 501, name: "QA-제공인력" }],
        totalSessions: plannedDates.length, submittedSessions: 1,
    }));
    const reads: string[] = [];
    await page.route(
        (url) => url.pathname.startsWith(`/api/admin/service-records/client/${CLIENT_ID}/`),
        async (route) => {
            const url = new URL(route.request().url());
            expect(url.searchParams.getAll("caseId")).toEqual([secondId]);
            if (route.request().method() === "POST" && url.pathname.endsWith("/draft")) {
                return route.fallback();
            }
            expect(route.request().method()).toBe("GET");
            reads.push(url.pathname);
            if (url.pathname.endsWith("/draft")) {
                await json(route, 200, evidence.state);
                return;
            }
            expect(url.pathname).toMatch(/\/editor$/);
            const overview = makeOverview();
            const record = overview.record as { header: Record<string, unknown>; sessions: ReturnType<typeof makeSession>[] };
            await json(route, 200, {
                ...overview, cases,
                record: {
                    ...record, id: secondId, header: { ...record.header, babyName: persistedSecondName },
                    sessions: record.sessions.map((day) => ({
                        ...day, ...(day.sessionIndex === 1 ? { clientSignature: "data:image/png;base64,synthetic-second-signature" } : {}),
                    })),
                },
            });
        },
    );
    await page.route(`**/api/admin/service-records/drafts/${DRAFT_ID}/confirm`, async (route) => {
        expect(route.request().method()).toBe("POST");
        const draft = evidence.state.draft;
        expect(draft?.changes.header?.babyName).toBe(savedSecondName);
        const result = { ...confirmResponse(evidence.state, false), caseId: secondId };
        persistedSecondName = savedSecondName;
        evidence.state.draft = null;
        evidence.state.sourceCaseVersion = 8;
        evidence.state.sourceFingerprint = CONFIRMED_FINGERPRINT;
        await json(route, 200, result);
    });
    const draftReadCount = () => reads.filter((path) => path.endsWith("/draft")).length;
    const editorReadCount = () => reads.filter((path) => path.endsWith("/editor")).length;
    const activeChild = page.locator('[data-slot="selected-case"]');
    const url = `/service-record-admin/${CLIENT_ID}?caseId=${secondId}`;
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await expect(activeChild).toHaveText(`둘째(${initialSecondName})`);
    await page.getByRole("button", { name: "기본정보 수정", exact: true }).click();
    const nameField = page.getByRole("textbox", { name: `둘째(${initialSecondName}) 성명` });
    await expect(nameField).toHaveValue(initialSecondName);
    await nameField.fill(savedSecondName);
    await expect(nameField).toHaveAccessibleName(`둘째(${initialSecondName}) 성명`);
    await page.getByRole("button", { name: "수정 확인", exact: true }).click();
    await expect(activeChild).toHaveText(`둘째(${initialSecondName})`);
    await page.getByRole("button", { name: "수정 확정", exact: true }).click();
    const preview = page.getByRole("dialog", { name: `둘째(${initialSecondName}) 수정 내용 확인` });
    await expect(preview.getByText(`둘째(${initialSecondName}) 성명`, { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "수정 확정", exact: true }).click();
    await expect(activeChild).toHaveText(`둘째(${savedSecondName})`);
    await expect(page.getByRole("button", { name: "기본정보 수정", exact: true })).toBeEnabled();

    const beforeRefreshDraftReads = draftReadCount();
    const beforeRefreshEditorReads = editorReadCount();
    expect(beforeRefreshEditorReads).toBeGreaterThanOrEqual(2);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(new RegExp(`caseId=${secondId}$`));
    await expect(activeChild).toHaveText(`둘째(${savedSecondName})`);
    await page.getByRole("button", { name: "기본정보 수정", exact: true }).click();
    await expect(page.getByRole("textbox", { name: `둘째(${savedSecondName}) 성명` })).toHaveValue(savedSecondName);
    await expect(page.getByRole("textbox", { name: `둘째(${savedSecondName}) 출생일자` })).toBeVisible();
    await expect(page.getByRole("textbox", { name: `둘째(${savedSecondName}) 몸무게 (kg)` })).toBeVisible();
    await expect(page.getByText(`첫째(${firstName})`, { exact: false })).toHaveCount(0);
    await page.getByRole("button", { name: "이전", exact: true }).click();
    await openDay(page, 1);
    await expect(page.getByRole("img", { name: "산모 서명" })).toHaveAttribute("src", /synthetic-second-signature/);
    const babyReview = page.getByRole("region", { name: `둘째(${savedSecondName})` });
    await expect(babyReview).toBeVisible();
    await babyReview.getByRole("button", { name: `둘째(${savedSecondName}) 수정` }).click();
    await expect(page.locator('[data-component="desktop_service-record-admin_wizard_body_day-title"]'))
        .toHaveText(`둘째(${savedSecondName}) 기록`);
    await expect(page.getByText(`첫째(${firstName})`, { exact: false })).toHaveCount(0);
    expect(editorReadCount() - beforeRefreshEditorReads).toBe(1);
    expect(draftReadCount() - beforeRefreshDraftReads).toBeGreaterThanOrEqual(2);
    evidence.assertSafe();
});
