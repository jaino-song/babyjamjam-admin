import type { ReactNode } from "react";
import { Building2, Check } from "lucide-react";

import { ButtonLoadingContent } from "@/components/ui/button";

interface BranchCardButtonProps {
  /** Canonical data-component of the row; icon/info levels are derived from it. */
  "data-component": string;
  name: string;
  roleLabel: string;
  iconColor: string;
  isSelected: boolean;
  disabled: boolean;
  onSelect: () => void;
}

/** One selectable branch row. */
export function BranchCardButton({
  "data-component": dataComponent,
  name,
  roleLabel,
  iconColor,
  isSelected,
  disabled,
  onSelect,
}: BranchCardButtonProps) {
  return (
    <button
      type="button"
      className={`branch-card ${isSelected ? "selected" : ""}`}
      onClick={onSelect}
      disabled={disabled}
      data-component={dataComponent}
      data-slot="branch-card"
    >
      <div
        className="branch-card-icon"
        data-component={`${dataComponent}_icon`}
        data-slot="branch-card-icon"
        style={{ background: iconColor }}
      >
        <Building2 size={20} strokeWidth={2.5} />
      </div>
      <div className="branch-card-info" data-component={`${dataComponent}_info`} data-slot="branch-card-info">
        <div className="branch-card-name" data-component={`${dataComponent}_info_name`} data-slot="branch-card-name">
          {name}
          <span className="role-pill" data-slot="role-pill">{roleLabel}</span>
        </div>
      </div>
      {isSelected && (
        <Check className="branch-card-check" data-slot="branch-card-check" size={24} strokeWidth={3} />
      )}
    </button>
  );
}

interface BranchConfirmButtonProps {
  "data-component": string;
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}

/** Primary action: continue into the selected branch. */
export function BranchConfirmButton({
  "data-component": dataComponent,
  loading,
  disabled,
  onClick,
  children,
}: BranchConfirmButtonProps) {
  return (
    <button
      type="button"
      className={`branch-btn${loading ? " relative" : ""}`}
      data-component={dataComponent}
      data-slot="branch-btn"
      aria-busy={loading || undefined}
      data-loading={loading ? "" : undefined}
      onClick={onClick}
      disabled={disabled}
    >
      <ButtonLoadingContent loading={loading} loadingLabel="이동 중">
        {children}
      </ButtonLoadingContent>
    </button>
  );
}

interface BranchRefreshButtonProps {
  "data-component": string;
  onClick: () => void;
}

/** Reloads the page after branch access may have been granted. */
export function BranchRefreshButton({ "data-component": dataComponent, onClick }: BranchRefreshButtonProps) {
  return (
    <button
      type="button"
      className="branch-btn"
      data-component={dataComponent}
      data-slot="branch-btn"
      onClick={onClick}
    >
      새로고침
    </button>
  );
}

interface BranchLogoutButtonProps {
  "data-component": string;
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
}

/** Secondary action: sign out from the branch chooser. */
export function BranchLogoutButton({
  "data-component": dataComponent,
  loading,
  disabled,
  onClick,
}: BranchLogoutButtonProps) {
  return (
    <button
      type="button"
      className={`logout-link${loading ? " relative" : ""}`}
      data-component={dataComponent}
      data-slot="logout-link"
      onClick={onClick}
      disabled={disabled}
      aria-busy={loading || undefined}
      data-loading={loading ? "" : undefined}
    >
      <ButtonLoadingContent loading={loading} loadingLabel="로그아웃 중"><span>로그아웃</span></ButtonLoadingContent>
    </button>
  );
}
