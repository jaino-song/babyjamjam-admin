import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full border-2 border-transparent text-sm font-semibold cursor-pointer transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 btn-press",
  {
    variants: {
      variant: {
        default:
          "border-0 bg-[hsl(214,100%,34%)] text-white shadow-[0_4px_24px_hsla(214,50%,20%,0.06)] hover:-translate-y-[2px] hover:bg-[hsl(214,100%,30%)] hover:shadow-[0_12px_48px_hsla(214,50%,20%,0.12)]",
        positive:
          "border-0 bg-[hsl(214,100%,34%)] text-white shadow-[0_4px_24px_hsla(214,50%,20%,0.06)] hover:-translate-y-[2px] hover:bg-[hsl(214,100%,30%)] hover:shadow-[0_12px_48px_hsla(214,50%,20%,0.12)]",
        destructive:
          "bg-v3-burgundy text-white shadow-[0_4px_24px_hsla(348,40%,24%,0.08)] hover:-translate-y-[2px] hover:bg-[hsl(348,58%,34%)] hover:shadow-[0_12px_48px_hsla(348,40%,24%,0.16)]",
        negative:
          "bg-v3-burgundy text-white shadow-[0_4px_24px_hsla(348,40%,24%,0.08)] hover:-translate-y-[2px] hover:bg-[hsl(348,58%,34%)] hover:shadow-[0_12px_48px_hsla(348,40%,24%,0.16)]",
        outline:
          "border-v3-border bg-white text-v3-text-muted shadow-none hover:bg-v3-dim-white hover:text-v3-dark",
        neutral:
          "border-v3-border bg-white text-v3-text-muted shadow-none hover:bg-v3-dim-white hover:text-v3-dark",
        secondary:
          "bg-[hsl(214,80%,95%)] text-[hsl(214,100%,34%)] shadow-none hover:bg-[hsl(214,70%,90%)]",
        subtle:
          "bg-[hsl(214,80%,95%)] text-[hsl(214,100%,34%)] shadow-none hover:bg-[hsl(214,70%,90%)]",
        "positive-outline":
          "border-[hsl(214,100%,34%)] bg-white text-[hsl(214,100%,34%)] shadow-none hover:bg-[hsl(214,80%,95%)]",
        "negative-outline":
          "border-v3-burgundy/30 bg-white text-v3-burgundy shadow-none hover:bg-v3-burgundy-light hover:text-v3-burgundy",
        ghost: "bg-transparent shadow-none hover:bg-accent hover:text-accent-foreground",
        link: "bg-transparent shadow-none text-primary underline-offset-4 hover:underline",
        kakao:
          "bg-kakao text-kakao-foreground border border-border shadow-sm hover:bg-kakao/90",
        google:
          "bg-google text-google-foreground border border-border shadow-sm hover:bg-muted",
      },
      size: {
        default: "h-[calc(40px*var(--glint-ui-scale,1))] px-4",
        md: "h-[calc(40px*var(--glint-ui-scale,1))] px-6",
        sm: "h-9 px-3 text-xs",
        lg: "h-[calc(40px*var(--glint-ui-scale,1))] px-8 text-base",
        icon: "h-[calc(32px*var(--glint-ui-scale,1))] w-[calc(32px*var(--glint-ui-scale,1))] p-0 relative after:absolute after:left-1/2 after:top-1/2 after:h-[calc(44px*var(--glint-ui-touch-scale,1))] after:w-[calc(44px*var(--glint-ui-touch-scale,1))] after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']",
      },
      width: {
        sm: "w-1/4",
        md: "w-1/2",
        lg: "w-full",
      },
    },
    defaultVariants: {
      variant: "positive",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
  loadingLabel?: React.ReactNode;
}

export function ButtonLoadingContent({
  loading,
  loadingLabel = "처리 중",
  children,
}: Pick<ButtonProps, "loading" | "loadingLabel" | "children">) {
  if (!loading) return children;

  return (
    <>
      <span aria-hidden="true" data-slot="button-idle" className="contents invisible">{children}</span>
      <span data-slot="button-spinner" className="absolute inset-0 flex items-center justify-center">
        <Spinner size="sm" aria-hidden="true" />
      </span>
      <span className="sr-only">{loadingLabel}</span>
    </>
  );
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, width, asChild = false, loading, loadingLabel = "처리 중", disabled, children, ...props }, ref) => {
    const resolvedVariant = variant ?? "positive";
    const resolvedSize = size ?? "default";

    if (asChild) {
      return (
        <Slot
          data-size={resolvedSize}
          data-slot="button"
          data-variant={resolvedVariant}
          data-width={width}
          className={cn(buttonVariants({ variant, size, width, className }))}
          // React 19 type compatibility: Radix Slot ref types conflict with React's ref types
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ref={ref as any}
          {...({ ...props, disabled } as Record<string, unknown>)}
        >
          {children}
        </Slot>
      );
    }
    return (
      <button
        data-size={resolvedSize}
        data-slot="button"
        data-variant={resolvedVariant}
        data-width={width}
        className={cn(buttonVariants({ variant, size, width, className: cn(loading && "relative", className) }))}
        ref={ref}
        {...props}
        disabled={loading || disabled}
        {...(loading ? { "aria-busy": "true" as const, "data-loading": "" } : {})}
      >
        <ButtonLoadingContent loading={loading} loadingLabel={loadingLabel}>
          {children}
        </ButtonLoadingContent>
      </button>
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
