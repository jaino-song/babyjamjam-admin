import { create } from "zustand";

import { openClientBabyDraft, type ClientBabyDraft } from "@/components/app/clients/client-baby-allocation";
import type { ServiceStatus } from "@/lib/client/types";

interface ClientWizardFormData {
  name: string;
  birthday: string;
  dueDate: string;
  /** Actual delivery date, set once the baby has arrived. */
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
  copaymentReceivedDate: string;
  careCenter: boolean;
  voucherClient: boolean;
  breastPump: boolean;
  allowSaturdayService: boolean;
  allowSundayService: boolean;
  allowHolidayService: boolean;
  serviceStatus: ServiceStatus;
  areaId: string;
}

interface ClientWizardStore extends ClientWizardFormData {
  currentStep: number;
  pricesManuallyEdited: boolean;
  voucherYear: number | null;
  babyDraft: ClientBabyDraft;

  setField: <K extends keyof ClientWizardFormData>(key: K, value: ClientWizardFormData[K]) => void;
  setCurrentStep: (step: number) => void;
  setPricesManuallyEdited: (edited: boolean) => void;
  setVoucherYear: (year: number | null) => void;
  setBabyDraft: (draft: ClientBabyDraft | ((previous: ClientBabyDraft) => ClientBabyDraft)) => void;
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
  copaymentReceivedDate: "",
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  allowSaturdayService: false,
  allowSundayService: false,
  allowHolidayService: false,
  serviceStatus: "pre_booking",
  areaId: "",
};

export const useClientWizardStore = create<ClientWizardStore>((set) => ({
  ...INITIAL_FORM,
  currentStep: 0,
  pricesManuallyEdited: false,
  voucherYear: null,
  babyDraft: openClientBabyDraft(),

  setField: (key, value) => set({ [key]: value }),
  setCurrentStep: (step) => set({ currentStep: step }),
  setPricesManuallyEdited: (edited) => set({ pricesManuallyEdited: edited }),
  setVoucherYear: (year) => set({ voucherYear: year }),
  setBabyDraft: (draft) => set((state) => ({
    babyDraft: typeof draft === "function" ? draft(state.babyDraft) : draft,
  })),
  reset: () => set({ ...INITIAL_FORM, currentStep: 0, pricesManuallyEdited: false, voucherYear: null, babyDraft: openClientBabyDraft() }),
}));
