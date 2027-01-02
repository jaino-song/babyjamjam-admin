import fs from "node:fs";
import path from "node:path";

const css = fs.readFileSync(path.join(__dirname, "page.module.css"), "utf8");
const source = fs.readFileSync(require.resolve("./page"), "utf8");
const controls = fs.readFileSync(
  path.join(__dirname, "../../../../components/app/employees/employee-wizard-controls.tsx"),
  "utf8",
);
const rule = (selector: string, stylesheet = css) => {
  const start = stylesheet.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return stylesheet.slice(start, stylesheet.indexOf("}", start));
};

describe("mobile employees form unified styles", () => {
  it("keeps the navbar class with a 32px face and 44px hit area", () => {
    expect(controls).toContain("styles.navbarIconButton");
    expect(rule(".navbarIconButton")).toContain("width: 32px;");
    expect(rule(".navbarIconButton")).toContain("height: 32px;");
    expect(rule(".navbarIconButton")).toContain("position: relative;");
    expect(rule(".navbarIconButton::after")).toContain("position: absolute;");
    expect(rule(".navbarIconButton::after")).toContain("inset: -6px;");
    expect(rule(".navbarIconButton::after")).toContain('content: "";');
  });

  it("keeps the card class with the shared white surface", () => {
    expect(source).toContain("styles.formCard");
    for (const declaration of ["background: #fff;", "border: 0;", "border-radius: 16px;", "box-shadow: 0 4px 24px rgba(25, 48, 77, 0.06);"]) {
      expect(rule(".formCard")).toContain(declaration);
    }
  });

  it("keeps the action classes with 40px pills and a 1:2 ratio", () => {
    expect(controls).toContain("styles.actionButton");
    expect(controls).toContain("styles.secondary");
    expect(controls).toContain("styles.primary");
    const secondaryAt = source.indexOf('tone="secondary"');
    expect(secondaryAt).toBeGreaterThanOrEqual(0);
    expect(source.indexOf('tone="primary"')).toBeGreaterThan(secondaryAt);
    for (const declaration of ["border-radius: 9999px;", "height: 40px;", "min-height: 0;", "box-sizing: border-box;", "flex: 1 1 0;", "min-width: 0;"]) {
      expect(rule(".actionButton")).toContain(declaration);
    }
    expect(rule(".primary")).toContain("flex: 2 1 0;");
  });

  it.each(['.formInput'])("sizes %s as a 44px control with 16px type", (selector) => {
    for (const declaration of ["height: 44px;", "font-size: 16px;", "border-radius: 12px;", "background: white;"]) {
      expect(rule(selector)).toContain(declaration);
    }
  });
});

it("matches the client wizard secondary action", () => {
  const secondary = rule(".secondary");
  expect(secondary).toContain("background: #fff;");
  expect(secondary).toContain("color: #004bad;");
  expect(secondary).toContain("border: 2px solid #004bad;");
  expect(secondary).toContain("box-shadow: none;");
});

it("uses the blue progress gradient", () => {
  expect(rule(".progressFill")).toContain(
    "background: linear-gradient(90deg, hsl(var(--v3-primary)), hsl(214 100% 50%));",
  );
});

it("does not use the purple hue in the wizard stylesheet", () => {
  expect(css).not.toContain("hsl(267");
});

it("keeps the progress and secondary action declarations in sync with the client wizard", () => {
  const clientCss = fs.readFileSync(path.join(__dirname, "../../clients/new/page.module.css"), "utf8");

  const progressBackground = /^\s*background: [^;]+;/gm;
  expect(rule(".progressFill").match(progressBackground)).toEqual(
    rule(".progressFill", clientCss).match(progressBackground),
  );

  const secondaryDeclarations = /^\s*(?:background|color|border|box-shadow): [^;]+;/gm;
  expect(rule(".secondary").match(secondaryDeclarations)).toEqual(
    rule(".secondaryButton", clientCss).match(secondaryDeclarations),
  );
});

it("keeps the label class with 12px type and no uppercase transformation", () => {
  expect(source).toContain("styles.formLabel");
  expect(rule(".formLabel")).toContain("font-size: 12px;");
  expect(rule(".formLabel")).toContain("text-transform: none;");
});

it("uses exact grid tracks for padded wizard actions", () => {
  expect(rule(".actions")).toContain("display: grid;");
  expect(rule(".actions")).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);");
  expect(rule(".actions > :only-child")).toContain("grid-column: 1 / -1;");
});
