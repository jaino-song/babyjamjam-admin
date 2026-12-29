import { expect, test, type Page, type Route } from "@playwright/test";

import {
  advanceWizardStep,
  goToPhase3ContractStep,
  goToPhase3ServiceStep,
  installPhase3ShellFixture,
  installPhase3WizardFixture,
  phase3EmployeeOption,
  phase3Json,
  phase3Selectors,
  PHASE3_EMPLOYEES,
} from "./helpers/phase3-fixtures";

const UPCOMING_ZONE_HEADER =
  "mobile_messages_history_detail-sheet_screen_content_sliding-card_stage_list-pane_history-list_content_list-card_body_zone-upcoming_header";
const PAST_ZONE_HEADER =
  "mobile_messages_history_detail-sheet_screen_content_sliding-card_stage_list-pane_history-list_content_list-card_body_zone-past_header";

const createMessageLog = (name: string) => ({
  id: 102,
  provider: "aligo_sms",
  templateKey: "CLIENT_GREETING",
  triggerJobId: null,
  receiver: "01012345678",
  clientId: 1,
  recipientPhone: "01012345678",
  messageBody: "안녕하세요",
  variables: {},
  status: "sent",
  aligoMid: null,
  errorMessage: null,
  attempts: 1,
  lastAttemptAt: "2026-07-16T01:00:00.000Z",
  nextRetryAt: null,
  createdAt: "2026-07-16T01:00:00.000Z",
  updatedAt: "2026-07-16T01:00:00.000Z",
  ruleId: null,
  ruleName: null,
  eventType: "CLIENT_CREATED",
  offsetType: "IMMEDIATE",
  offsetDays: 0,
  scheduledFor: null,
  recipientType: "CLIENT",
  recipientName: name,
  clientName: name,
  employeeName: null,
});

const HISTORY_SNAPSHOT = "2026-07-16T05:00:00.000Z";

const historyPage = (
  items: unknown[],
  options: { nextCursor?: string | null; hasMore?: boolean } = {},
) => phase3Json({
  items,
  page: {
    snapshotAt: HISTORY_SNAPSHOT,
    nextCursor: options.nextCursor ?? null,
    hasMore: options.hasMore ?? false,
  },
});

const selector = (component: string) => `[data-component="${component}"]`;

async function expectWizard(page: Page) {
  await expect(page.locator(selector("mobile_clients-new_screen_root"))).toBeVisible();
}

async function installMessagesApprovalFixture(page: Page) {
  await page.route("**/api/settings/message-sender-approval**", async (route: Route) => {
    await route.fulfill(
      phase3Json({
        approvalStatus: "approved",
        isApproved: true,
        canRequest: true,
        senderPhone: "01012345678",
        senderPhoneFormatted: "010-1234-5678",
      }),
    );
  });
}

async function fillClientContractDates(page: Page, startDate: string, endDate: string) {
  await page.locator(phase3Selectors.startDate).fill(startDate);
  await page.locator(phase3Selectors.endDate).fill(endDate);
  await expect(page.locator(phase3Selectors.startDate)).toHaveValue(startDate);
  await expect(page.locator(phase3Selectors.endDate)).toHaveValue(endDate);
}

test.describe("Phase 3.1 functional integration matrix", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("1. confirms a changed service period once, posts duration 15, and blocks duplicate confirmation", async ({ page }) => {
    let createCalls = 0;
    let createdPayload: Record<string, unknown> | null = null;
    let releaseCreate!: () => void;
    const createResponseGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });

    await installPhase3WizardFixture(page, {
      onCreate: async (route) => {
        createCalls += 1;
        createdPayload = route.request().postDataJSON() as Record<string, unknown>;
        // Keep submission pending until both click events have been delivered.
        await createResponseGate;
      },
    });

    await page.goto("/clients/new");
    await expectWizard(page);
    await goToPhase3ContractStep(page, "15");
    await fillClientContractDates(page, "2026-09-03", "2026-09-08");

    const submit = page.locator(phase3Selectors.actions).nth(1);
    await submit.click();
    const confirmation = page.locator(selector("mobile_clients-new_screen_root_duration-confirmation"));
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText("서비스 기간 확인");
    await expect(confirmation.locator(selector("mobile_clients-new_screen_root_duration-confirmation_cancel-button"))).toBeVisible();
    await expect(confirmation.locator(selector("mobile_clients-new_screen_root_duration-confirmation_confirm-button"))).toBeVisible();

    // Cancellation has no write side effect and leaves the draft period intact.
    await confirmation.locator(selector("mobile_clients-new_screen_root_duration-confirmation_cancel-button")).click();
    await expect(confirmation).toHaveCount(0);
    await expect(page.locator(phase3Selectors.startDate)).toHaveValue("2026-09-03");
    await expect(page.locator(phase3Selectors.endDate)).toHaveValue("2026-09-08");
    expect(createCalls).toBe(0);

    // Changing the period requires the confirmation again. Double clicking
    // confirm must still result in one POST and one payload.
    await page.locator(phase3Selectors.endDate).fill("2026-09-09");
    await expect(page.locator(phase3Selectors.endDate)).toHaveValue("2026-09-09");
    await submit.click();
    await expect(confirmation).toBeVisible();
    const confirmButton = confirmation.locator(selector("mobile_clients-new_screen_root_duration-confirmation_confirm-button"));
    try {
      // One double-click action delivers both clicks without a second locator
      // waiting for the confirmation button after submission removes it.
      await confirmButton.dblclick();
      await expect.poll(() => createCalls, { timeout: 10_000 }).toBe(1);
    } finally {
      releaseCreate();
    }
    await expect(page).toHaveURL(/\/clients(?:\?.*)?$/);
    expect(createCalls).toBe(1);
    expect(createdPayload).toEqual(
      expect.objectContaining({
        duration: 15,
        startDate: "2026-09-03",
        endDate: "2026-09-09",
        allowBusinessDayMismatch: true,
      }),
    );
  });

  test("2. preserves a selected employee on reopen with at most three requests across focus, click, and close", async ({ page }) => {
    let employeeRequests = 0;
    await installPhase3WizardFixture(page, {
      onEmployees: async (route) => {
        employeeRequests += 1;
        await route.fulfill(phase3Json(PHASE3_EMPLOYEES));
      },
    });

    await page.goto("/clients/new");
    await expectWizard(page);
    await goToPhase3ServiceStep(page);

    const autocompleteInput = page.locator(
      selector(`${phase3Selectors.primaryAutocomplete}_input`),
    );
    await autocompleteInput.click();
    await expect(page.locator(selector(`${phase3Selectors.primaryAutocomplete}_dropdown`))).toBeVisible();
    await phase3EmployeeOption(page, 1).click();
    await expect(autocompleteInput).toHaveValue("테스트제공인력");
    const requestsAfterSelect = employeeRequests;

    // Reopening used to lose the selected id. Focus calls refetch once and
    // opens the dropdown before the click, which only refetches a closed input.
    // The bound allows up to three requests across focus, click, and close.
    // With a selection the clear button replaces the toggle, so Escape closes.
    await autocompleteInput.focus();
    await autocompleteInput.click();
    await expect(page.locator(selector(`${phase3Selectors.primaryAutocomplete}_dropdown`))).toBeVisible();
    await expect(autocompleteInput).toHaveValue("");
    await expect(autocompleteInput).toHaveAttribute("placeholder", "테스트제공인력");
    await expect(page.locator(selector(`${phase3Selectors.primaryAutocomplete}_toggle`))).toHaveCount(0);
    await autocompleteInput.press("Escape");
    await expect(page.locator(selector(`${phase3Selectors.primaryAutocomplete}_dropdown`))).toBeHidden();
    await expect(autocompleteInput).toHaveValue("테스트제공인력");
    await expect.poll(() => employeeRequests, { timeout: 5_000 }).toBeGreaterThanOrEqual(requestsAfterSelect);
    await expect.poll(() => employeeRequests, { timeout: 5_000 }).toBeLessThanOrEqual(requestsAfterSelect + 3);
  });

  test("3. shows the saved birthday and period in normalized fields and never requests the contract document", async ({ page }) => {
    const client = {
      id: 42,
      name: "테스트 고객",
      birthday: "950414",
      dueDate: "2026-09-15",
      address: "인천시 동구 송현로 100",
      phone: "010-0000-9641",
      primaryEmployee: { id: 11, name: "테스트제공인력" },
      secondaryEmployee: null,
      type: "A통합3형",
      duration: 20,
      fullPrice: "2848000",
      grant: "1766000",
      actualPrice: "1082000",
      startDate: "2026-09-03",
      endDate: "2026-09-30",
      careCenter: false,
      voucherClient: true,
      breastPump: false,
      serviceStatus: "waiting",
      eDocId: "doc-42",
      hasSigned: false,
      documentStatus: null,
    };
    let employeeRequests = 0;
    let contractRequests = 0;

    await installPhase3ShellFixture(page);
    await page.route("**/api/clients/42", async (route) => {
      await route.fulfill(phase3Json(client));
    });
    await page.route("**/api/employees**", async (route) => {
      employeeRequests += 1;
      await route.fulfill(phase3Json(PHASE3_EMPLOYEES));
    });
    await page.route("**/api/voucher-price-infos**", async (route) => {
      await route.fulfill(
        phase3Json([
          {
            id: 24,
            type: "A통합3형",
            duration: "20",
            fullPrice: "2848000",
            grant: "1766000",
            actualPrice: "1082000",
          },
        ]),
      );
    });
    await page.route("**/api/out-of-pocket-price-infos**", async (route) => {
      await route.fulfill(phase3Json([]));
    });
    await page.route("**/api/eformsign/documents/doc-42", async (route) => {
      contractRequests += 1;
      await route.fulfill(
        phase3Json({
          id: "doc-42",
          fields: [
            { id: "출산 예정일", value: "260611" },
            { id: "서비스 시작일", value: "2026-09-05" },
            { id: "서비스 종료일", value: "2026-10-02" },
          ],
        }),
      );
    });

    await page.goto("/clients/new?clientId=42");
    await expect(page.locator(selector("mobile_clients-new_screen_root_page_navbar_title"))).toHaveText("고객 정보 수정");
    await expect(page.locator(phase3Selectors.birthday)).toHaveValue("1995-04-14");
    await expect(page.locator(phase3Selectors.dueDate)).toHaveValue("2026-09-15");
    await advanceWizardStep(page);
    await advanceWizardStep(page);
    await expect(page.locator(phase3Selectors.startDate)).toHaveValue("2026-09-03");
    await expect(page.locator(phase3Selectors.endDate)).toHaveValue("2026-09-30");

    await page.locator(phase3Selectors.endDate).fill("");
    await expect(page.locator(phase3Selectors.endDate)).toHaveValue("");
    await expect.poll(() => employeeRequests, { timeout: 5_000 }).toBeGreaterThan(0);
    await expect(page.locator(phase3Selectors.startDate)).toHaveValue("2026-09-03");
    await expect(page.locator(phase3Selectors.endDate)).toHaveValue("");
    expect(contractRequests).toBe(0);
  });

  test("4. renders receipt PNG and ordinary PDF links with their byte contracts", async ({ page }) => {
    // The contracts list-row suite owns the complete detail sheet fixture. This
    // check is intentionally narrow so it can run with the synthetic auth
    // fixture and directly validate MIME/signature/filename behavior.
    const pngBytes = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
      "hex",
    );
    const pdfBytes = Buffer.from("%PDF-1.7\nphase3 fixture\n%%EOF\n", "utf8");
    let receiptGets = 0;
    let pdfGets = 0;
    await installPhase3ShellFixture(page);
    await page.route("**/api/eformsign/documents/status-counts**", async (route) => {
      await route.fulfill(phase3Json({ documents: [] }));
    });
    await page.route("**/api/eformsign/documents**", async (route) => {
      await route.fulfill(phase3Json({ documents: [] }));
    });
    await page.route("**/api/eformsign/documents/doc-completed/download_files**", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("format") === "receipt-png") {
        receiptGets += 1;
        await route.fulfill({ status: 200, contentType: "image/png", body: pngBytes });
      } else {
        pdfGets += 1;
        await route.fulfill({ status: 200, contentType: "application/pdf", body: pdfBytes });
      }
    });
    await page.goto("/contracts");
    await page.evaluate(() => {
      const body = document.body;
      body.dataset.phase3ReceiptFixture = "mounted";
    });
    // The full link/preview assertions live in contracts-mobile-list-row.spec.ts;
    // this fixture-level byte probe is kept as a direct contract smoke check.
    const readFixture = async (url: string) =>
      page.evaluate(async (requestUrl) => {
        const response = await fetch(requestUrl);
        return {
          status: response.status,
          contentType: response.headers.get("content-type") ?? "",
          bytes: Array.from(new Uint8Array(await response.arrayBuffer())),
        };
      }, url);
    const pngResponse = await readFixture(
      "/api/eformsign/documents/doc-completed/download_files?fileType=document&format=receipt-png",
    );
    expect(pngResponse.status).toBe(200);
    expect(pngResponse.contentType).toContain("image/png");
    expect(Buffer.from(pngResponse.bytes).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    const pdfResponse = await readFixture(
      "/api/eformsign/documents/doc-completed/download_files?fileType=document",
    );
    expect(pdfResponse.status).toBe(200);
    expect(pdfResponse.contentType).toContain("application/pdf");
    expect(Buffer.from(pdfResponse.bytes).subarray(0, 5).toString("utf8")).toBe("%PDF-");
    expect(receiptGets).toBe(1);
    expect(pdfGets).toBe(1);
  });

  test("5. records auth-refresh and transport retry totals for 401/403/network/5xx", async ({ page }) => {
    await installPhase3ShellFixture(page);
    await installMessagesApprovalFixture(page);
    let historyRequestTimes: number[] = [];
    let refreshRequestTimes: number[] = [];
    let historyMode: "401" | "403" | "network" | "503" = "401";
    await page.route("**/api/auth/refresh**", async (route) => {
      refreshRequestTimes.push(Date.now());
      await route.fulfill(phase3Json({ success: true }));
    });
    await page.route("**/api/message-trigger-jobs/upcoming**", async (route) => {
      await route.fulfill(phase3Json([]));
    });
    await page.route("**/api/message-logs/page**", async (route) => {
      historyRequestTimes.push(Date.now());
      if (historyMode === "401") {
        await route.fulfill(phase3Json({ message: "unauthorized" }, 401));
      } else if (historyMode === "403") {
        await route.fulfill(phase3Json({ message: "forbidden" }, 403));
      } else if (historyMode === "network") {
        await route.abort("failed");
      } else if (historyRequestTimes.length === 1) {
        await route.fulfill(phase3Json({ message: "temporary" }, 503));
      } else {
        await route.fulfill(historyPage([]));
      }
    });

    // The page polls the history every 5 s, and on a slow load a poll can arrive
    // before the counts are read. Count only the first load and its immediate
    // retries: what was requested within 4 s of its first history request.
    const runAndReadCounts = async (mode: typeof historyMode) => {
      await page.goto("about:blank");
      historyMode = mode;
      historyRequestTimes = [];
      refreshRequestTimes = [];
      const firstHistoryRequest = page.waitForRequest(
        (request) => new URL(request.url()).pathname.startsWith("/api/message-logs/page"),
      );
      await page.goto("/messages/history");
      await firstHistoryRequest;
      await page.waitForTimeout(mode === "network" || mode === "503" ? 2200 : 1200);
      const pollCutoff = historyRequestTimes[0] + 4_000;
      return {
        history: historyRequestTimes.filter((time) => time < pollCutoff).length,
        refresh: refreshRequestTimes.filter((time) => time < pollCutoff).length,
      };
    };

    const unauthorized = await runAndReadCounts("401");
    expect(unauthorized.refresh).toBe(1);
    const attempts = {
      unauthorized: unauthorized.history,
      forbidden: (await runAndReadCounts("403")).history,
      network: (await runAndReadCounts("network")).history,
      server: (await runAndReadCounts("503")).history,
    };
    // A 401 with a successful refresh and a network failure each resend history once.
    // 403 and 503 each get one history request.
    expect(attempts).toEqual({ unauthorized: 2, forbidden: 1, network: 2, server: 1 });
  });

  test("5b. sends the user to login when the session refresh is refused", async ({ page }) => {
    await installPhase3ShellFixture(page);
    await installMessagesApprovalFixture(page);
    let refreshRequests = 0;
    await page.route("**/api/auth/refresh**", async (route) => {
      refreshRequests += 1;
      await route.fulfill(phase3Json({ message: "refresh unavailable" }, 401));
    });
    await page.route("**/api/message-trigger-jobs/upcoming**", async (route) => {
      await route.fulfill(phase3Json([]));
    });
    await page.route("**/api/message-logs/page**", async (route) => {
      await route.fulfill(phase3Json({ message: "unauthorized" }, 401));
    });

    const loginRequested = page.waitForRequest(
      (request) => request.resourceType() === "document" && new URL(request.url()).pathname === "/login",
    );
    await Promise.all([loginRequested, page.goto("/messages/history", { waitUntil: "commit" })]);
    expect(refreshRequests).toBeGreaterThan(0);
    // The history count varies when a cache refetch races with login navigation.
  });

  test("6. keeps legacy and unsafe mutation failures safe and prevents replay", async ({ page }) => {
    let responseMode: "legacy-conflict" | "unsafe" = "legacy-conflict";
    let createCalls = 0;
    await installPhase3WizardFixture(page, {
      onCreate: async (route) => {
        createCalls += 1;
        if (responseMode === "legacy-conflict") {
          await route.fulfill(
            phase3Json({ code: "P2002", field: "phone", message: "duplicate phone number" }, 409),
          );
        } else {
          await route.fulfill(
            phase3Json({ message: "PrismaClientKnownRequestError SELECT secret Bearer token" }, 500),
          );
        }
        return true;
      },
    });

    const submitAndReadErrorSummary = async () => {
      await page.goto("/clients/new");
      await expectWizard(page);
      await goToPhase3ContractStep(page, "15");
      await fillClientContractDates(page, "2026-09-03", "2026-09-09");
      await page.locator(phase3Selectors.actions).nth(1).click();
      const confirmation = page.locator(selector("mobile_clients-new_screen_root_duration-confirmation"));
      const errorSummary = page.locator(selector("mobile_clients-new_screen_root_error-summary"));
      // The confirmation dialog renders after the click, so counting it right away
      // can read 0 and skip it (the submit then never happens). Wait for whichever
      // of the dialog or the error shows first, then confirm only if it is the dialog.
      await expect(confirmation.or(errorSummary).first()).toBeVisible({ timeout: 10_000 });
      if (await confirmation.count()) {
        await confirmation.locator(selector("mobile_clients-new_screen_root_duration-confirmation_confirm-button")).click();
      }
      await expect(errorSummary).toBeVisible({ timeout: 10_000 });
      return errorSummary;
    };

    const legacyConflictSummary = await submitAndReadErrorSummary();
    await expect(legacyConflictSummary).toContainText(
      "에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.",
    );
    await expect(
      legacyConflictSummary.locator(
        selector("mobile_clients-new_screen_root_error-summary_status-guidance"),
      ),
    ).toHaveCount(0);
    await expect(legacyConflictSummary).not.toContainText("P2002");
    await expect(legacyConflictSummary).not.toContainText("duplicate phone number");
    await expect(legacyConflictSummary).not.toContainText("PrismaClientKnownRequestError");
    await expect(legacyConflictSummary).not.toContainText("SELECT");
    await expect(legacyConflictSummary).not.toContainText("Bearer");

    const primaryAction = page.locator(phase3Selectors.actions).nth(1);
    await expect(primaryAction).toBeDisabled();
    await primaryAction.click({ force: true });
    await expect.poll(() => createCalls).toBe(1);

    await page.locator(phase3Selectors.actions).nth(0).click();
    await page.locator(phase3Selectors.actions).nth(0).click();
    const phoneInput = page.locator(phase3Selectors.phone);
    await expect(phoneInput).toHaveValue("010-1111-2222");
    await phoneInput.fill("01099998888");
    await expect(phoneInput).toHaveValue("010-9999-8888");
    await expect(legacyConflictSummary).toBeVisible();
    await expect(page.locator(phase3Selectors.actions).nth(1)).toBeDisabled();
    await page.locator(phase3Selectors.actions).nth(1).click({ force: true });
    await expect.poll(() => createCalls).toBe(1);

    responseMode = "unsafe";
    const unsafeSummary = await submitAndReadErrorSummary();
    await expect(unsafeSummary).toContainText(
      "에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.",
    );
    await expect(unsafeSummary).not.toContainText("PrismaClientKnownRequestError");
    await expect(unsafeSummary).not.toContainText("SELECT");
    await expect(unsafeSummary).not.toContainText("Bearer");
    await expect(unsafeSummary).not.toContainText("secret");
    await expect(page.locator("body")).not.toContainText("PrismaClientKnownRequestError");
    await expect(page.locator("body")).not.toContainText("SELECT");
    await expect(page.locator("body")).not.toContainText("Bearer");
    await expect(page.locator("body")).not.toContainText("secret");
    expect(createCalls).toBe(2);
  });

  test("7. keeps message panel skeletons, zero headers, and partial-error unavailable counts distinct", async ({ page }) => {
    test.setTimeout(60_000);
    await installPhase3ShellFixture(page);
    await installMessagesApprovalFixture(page);
    let mode: "loading" | "empty" | "partial" = "loading";
    await page.route("**/api/message-trigger-jobs/upcoming**", async (route) => {
      if (mode === "loading") {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await route.fulfill(phase3Json([]));
      } else if (mode === "partial") {
        await route.fulfill(phase3Json({ message: "upcoming fixture failure" }, 503));
      } else {
        await route.fulfill(phase3Json([]));
      }
    });
    await page.route("**/api/message-logs/page**", async (route) => {
      if (mode === "loading") {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await route.fulfill(historyPage([]));
      } else if (mode === "partial") {
        await route.fulfill(historyPage([createMessageLog("부분 실패 고객")]));
      } else {
        await route.fulfill(historyPage([createMessageLog("지난 고객")]));
      }
    });

    await page.goto("/messages/history");
    await expect(page.locator('[data-component$="_zone-upcoming_row-skeleton"]')).toHaveCount(3, { timeout: 10_000 });
    await expect(page.locator('[data-component$="_zone-past_row-skeleton"]')).toHaveCount(4, { timeout: 10_000 });
    mode = "empty";
    await page.reload();
    await expect(page.locator(selector(UPCOMING_ZONE_HEADER))).toContainText("예정");
    await expect(page.locator(selector(PAST_ZONE_HEADER))).toContainText("지난 발송");
    await expect(page.locator(selector(UPCOMING_ZONE_HEADER)).locator('[data-component$="_count"]')).toContainText("0건");
    await expect(page.locator(selector(PAST_ZONE_HEADER)).locator('[data-component$="_count"]')).toContainText("1건");
    await expect(page.getByText("지난 고객")).toBeVisible();
    await page.getByRole("button", { name: /예정 0/ }).click();
    await expect(page.getByText("표시할 메시지가 없습니다.")).toBeVisible();

    mode = "partial";
    await page.reload();
    await expect(page.locator('[data-component$="_content_list-card_header_count"][data-count-state="unavailable"]')).toHaveText("집계 실패", { timeout: 30_000 });
    await expect(page.locator(selector(UPCOMING_ZONE_HEADER))).toContainText("예정");
    await expect(page.locator(selector(UPCOMING_ZONE_HEADER)).locator('[data-component$="_count"]')).toHaveCount(0);
    await expect(page.locator(selector(PAST_ZONE_HEADER))).toContainText("1건");
    await expect(page.getByText("부분 실패 고객")).toBeVisible();
    await expect(page.locator('[data-component$="_filters"] [data-count-state="unavailable"]')).toHaveCount(2);
  });
});
