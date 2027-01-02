import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(process.cwd(), "src/components/app/mobile-redesign/redesign.css"), "utf8");

it("uses the app blue gradient for the menu profile card", () => {
  const profileCard = css.match(/^\.profile-card \{([^}]+)\}/m)?.[1] ?? "";

  expect(profileCard).toContain(
    "background: linear-gradient(135deg, hsl(var(--v3-primary)), hsl(214 100% 50%));",
  );
  expect(profileCard).not.toContain("--v3-purple");
});

describe("mobile redesign list rows", () => {
  it("prevents shrinking in the base rule for every list card", () => {
    const baseRule = css.match(/^\.list-item \{([^}]+)\}/m)?.[1];

    expect(baseRule).toMatch(/^\s*flex-shrink:\s*0;/m);
  });

  it("uses the rendered contracts slot to size the shell before hydration", () => {
    const page = readFileSync(join(process.cwd(), "src/app/(shell)/contracts/page.tsx"), "utf8");

    expect(page).toContain('data-slot="contracts-list-content"');
    // The route body class still lands after hydration; every rule it keys keeps a
    // slot-based twin (see contracts-route-first-paint.test.ts) so the first paint matches.
    const routeBodyClass = readFileSync(join(process.cwd(), "src/components/app/contracts/contract-route-body-class.ts"), "utf8");
    expect(routeBodyClass).toContain('CONTRACT_ROUTE_BODY_CLASS = "mobile-contracts-route"');
    expect(page).toContain("document.body.classList.add(CONTRACT_ROUTE_BODY_CLASS)");
    expect(css).toMatch(/body:has\(\[data-slot="contracts-list-content"\]\) \[data-slot="mobile-bottom-nav"\],\nbody\.mobile-contracts-route \[data-slot="mobile-bottom-nav"\] \{[^}]*grid-template-columns:/);
  });

  it("gives loading and loaded customer and employee rows the same bounded status column", () => {
    const statusColumn = css.match(
      /^:is\(\[data-slot="clients-content"\], \[data-slot="employees-content"\]\) \[data-slot="list-item"\] > \[data-slot="list-right"\] \{([^}]+)\}/m,
    )?.[1] ?? "";

    expect(statusColumn).toMatch(/^\s*flex: 0 0 min\(6\.5rem, 56%\);/m);
    expect(statusColumn).toMatch(/^\s*min-block-size: 1\.625rem;/m);
  });

  it("gives the skeleton and loaded filter pill count the same explicit block height", () => {
    const countRule = css.match(/^\.filter-pill \.filter-pill-count \{([^}]+)\}/m)?.[1] ?? "";

    expect(countRule).toMatch(/^\s*block-size:\s*calc\(1lh \+ 2px\);/m);
    expect(countRule).toMatch(/^\s*min-block-size:\s*calc\(1lh \+ 2px\);/m);
  });
});
