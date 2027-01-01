import type { MouseEventHandler } from "react";

import styles from "@/app/(shell)/contracts/new/page.module.css";
import { ButtonLoadingContent } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function ContractCreationWizardActions({
  isPreviousDisabled,
  isNextDisabled,
  isBusy,
  nextLabel,
  onPrevious,
  onNext,
}: {
  isPreviousDisabled: boolean;
  isNextDisabled: boolean;
  isBusy: boolean;
  nextLabel: string;
  onPrevious: MouseEventHandler<HTMLButtonElement>;
  onNext: MouseEventHandler<HTMLButtonElement>;
}) {
  return (
    <div className={styles.wizardActions} data-component="mobile_contracts-new_screen_root_page_root_actions">
      <button
        data-component="mobile_contracts-new_screen_root_page_root_actions_previous-button"
        type="button"
        onClick={onPrevious}
        disabled={isPreviousDisabled}
        className={cn(styles.wizardButton, styles.secondaryButton)}
      >
        이전
      </button>
      <button
        data-component="mobile_contracts-new_screen_root_page_root_actions_next-button"
        type="button"
        onClick={onNext}
        disabled={isNextDisabled}
        aria-busy={isBusy || undefined}
        data-loading={isBusy ? "" : undefined}
        className={cn(isBusy && "relative", styles.wizardButton, styles.primaryButton)}
      >
        <ButtonLoadingContent loading={isBusy} loadingLabel="생성 중">
          {nextLabel}
        </ButtonLoadingContent>
      </button>
    </div>
  );
}
