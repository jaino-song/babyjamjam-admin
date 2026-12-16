import * as React from "react";
import { cn } from "@/lib/utils";

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
    ({ className, ...props }, ref) => {
        return (
            <textarea
                className={cn(
                    "flex min-h-[calc(80px*var(--glint-ui-scale,1))] w-full rounded-[calc(12px*var(--glint-ui-scale,1))] border-[1.35px] border-input bg-white px-3.5 py-2 text-[calc(0.8rem*var(--glint-ui-text-scale,1))] font-[Pretendard] text-v3-dark shadow-none transition-all duration-200",
                    "placeholder:text-muted-foreground/45 placeholder:font-normal",
                    "focus-visible:border-v3-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-v3-primary/10 focus-visible:ring-offset-0 focus-visible:shadow-none",
                    "disabled:cursor-not-allowed disabled:opacity-50",
                    className
                )}
                ref={ref}
                {...props}
            />
        );
    }
);
Textarea.displayName = "Textarea";

export { Textarea };
