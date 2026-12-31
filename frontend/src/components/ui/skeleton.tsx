import { cn } from "@/lib/utils"

type SkeletonProps = React.ComponentProps<"div"> & {
  /** Use "span" where a block element would be invalid, e.g. inside a paragraph. */
  as?: "div" | "span"
}

function Skeleton({ className, as: Tag = "div", ...props }: SkeletonProps) {
  return (
    <Tag
      data-slot="skeleton"
      className={cn("skeleton-base animate-pulse rounded-md", className)}
      {...(props as React.HTMLAttributes<HTMLElement>)}
    />
  )
}

export { Skeleton }
