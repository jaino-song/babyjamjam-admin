import { ClientFactory } from "./factories/client.factory";

export const cutNonVoucher = {
    duration: 18, type: null, voucherClient: false,
    fullPrice: "900000", grant: "0", actualPrice: "900000",
    originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
};

export const cutVoucher = {
    duration: 14, type: "A통합1형", voucherClient: true,
    fullPrice: "2049600", grant: "1216133", actualPrice: "833467",
    originalDuration: 15, originalFullPrice: "2196000", originalGrant: "1303000", originalActualPrice: "893000",
};

export const neverCut = {
    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
};

export function cutClientEntity(grant: string | null = "0") {
    return Object.assign(ClientFactory.create({
        ...cutNonVoucher,
        startDate: new Date("2026-04-03"), endDate: new Date("2026-04-28"),
    }), { type: null, grant });
}
