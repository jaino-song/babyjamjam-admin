/** @jest-environment node */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const src = join(process.cwd(), "src");
const catalogDirectories = [
  "app/(protected)/catalog/",
  "components/app/catalog/",
];
const componentDirectory = join(src, "components/app/catalog");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.(?:[cm]?[jt]sx?|css|mdx)$/.test(path) ? [path] : [];
  });
}

it("keeps catalog imports and route literals inside catalog directories", () => {
  const violations = sourceFiles(src).flatMap((file) => {
    const path = relative(src, file);
    if (catalogDirectories.some((directory) => path.startsWith(directory))) return [];
    const source = readFileSync(file, "utf8");
    const importsCatalog = /["'\x60][^"'\x60\r\n]*components\/app\/catalog(?=[/"'\x60])/.test(source)
      || [...source.matchAll(/["'\x60](\.{1,2}\/[^"'\x60\r\n]+)["'\x60]/g)].some(([, specifier]) => {
        const target = resolve(dirname(file), specifier);
        return target === componentDirectory || target.startsWith(componentDirectory + "/");
      });
    const linksCatalog = /["'\x60]\/catalog(?=["'\x60/?#])/.test(source);
    return importsCatalog || linksCatalog ? [path] : [];
  });

  expect(violations).toEqual([]);
});
