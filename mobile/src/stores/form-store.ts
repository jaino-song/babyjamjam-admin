import { normalizeBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";
import { create } from "zustand";

import { todayIsoDate } from "@/lib/contracts/date-input";
import { formatKoreanPhoneNumber } from "@/lib/phone";

export interface ContractCreationPrefill {
    clientId?: number | null;
    name?: string;
    phone?: string;
    birthday?: string;
    dueDate?: string;
    address?: string;
    employeeId?: number | null;
    employeeName?: string;
    employeePhone?: string;
    employee2Id?: number | null;
    employee2Name?: string;
    employee2Phone?: string;
    startDate?: string;
    endDate?: string;
    fullPrice?: string;
    grant?: string;
    actualPrice?: string;
    paymentDate?: string;
    copaymentReceivedDate?: string | null;
    isContractReissue?: boolean;
    voucherType?: string;
    voucherDuration?: string;
    voucherYear?: number;
    area?: string;
    /** Unsigned contract to cancel once the new one has been sent (contract re-issue). */
    supersedeDocumentId?: string;
}

/** A re-issue's old contract, bound to the client it belongs to. */
export interface ContractSupersedeTarget {
    clientId: number;
    documentId: string;
}

/** The start date and duration for which the present end date is kept instead of calculated. */
export interface KeptEndDateInputs {
    startDate: string;
    voucherDuration: string;
}

/** A prefilled contract keeps its end date when it comes with a customer and a start date. */
const keptEndDateInputsOfPrefill = (
    clientId: number | null,
    startDate: string,
    endDate: string,
    voucherDuration: string,
): KeptEndDateInputs | null => (clientId !== null && startDate && endDate ? { startDate, voucherDuration } : null);

interface FormStore {
    // Client selection
    clientId: number | null;
    isManualEntry: boolean;
    name: string;
    phone: string;
    birthday: string;
    dueDate: string;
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
    /** Writing the end date clears this; whoever keeps the written date sets it again. */
    keptEndDateInputs: KeptEndDateInputs | null;
    fullPrice: string;
    grant: string;
    actualPrice: string;
    pricesManuallyEdited: boolean;
    paymentDate: string;
    historicalPaymentDate: string;
    isContractReissue: boolean;
    voucherType: string;
    voucherDuration: string;
    voucherYear: number;
    area: string;
    preservePrefilledPrices: boolean;
    // Client selection setters
    setClientId: (clientId: number | null) => void;
    setIsManualEntry: (isManualEntry: boolean) => void;
    setName: (name: string) => void;
    setPhone: (phone: string) => void;
    setBirthday: (birthday: string) => void;
    setDueDate: (dueDate: string) => void;
    setAddress: (address: string) => void;
    resetClientFields: () => void;
    // Employee 1 selection setters
    setEmployeeId: (employeeId: number | null) => void;
    setIsEmployeeManualEntry: (isEmployeeManualEntry: boolean) => void;
    setEmployeeName: (employeeName: string) => void;
    setEmployeePhone: (employeePhone: string) => void;
    setEmployeeSelection: (employeeId: number | null, employeeName: string, employeePhone: string) => void;
    resetEmployeeFields: () => void;
    // Employee 2 selection setters
    setShowEmployee2: (showEmployee2: boolean) => void;
    setEmployee2Id: (employee2Id: number | null) => void;
    setIsEmployee2ManualEntry: (isEmployee2ManualEntry: boolean) => void;
    setEmployee2Name: (employee2Name: string) => void;
    setEmployee2Phone: (employee2Phone: string) => void;
    setEmployee2Selection: (employee2Id: number | null, employee2Name: string, employee2Phone: string) => void;
    resetEmployee2Fields: () => void;
    // Contract details setters
    setStartDate: (startDate: string) => void;
    setEndDate: (endDate: string) => void;
    setKeptEndDateInputs: (keptEndDateInputs: KeptEndDateInputs | null) => void;
    setFullPrice: (fullPrice: string) => void;
    setGrant: (grant: string) => void;
    setActualPrice: (actualPrice: string) => void;
    setPricesManuallyEdited: (pricesManuallyEdited: boolean) => void;
    setPaymentDate: (paymentDate: string) => void;
    setVoucherType: (voucherType: string) => void;
    setVoucherDuration: (voucherDuration: string) => void;
    setVoucherYear: (voucherYear: number) => void;
    setArea: (area: string) => void;
    setPreservePrefilledPrices: (preservePrefilledPrices: boolean) => void;
    prefillFromClient: (client: {
        id: number;
        name: string;
        phone?: string | null;
        birthday?: string | null;
        dueDate?: string | null;
        address?: string | null;
        type?: string | null;
        duration?: number | null;
        fullPrice?: string | null;
        grant?: string | null;
        actualPrice?: string | null;
        copaymentReceivedDate?: string | null;
        startDate?: string | null;
        endDate?: string | null;
        primaryEmployee?: { id: number; name: string } | null;
        secondaryEmployee?: { id: number; name: string } | null;
    }) => void;
    prefillFromContract: (prefill: ContractCreationPrefill) => void;
    resetAll: () => void;
    supersede: ContractSupersedeTarget | null;
    clearSupersede: () => void;
}

// 현재 연도를 기본값으로 사용
const currentYear = new Date().getFullYear();

export const useFormStore = create<FormStore>((set) => {
    return {
        // Client selection
        clientId: null,
        isManualEntry: false,
        name: "",
        phone: "",
        birthday: "",
        dueDate: "",
        address: "",
        // Employee 1 selection
        employeeId: null,
        isEmployeeManualEntry: false,
        employeeName: "",
        employeePhone: "",
        // Employee 2 selection
        showEmployee2: false,
        employee2Id: null,
        isEmployee2ManualEntry: false,
        employee2Name: "",
        employee2Phone: "",
        // Contract details
        startDate: "",
        endDate: "",
        keptEndDateInputs: null,
        fullPrice: "",
        grant: "",
        actualPrice: "",
        pricesManuallyEdited: false,
        paymentDate: todayIsoDate(),
        historicalPaymentDate: "",
        isContractReissue: false,
        voucherType: "",
        voucherDuration: "",
        voucherYear: currentYear,
        area: "",
        preservePrefilledPrices: false,
        supersede: null,
        clearSupersede: () => set({ supersede: null }),
        // Client selection setters
        setClientId: (clientId: number | null) => set((state) => ({
            clientId,
            isContractReissue: clientId === state.clientId && state.isContractReissue,
            historicalPaymentDate: clientId === state.clientId ? state.historicalPaymentDate : "",
        })),
        setIsManualEntry: (isManualEntry: boolean) => set({ isManualEntry }),
        setName: (name: string) => set({ name }),
        setPhone: (phone: string) => set({ phone: formatKoreanPhoneNumber(phone) }),
        setBirthday: (birthday: string) => set({ birthday }),
        setDueDate: (dueDate: string) => set({ dueDate }),
        setAddress: (address: string) => set({ address }),
        resetClientFields: () => set({
            clientId: null,
            historicalPaymentDate: "",
            isManualEntry: false,
            name: "",
            phone: "",
            birthday: "",
            dueDate: "",
            address: "",
        }),
        // Employee 1 selection setters
        setEmployeeId: (employeeId: number | null) => set({ employeeId }),
        setIsEmployeeManualEntry: (isEmployeeManualEntry: boolean) => set({ isEmployeeManualEntry }),
        setEmployeeName: (employeeName: string) => set({ employeeName }),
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
        setEmployee2Name: (employee2Name: string) => set({ employee2Name }),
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
        setKeptEndDateInputs: (keptEndDateInputs: KeptEndDateInputs | null) => set({ keptEndDateInputs }),
        setFullPrice: (fullPrice: string) => set({ fullPrice }),
        setGrant: (grant: string) => set({ grant }),
        setActualPrice: (actualPrice: string) => set({ actualPrice }),
        setPricesManuallyEdited: (pricesManuallyEdited: boolean) => set({ pricesManuallyEdited }),
        setPaymentDate: (paymentDate: string) => set({ paymentDate }),
        setVoucherType: (voucherType: string) => set({ voucherType }),
        setVoucherDuration: (voucherDuration: string) => set({ voucherDuration }),
        setVoucherYear: (voucherYear: number) => set({ voucherYear }),
        setArea: (area: string) => set({ area }),
        setPreservePrefilledPrices: (preservePrefilledPrices: boolean) => set({ preservePrefilledPrices }),
        prefillFromClient: (client) => set({
            isContractReissue: false,
            historicalPaymentDate: "",
            supersede: null,
            clientId: client.id,
            isManualEntry: false,
            name: client.name,
            phone: formatKoreanPhoneNumber(client.phone),
            birthday: normalizeBirthdayIsoDate(client.birthday) ?? client.birthday ?? "",
            dueDate: client.dueDate || "",
            address: client.address || "",
            voucherType: client.type || "",
            voucherDuration: client.duration ? String(client.duration) : "",
            fullPrice: client.fullPrice || "",
            grant: client.grant || "",
            actualPrice: client.actualPrice || "",
            pricesManuallyEdited: false,
            startDate: client.startDate || "",
            endDate: client.endDate || "",
            keptEndDateInputs: keptEndDateInputsOfPrefill(
                client.id,
                client.startDate || "",
                client.endDate || "",
                client.duration ? String(client.duration) : "",
            ),
            paymentDate: client.copaymentReceivedDate || todayIsoDate(),
            employeeId: client.primaryEmployee?.id ?? null,
            employeeName: client.primaryEmployee?.name ?? "",
            employee2Id: client.secondaryEmployee?.id ?? null,
            employee2Name: client.secondaryEmployee?.name ?? "",
            preservePrefilledPrices: false,
        }),
        prefillFromContract: (prefill) => set({
            isContractReissue: prefill.isContractReissue ?? false,
            historicalPaymentDate: prefill.isContractReissue ? prefill.paymentDate ?? "" : "",
            supersede: prefill.supersedeDocumentId && prefill.clientId != null
                ? { clientId: prefill.clientId, documentId: prefill.supersedeDocumentId }
                : null,
            clientId: prefill.clientId ?? null,
            isManualEntry: prefill.clientId == null,
            name: prefill.name ?? "",
            phone: formatKoreanPhoneNumber(prefill.phone),
            birthday: normalizeBirthdayIsoDate(prefill.birthday) ?? prefill.birthday ?? "",
            dueDate: prefill.dueDate ?? "",
            address: prefill.address ?? "",
            employeeId: prefill.employeeId ?? null,
            isEmployeeManualEntry: prefill.employeeId == null,
            employeeName: prefill.employeeName ?? "",
            employeePhone: prefill.employeePhone ?? "",
            showEmployee2: prefill.employee2Id != null,
            employee2Id: prefill.employee2Id ?? null,
            isEmployee2ManualEntry: false,
            employee2Name: prefill.employee2Id != null ? prefill.employee2Name ?? "" : "",
            employee2Phone: prefill.employee2Id != null ? prefill.employee2Phone ?? "" : "",
            startDate: prefill.startDate ?? "",
            endDate: prefill.endDate ?? "",
            keptEndDateInputs: keptEndDateInputsOfPrefill(
                prefill.clientId ?? null,
                prefill.startDate ?? "",
                prefill.endDate ?? "",
                prefill.voucherDuration ?? "",
            ),
            fullPrice: prefill.fullPrice ?? "",
            grant: prefill.grant ?? "",
            actualPrice: prefill.actualPrice ?? "",
            pricesManuallyEdited: false,
            paymentDate: prefill.paymentDate || prefill.copaymentReceivedDate || (prefill.isContractReissue ? "" : todayIsoDate()),
            voucherType: prefill.voucherType ?? "",
            voucherDuration: prefill.voucherDuration ?? "",
            voucherYear: prefill.voucherYear ?? currentYear,
            area: prefill.area ?? "",
            preservePrefilledPrices: true,
        }),
        resetAll: () => set({
            isContractReissue: false,
            historicalPaymentDate: "",
            supersede: null,
            clientId: null,
            isManualEntry: false,
            name: "",
            phone: "",
            birthday: "",
            dueDate: "",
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
            pricesManuallyEdited: false,
            paymentDate: todayIsoDate(),
            voucherType: "",
            voucherDuration: "",
            voucherYear: currentYear,
            area: "",
            preservePrefilledPrices: false,
        }),
    }
})
