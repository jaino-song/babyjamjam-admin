import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import NotificationPage from "../page";

jest.mock("@/lib/notification-config", () => ({
  NOTIFICATION_EMAIL_ENABLED: true,
  PWA_NOTIFICATIONS_ENABLED: false,
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({ data: { id: "user-1", email: "owner@example.com", role: "owner" } }),
}));

jest.mock("@/hooks/usePushNotification", () => ({
  usePushNotification: () => ({
    isSupported: true,
    isSubscribed: false,
    permission: "default",
    isLoading: false,
    error: null,
    subscribe: jest.fn(),
    unsubscribe: jest.fn(),
  }),
}));

jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => null }));
jest.mock("@/lib/api/client", () => ({ api: { post: jest.fn() } }));
jest.mock("@/services/api", () => ({
  settingsApi: {
    getNotificationPreferences: jest.fn().mockResolvedValue({ emailNotificationsEnabled: true }),
    updateNotificationPreferences: jest.fn(),
  },
}));

const PAGE_HAS = 'body:has([data-slot="notification-settings-page"])';
const ROUTE = "body.mobile-all-route";
const HTML_PAGE_HAS = 'html:has(body [data-slot="notification-settings-page"])';
const HTML_ROUTE = "html:has(body.mobile-all-route)";

type CssRule = { context: string; selectors: string[] };

function readCss() {
  return readFileSync(join(process.cwd(), "src/components/app/mobile-redesign/redesign.css"), "utf8");
}

function splitSelectors(prelude: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of prelude) {
    if (ch === "(" || ch === "[") depth += 1;
    if (ch === ")" || ch === "]") depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

// Parses only ACTIVE css: comments are stripped first, so a commented-out selector never counts.
function parseActiveRules(css: string): CssRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  const stack: { prelude: string; hasChild: boolean }[] = [];
  let buffer = "";
  for (const ch of source) {
    if (ch === "{") {
      if (stack.length > 0) stack[stack.length - 1].hasChild = true;
      stack.push({ prelude: buffer.trim(), hasChild: false });
      buffer = "";
    } else if (ch === "}") {
      const closed = stack.pop();
      if (closed && !closed.hasChild && !closed.prelude.startsWith("@")) {
        rules.push({
          context: stack.map((entry) => entry.prelude).join(" > "),
          selectors: splitSelectors(closed.prelude),
        });
      }
      buffer = "";
    } else if (ch === ";" && stack.length === 0) {
      buffer = "";
    } else {
      buffer += ch;
    }
  }
  return rules;
}

describe("NotificationPage first-paint geometry", () => {
  it("does not run the translating pop-up entrance on the settings card", () => {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <NotificationPage />
      </QueryClientProvider>,
    );
    const card = container.querySelector('[data-slot="notification-settings-card"]');

    expect(card).toBeInTheDocument();
    expect(card).not.toHaveClass("pop-up");
    expect(readCss()).toMatch(
      /body\.mobile-all-route \[data-slot="notification-settings-card"\]\s*\{\s*animation:\s*none;/,
    );
  });

  it("ignores selectors that only appear inside CSS comments", () => {
    const rules = parseActiveRules(`/* ${PAGE_HAS} .a, */ ${ROUTE} .a { color: red; }`);

    expect(rules).toEqual([{ context: "", selectors: [`${ROUTE} .a`] }]);
  });

  it("applies every mobile-all-route shell rule through the page-scoped selector in the same active rule, before the body class effect runs", () => {
    const rules = parseActiveRules(readCss());
    const routeRules = rules.filter((rule) => rule.selectors.some((sel) => sel.startsWith(`${ROUTE} `) || sel === ROUTE));

    expect(routeRules.length).toBeGreaterThan(0);
    for (const rule of routeRules) {
      for (const selector of rule.selectors.filter((sel) => sel === ROUTE || sel.startsWith(`${ROUTE} `))) {
        expect({ context: rule.context, selector, scoped: rule.selectors }).toEqual({
          context: rule.context,
          selector,
          scoped: expect.arrayContaining([selector.replace(ROUTE, PAGE_HAS)]),
        });
      }
    }

    const htmlRule = rules.find((rule) => rule.selectors.includes(HTML_ROUTE));
    expect(htmlRule?.selectors).toContain(HTML_PAGE_HAS);
  });
});
