import { CONTRACT_FINALIZE_END_DATE_INPUT_ID } from "@/app/(shell)/contracts/contract-operation-guard";

export function ContractFinalizeEndDateField({
  value,
  placeholder,
  errorHint,
  onValueChange,
}: {
  value: string;
  placeholder: string;
  errorHint: string | null;
  onValueChange: (value: string) => void;
}) {
  return (
    <>
      <label
        htmlFor={CONTRACT_FINALIZE_END_DATE_INPUT_ID}
        className="mb-1.5 block text-[0.7rem] font-bold uppercase tracking-wide text-v3-text-muted"
      >
        서비스 종료일
      </label>
      <input
        id={CONTRACT_FINALIZE_END_DATE_INPUT_ID}
        data-component={CONTRACT_FINALIZE_END_DATE_INPUT_ID}
        className="box-border w-full rounded-xl border-[1.5px] border-v3-border bg-white px-3.5 py-3 text-[0.9rem] text-v3-dark outline-none focus:border-v3-primary"
        value={value}
        onChange={(e) => onValueChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
        inputMode="numeric"
        maxLength={6}
        placeholder={placeholder}
        autoFocus
      />
      {errorHint ? (
        <div className="mt-2 text-[0.72rem] font-semibold text-v3-burgundy">
          {errorHint}
        </div>
      ) : null}
    </>
  );
}
