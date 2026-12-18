"use client"

import * as React from "react"
import { Switch as SwitchPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

function Switch({
  className,
  thumbDataComponent,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  thumbDataComponent?: string
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer inline-flex h-[23.4px] w-[41.4px] shrink-0 items-center rounded-full border-0 p-[2.7px] outline-none transition-colors data-[state=checked]:bg-v3-primary data-[state=unchecked]:bg-v3-border focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-v3-primary/10 disabled:cursor-not-allowed disabled:opacity-(--choice-switch-disabled-opacity)",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        data-component={thumbDataComponent}
        className="pointer-events-none block h-[18px] w-[18px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.2)] ring-0 transition-transform data-[state=checked]:translate-x-full data-[state=unchecked]:translate-x-0"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
