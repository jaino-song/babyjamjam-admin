import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const V3_INPUT_CONTROL_HEIGHT_CLASS_NAME =
  "h-[calc(var(--choice-field-height)*var(--glint-ui-scale,1))] min-h-[calc(var(--choice-field-min-height)*var(--glint-ui-scale,1))]";
const V3_INPUT_CONTROL_CLASS_NAME =
  `${V3_INPUT_CONTROL_HEIGHT_CLASS_NAME} rounded-[calc(var(--choice-field-radius)*var(--glint-ui-scale,1))] border-[length:var(--choice-field-border-width)] border-input bg-white px-[calc(14px*var(--glint-ui-scale,1))] py-[calc(8px*var(--glint-ui-scale,1))] text-[length:calc(var(--choice-field-text-size)*var(--glint-ui-text-scale,1))] font-(family-name:--choice-field-font-family) text-v3-dark shadow-none transition-all duration-200 focus-visible:border-v3-primary focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-v3-primary/10 focus-visible:ring-offset-0 focus-visible:shadow-none`;

const inputVariants = cva(
  "flex w-full bg-background file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground/45 placeholder:font-normal focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-(--choice-input-disabled-opacity)",
  {
    variants: {
      variant: {
        default:
          "h-[calc(var(--choice-input-height)*var(--glint-ui-scale,1))] rounded-[calc(var(--choice-input-radius)*var(--glint-ui-scale,1))] border-[length:var(--choice-input-border-width)] border-input px-3 py-2 text-[length:calc(var(--choice-input-text-size)*var(--glint-ui-text-scale,1))] leading-(--choice-input-line-height) transition-colors focus-visible:border-primary",
        v3: V3_INPUT_CONTROL_CLASS_NAME,
        "v3-pill":
          "h-[calc(var(--choice-field-height)*var(--glint-ui-scale,1))] rounded-[calc(var(--choice-field-pill-radius)*var(--glint-ui-scale,1))] border-[length:var(--choice-field-border-width)] border-input bg-white px-[calc(14px*var(--glint-ui-scale,1))] py-[calc(8px*var(--glint-ui-scale,1))] text-[length:calc(var(--choice-field-text-size)*var(--glint-ui-text-scale,1))] font-(family-name:--choice-field-font-family) text-v3-dark shadow-none transition-all duration-200 focus-visible:border-v3-primary focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-v3-primary/10 focus-visible:ring-offset-0 focus-visible:shadow-none",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement>,
    VariantProps<typeof inputVariants> {
  error?: boolean
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, variant, error, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          inputVariants({ variant, className }),
          error && "border-(color:--choice-input-error-border-color) focus-visible:ring-destructive"
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export {
  Input,
  inputVariants,
  V3_INPUT_CONTROL_CLASS_NAME,
  V3_INPUT_CONTROL_HEIGHT_CLASS_NAME,
}
