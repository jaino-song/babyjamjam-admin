import {
    SERVICE_RECORD_HEADER_FIELD_IDS as HEADER,
    serviceRecordDayFieldIds,
} from "../../application/usecases/eformsign-doc/service-record-field-ids";

export const SERVICE_RECORD_FORM_WIDTH = 1654;
export const SERVICE_RECORD_FORM_HEIGHT = 2341;
export const SERVICE_RECORD_FORM_SCALE = SERVICE_RECORD_FORM_WIDTH / 595;
export type ServiceRecordFormBox = readonly [left: number, top: number, right: number, bottom: number];
export interface ServiceRecordFormArea {
    readonly kind: "text" | "multiline" | "check" | "signature";
    readonly box: ServiceRecordFormBox;
}

const S = SERVICE_RECORD_FORM_SCALE;
const PDF_HEIGHT = 842;

function area(
    kind: ServiceRecordFormArea["kind"], x0: number, x1: number, y0: number, y1: number,
): ServiceRecordFormArea {
    return {
        kind,
        box: [
            Math.floor(x0 * S),
            Math.floor((PDF_HEIGHT - y1) * S),
            Math.ceil(x1 * S),
            Math.ceil((PDF_HEIGHT - y0) * S),
        ],
    };
}

function check(x: number, yTop: number, size = 8): ServiceRecordFormArea {
    return area("check", x, x + size, yTop - size, yTop);
}

// Each pair is the independently placed (x, yTop) from PDF object 8.
const SESSION_CHECKS = [
    [[145.5, 650.625], [237.75, 650.25], [322.125, 650.25], [405.75, 650.625], [490.5, 650.625]],
    [[145.125, 638.25], [238.125, 638.25], [322.125, 639], [405.75, 638.25], [490.5, 639]],
    [[145.5, 628.125], [238.125, 627.75], [321.75, 628.875], [405.75, 627.75], [490.875, 627]],
    [[145.5, 615.375], [238.125, 615], [322.125, 615.75], [405.75, 615], [491.25, 615.375]],
    [[145.875, 592.875], [238.125, 592.5], [322.125, 592.5], [405.75, 592.875], [491.25, 592.875]],
    [[145.5, 580.875], [237.75, 580.5], [321.75, 580.5], [405.375, 580.5], [490.875, 580.125]],
    [[145.5, 569.625], [238.125, 569.25], [322.125, 568.875], [405.75, 569.25], [491.25, 568.875]],
    [[145.875, 540.375], [238.125, 539.25], [322.125, 540], [405.75, 539.625], [490.875, 540.375]],
    [[145.5, 528], [238.125, 528], [321.75, 527.625], [405.75, 528], [490.875, 528]],
    [[145.875, 496.875], [237.75, 495.375], [322.125, 496.5], [405.75, 496.5], [490.875, 496.875]],
    [[145.5, 483.75], [237.75, 483.375], [321.75, 483.375], [405.75, 483], [490.875, 483]],
    [[145.125, 378.562], [237.375, 378.562], [321.75, 378.562], [405.75, 378.563], [488.625, 378.562]],
    [[145.125, 366.937], [237.375, 366.937], [321.75, 366.937], [405.75, 366.937], [488.625, 366.937]],
    [[144.75, 276.937], [237, 276.937], [321.375, 276.937], [405.375, 276.938], [488.25, 276.937]],
    [[144.75, 265.312], [237, 265.312], [321.375, 265.312], [405.375, 265.312], [488.25, 265.312]],
    [[144.75, 228.562], [237, 228.562], [321.375, 228.562], [405.375, 227.063], [488.25, 228.562]],
    [[144.75, 216.937], [237, 216.937], [321.375, 216.937], [405.375, 216.937], [488.25, 216.937]],
] as const;

const PAYMENT_CHECKS = [[176, 82], [264.5, 82], [347, 82], [431.75, 82], [516.5, 82]] as const;
const DELIVERY_CHECKS = [[471, 771.75], [471, 760.875]] as const;

// Left/right table rules, printed label origin, slash origin (PDF points).
const COLUMNS = [
    [138.9, 231.2, 147.97, 183.81],
    [231.2, 315.1, 240.32, 271.92],
    [315.1, 399.0, 324.19, 355.79],
    [399.0, 482.8, 408.06, 439.65],
    [482.8, 566.7, 491.92, 523.53],
] as const;

function makeMap(): ReadonlyMap<string, ServiceRecordFormArea> {
    const boxes = new Map<string, ServiceRecordFormArea>([
        [HEADER.providerName, area("text", 281.6, 372.4, 711.8, 727.4)],
        [HEADER.momName, area("text", 124.8, 212.7, 755.0, 771.7)],
        [HEADER.momBirth, area("text", 281.6, 372.4, 755.0, 771.7)],
        [HEADER.deliveryNatural, check(...DELIVERY_CHECKS[0])],
        [HEADER.deliveryCSection, check(...DELIVERY_CHECKS[1])],
        [HEADER.babyName, area("text", 124.8, 212.7, 733.4, 749.0)],
        [HEADER.babyBirth, area("text", 281.6, 372.4, 733.4, 749.0)],
        [HEADER.babyWeight, area("text", 435.7, 533.7, 733.4, 749.0)],
        [HEADER.employeeName, area("text", 124.8, 212.7, 711.8, 727.4)],
    ]);

    COLUMNS.forEach(([left, right, label, slash], column) => {
        const ids = serviceRecordDayFieldIds(column + 1);
        const checks = SESSION_CHECKS.map((row) => {
            const [x, yTop] = row[column]!;
            return check(x, yTop);
        });
        const addChecks = (group: Record<string, string>, first: number) => {
            Object.values(group).forEach((id, i) => boxes.set(id, checks[first + i]!));
        };

        boxes.set(ids.month, area("text", slash - 14, slash - 1, 663.8, 673.8));
        boxes.set(ids.day, area("text", slash + 3.9, slash + 16.9, 663.8, 673.8));
        addChecks(ids.perineum, 0);
        addChecks(ids.breast, 4);
        addChecks(ids.excretion, 7);
        addChecks(ids.sitzBath, 9);
        boxes.set(ids.meals, area("text", label + 14.7, label + 31.3, 439.6, 449.6));
        boxes.set(ids.snack, area("text", label + 14.7, label + 31.3, 427.8, 437.8));
        boxes.set(ids.temperature, area("text", label + 16.5, label + 29.7, 394.8, 404.8));
        addChecks(ids.sleep, 11);
        boxes.set(ids.breastFeedingCount, area("text", label + 19.6, label + 52, 328.1, 338.1));
        boxes.set(ids.formulaFeedingCount, area("text", label + 19.6, label + 52, 302.4, 312.4));
        boxes.set(ids.formulaFeedingMl, area("text", label + 16.7, label + 33.4, 290.6, 300.6));
        addChecks(ids.stool, 13);
        boxes.set(ids.stoolColor, area("multiline", label + 48, right - 3, 236.2, 282.3));
        addChecks(ids.bath, 15);
        boxes.set(ids.etcService, area("multiline", left + 3, right - 3, 164.0, 196.5));
        boxes.set(ids.notes, area("multiline", left + 3, right - 3, 90.6, 158.0));
        const [paymentX, paymentY] = PAYMENT_CHECKS[column]!;
        boxes.set(ids.paymentConfirmed, check(paymentX, paymentY, 16));
        boxes.set(ids.momApproval, area("signature", left + 2, right - 2, 29.5, 57.5));
    });
    return boxes;
}

export const SERVICE_RECORD_FORM_BOXES = makeMap();
