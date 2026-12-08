import { t } from "@/lib/i18n/translations";
import {
    CONTRACT_INFO_FIELDS,
    getContractInfoChangeKey,
    getContractInfoChanges,
    getServiceRecordDocumentChanges,
    type ContractInfoField,
} from "../contract-info-changes";
import type { ClientUpdateFormFields } from "../client-update-payload";

type ParityForm = ClientUpdateFormFields & { smsAutomationEnabled?: boolean };
type ChangeHelpers = Pick<
    typeof import("../contract-info-changes"),
    "getContractInfoChanges" | "getServiceRecordDocumentChanges" | "getContractInfoChangeKey"
>;

const desktop = jest.requireActual<ChangeHelpers>(
    "../../../../../../frontend/src/components/app/clients/contract-info-changes",
);

const baseline: ParityForm = {
    name: "테스트 고객",
    phone: "01000000000",
    address: "테스트 주소",
    birthday: "1990-01-01",
    startDate: "2026-11-02",
    endDate: "2026-11-13",
    duration: 10,
    fullPrice: "1000000",
    grant: "800000",
    actualPrice: "200000",
    primaryEmployeeId: null,
    careCenter: false,
    voucherClient: true,
    breastPump: false,
};

type ParityCase = [
    description: string,
    edit: Partial<ParityForm>,
    contractFields: ContractInfoField[],
    recordFields?: ContractInfoField[],
];

const edits: ParityCase[] = [
    ["name", { name: "수정한 이름" }, ["name"], ["name"]],
    ["phone", { phone: "01000000001" }, ["phone"]],
    ["address", { address: "수정한 주소" }, ["address"]],
    ["birthday", { birthday: "1990-02-01" }, ["birthday"]],
    ["start date", { startDate: "2026-11-03" }, ["startDate"], ["startDate"]],
    ["end date", { endDate: "2026-11-20" }, ["endDate"], ["endDate"]],
    ["duration", { duration: 15 }, ["duration"]],
    ["full price", { fullPrice: "1100000" }, ["fullPrice"]],
    ["grant", { grant: "900000" }, ["grant"]],
    ["actual price", { actualPrice: "300000" }, ["actualPrice"]],
    ["birth date", { birthDate: "2026-11-01" }, []],
    ["area ID", { areaId: "test-area" }, []],
    ["Saturday service", { allowSaturdayService: true }, []],
    ["Sunday service", { allowSundayService: true }, []],
    ["holiday service", { allowHolidayService: true }, []],
    ["SMS automation", { smsAutomationEnabled: false }, []],
    ["out-of-pocket pricing", { voucherClient: false }, ["grant", "actualPrice"]],
];

describe("completed document changes on desktop and mobile", () => {
    it.each(edits)("matches rows and keys for %s", (_description, edit, contractFields, recordFields = []) => {
        const current = { ...baseline, ...edit };
        const mobileContract = getContractInfoChanges(baseline, current);
        const desktopContract = desktop.getContractInfoChanges(baseline, current);
        const mobileRecord = getServiceRecordDocumentChanges(baseline, current);
        const desktopRecord = desktop.getServiceRecordDocumentChanges(baseline, current);

        expect(mobileContract.map(({ field }) => field)).toEqual(contractFields);
        expect(mobileContract).toEqual(desktopContract);
        expect(getContractInfoChangeKey(mobileContract)).toBe(desktop.getContractInfoChangeKey(desktopContract));

        expect(mobileRecord.map(({ field }) => field)).toEqual(recordFields);
        expect(mobileRecord).toEqual(desktopRecord);
        expect(getContractInfoChangeKey(mobileRecord)).toBe(desktop.getContractInfoChangeKey(desktopRecord));
    });
});

it("resolves every contract change row to a Korean label on mobile", () => {
    const rows = getContractInfoChanges(baseline, {
        ...baseline,
        name: "수정한 이름",
        phone: "01000000001",
        address: "수정한 주소",
        birthday: "1990-02-01",
        startDate: "2026-11-03",
        endDate: "2026-11-20",
        duration: 15,
        fullPrice: "1100000",
        grant: "900000",
        actualPrice: "300000",
    });

    expect(rows.map(({ field }) => field)).toEqual([...CONTRACT_INFO_FIELDS]);
    for (const { labelKey } of rows) {
        const label = t("ko", labelKey);
        expect(label).not.toBe(labelKey);
        expect(label).toMatch(/[가-힣]/);
    }
});
