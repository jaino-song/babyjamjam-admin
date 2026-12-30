import { create } from "zustand";
import type { ServiceStatus } from "@/lib/client/types";

interface ClientWizardFormData {
  name: string;
  birthday: string;
  dueDate: string;
  birthDate: string;
  address: string;
  phone: string;
  primaryEmployeeId: number | null;
  secondaryEmployeeId: number | null;
  type: string;
  duration: number | null;
  fullPrice: string;
  grant: string;
  actualPrice: string;
  startDate: string;
  endDate: string;
  careCenter: boolean;
  voucherClient: boolean;
  breastPump: boolean;
  allowSaturdayService: boolean;
  allowSundayService: boolean;
  allowHolidayService: boolean;
  serviceStatus: ServiceStatus;
  applyMessageAutomation: boolean;
}

export type ManualPriceField = "fullPrice" | "grant" | "actualPrice";

interface ClientWizardStore extends ClientWizardFormData {
  currentStep: number;
  pricesManuallyEdited: boolean;
  // Amounts staff typed themselves. A cleared amount is still one: its draft is "".
  manualPriceFields: ManualPriceField[];
  voucherYear: number | null;

  setField: <K extends keyof ClientWizardFormData>(key: K, value: ClientWizardFormData[K]) => void;
  setCurrentStep: (step: number) => void;
  setPricesManuallyEdited: (edited: boolean) => void;
  setManualPriceFields: (fields: ManualPriceField[]) => void;
  setVoucherYear: (year: number | null) => void;
  reset: () => void;
}

const INITIAL_FORM: ClientWizardFormData = {
  name: "",
  birthday: "",
  dueDate: "",
  birthDate: "",
  address: "",
  phone: "",
  primaryEmployeeId: null,
  secondaryEmployeeId: null,
  type: "",
  duration: null,
  fullPrice: "",
  grant: "",
  actualPrice: "",
  startDate: "",
  endDate: "",
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  allowSaturdayService: false,
  allowSundayService: false,
  allowHolidayService: false,
  serviceStatus: "pre_booking",
  applyMessageAutomation: true,
};

export const useClientWizardStore = create<ClientWizardStore>((set) => ({
  ...INITIAL_FORM,
  currentStep: 0,
  pricesManuallyEdited: false,
  manualPriceFields: [],
  voucherYear: null,

  setField: (key, value) => set({ [key]: value }),
  setCurrentStep: (step) => set({ currentStep: step }),
  setPricesManuallyEdited: (edited) => set({ pricesManuallyEdited: edited }),
  setManualPriceFields: (fields) => set({ manualPriceFields: fields }),
  setVoucherYear: (year) => set({ voucherYear: year }),
  reset: () => set({ ...INITIAL_FORM, currentStep: 0, pricesManuallyEdited: false, manualPriceFields: [], voucherYear: null }),
}));
