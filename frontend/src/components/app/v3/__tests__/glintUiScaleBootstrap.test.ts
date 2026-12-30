import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToString } from "react-dom/server.node";
import RootLayout from "@/app/layout";
import { getGlintUiScaleForWindow } from "../useGlintUiScale";

jest.mock("@/app/actions/locale", () => ({ getLocale: async () => "ko" }));
jest.mock("@/providers/QueryProvider", () => ({ QueryProvider: ({ children }: { children: unknown }) => children }));
jest.mock("@/providers/LocaleProvider", () => ({ LocaleProvider: ({ children }: { children: unknown }) => children }));
jest.mock("@/components/ui/toaster", () => ({ Toaster: () => null }));
jest.mock("@/providers/LeaveGuardPopStateBootstrap", () => ({
  LeaveGuardPopStateBootstrap: () => createElement("template", { id: "leave-guard" }),
}));

const scaleProperty = "--glint-ui-viewport-scale";

describe("Glint scale prepaint bootstrap", () => {
  let markup: Document;

  beforeAll(async () => {
    const layout = await RootLayout({ children: createElement("main", null, "Shell content") });
    markup = new DOMParser().parseFromString(renderToString(layout), "text/html");
  });

  function startBootstrap(innerWidth: number, outerWidth: number) {
    const body = document.createElement("body");
    const visualViewport = new EventTarget();
    let nextFrame: FrameRequestCallback | undefined;
    const viewport = Object.assign(new EventTarget(), {
      innerWidth,
      outerWidth,
      visualViewport,
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        nextFrame = callback;
        return 1;
      },
      cancelAnimationFrame: () => { nextFrame = undefined; },
    });

    const scriptSource = markup.body.querySelector("script")?.textContent ?? "";
    expect(scriptSource).toBeTruthy();
    runInNewContext(scriptSource, { document: { body }, window: viewport });

    return {
      viewport,
      readScale: () => body.style.getPropertyValue(scaleProperty),
      flushFrame: () => {
        const callback = nextFrame;
        nextFrame = undefined;
        callback?.(0);
      },
    };
  }

  it("renders a synchronous inline script before the existing guard and shell", () => {
    const [script, guard, shell] = Array.from(markup.body.children);
    expect(script?.tagName).toBe("SCRIPT");
    expect(script?.getAttributeNames()).toEqual([]);
    expect(markup.body.hasAttribute("style")).toBe(false);
    expect(guard.id).toBe("leave-guard");
    expect(shell.getAttribute("data-component")).toBe("desktop_shell_root");
    expect(shell.querySelector("main")?.textContent).toBe("Shell content");
  });

  it.each([
    [1280, 1024, "0.765"],
    [1366, 1366, "0.8538"],
    [1440, 1440, "0.9"],
    [1920, 1920, "0.99"],
    [767, 959, "1"],
    [768, 960, "0.765"],
    [1152, 1440, "0.9"],
    [1800, 1440, "0.9"],
    [1280, 0, "0.8"],
  ])("sets the hook's exact scale before hydration for %i inner and %i outer pixels", (innerWidth, outerWidth, expected) => {
    const { readScale } = startBootstrap(innerWidth, outerWidth);

    expect(readScale()).toBe(expected);
    expect(readScale()).toBe(String(getGlintUiScaleForWindow({ innerWidth, outerWidth })));
  });

  it("refreshes the inherited scale on window and visual viewport resize without a mounted shell", () => {
    const { viewport, readScale, flushFrame } = startBootstrap(1366, 1366);
    expect(readScale()).toBe("0.8538");

    viewport.innerWidth = 1440;
    viewport.outerWidth = 1440;
    viewport.dispatchEvent(new Event("resize"));
    flushFrame();
    expect(readScale()).toBe("0.9");

    viewport.innerWidth = 767;
    viewport.visualViewport.dispatchEvent(new Event("resize"));
    flushFrame();
    expect(readScale()).toBe("1");
  });
});
