import { readFileSync } from "node:fs";
import path from "node:path";

describe("mobile theme color", () => {
  it.each(["(shell)", "(public)"])("uses the header blue in the %s layout", (routeGroup) => {
    const layout = readFileSync(path.join(process.cwd(), "src/app", routeGroup, "layout.tsx"), "utf8");

    expect(layout).toContain('themeColor: "#004bad"');
    expect(layout).not.toContain("#12366a");
  });

  it("uses the header blue in the web manifest", () => {
    const manifest = JSON.parse(readFileSync(path.join(process.cwd(), "public/manifest.json"), "utf8"));

    expect(manifest.theme_color).toBe("#004BAD");
  });
});
