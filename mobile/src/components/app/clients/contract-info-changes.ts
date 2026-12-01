import {
    getContractInfoChanges as getSerializedContractInfoChanges,
    getServiceRecordDocumentChanges as getSerializedServiceRecordDocumentChanges,
    type ContractInfoChangeRow,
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
