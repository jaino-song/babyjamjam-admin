import { twMerge } from "tailwind-merge";
import { cn } from "..";

describe("cn role tokens", () => {
    it("merges a role font size with a default font size", () => {
        expect(cn("text-sm", "text-body")).toBe("text-body");
    });

    it("preserves a role font size alongside a text color", () => {
        expect(cn("text-body", "text-v3-dark")).toBe("text-body text-v3-dark");
    });

    it("merges a role radius with a default radius", () => {
        expect(cn("rounded-md", "rounded-control")).toBe("rounded-control");
    });

    it("merges a role shadow with a default shadow", () => {
        expect(cn("shadow-md", "shadow-card")).toBe("shadow-card");
    });

    it("preserves the default merge behavior for rounded-pill", () => {
        expect(cn("rounded-[12px]", "rounded-pill")).toBe(
            twMerge("rounded-[12px]", "rounded-pill"),
        );
    });
});
