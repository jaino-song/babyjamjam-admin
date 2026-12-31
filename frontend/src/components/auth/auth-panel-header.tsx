import * as React from "react";
import { CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface AuthPanelHeaderProps {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  className?: string;
  titleClassName?: string;
  subtitleClassName?: string;
  dataComponent?: string;
  titleDataComponent?: string;
  subtitleDataComponent?: string;
  /**
   * Reserves the header's exact title/subtitle geometry without any text:
   * rendered invisible, inert and hidden from assistive technology.
   */
  placeholder?: boolean;
  /**
   * Placeholder only: the loaded subtitle's copy. Drawn as invisible CSS generated content
   * (never DOM text) on a subtitle element that carries the loaded subtitle's exact classes,
   * so it has the loaded subtitle's width and height. The element itself has no children.
   */
  placeholderSubtitle?: string;
}

/** Non-breaking space: occupies one line of the real text style, shows nothing. */
const RESERVED_TEXT = "\u00a0";

export function AuthPanelHeader({
  title: titleProp,
  subtitle: subtitleProp,
  className,
  titleClassName,
  subtitleClassName,
  dataComponent = "desktop_auth_panel_header",
  titleDataComponent = "desktop_auth_panel_header_title",
  subtitleDataComponent = "desktop_auth_panel_header_subtitle",
  placeholder = false,
  placeholderSubtitle,
}: AuthPanelHeaderProps) {
  const title = placeholder ? RESERVED_TEXT : titleProp;
  const generatedSubtitle = placeholder && Boolean(placeholderSubtitle);
  const subtitle = placeholder ? (generatedSubtitle ? null : RESERVED_TEXT) : subtitleProp;

  if (!title && !subtitle && !generatedSubtitle) {
    return null;
  }

  return (
    <CardHeader
      data-component={dataComponent}
      className={cn("p-0 flex flex-col gap-2 text-center", placeholder && "invisible", className)}
      {...(placeholder ? { "aria-hidden": true, inert: true } : null)}
    >
      {title ? (
        <h2
          data-component={titleDataComponent}
          className={cn(
            "text-[1.9rem] font-extrabold tracking-[-0.03em] text-v3-dark md:text-[1.65rem]",
            titleClassName
          )}
        >
          {title}
        </h2>
      ) : null}
      {subtitle || generatedSubtitle ? (
        <p
          data-component={subtitleDataComponent}
          {...(generatedSubtitle ? { "data-placeholder-text": placeholderSubtitle } : null)}
          className={cn(
            "mx-auto max-w-[32ch] break-keep text-sm leading-5 text-v3-text-muted md:text-[0.84rem]",
            generatedSubtitle && "before:content-[attr(data-placeholder-text)]",
            subtitleClassName
          )}
        >
          {subtitle}
        </p>
      ) : null}
    </CardHeader>
  );
}
