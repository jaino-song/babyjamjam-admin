import { create } from "zustand";

import type { Client } from "@/lib/client/types";

interface MessageFormStore {
    clientId: number | null;
    name: string;
    phone: string;
    birthday: string;
    address: string;
    employeeId: number | null;
    employeeName: string;
    employeePhone: string;
    employee2Name: string;
    employee2Phone: string;
    startDate: string;
    endDate: string;
    fullPrice: string;
    grant: string;
    actualPrice: string;
    voucherType: string;
    voucherDuration: string;
    voucherYear: number;
    area: string;
    setClientId: (clientId: number | null) => void;
    setName: (name: string) => void;
    setPhone: (phone: string) => void;
    setBirthday: (birthday: string) => void;
    setAddress: (address: string) => void;
    pickClient: (client: Client) => void;
    resetClientFields: () => void;
    setEmployeeName: (employeeName: string) => void;
    setEmployeePhone: (employeePhone: string) => void;
    setEmployeeSelection: (employeeId: number | null, employeeName: string, employeePhone: string) => void;
    resetEmployeeFields: () => void;
    setEmployee2Name: (employee2Name: string) => void;
    setEmployee2Phone: (employee2Phone: string) => void;
    setStartDate: (startDate: string) => void;
    setEndDate: (endDate: string) => void;
    setFullPrice: (fullPrice: string) => void;
    setGrant: (grant: string) => void;
    setActualPrice: (actualPrice: string) => void;
    setVoucherType: (voucherType: string) => void;
    setVoucherDuration: (voucherDuration: string) => void;
    setVoucherYear: (voucherYear: number) => void;
    setArea: (area: string) => void;
    resetAll: () => void;
}

// 고객 한 사람의 값이에요. 고객을 고르면 모두 그 고객의 값이 되고, 지우면 함께 비워요.
const NO_CLIENT = {
    clientId: null,
    name: "",
    phone: "",
    birthday: "",
    address: "",
    startDate: "",
    endDate: "",
    fullPrice: "",
    grant: "",
    actualPrice: "",
    voucherType: "",
    voucherDuration: "",
    area: "",
};

const INITIAL_STATE = {
    ...NO_CLIENT,
    employeeId: null,
    employeeName: "",
    employeePhone: "",
    employee2Name: "",
    employee2Phone: "",
    voucherYear: new Date().getFullYear(),
};

// 메시지 화면들이 탭을 옮겨 다니며 함께 쓰는 입력값이에요. 계약서 초안(form-store)과는 따로예요.
export const useMessageFormStore = create<MessageFormStore>((set) => ({
    ...INITIAL_STATE,
    setClientId: (clientId) => set({ clientId }),
    setName: (name) => set({ name }),
    setPhone: (phone) => set({ phone }),
    setBirthday: (birthday) => set({ birthday }),
    setAddress: (address) => set({ address }),
    pickClient: (client) => set({
        clientId: client.id,
        name: client.name,
        phone: client.phone ?? "",
        birthday: client.birthday ?? "",
        address: client.address ?? "",
        startDate: client.startDate ?? "",
        endDate: client.endDate ?? "",
        fullPrice: client.fullPrice ?? "",
        grant: client.grant ?? "",
        actualPrice: client.actualPrice ?? "",
        voucherType: client.type ?? "",
        voucherDuration: client.duration == null ? "" : String(client.duration),
        area: client.areaId ?? "",
    }),
    resetClientFields: () => set({ ...NO_CLIENT }),
    setEmployeeName: (employeeName) => set({ employeeName }),
    setEmployeePhone: (employeePhone) => set({ employeePhone }),
    setEmployeeSelection: (employeeId, employeeName, employeePhone) => set({ employeeId, employeeName, employeePhone }),
    resetEmployeeFields: () => set({ employeeId: null, employeeName: "", employeePhone: "" }),
    setEmployee2Name: (employee2Name) => set({ employee2Name }),
    setEmployee2Phone: (employee2Phone) => set({ employee2Phone }),
    setStartDate: (startDate) => set({ startDate }),
    setEndDate: (endDate) => set({ endDate }),
    setFullPrice: (fullPrice) => set({ fullPrice }),
    setGrant: (grant) => set({ grant }),
    setActualPrice: (actualPrice) => set({ actualPrice }),
    setVoucherType: (voucherType) => set({ voucherType }),
    setVoucherDuration: (voucherDuration) => set({ voucherDuration }),
    setVoucherYear: (voucherYear) => set({ voucherYear }),
    setArea: (area) => set({ area }),
    resetAll: () => set({ ...INITIAL_STATE }),
}));
