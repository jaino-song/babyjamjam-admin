import { render } from "@testing-library/react";
import { ChoiceCell } from "../ChoiceCell";

it("preserves custom properties and maps the plain font property for React", () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { container } = render(
      <ChoiceCell candidate={{ id: "sample", label: "20px X", values: { "--choice-card-radius": "20px", "font-family": "X" } }}>
        <span>표본</span>
      </ChoiceCell>,
    );
    const cell = container.querySelector<HTMLElement>('[data-choice-cell="sample"]')!;
    expect(cell.style.getPropertyValue("--choice-card-radius")).toBe("20px");
    expect(cell.style.fontFamily).toBe("X");
    expect(error).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});
