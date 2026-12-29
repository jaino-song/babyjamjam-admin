import { X } from "lucide-react";

import { cn } from "@/lib/utils";

import styles from "./page.module.css";

export interface RecipientChipView {
  id: string;
  name: string;
  initial: string;
  tone: "primary" | "orange";
  /** Her fields and text are the ones on the screen. */
  shown: boolean;
  /** Not shown, and something of hers still stops a send. */
  incomplete: boolean;
}

interface RecipientChipsProps {
  "data-component": string;
  chips: RecipientChipView[];
  /** Absent where one text goes to everyone, so there is no one to choose. */
  onSelect?: (id: string) => void;
  onRemove: (id: string) => void;
}

export function RecipientChips({ "data-component": dataComponent, chips, onSelect, onRemove }: RecipientChipsProps) {
  return (
    <div data-component={dataComponent} className={styles.recipientChips}>
      {chips.map((chip) => {
        const identity = (
          <>
            <span aria-hidden="true" className={cn(styles.recipientChipAvatar, styles[`recipient_${chip.tone}`])}>
              {chip.initial}
            </span>
            {chip.name}
          </>
        );
        return (
          <span
            key={chip.id}
            data-slot="recipient-chip"
            className={cn(
              styles.recipientChip,
              onSelect && chip.shown && styles.recipientChipShown,
              chip.incomplete && styles.recipientChipIncomplete,
            )}
          >
            {onSelect ? (
              <button
                type="button"
                data-slot="recipient-chip-select"
                className={styles.recipientChipSelect}
                aria-pressed={chip.shown}
                onClick={() => onSelect(chip.id)}
              >
                {identity}
                {chip.incomplete ? <span className="sr-only">, 입력 필요</span> : null}
              </button>
            ) : identity}
            <button
              type="button"
              aria-label={`${chip.name} 수신자 제거`}
              className={styles.recipientChipX}
              data-slot="recipient-chip-x"
              onClick={() => onRemove(chip.id)}
            >
              <X aria-hidden="true" size={10} strokeWidth={3} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
