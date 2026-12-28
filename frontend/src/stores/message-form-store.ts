import { create } from "zustand";

interface MessageFormStore {
    clientId: number | null;
    name: string;
    phone: string;
    /** 전화번호가 링크 화면에서 고른 고객의 것이에요. 메시지 받는 사람 번호가 아니에요. */
    isLinkPhone: boolean;
    /** 저장된 번호가 없는 고객을 골랐어요. 지금 적는 번호가 그 고객의 번호예요. */
    awaitsPhone: boolean;
    /** 링크 화면에서 고른 고객이에요. 템플릿 화면에는 이름만 넘어가요. */
    isLinkTarget: boolean;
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
    setLinkPhone: (phone: string) => void;
    setPickedPhone: (phone: string | null) => void;
    setLinkTarget: (clientId: number, name: string, phone: string | null) => void;
    resetLinkTarget: () => void;
    setBirthday: (birthday: string) => void;
    setAddress: (address: string) => void;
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

// 고객 한 사람의 값이에요. 고객을 지울 때 함께 비워요.
const NO_CLIENT = {
    clientId: null,
    name: "",
    phone: "",
    isLinkPhone: false,
    awaitsPhone: false,
    isLinkTarget: false,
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
    setPhone: (phone) => set({ phone, isLinkPhone: false }),
    setLinkPhone: (phone) => set({ phone, isLinkPhone: true }),
    setPickedPhone: (phone) => set({ phone: phone ?? "", isLinkPhone: false, awaitsPhone: !phone, isLinkTarget: false }),
    setLinkTarget: (clientId, name, phone) => set({ clientId, name, phone: phone ?? "", isLinkPhone: true, isLinkTarget: true }),
    resetLinkTarget: () => set({ clientId: null, name: "", phone: "", isLinkPhone: false, isLinkTarget: false }),
    setBirthday: (birthday) => set({ birthday }),
    setAddress: (address) => set({ address }),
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
