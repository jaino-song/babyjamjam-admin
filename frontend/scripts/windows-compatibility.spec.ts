import { expect, test } from "@playwright/test";

const branchCookies = /^(selected_branch_id|selected_organization_id)$/;
const roles = [
  { role: "admin", label: "지점장", dueCount: 1 },
  { role: "manager", label: "매니저", dueCount: 2 },
  { role: "user", label: "회원", dueCount: 3 },
];

for (const { role, label, dueCount } of roles) {
  test(`restores scoped ${role} cookies and renders the client directory`, async ({ baseURL, context, page }) => {
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
    );

    const login = await context.request.post("/api/auth/login", {
      data: {
        email: `windows-${role}@example.invalid`,
        password: "windows-smoke-fixture",
      },
    });
    expect(login.status()).toBe(200);
    const getBranchCookies = async () => (await context.cookies())
      .filter(({ name }) => branchCookies.test(name))
      .map(({ name, value }) => ({ name, value }));
    const branchId = `windows-branch-${role}`;
    expect(await getBranchCookies()).toEqual(expect.arrayContaining([
      { name: "selected_branch_id", value: branchId },
      { name: "selected_organization_id", value: branchId },
    ]));

    await context.clearCookies({ name: branchCookies });
    expect(await getBranchCookies()).toEqual([]);

    const [list, summary, navigation] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/api/clients"),
      page.waitForResponse((response) => new URL(response.url()).pathname === "/api/clients/list-summary"),
      page.goto("/clients"),
    ]);
    expect(navigation?.status()).toBe(200);
    await expect(page).toHaveURL("/clients");
    const recovered = (await navigation?.headerValues("set-cookie"))?.filter((header) =>
      branchCookies.test(header.split("=", 1)[0]),
    );
    expect(recovered).toEqual(expect.arrayContaining([
      expect.stringMatching(`^selected_branch_id=${branchId};`),
      expect.stringMatching(`^selected_organization_id=${branchId};`),
    ]));
    expect(list.status()).toBe(200);
    expect(summary.status()).toBe(200);
    const sidebar = page.getByRole("complementary", { name: "Sidebar Navigation" });
    const account = sidebar.getByRole("button", { name: new RegExp(`Windows ${role} ${label}$`) });
    await expect(account).toBeVisible();
    await expect(page.getByText(`Windows client ${role}`, { exact: true })).toBeVisible();
    const dueThisMonth = page.locator('[data-slot="stat-mini-content"]').filter({
      has: page.getByText("이번 달 출산 예정", { exact: true }),
    });
    await expect(dueThisMonth.locator('[data-slot="stat-mini-value"]')).toHaveText(String(dueCount));
  });
}
