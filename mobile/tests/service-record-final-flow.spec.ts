import { expect, test } from "@playwright/test";

import { isoDateInKorea, KOREAN_HOLIDAY_CALENDAR } from "../src/lib/date/business-days";

test.use({
  storageState: { cookies: [], origins: [] },
  timezoneId: "UTC",
});

const TEST_NOW = new Date("2026-07-14T15:30:00.000Z");
const todayKst = isoDateInKorea(TEST_NOW);

test.beforeEach(async ({ context, page }) => {
  const expectedHost = new URL(test.info().project.use.baseURL ?? "http://127.0.0.1").hostname;
  await context.route("**/*", (route) => new URL(route.request().url()).hostname === expectedHost
    ? route.continue()
    : route.abort());
  await page.clock.setFixedTime(TEST_NOW);
});

const header = {
  momName: "김산모",
  momBirth: "1990-01-01",
  babyName: "김아기",
  babyBirth: "2026-07-14",
  babyWeight: "3.2",
  deliveryType: "자연분만",
};

async function mockShellRequests(page: import("@playwright/test").Page) {
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  // Token-page branch calendar. Registered after the catch-all above (later routes win),
  // because an empty `{}` body would make the calendar fail to load.
  await page.route(/\/api\/service-record\/[^/]+\/holidays\?year=\d+$/, (route) => {
    const year = Number(new URL(route.request().url()).searchParams.get("year"));
    return route.fulfill({
      json: {
        year,
        revision: 1,
        supported: true,
        holidays: (KOREAN_HOLIDAY_CALENDAR[year] ?? []).map((date) => ({ date, name: "공휴일" })),
      },
    });
  });
}

// The how-to guide opens by itself over a first-time (no saved header) service-info step, and
// as a modal it makes the form behind it inaccessible. A caregiver skips it with 건너뛰기; do
// the same through the real UI. It asserts the dialog is open first, so a regression of the
// auto-open fails here instead of passing silently.
async function dismissServiceRecordGuide(page: import("@playwright/test").Page) {
  const guide = page.getByRole("dialog", { name: "제공기록지 작성 가이드" });
  await expect(guide).toBeVisible();
  await guide.getByRole("button", { name: "건너뛰기" }).click();
  await expect(guide).toBeHidden();
}

async function signServiceRecord(page: import("@playwright/test").Page) {
  const signaturePad = page.getByLabel("산모 서명 입력");
  await expect(signaturePad).toBeVisible();
  // page.mouse works in viewport coordinates and never auto-scrolls, so the pad
  // has to be brought into view before its box is read — the confirm step is
  // taller than the viewport and the pad sits below the fold.
  await signaturePad.scrollIntoViewIfNeeded();

  const box = await signaturePad.boundingBox();
  if (!box) throw new Error("산모 서명 입력 영역을 찾을 수 없습니다.");

  await page.mouse.move(box.x + 24, box.y + 24);
  await page.mouse.down();
  await page.mouse.move(box.x + 96, box.y + 56, { steps: 5 });
  await page.mouse.up();
}

test("백엔드 서비스 일수만큼 제공기록표를 생성한다", async ({ page }) => {
  const token = "dynamic-service-days";

  await mockShellRequests(page);
  await page.route(`**/api/service-record/${token}/link`, (route) => route.fulfill({ json: { valid: true } }));
  await page.route(`**/api/service-record/${token}/verify`, (route) => route.fulfill({ status: 201, json: { ok: true, accessToken: "access-token" } }));
  await page.route(`**/api/service-record/${token}/context`, (route) => route.fulfill({
    json: {
      employee: { id: 1, name: "김제공" },
      client: { id: 1, name: "테스트 고객" },
      totalSessions: 20,
      startDate: todayKst,
      header,
      sessions: [],
    },
  }));

  await page.goto(`/service-record/${token}`);
  await expect(page.getByText("제공기록표", { exact: true })).toBeVisible();
  await expect(page.locator('[data-component="mobile_service-record_wizard_body_day-grid"] > button')).toHaveCount(20);
  await expect(page.locator('[data-component="mobile_service-record_wizard_body_day-grid_day_number"]').filter({ hasText: "20" })).toHaveCount(1);
});

test("서비스 제공일을 달력에서 골라 기록을 작성한다", async ({ page }) => {
  const token = "service-date-calendar";
  let submitted = false;
  let submittedBody: Record<string, unknown> | null = null;

  await mockShellRequests(page);
  await page.route(`**/api/service-record/${token}/link`, (route) => route.fulfill({ json: { valid: true } }));
  await page.route(`**/api/service-record/${token}/verify`, (route) => route.fulfill({ status: 201, json: { ok: true, accessToken: "access-token" } }));
  await page.route(`**/api/service-record/${token}/sessions/1/submit`, async (route) => {
    submittedBody = route.request().postDataJSON() as Record<string, unknown>;
    submitted = true;
    await route.fulfill({ status: 201, json: { ok: true } });
  });
  await page.route(`**/api/service-record/${token}/context`, (route) => route.fulfill({
    json: {
      org: { name: "테스트 제공기관", hours: "" },
      employee: { id: 1, name: "김제공" },
      client: { id: 1, name: "테스트 고객" },
      totalSessions: 2,
      startDate: "2026-07-20",
      endDate: "2026-07-31",
      header,
      sessions: submitted ? [{ sessionIndex: 1, serviceDate: "2026-07-21", locked: true, momApproval: "approved" }] : [],
      recordStatus: "IN_PROGRESS",
    },
  }));

  await page.goto(`/service-record/${token}`);
  await expect(page.getByText("서비스 제공 기록은 해당 날짜에만 기록이 가능합니다.", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "기록 시작" }).click();

  const serviceDate = page.getByLabel("서비스 제공일");
  await expect(serviceDate).toHaveValue("");
  await serviceDate.click();
  const dateSheet = page.getByRole("dialog");
  await dateSheet.getByRole("button", { name: "2026.07.21(화)", exact: true }).click();
  await dateSheet.getByRole("button", { name: "선택", exact: true }).click();
  await expect(dateSheet).toBeHidden();
  await expect(serviceDate).toHaveValue(/2026-07-21/);
  await expect(page.locator("#service-record-date-helper")).toHaveText("");
  await expect(page.getByRole("button", { name: "열상" })).toBeEnabled();
  await page.getByRole("button", { name: "열상" }).click();
  await page.getByLabel("식사").fill("3");
  await page.getByLabel("간식").fill("2");
  await page.getByRole("button", { name: "다음", exact: true }).click();

  await expect(page.locator('[data-component="mobile_service-record_wizard_body_day-title"]')).toHaveText("신생아 기록");
  await page.getByLabel("체온").fill("36.5");
  const breastFeedingField = page.locator('[data-component="mobile_service-record_wizard_body_day-field_breast-feeding"]');
  const formulaFeedingField = page.locator('[data-component="mobile_service-record_wizard_body_day-field_formula-feeding"]');
  await breastFeedingField.getByRole("spinbutton").fill("5");
  await formulaFeedingField.getByLabel("횟수").fill("4");
  await formulaFeedingField.getByLabel("회당").fill("80");
  await page.getByRole("button", { name: "다음", exact: true }).click();

  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(page.locator('[data-slot="lab-msg"][data-tone="error"]').filter({ hasText: "결제 확인을 눌러 주세요" })).toBeVisible();
  await page.getByRole("button", { name: "결제 확인 완료" }).click();
  await page.getByRole("button", { name: "다음", exact: true }).click();

  await signServiceRecord(page);
  await page.getByRole("button", { name: "확인", exact: true }).click();
  const submitDialog = page.getByRole("dialog", { name: "제출하시겠어요?" });
  await expect(submitDialog).toBeVisible();
  await submitDialog.getByRole("button", { name: "확인", exact: true }).click();

  await expect(submitDialog).toBeHidden();
  expect(submittedBody).toMatchObject({ serviceDate: "2026-07-21" });
});

test("마지막 회차 제출 후 별도 버튼 없이 최종 제출을 완료한다", async ({ page }) => {
  const token = "final-service-record";
  let headerSaved = false;
  let headerRequestBody: Record<string, unknown> | null = null;
  let submitted = false;
  let finalizeCalls = 0;
  let submittedBody: Record<string, unknown> | null = null;

  await mockShellRequests(page);
  await page.route(`**/api/service-record/${token}/link`, (route) => route.fulfill({ json: { valid: true } }));
  await page.route(`**/api/service-record/${token}/verify`, (route) => route.fulfill({ status: 201, json: { ok: true, accessToken: "access-token" } }));
  await page.route(`**/api/service-record/${token}/header`, async (route) => {
    headerSaved = true;
    headerRequestBody = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ json: { ok: true } });
  });
  await page.route(`**/api/service-record/${token}/sessions/1/submit`, async (route) => {
    submittedBody = route.request().postDataJSON() as Record<string, unknown>;
    submitted = true;
    await route.fulfill({ status: 201, json: { ok: true } });
  });
  await page.route(`**/api/service-record/${token}/finalize`, async (route) => {
    finalizeCalls += 1;
    await route.fulfill({ json: { ok: true } });
  });
  await page.route(`**/api/service-record/${token}/context`, (route) => route.fulfill({
    json: {
      org: { name: "테스트 제공기관", hours: "" },
      employee: { id: 1, name: "김제공" },
      client: { id: 1, name: "테스트 고객" },
      totalSessions: 1,
      startDate: todayKst,
      header: headerSaved ? header : null,
      sessions: submitted ? [{ sessionIndex: 1, serviceDate: "2026-07-15", locked: true, momApproval: "approved" }] : [],
      recordStatus: submitted ? "WAITING_FOR_END" : "IN_PROGRESS",
    },
  }));

  await page.goto(`/service-record/${token}`);
  await dismissServiceRecordGuide(page);
  const momBirth = page.getByLabel("산모 생년월일", { exact: true });
  const babyBirth = page.getByLabel("신생아 출생일자", { exact: true });
  // The format hint lives in the label-row slot now, so the labels carry no "(YYYY-MM-DD)"
  // suffix and the placeholders are realistic example dates.
  await expect(momBirth).toHaveAttribute("placeholder", "1994-03-15");
  await expect(babyBirth).toHaveAttribute("placeholder", "2026-09-20");
  await page.getByLabel("산모 성명", { exact: true }).fill(header.momName);
  await momBirth.fill("19900101");
  await page.getByLabel("신생아 성명", { exact: true }).fill(header.babyName);
  await babyBirth.fill("20260714");
  await page.getByLabel("신생아 몸무게 (kg)").fill(header.babyWeight);
  // Eight-digit entries format into the ISO contract while typing.
  await expect(momBirth).toHaveValue(header.momBirth);
  await expect(babyBirth).toHaveValue(header.babyBirth);
  await page.getByRole("button", { name: "다음", exact: true }).click();

  await page.getByRole("button", { name: "기록 시작" }).click();
  // 다음 stays pressable; pressing it with unanswered items shows the messages in their
  // label-row slots instead of advancing.
  await expect(page.locator('[data-slot="lab-msg"][data-tone="error"]')).toHaveCount(0);
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(page.locator('[data-slot="lab-msg"][data-tone="error"]').first()).toBeVisible();
  await expect(page.locator('[data-component="mobile_service-record_wizard_body_day-title"]')).not.toHaveText("신생아 기록");
  await page.getByLabel("서비스 제공일").click();
  const dateSheet = page.getByRole("dialog");
  await dateSheet.getByRole("button", { name: "2026.07.15(수) 오늘", exact: true }).click();
  await dateSheet.getByRole("button", { name: "선택", exact: true }).click();
  await expect(dateSheet).toBeHidden();
  await page.getByLabel("식사").fill("3");
  await page.getByLabel("간식").fill("2");
  await page.getByRole("button", { name: "다음", exact: true }).click();

  await page.getByLabel("체온").fill("36.5");
  const breastFeedingField = page.locator('[data-component="mobile_service-record_wizard_body_day-field_breast-feeding"]');
  const formulaFeedingField = page.locator('[data-component="mobile_service-record_wizard_body_day-field_formula-feeding"]');
  await breastFeedingField.getByRole("spinbutton").fill("5");
  await formulaFeedingField.getByLabel("횟수").fill("4");
  await formulaFeedingField.getByLabel("회당").fill("80");
  await page.getByRole("button", { name: "다음", exact: true }).click();

  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(page.locator('[data-slot="lab-msg"][data-tone="error"]').filter({ hasText: "결제 확인을 눌러 주세요" })).toBeVisible();
  await page.getByRole("button", { name: "결제 확인 완료" }).click();
  await page.getByRole("button", { name: "다음", exact: true }).click();

  await signServiceRecord(page);
  await page.getByRole("button", { name: "확인", exact: true }).click();
  const submitDialog = page.getByRole("dialog", { name: "제출하시겠어요?" });
  await expect(submitDialog).toBeVisible();
  await submitDialog.getByRole("button", { name: "확인", exact: true }).click();

  await expect(page.getByText("최종 제출 완료", { exact: true })).toBeVisible();
  await expect(page.getByText("제공기록지 제출이 완료되었습니다.", { exact: true })).toBeVisible();
  expect(finalizeCalls).toBe(0);
  expect(headerRequestBody).toMatchObject({
    momName: header.momName,
    momBirth: header.momBirth,
    babyName: header.babyName,
    babyBirth: header.babyBirth,
    babyWeight: header.babyWeight,
    deliveryType: header.deliveryType,
  });
  expect(submittedBody).toMatchObject({
    serviceDate: "2026-07-15",
    clientSignature: expect.any(String),
    momApproval: "approved",
    paymentConfirmed: true,
  });
});

test("기본정보 저장 실패 시 입력값을 보존하고 다음 단계로 이동하지 않는다", async ({ page }) => {
  const token = "header-save-failure";

  await mockShellRequests(page);
  await page.route(`**/api/service-record/${token}/link`, (route) => route.fulfill({ json: { valid: true } }));
  await page.route(`**/api/service-record/${token}/verify`, (route) => route.fulfill({
    status: 201,
    json: { ok: true, accessToken: "access-token" },
  }));
  await page.route(`**/api/service-record/${token}/header`, (route) => route.fulfill({
    status: 500,
    json: { message: "기본정보 저장에 실패했어요." },
  }));
  await page.route(`**/api/service-record/${token}/context`, (route) => route.fulfill({
    json: {
      org: { name: "테스트 제공기관", hours: "" },
      employee: { id: 1, name: "김제공" },
      client: { id: 1, name: "테스트 고객" },
      totalSessions: 1,
      startDate: todayKst,
      header: null,
      sessions: [],
      recordStatus: "IN_PROGRESS",
    },
  }));

  await page.goto(`/service-record/${token}`);
  await dismissServiceRecordGuide(page);
  const momBirth = page.getByLabel("산모 생년월일", { exact: true });
  const babyBirth = page.getByLabel("신생아 출생일자", { exact: true });
  await expect(momBirth).toHaveAttribute("placeholder", "1994-03-15");
  await expect(babyBirth).toHaveAttribute("placeholder", "2026-09-20");
  // Nothing is flagged on first load; an unfinished date shows a hint while focused
  // and a red error in the same label-row slot once the field is left.
  const momBirthSlot = page.locator("#service-record-header-momBirth-error");
  await expect(momBirthSlot).toHaveText("");
  await momBirth.fill("1990");
  await expect(momBirthSlot).toHaveText("예: 19940315");
  await momBirth.blur();
  await expect(momBirthSlot).toHaveText("8자리로 입력해 주세요");
  await expect(momBirth).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("산모 성명", { exact: true }).fill(header.momName);
  await momBirth.fill("19900101");
  await page.getByLabel("신생아 성명", { exact: true }).fill(header.babyName);
  await babyBirth.fill("20260714");
  await page.getByLabel("신생아 몸무게 (kg)").fill(header.babyWeight);
  await expect(momBirth).toHaveValue(header.momBirth);
  await expect(babyBirth).toHaveValue(header.babyBirth);
  await expect(momBirthSlot).toHaveText("");
  await page.getByRole("button", { name: "다음", exact: true }).click();

  await expect(page.getByText("기본정보 저장에 실패했어요.", { exact: true })).toBeVisible();
  await expect(page.locator('[data-component="mobile_service-record_wizard_body_service-title"]')).toHaveText("서비스 기본정보");

  await page.reload();
  // The save failed, so no header exists and the guide opens again on the reloaded step.
  await dismissServiceRecordGuide(page);
  await expect(page.getByLabel("산모 성명", { exact: true })).toHaveValue(header.momName);
  await expect(momBirth).toHaveValue(header.momBirth);
  await expect(page.getByLabel("신생아 성명", { exact: true })).toHaveValue(header.babyName);
  await expect(babyBirth).toHaveValue(header.babyBirth);
});

test("switching first to second and back keeps each baby draft", async ({ page, context }) => {
  const babies = [
    { token: "qa-first-baby", rank: 1, ordinal: "첫째", babyName: "이아기" },
    { token: "qa-second-baby", rank: 2, ordinal: "둘째", babyName: "이애기" },
  ] as const;
  const cookieName = "service_record_access";
  const apiPath = (token: string) => `/api/service-record/${token}`;
  const verified = new Set<string>();
  const savedHeaders = new Map<string, typeof header>();

  await mockShellRequests(page);
  for (const { token, rank, babyName } of babies) {
    const path = apiPath(token);
    await page.route(`**${path}/link`, route => route.fulfill({ json: { valid: true } }));
    await page.route(`**${path}/verify`, async route => {
      expect(route.request().postDataJSON()).toEqual({ phone: "010-0000-9001" });
      verified.add(token);
      await route.fulfill({
        status: 201, json: { ok: true },
        headers: { "set-cookie": `${cookieName}=fixture-${rank}; Path=${path}; HttpOnly; SameSite=Lax` },
      });
    });
    await page.route(`**${path}/context`, async route => {
      const cookie = await route.request().headerValue("cookie");
      const scopedCookies = (cookie ?? "").split("; ").filter(part => part.startsWith(`${cookieName}=`));
      if (!scopedCookies.length) {
        await route.fulfill({ status: 401, json: { code: "AUTH_REQUIRED" } });
        return;
      }
      expect(scopedCookies).toEqual([`${cookieName}=fixture-${rank}`]);
      await route.fulfill({
        json: {
          header: savedHeaders.get(token) ?? null,
          babyId: `baby-${rank}`, babyRank: rank, babyCount: 2, totalSessions: 2, startDate: todayKst,
          sessions: [{ sessionIndex: 1, serviceDate: todayKst, locked: false, answers: { meals_meal: rank } }],
        },
      });
    });
    await page.route(`**${path}/header`, async route => {
      expect(await route.request().headerValue("cookie")).toContain(`${cookieName}=fixture-${rank}`);
      const submittedHeader = { ...header, babyName };
      expect(route.request().method()).toBe("PUT");
      expect(route.request().postDataJSON()).toEqual(submittedHeader);
      savedHeaders.set(token, submittedHeader);
      await route.fulfill({ json: { ok: true } });
    });
  }

  const phoneInput = page.getByLabel("휴대폰 번호", { exact: true });
  const meal = page.getByLabel("식사", { exact: true });
  async function openDraft(baby: typeof babies[number], needsVerification: boolean) {
    await page.goto(`/service-record/${baby.token}`);
    const title = page.getByRole("heading", { name: `${baby.ordinal}(${baby.babyName}) 제공기록지` });
    if (needsVerification) {
      await expect(phoneInput).toBeVisible();
      await expect(title).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("산모·신생아 건강관리 서비스 제공기록지");
      await expect(page.getByText(/첫째\(이아기\)|둘째\(이애기\)/)).toHaveCount(0);
      await phoneInput.fill("01000009001");
      await page.getByRole("button", { name: "확인하기" }).click();
      await dismissServiceRecordGuide(page);
      const unnamed = `${baby.ordinal} 아기`;
      await expect(page.getByRole("heading", { name: `${unnamed} 제공기록지` })).toBeVisible();
      await page.getByLabel("산모 성명", { exact: true }).fill(header.momName);
      await page.getByLabel("산모 생년월일", { exact: true }).fill(header.momBirth);
      await page.getByLabel(`${unnamed} 성명`, { exact: true }).fill(baby.babyName);
      await page.getByLabel(`${unnamed} 출생일자`, { exact: true }).fill(header.babyBirth);
      await page.getByLabel(`${unnamed} 몸무게 (kg)`, { exact: true }).fill(header.babyWeight);
      await expect(title).toHaveCount(0);
      await page.getByRole("button", { name: "다음", exact: true }).click();
      await expect(title).toBeVisible();
      await page.reload();
    }
    await expect(title).toBeVisible();
    await expect(phoneInput).toHaveCount(0);
    await page.getByRole("button", { name: "기록 시작" }).click();
    await expect(meal).toBeVisible();
  }

  await openDraft(babies[0], true);
  await expect(meal).toHaveValue("1");
  await meal.fill("3");
  await openDraft(babies[1], true);
  await expect(meal).toHaveValue("2");
  await meal.fill("4");
  await openDraft(babies[0], false);
  await expect(meal).toHaveValue("3");
  await openDraft(babies[1], false);
  await expect(meal).toHaveValue("4");

  expect(verified).toEqual(new Set(babies.map(baby => baby.token)));
  const cookies = (await context.cookies()).filter(cookie => cookie.name === cookieName);
  expect(cookies.map(({ path, httpOnly }) => ({ path, httpOnly }))).toEqual(expect.arrayContaining(
    babies.map(baby => ({ path: apiPath(baby.token), httpOnly: true })),
  ));
  expect(cookies).toHaveLength(2);
});
