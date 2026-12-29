import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface MsgFieldProps {
  /** Caller-context canonical value for this node. */
  "data-component": string;

  value: string;
  onChange?: (value: string) => void;
  inputId?: string;
  maxLength?: number;
  rows?: number;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  disabled?: boolean;
  className?: string;
  textareaClassName?: string;
}

export const MsgField = ({
  "data-component": dataComponent,
  value,
  onChange,
  inputId,
  maxLength,
  rows = 12,
  ariaLabel,
  ariaDescribedBy,
  disabled,
  className,
  textareaClassName,
}: MsgFieldProps) => {
  return (
    <div
      data-component={dataComponent}
      data-slot="message-field"
      data-source-component="MsgField"
      className={cn(
        "overflow-hidden rounded-2xl border border-input ring-offset-background focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2",
        className,
      )}
    >
      <Textarea
        id={inputId}
        data-component={`${dataComponent}_textarea`}
        data-slot="message-field-textarea"
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        maxLength={maxLength}
        rows={rows}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        className={cn(
          "max-h-[50vh] resize-none rounded-none border-none font-inherit text-base leading-relaxed focus-visible:ring-0 focus-visible:ring-offset-0",
          textareaClassName,
        )}
      />
    </div>
  );
};
