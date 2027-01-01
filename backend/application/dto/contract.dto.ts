export interface ContractDataDto {
    customerName: string;
    customerContact: string;
    customerDOB: string;
    customerAddress: string;
    caretaker1Name: string;
    caretaker1Contact: string;
    type: string;
    days: string;
    area: string;
    contractDuration: string;
    startYear: string;
    startMonth: string;
    startDay: string;
    startDate: string;
    endYear: string;
    endMonth: string;
    endDay: string;
    endDate: string;
    paymentYear: string;
    paymentMonth: string;
    paymentDay: string;
    copaymentReceivedDate?: string;
    fullPrice: string;
    grant: string;
    actualPrice: string;
    issuerPhone?: string;
  }

export interface EmbeddedContractPrefill {
    document_name: string;
    fields: Array<{ id: string; value: string; enabled?: boolean }>;
    recipients: Array<{
        step_idx: string;
        step_type: "05" | "06";
        name: string;
        id: string;
        sms?: string;
        use_sms: boolean;
        use_mail?: boolean;
    }>;
}
  
  export interface EformsignTokenResponse {
    oauth_token: {
      access_token: string;
      refresh_token: string;
    };
  }
