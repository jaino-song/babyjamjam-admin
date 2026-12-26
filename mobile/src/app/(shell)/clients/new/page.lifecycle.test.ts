import fs from "node:fs";

const source = fs.readFileSync(require.resolve("./page"), "utf8");

describe("mobile client form navigation lifecycle", () => {
  it("locks both header exits while saving or navigating", () => {
    expect(source).toContain("if (isSaving || leavingFormRef.current) return");
    expect(source.match(/disabled=\{isSaving\}/g)).toHaveLength(3);
  });

  it("R3 reads saved client data without querying the contract", () => {
    expect(source).not.toMatch(/eDocId|eformsign|client-prefill|useQuery/);
  });
});
