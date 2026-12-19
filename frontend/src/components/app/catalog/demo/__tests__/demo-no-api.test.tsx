import { render } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { DemoDetailScreen } from "../DemoDetailScreen";
import { DemoFeedbackScreen } from "../DemoFeedbackScreen";
import { DemoFormScreen } from "../DemoFormScreen";
import { DemoListScreen } from "../DemoListScreen";

const originalResizeObserver = globalThis.ResizeObserver;

beforeAll(() => {
  // Radix measures checkbox and switch controls when they belong to a form.
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

const src = join(process.cwd(), "src");
const catalog = join(src, "components/app/catalog");
const routes = join(src, "app/(protected)/catalog/demo");
const exactImports = ["react", "next/link", "next/navigation", "lucide-react", "@/lib/utils", "@/hooks/use-toast"];
const importDirectories = [
  "@/components/ui/", "@/components/app/ui/", "@/components/app/v3/", "@/components/app/catalog/",
];

function allowed(file: string, specifier: string) {
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(file), specifier);
    return target.startsWith(catalog + "/") || target.startsWith(routes + "/");
  }
  return exactImports.includes(specifier) || importDirectories.some((directory) => specifier.startsWith(directory));
}

function sourceFiles(directory: string) {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith("__tests__/"))
    .map((file) => join(directory, file));
}

it("restricts the demo to the agreed import allowlist", () => {
  const violations: string[] = [];
  for (const file of [...sourceFiles(join(catalog, "demo")), ...sourceFiles(routes)]) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    function check(specifier: ts.Expression) {
      if (!ts.isStringLiteral(specifier) || !allowed(file, specifier.text)) {
        violations.push(`${relative(src, file)}: ${specifier.getText(source)}`);
      }
    }
    function visit(node: ts.Node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        check(node.moduleSpecifier);
      }
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
        if (node.arguments[0]) check(node.arguments[0]);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(violations).toEqual([]);
});

it.each([
  ["list", DemoListScreen], ["detail", DemoDetailScreen], ["form", DemoFormScreen], ["feedback", DemoFeedbackScreen],
] as const)("renders %s without API calls or a query provider", (_, Screen) => {
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const fetch = jest.fn(() => { throw new Error("Demo called fetch"); });
  const open = jest.spyOn(XMLHttpRequest.prototype, "open").mockImplementation(() => {
    throw new Error("Demo opened an XMLHttpRequest");
  });
  Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: fetch });
  try {
    const { unmount } = render(<Screen />);
    unmount();
    expect(fetch).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  } finally {
    open.mockRestore();
    if (originalFetch) Object.defineProperty(globalThis, "fetch", originalFetch);
    else Reflect.deleteProperty(globalThis, "fetch");
  }
});
