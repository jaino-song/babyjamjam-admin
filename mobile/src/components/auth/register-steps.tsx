import type { ChangeEventHandler, FormEventHandler } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { REGISTERABLE_ROLE_OPTIONS } from "@babyjamjam/shared";

import { ActionRow } from "@/components/ui/action-row";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { ButtonLoadingContent } from "@/components/ui/button";
import { FieldLabelRow } from "@/components/app/ui/FieldLabelRow";
import type { SlotMessage } from "@/lib/validations/field-message";
import "@/components/app/mobile-redesign/redesign.css";

export type RegisterFieldKey =
  | "email"
  | "name"
  | "password"
  | "confirmPassword"
  | "phone"
  | "birthDate"
  | "role";

export type RegisterFieldSlots = Record<RegisterFieldKey, SlotMessage | null>;

/** Focus/blur handlers that drive a field's message state. */
interface FieldBinding {
  onFocus: () => void;
  onBlur: () => void;
}

type RegisterFieldProps = (
  field: RegisterFieldKey,
  inputId: string,
) => { "aria-invalid": true | undefined; "aria-describedby": string };

interface RegisterSuccessActionsProps {
  /** Canonical data-component of the actions row; the button level is derived from it. */
  "data-component": string;
  onLogin: () => void;
}

/** Sends a finished registration on to the login page. */
export function RegisterSuccessActions({ "data-component": dataComponent, onLogin }: RegisterSuccessActionsProps) {
  return (
    <div className="auth-actions auth-success-actions" data-component={dataComponent} data-slot="auth-actions">
      <button
        type="button"
        className="auth-btn full"
        onClick={onLogin}
        data-component={`${dataComponent}_login-button`}
        data-slot="auth-btn"
      >
        로그인 페이지로 이동
      </button>
    </div>
  );
}

interface RegisterAccountStepProps {
  /** Canonical data-component of the form; field levels are derived from it. */
  "data-component": string;
  slots: RegisterFieldSlots;
  email: string;
  name: string;
  password: string;
  confirmPassword: string;
  /** Explains an already-registered email; null while the email is not a duplicate. */
  emailNote: string | null;
  isLoading: boolean;
  isCheckingEmailDuplicate: boolean;
  bind: (field: "email" | "name" | "password" | "confirmPassword") => FieldBinding;
  fieldProps: RegisterFieldProps;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onFieldChange: (field: "email" | "name" | "password" | "confirmPassword") => ChangeEventHandler<HTMLInputElement>;
  onEmailBlur: () => void;
}

/** Step 1: account credentials. */
export function RegisterAccountStep({
  "data-component": form,
  slots,
  email,
  name,
  password,
  confirmPassword,
  emailNote,
  isLoading,
  isCheckingEmailDuplicate,
  bind,
  fieldProps,
  onSubmit,
  onFieldChange,
  onEmailBlur,
}: RegisterAccountStepProps) {
  return (
    <form className="auth-form auth-step-view active" onSubmit={onSubmit} data-component={form} data-slot="auth-form" noValidate>
      <div className="auth-input-group" data-component={`${form}_email-field`} data-slot="auth-input-group">
        <div className="relative" data-component={`${form}_email-field_label-row`} data-slot="email-label-row">
          <FieldLabelRow
            data-component={`${form}_email-field`}
            htmlFor="register-email"
            label="이메일"
            message={slots.email?.tone === "pending" ? null : slots.email}
          />
          {slots.email?.tone === "pending" ? (
            <LoadingState
              inline
              size="sm"
              label="이메일 확인 중"
              className="absolute right-0 top-0"
              data-component={`${form}_email-field_loading`}
            />
          ) : null}
        </div>
        <div className="auth-input-wrap" data-component={`${form}_email-field_input-wrap`} data-slot="auth-input-wrap">
          <input
            id="register-email"
            className={`auth-input ${slots.email?.tone === "err" ? "error" : ""}`}
            data-slot="auth-input"
            type="email"
            placeholder="example@email.com"
            autoComplete="email"
            value={email}
            onChange={onFieldChange("email")}
            onFocus={bind("email").onFocus}
            onBlur={() => {
              onEmailBlur();
              bind("email").onBlur();
            }}
            disabled={isLoading}
            {...fieldProps("email", "register-email")}
          />
        </div>
        {emailNote && <p role="note" data-component={`${form}_email-field_note`} data-slot="email-note">{emailNote}</p>}
      </div>

      <div className="auth-input-group" data-component={`${form}_name-field`} data-slot="auth-input-group">
        <FieldLabelRow
          data-component={`${form}_name-field`}
          htmlFor="register-name"
          label="이름"
          message={slots.name}
        />
        <input
          id="register-name"
          className={`auth-input ${slots.name?.tone === "err" ? "error" : ""}`}
          data-slot="auth-input"
          type="text"
          placeholder="이름 입력"
          autoComplete="name"
          value={name}
          onChange={onFieldChange("name")}
          {...bind("name")}
          disabled={isLoading}
          {...fieldProps("name", "register-name")}
        />
      </div>

      <div className="auth-input-group" data-component={`${form}_password-field`} data-slot="auth-input-group">
        <FieldLabelRow
          data-component={`${form}_password-field`}
          htmlFor="register-password"
          label="비밀번호"
          message={slots.password}
        />
        <input
          id="register-password"
          className={`auth-input ${slots.password?.tone === "err" ? "error" : ""}`}
          data-slot="auth-input"
          type="password"
          placeholder="8자 이상"
          autoComplete="new-password"
          value={password}
          onChange={onFieldChange("password")}
          {...bind("password")}
          disabled={isLoading}
          {...fieldProps("password", "register-password")}
        />
      </div>

      <div className="auth-input-group" data-component={`${form}_password-confirm-field`} data-slot="auth-input-group">
        <FieldLabelRow
          data-component={`${form}_password-confirm-field`}
          htmlFor="register-password-confirm"
          label="비밀번호 확인"
          message={slots.confirmPassword}
        />
        <input
          id="register-password-confirm"
          className={`auth-input ${slots.confirmPassword?.tone === "err" ? "error" : ""}`}
          data-slot="auth-input"
          type="password"
          placeholder="비밀번호 다시 입력"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={onFieldChange("confirmPassword")}
          {...bind("confirmPassword")}
          disabled={isLoading}
          {...fieldProps("confirmPassword", "register-password-confirm")}
        />
      </div>

      <div className="auth-actions" data-component={`${form}_actions`} data-slot="auth-actions">
        <button
          type="submit"
          className="auth-btn full"
          disabled={isLoading || isCheckingEmailDuplicate}
          data-component={`${form}_actions_next-button`}
          data-slot="auth-btn"
        >
          다음
          <ChevronRight size={14} strokeWidth={2.5} />
        </button>
      </div>
    </form>
  );
}

interface RegisterProfileStepProps {
  /** Canonical data-component of the form; field levels are derived from it. */
  "data-component": string;
  slots: RegisterFieldSlots;
  phone: string;
  birthDate: string;
  isLoading: boolean;
  bind: (field: "phone" | "birthDate") => FieldBinding;
  fieldProps: RegisterFieldProps;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onPhoneChange: ChangeEventHandler<HTMLInputElement>;
  onBirthDateChange: ChangeEventHandler<HTMLInputElement>;
  onPrevious: () => void;
}

/** Step 2: phone number and birth date. */
export function RegisterProfileStep({
  "data-component": form,
  slots,
  phone,
  birthDate,
  isLoading,
  bind,
  fieldProps,
  onSubmit,
  onPhoneChange,
  onBirthDateChange,
  onPrevious,
}: RegisterProfileStepProps) {
  return (
    <form className="auth-form auth-step-view active" onSubmit={onSubmit} data-component={form} data-slot="auth-form" noValidate>
      <div className="auth-input-group" data-component={`${form}_phone-field`} data-slot="auth-input-group">
        <FieldLabelRow
          data-component={`${form}_phone-field`}
          htmlFor="register-phone"
          label="전화번호"
          message={slots.phone}
        />
        <input
          id="register-phone"
          className={`auth-input ${slots.phone?.tone === "err" ? "error" : ""}`}
          data-slot="auth-input"
          type="tel"
          placeholder="010-1234-5678"
          inputMode="numeric"
          maxLength={13}
          autoComplete="tel"
          value={phone}
          onChange={onPhoneChange}
          {...bind("phone")}
          disabled={isLoading}
          {...fieldProps("phone", "register-phone")}
        />
      </div>

      <div className="auth-input-group" data-component={`${form}_birth-field`} data-slot="auth-input-group">
        <FieldLabelRow
          data-component={`${form}_birth-field`}
          htmlFor="register-birth"
          label="생년월일"
          message={slots.birthDate}
        />
        <input
          id="register-birth"
          className={`auth-input ${slots.birthDate?.tone === "err" ? "error" : ""}`}
          data-slot="auth-input"
          type="text"
          placeholder="1990-01-01"
          inputMode="numeric"
          maxLength={10}
          autoComplete="bday"
          value={birthDate}
          onChange={onBirthDateChange}
          {...bind("birthDate")}
          disabled={isLoading}
          {...fieldProps("birthDate", "register-birth")}
        />
      </div>

      <ActionRow data-slot="auth-actions" className="auth-actions" data-component={`${form}_actions`}>
        <button type="button" className="auth-btn secondary" data-slot="auth-btn" onClick={onPrevious} disabled={isLoading}>
          <ChevronLeft size={14} strokeWidth={2.5} />
          이전
        </button>
        <button type="submit" className="auth-btn" data-slot="auth-btn" disabled={isLoading}>
          다음
          <ChevronRight size={14} strokeWidth={2.5} />
        </button>
      </ActionRow>
    </form>
  );
}

interface RegisterApprovalStepProps {
  /** Canonical data-component of the form; field levels are derived from it. */
  "data-component": string;
  slots: RegisterFieldSlots;
  role: string;
  isLoading: boolean;
  isCheckingEmailDuplicate: boolean;
  fieldProps: RegisterFieldProps;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onRoleChange: ChangeEventHandler<HTMLSelectElement>;
  onPrevious: () => void;
}

/** Step 3: requested role and submission. */
export function RegisterApprovalStep({
  "data-component": form,
  slots,
  role,
  isLoading,
  isCheckingEmailDuplicate,
  fieldProps,
  onSubmit,
  onRoleChange,
  onPrevious,
}: RegisterApprovalStepProps) {
  return (
    <form className="auth-form auth-step-view active" onSubmit={onSubmit} data-component={form} data-slot="auth-form">
      <div className="auth-input-group" data-component={`${form}_role-field`} data-slot="auth-input-group">
        <FieldLabelRow
          data-component={`${form}_role-field`}
          htmlFor="register-role"
          label="요청 권한"
          message={slots.role}
        />
        <div className="auth-select-wrap" data-component={`${form}_role-field_select-wrap`} data-slot="auth-select-wrap">
          <select
            id="register-role"
            className="auth-select"
            data-slot="auth-select"
            value={role}
            onChange={onRoleChange}
            disabled={isLoading}
            {...fieldProps("role", "register-role")}
          >
            <option value="">역할을 선택해주세요</option>
            {REGISTERABLE_ROLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <ChevronDown className="auth-select-chev" data-slot="auth-select-chev" size={16} strokeWidth={2.5} aria-hidden="true" />
        </div>
      </div>

      <ActionRow data-slot="auth-actions" className="auth-actions" data-component={`${form}_actions`}>
        <button type="button" className="auth-btn secondary" data-slot="auth-btn" onClick={onPrevious} disabled={isLoading}>
          <ChevronLeft size={14} strokeWidth={2.5} />
          이전
        </button>
        <button
          type="submit"
          className={`auth-btn${isLoading ? " relative" : ""}`}
          aria-busy={isLoading || undefined}
          data-loading={isLoading ? "" : undefined}
          disabled={isLoading || isCheckingEmailDuplicate}
          aria-label={isLoading ? "회원가입 처리 중" : "회원가입"}
          data-component={`${form}_actions_submit-button`}
          data-slot="auth-btn"
        >
          <ButtonLoadingContent loading={isLoading} loadingLabel="처리 중">회원가입</ButtonLoadingContent>
        </button>
      </ActionRow>
    </form>
  );
}
