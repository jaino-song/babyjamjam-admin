import type { MouseEventHandler, ReactNode } from "react";

import styles from "@/app/(shell)/contracts/new/page.module.css";

export function ContractCreationNavButton({
  dataComponent,
  ariaLabel,
  onClick,
  children,
}: {
  dataComponent: string;
  ariaLabel: string;
  onClick: MouseEventHandler<HTMLButtonElement>;
  children: ReactNode;
}) {
  return (
    <button
      data-component={dataComponent}
      data-source-component="ContractCreationNavButton"
      type="button"
      onClick={onClick}
      className={styles.navbarIconButton}
      aria-label={ariaLabel}
    >
      {children}
    </button>
  );
}
