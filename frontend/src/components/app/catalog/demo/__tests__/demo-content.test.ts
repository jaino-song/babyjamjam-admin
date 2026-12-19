/** @jest-environment node */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { demoContent } from "../demo-content";

const root = join(process.cwd(), "src/components/app/catalog/demo");
const routes = join(process.cwd(), "src/app/(protected)/catalog/demo");
const contentFile = join(root, "demo-content.ts");

function sourceFiles(directory: string) {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => join(directory, file));
}

function literalStrings(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const strings: string[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isStringLiteralLike(node) || ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)
    ) strings.push(node.text);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return strings;
}

it("uses only the placeholder phone number and contains no email address", () => {
  expect(demoContent).toBeDefined();
  expect(readFileSync(contentFile, "utf8")).not.toContain("@");
  for (const value of literalStrings(contentFile)) {
    for (const phone of value.match(/\d{2,3}-\d{3,4}-\d{4}/g) ?? []) {
      expect(phone).toBe("010-0000-0000");
    }
  }
});

it("keeps Hangul strings in the content module", () => {
  const violations = [...sourceFiles(root), ...sourceFiles(routes)]
    .filter((file) => file !== contentFile)
    .filter((file) => literalStrings(file).some((value) => /\p{Script=Hangul}/u.test(value)));
  expect(violations).toEqual([]);
});
