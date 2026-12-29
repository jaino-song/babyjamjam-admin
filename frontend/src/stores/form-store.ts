import { create } from "zustand";

interface FormStore {
    // Client selection
    clientId: number | null;
    // 계약서 폼이 방금 새로 등록해 초안에 붙인 고객 id. 저장된 고객 정보와 비교해 묻지 않는 대상이에요.
    registeredClientId: number | null;
    // 계약서 폼이 이 초안에 붙인 고객 id. 새로 등록한 고객과 다시 쓴 고객 모두예요. setClientId는 같은 id를 써도 지워요.
    formAttachedClientId: number | null;
    isManualEntry: boolean;
    name: string;
    phone: string;
    birthday: string;
    dueDate: string;
    birthDate: string;
    address: string;
    // Employee 1 selection
    employeeId: number | null;
    isEmployeeManualEntry: boolean;
    employeeName: string;
    employeePhone: string;
    // Employee 2 selection
    showEmployee2: boolean;
    employee2Id: number | null;
    isEmployee2ManualEntry: boolean;
    employee2Name: string;
    employee2Phone: string;
    // Contract details
    startDate: string;
    endDate: string;
    // 지금 종료일을 계산하지 않고 그대로 두기로 한 시작일·기간. 계약서 폼이 다시 열려도 이 값이면 종료일을 지켜요.
    keptEndDateInputs: { startDate: string; voucherDuration: string } | null;
    fullPrice: string;
    grant: string;
    actualPrice: string;
    // 저장된 금액이 없는 고객을 골라, 요금표 금액을 받으면 채우려고 기다리는 중.
    amountFillPending: boolean;
    paymentDate: string;
    voucherType: string;
    voucherDuration: string;
    voucherYear: number;
    area: string;
    // 지금 지역이 고객 정보에서 온 것인지. 직원이 고른 지역이면 false예요.
    isAreaFromClient: boolean;
    // 지금 화면의 계약 초안을 구분하는 값. 초안이 바뀌면 달라져요.
    draftToken: number;
    // 직원이 직접 버린 초안의 draftToken 목록. resetAll이 지우지 않아요.
    discardedDraftTokens: readonly number[];
    // 지금 초안을 작성하는 지점. resetAll과 discardDraft가 지우지 않아요.
    draftBranchId: string | null;
    // 초안이 다른 지점의 것이면 비우고, 이 지점의 것으로 기록해요. 지점을 모르면 그대로 둬요.
    scopeDraftToBranch: (branchId: string | null) => void;
    // Client selection setters
    // 고객 id가 다른 값이 되거나 id 없이 쓰면 keptEndDateInputs를 지워요.
    setClientId: (clientId: number | null) => void;
    // 계약서 폼이 등록·재사용한 고객을 붙이거나 등록한 고객을 뗄 때만 써요. keptEndDateInputs를 남겨요.
    setClientIdKeepingEndDate: (clientId: number | null) => void;
    // setClientId 다음에 불러요. 고객 id가 다른 값이 되면 지워져요.
    setRegisteredClientId: (registeredClientId: number | null) => void;
    setIsManualEntry: (isManualEntry: boolean) => void;
    setName: (name: string) => void;
    setPhone: (phone: string) => void;
    setBirthday: (birthday: string) => void;
    setDueDate: (dueDate: string) => void;
    setBirthDate: (birthDate: string) => void;
    setAddress: (address: string) => void;
    // Employee 1 selection setters
    setEmployeeId: (employeeId: number | null) => void;
    setIsEmployeeManualEntry: (isEmployeeManualEntry: boolean) => void;
    setEmployeePhone: (employeePhone: string) => void;
    setEmployeeSelection: (employeeId: number | null, employeeName: string, employeePhone: string) => void;
    resetEmployeeFields: () => void;
    // Employee 2 selection setters
    setShowEmployee2: (showEmployee2: boolean) => void;
    setEmployee2Id: (employee2Id: number | null) => void;
    setIsEmployee2ManualEntry: (isEmployee2ManualEntry: boolean) => void;
    setEmployee2Phone: (employee2Phone: string) => void;
    setEmployee2Selection: (employee2Id: number | null, employee2Name: string, employee2Phone: string) => void;
    resetEmployee2Fields: () => void;
    // Contract details setters
    setStartDate: (startDate: string) => void;
    // 종료일을 쓰면 keptEndDateInputs는 지워져요. 지켜야 하는 종료일이면 이어서 markEndDateKept를 불러요.
    setEndDate: (endDate: string) => void;
    markEndDateKept: () => void;
    clearKeptEndDateInputs: () => void;
    // 금액을 비우고 요금표 금액을 기다려요. 금액·유형·기간을 쓰거나 고객이 바뀌면 기다림이 끝나요.
    startAmountFill: () => void;
    setFullPrice: (fullPrice: string) => void;
    setGrant: (grant: string) => void;
    setActualPrice: (actualPrice: string) => void;
    setPaymentDate: (paymentDate: string) => void;
    setVoucherType: (voucherType: string) => void;
    setVoucherDuration: (voucherDuration: string) => void;
    setVoucherYear: (voucherYear: number) => void;
    setArea: (area: string) => void;
    setClientArea: (area: string) => void;
    // 필드는 그대로 두고 새 초안으로 구분해요 (다른 고객 선택).
    startNewDraft: () => void;
    // 직원이 작성 중인 초안을 직접 버려요 (취소, 새로 작성). 초기화하면서 버린 초안으로 남겨요.
    discardDraft: () => void;
    // Reset all fields to initial state (for cancel/successful submission)
    resetAll: () => void;
}

// 현재 연도를 기본값으로 사용
const currentYear = new Date().getFullYear();

const INITIAL_STATE = {
    clientId: null,
    registeredClientId: null,
    formAttachedClientId: null,
    isManualEntry: false,
    name: "",
    phone: "",
    birthday: "",
    dueDate: "",
    birthDate: "",
    address: "",
    employeeId: null,
    isEmployeeManualEntry: false,
    employeeName: "",
    employeePhone: "",
    showEmployee2: false,
    employee2Id: null,
    isEmployee2ManualEntry: false,
    employee2Name: "",
    employee2Phone: "",
    startDate: "",
    endDate: "",
    keptEndDateInputs: null,
    fullPrice: "",
    grant: "",
    actualPrice: "",
    amountFillPending: false,
    paymentDate: "",
    voucherType: "",
    voucherDuration: "",
    voucherYear: currentYear,
    area: "",
    isAreaFromClient: false,
};

export const useFormStore = create<FormStore>((set) => {
    return {
        ...INITIAL_STATE,
        draftToken: 0,
        discardedDraftTokens: [],
        draftBranchId: null,
        scopeDraftToBranch: (branchId: string | null) => set((state) => {
            if (!branchId || branchId === state.draftBranchId) return state;
            if (state.draftBranchId === null) return { draftBranchId: branchId };
            return { ...INITIAL_STATE, draftToken: state.draftToken + 1, draftBranchId: branchId };
        }),
        // Client selection setters
        // 지키는 종료일은 다른 고객에게 넘기지 않아요. id 없이 쓰는 고객은 직접 입력한 다른 사람일 수 있어요.
        setClientId: (clientId: number | null) => set((state) => ({
            clientId,
            registeredClientId: clientId === state.clientId ? state.registeredClientId : null,
            formAttachedClientId: null,
            keptEndDateInputs: clientId !== null && clientId === state.clientId ? state.keptEndDateInputs : null,
            amountFillPending: clientId !== null && clientId === state.clientId && state.amountFillPending,
        })),
        setClientIdKeepingEndDate: (clientId: number | null) => set((state) => ({
            clientId,
            registeredClientId: clientId === state.clientId ? state.registeredClientId : null,
            formAttachedClientId: clientId,
        })),
        setRegisteredClientId: (registeredClientId: number | null) => set({ registeredClientId }),
        setIsManualEntry: (isManualEntry: boolean) => set({ isManualEntry }),
        setName: (name: string) => set({ name }),
        setPhone: (phone: string) => set({ phone }),
        setBirthday: (birthday: string) => set({ birthday }),
        setDueDate: (dueDate: string) => set({ dueDate }),
        setBirthDate: (birthDate: string) => set({ birthDate }),
        setAddress: (address: string) => set({ address }),
        // Employee 1 selection setters
        setEmployeeId: (employeeId: number | null) => set({ employeeId }),
        setIsEmployeeManualEntry: (isEmployeeManualEntry: boolean) => set({ isEmployeeManualEntry }),
        setEmployeePhone: (employeePhone: string) => set({ employeePhone }),
        // Batch update to prevent intermediate render states
        setEmployeeSelection: (employeeId: number | null, employeeName: string, employeePhone: string) => set({
            employeeId,
            employeeName,
            employeePhone,
        }),
        resetEmployeeFields: () => set({
            employeeId: null,
            isEmployeeManualEntry: false,
            employeeName: "",
            employeePhone: "",
        }),
        // Employee 2 selection setters
        setShowEmployee2: (showEmployee2: boolean) => set({ showEmployee2 }),
        setEmployee2Id: (employee2Id: number | null) => set({ employee2Id }),
        setIsEmployee2ManualEntry: (isEmployee2ManualEntry: boolean) => set({ isEmployee2ManualEntry }),
        setEmployee2Phone: (employee2Phone: string) => set({ employee2Phone }),
        // Batch update to prevent intermediate render states
        setEmployee2Selection: (employee2Id: number | null, employee2Name: string, employee2Phone: string) => set({
            employee2Id,
            employee2Name,
            employee2Phone,
        }),
        resetEmployee2Fields: () => set({
            showEmployee2: false,
            employee2Id: null,
            isEmployee2ManualEntry: false,
            employee2Name: "",
            employee2Phone: "",
        }),
        // Contract details setters
        setStartDate: (startDate: string) => set({ startDate }),
        setEndDate: (endDate: string) => set({ endDate, keptEndDateInputs: null }),
        markEndDateKept: () => set((state) => ({
            keptEndDateInputs: { startDate: state.startDate, voucherDuration: state.voucherDuration },
        })),
        clearKeptEndDateInputs: () => set({ keptEndDateInputs: null }),
        startAmountFill: () => set({ fullPrice: "", grant: "", actualPrice: "", amountFillPending: true }),
        setFullPrice: (fullPrice: string) => set({ fullPrice, amountFillPending: false }),
        setGrant: (grant: string) => set({ grant, amountFillPending: false }),
        setActualPrice: (actualPrice: string) => set({ actualPrice, amountFillPending: false }),
        setPaymentDate: (paymentDate: string) => set({ paymentDate }),
        setVoucherType: (voucherType: string) => set({ voucherType, amountFillPending: false }),
        setVoucherDuration: (voucherDuration: string) => set({ voucherDuration, amountFillPending: false }),
        setVoucherYear: (voucherYear: number) => set({ voucherYear }),
        setArea: (area: string) => set({ area, isAreaFromClient: false }),
        setClientArea: (area: string) => set({ area, isAreaFromClient: true }),
        startNewDraft: () => set((state) => ({
            draftToken: state.draftToken + 1,
            registeredClientId: null,
            formAttachedClientId: null,
        })),
        discardDraft: () => set((state) => ({
            ...INITIAL_STATE,
            draftToken: state.draftToken + 1,
            discardedDraftTokens: [...state.discardedDraftTokens, state.draftToken],
        })),
        resetAll: () => set((state) => ({ ...INITIAL_STATE, draftToken: state.draftToken + 1 })),
    }
})
