import { render } from "@testing-library/react";

import { AlertDescription } from "./alert";

describe("AlertDescription", () => {
  it("renders as before by default", () => {
    const { container, rerender } = render(<AlertDescription data-component="x" />);

    expect(container.firstElementChild?.className).toBe("text-sm [&_p]:leading-relaxed");
    expect(container.firstElementChild?.getAttributeNames().sort()).toEqual(["class", "data-component"]);

    rerender(<AlertDescription data-component="x" wordBreak="normal" />);

    expect(container.firstElementChild?.className).toBe("text-sm [&_p]:leading-relaxed");
    expect(container.firstElementChild?.getAttributeNames().sort()).toEqual(["class", "data-component"]);
  });

  it("keeps Korean words whole when asked", () => {
    const { container } = render(<AlertDescription wordBreak="keep" />);

    expect(container.firstElementChild).toHaveClass("text-sm", "break-keep", "[overflow-wrap:anywhere]");
    expect(container.firstElementChild).not.toHaveAttribute("wordbreak");
  });

  it("still merges the caller's class", () => {
    const { container } = render(<AlertDescription wordBreak="keep" className="mt-1" />);

    expect(container.firstElementChild).toHaveClass("mt-1", "break-keep", "[overflow-wrap:anywhere]");
  });

  it("lets the caller's class win", () => {
    const { container } = render(<AlertDescription wordBreak="keep" className="break-normal" />);

    expect(container.firstElementChild).toHaveClass("break-normal", "[overflow-wrap:anywhere]");
    expect(container.firstElementChild).not.toHaveClass("break-keep");
  });
});
