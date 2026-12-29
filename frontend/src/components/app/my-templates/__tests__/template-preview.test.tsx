import { render, screen } from "@testing-library/react";

import { TemplatePreview } from "../template-preview";

describe("TemplatePreview", () => {
    it("renders the shared auto fill message card with resolved variables", () => {
        const { container } = render(
            <TemplatePreview
                content={"Hello {{name}}\nTotal {{price}}"}
                variables={[
                    { key: "name", label: "Name", type: "text", required: true },
                    { key: "price", label: "Price", type: "number", required: true },
                ]}
            />
        );

        expect(container.querySelector('[data-component="desktop_messages_sections_generated-msg-panel"]')).toBeInTheDocument();
        expect(screen.getByRole("textbox")).toHaveValue("Hello [Name]\nTotal [Price]");
        expect(screen.getByText("{{name}}")).toBeInTheDocument();
        expect(screen.getByText("[Price]")).toBeInTheDocument();
        expect(container.querySelector('[data-component="desktop_messages_sections_generated-msg-detail-content"]')).not.toHaveAttribute("style");
    });

    it("uses the outlined white surface only when the editor opts in", () => {
        const { container } = render(<TemplatePreview content="본문" variables={[]} isTemplatePreview />);
        expect(container.querySelector('[data-component="desktop_my-templates_preview_grid_content"]')).toHaveStyle({
            background: "#fff",
            border: "1px solid #818b98",
            boxShadow: "none",
            borderRadius: "16px",
        });
    });

    describe("editor preview frame", () => {
        const frameParts = (container: HTMLElement) => ({
            preview: container.querySelector('[data-component="desktop_my-templates_preview"]'),
            grid: container.querySelector('[data-component="desktop_my-templates_preview_grid"]'),
            side: container.querySelector('[data-component="desktop_my-templates_preview_grid_side"]'),
            viewport: container.querySelector('[data-component="desktop_my-templates_preview_grid_side_viewport"]'),
            copy: screen.getByRole("button", { name: "복사" }),
            body: screen.getByRole("textbox", { name: "실시간 미리보기" }),
        });

        it("keeps every frame node, label and button from pending through a body without variables, with the hint inside the frame", () => {
            const { container, rerender } = render(
                <TemplatePreview isTemplatePreview pending content="" variables={[]} />
            );
            const pending = frameParts(container);
            expect(pending.preview).toHaveAttribute("aria-busy", "true");
            expect(screen.getByRole("status", { name: "미리보기를 불러오는 중" })).toBeInTheDocument();
            expect(pending.body).toHaveValue("");
            expect(pending.copy).toBeDisabled();
            expect(screen.getByText("메시지 길이")).toBeInTheDocument();
            expect(screen.getByText("감지 변수")).toBeInTheDocument();
            // No entry animation wrapper: the card renders flat inside the editor's own grid.
            expect(container.querySelector('[data-component="desktop_messages_sections_generated-msg-panel"]')).toBeNull();

            rerender(
                <TemplatePreview
                    isTemplatePreview
                    content="변수 없는 본문"
                    variables={[]}
                    emptyVariablesHint="변수를 입력해 보세요."
                />
            );
            const loaded = frameParts(container);
            expect(loaded.preview).toBe(pending.preview);
            expect(loaded.grid).toBe(pending.grid);
            expect(loaded.side).toBe(pending.side);
            expect(loaded.viewport).toBe(pending.viewport);
            expect(loaded.copy).toBe(pending.copy);
            expect(loaded.body).toBe(pending.body);
            expect(loaded.preview).not.toHaveAttribute("aria-busy");
            expect(loaded.copy).toBeEnabled();
            expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
            expect(loaded.body).toHaveValue("변수 없는 본문");
            expect(screen.queryByRole("status")).not.toBeInTheDocument();
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
            // The hint sits in the scrolling side slot, not in a block that pushes the frame.
            expect(loaded.viewport).toHaveTextContent("감지된 변수가 없습니다. 변수를 입력해 보세요.");
            expect(loaded.viewport).toHaveClass("overflow-y-auto");
            expect(loaded.side).toHaveClass("h-[calc(360px*var(--glint-ui-scale,1))]", "xl:h-auto");
        });

        it("names every preview node under its real parent: grid > content card, side viewport > info cards", () => {
            const GRID = "desktop_my-templates_preview_grid";
            const CONTENT = `${GRID}_content`;
            const INFO = `${GRID}_side_viewport_info`;
            const { container } = render(<TemplatePreview isTemplatePreview pending content="" variables={[]} />);
            const at = (name: string) => container.querySelector(`[data-component="${name}"]`) as HTMLElement;

            expect(at(GRID)).toContainElement(at(CONTENT));
            expect(at(CONTENT).parentElement).toBe(at(GRID));
            expect(at(`${CONTENT}_header_copy`)).toBe(screen.getByRole("button", { name: "복사" }));
            expect(at(`${CONTENT}_body`)).toContainElement(at(`${CONTENT}_body_pending`));
            expect(at(`${CONTENT}_body`)).toContainElement(at(`${CONTENT}_body_field`));
            expect(at(`${CONTENT}_body_pending`).querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);

            const viewport = at(`${GRID}_side_viewport`);
            expect(at(INFO).parentElement).toBe(viewport);
            expect(at(`${INFO}_meta`)).toContainElement(at(`${INFO}_meta_list`));
            expect(at(`${INFO}_variables`).parentElement).toBe(at(INFO));
            expect(at(`${INFO}_variables_body`).querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
            ["length", "bytes", "variable-count"].forEach((n) => {
                const owned = container.querySelectorAll(`[data-component="${INFO}_meta_list_item_value_${n}-skeleton"]`);
                expect(owned).toHaveLength(1);
                expect(owned[0].parentElement).toHaveAttribute("data-component", `${INFO}_meta_list_item_value`);
            });

            // No node of the editor preview keeps a name that restarts at the shared standalone card path.
            const restarted = Array.from(container.querySelectorAll("[data-component]"))
                .map((el) => el.getAttribute("data-component") as string)
                .filter((name) => name.startsWith("desktop_messages_sections_generated-msg"));
            expect(restarted).toEqual([]);
        });

        it("does not copy while pending", () => {
            const writeText = jest.fn();
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
            render(<TemplatePreview isTemplatePreview pending content="" variables={[]} />);
            screen.getByRole("button", { name: "복사" }).click();
            expect(writeText).not.toHaveBeenCalled();
        });
    });
});
