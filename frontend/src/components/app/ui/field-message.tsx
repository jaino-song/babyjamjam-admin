import type { ReactNode } from "react";

import { FormHelperText } from "@/components/app/ui/form-section";
import { cn } from "@/lib/utils";

/**
 * Classes for components that render the slot through `TitleTextInputMolecule`'s
 * `labelRowClassName` / `labelTrailingClassName`: the slot is one label line
 * tall at the right end of the label row and never changes the layout.
 */
export const FIELD_MESSAGE_LABEL_ROW_CLASS_NAME = "min-w-0";
export const FIELD_MESSAGE_LABEL_SLOT_CLASS_NAME =
    "ml-auto h-[1lh] min-w-0 shrink justify-end text-right text-[calc(12px*var(--glint-ui-text-scale,1))] leading-[1.3]";

export interface FieldMessageTextProps {
    /** "ok" is a positive status (e.g. an available phone number). */
    tone: "hint" | "error" | "ok";
    placement?: "above" | "underneath";
    id?: string;
    children: ReactNode;
    className?: string;
    "data-component"?: string;
}

/**
 * `above` is the one-line label row (`FormField`'s `labelAccessory`), where
 * text that does not fit is cut with an ellipsis.
 * Use `underneath` when the message must be readable in full. Render it as
 * the last child of `FormField`, directly after the control, not in `labelAccessory`.
 */
export function FieldMessageText({
    tone,
    placement = "above",
    id,
    children,
    className,
    "data-component": dataComponent,
}: FieldMessageTextProps) {
    return (
        <FormHelperText
            id={id}
            data-component={dataComponent}
            data-slot={tone === "error" ? "field-error-message" : "field-message"}
            data-placement={placement === "underneath" ? placement : undefined}
            tone={tone === "error" ? "error" : "default"}
            className={cn(
                placement === "underneath" ? "m-0 text-left" : "m-0 truncate text-right",
                tone === "ok" && "text-v3-green",
                className,
            )}
            aria-live="polite"
        >
            {children}
        </FormHelperText>
    );
}
