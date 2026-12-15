import {
    getContractInfoChanges as getSerializedContractInfoChanges,
    getServiceRecordDocumentChanges as getSerializedServiceRecordDocumentChanges,
    type ContractInfoChangeRow,
    getContractInfoChangeKey,
    isContractLocked,
} from "@babyjamjam/shared/utils/contract-info-changes";

import { serializeClientUpdateFields, type ClientUpdateFormFields } from "./client-update-payload";

export {
    CONTRACT_INFO_FIELDS,
    CONTRACT_INFO_FIELD_LABEL_KEYS,
    SERVICE_RECORD_DOCUMENT_FIELDS,
    getContractInfoChangeKey,
    isContractLocked,
    normalizeContractInfoValue,
    type ContractInfoChangeRow,
    type ContractInfoField,
} from "@babyjamjam/shared/utils/contract-info-changes";

export function getContractInfoChanges(baseline: ClientUpdateFormFields, current: ClientUpdateFormFields): ContractInfoChangeRow[] {
    return getSerializedContractInfoChanges(
        serializeClientUpdateFields(baseline),
        serializeClientUpdateFields(current),
    );
}

export function getServiceRecordDocumentChanges(baseline: ClientUpdateFormFields, current: ClientUpdateFormFields): ContractInfoChangeRow[] {
    return getSerializedServiceRecordDocumentChanges(
        serializeClientUpdateFields(baseline),
        serializeClientUpdateFields(current),
    );
}

export interface PendingDocumentConfirmation {
    confirmedPeriod?: string;
    contractKey?: string;
    recordKey?: string;
    contractRows: ContractInfoChangeRow[];
    recordRows: ContractInfoChangeRow[];
}

export function getDocumentConfirmationForSave(
    client: { documentStatus?: string | null; serviceRecordCompleted?: boolean | null },
    baseline: ClientUpdateFormFields,
    current: ClientUpdateFormFields,
    confirmedPeriod?: string,
    confirmedContractKey?: string,
    confirmedRecordKey?: string,
): { pending: PendingDocumentConfirmation | null; confirmed: boolean } {
    const contractChanges = isContractLocked(client.documentStatus) ? getContractInfoChanges(baseline, current) : [];
    const recordChanges = client.serviceRecordCompleted === true ? getServiceRecordDocumentChanges(baseline, current) : [];
    const contractKey = contractChanges.length > 0 ? getContractInfoChangeKey(contractChanges) : undefined;
    const recordKey = recordChanges.length > 0 ? getContractInfoChangeKey(recordChanges) : undefined;
    const asksContract = contractKey !== undefined && contractKey !== confirmedContractKey;
    const asksRecord = recordKey !== undefined && recordKey !== confirmedRecordKey;

    if (asksContract || asksRecord) {
        return {
            pending: {
                confirmedPeriod,
                contractKey,
                recordKey,
                contractRows: asksContract ? contractChanges : [],
                recordRows: asksRecord ? recordChanges : [],
            },
            confirmed: false,
        };
    }
    return { pending: null, confirmed: contractKey !== undefined || recordKey !== undefined };
}
