import { performance } from "node:perf_hooks";
import { createCanvas } from "@napi-rs/canvas";

import pageCore from "../dist/application/services/service-record-form-pages.js";
import formCore from "../dist/infrastructure/pdf/service-record-form-renderer.js";

const { buildServiceRecordFormPages } = pageCore;
const { ServiceRecordFormRenderer } = formCore;
const MAX_SIGNATURE_LENGTH = 262_166;

function signature(width, height, variant) {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 9 + variant;
    ctx.beginPath();
    ctx.moveTo(width * 0.21, height * 0.50);
    ctx.lineTo(width * 0.38, height * 0.66);
    ctx.lineTo(width * 0.59, height * 0.32);
    ctx.lineTo(width * 0.76, height * 0.46);
    ctx.stroke();
    const stored = `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`;
    if (stored.length > MAX_SIGNATURE_LENGTH) {
        throw new Error(`Generated signature has ${stored.length} characters; limit is ${MAX_SIGNATURE_LENGTH}`);
    }
    return stored;
}

const header = {
    momName: "테스트 산모",
    momBirth: "900101",
    babyName: "테스트 신생아",
    babyBirth: "2026-07-06",
    deliveryType: "자연분만",
    babyWeight: "3.2",
};
const names = ["첫번째 제공인력", "두번째 제공인력"];
const assignments = names.map((employeeNameSnapshot, i) => ({
    id: `assignment-${i + 1}`,
    scheduleId: 101 + i,
    employeeId: i + 1,
    employeeNameSnapshot,
    startDate: new Date("2026-07-01"),
    endDate: new Date("2026-12-31"),
}));

function source(alternating, signatures) {
    return {
        header,
        providerName: "테스트 제공기관",
        assignments: alternating ? assignments : assignments.slice(0, 1),
        days: Array.from({ length: alternating ? 118 : 5 }, (_, i) => {
            const caregiver = alternating ? i % 2 : 0;
            return {
                scheduleId: 101 + caregiver,
                employeeId: caregiver + 1,
                employeeNameSnapshot: names[caregiver],
                serviceDate: new Date(Date.UTC(2026, 6, 9 + i)),
                caseSessionIndex: i + 1,
                answers: {
                    perineum: ["이상없음"],
                    breast: ["이상없음"],
                    excretion: ["이상없음"],
                    sitzBath: "실시",
                    meals_meal: 3,
                    meals_snack: 2,
                    temperature_temp: 36.5,
                    sleep: "잘 잠",
                    breastFeeding_count: 5,
                    formulaFeeding_count: 2,
                    formulaFeeding_ml: 30,
                    stool: "정상변",
                    stool_color: "밝은노란색이고아주부드러워요",
                    bath: "실시",
                },
                etcService: "산모와신생아돌봄서비스제공".repeat(7).slice(0, 80),
                notes: "산모와신생아의상태를살폈음".repeat(7).slice(0, 80),
                paymentConfirmed: true,
                clientSignature: signatures[alternating ? 0 : i],
            };
        }),
    };
}

async function verify(fixture) {
    if (fixture !== "alternating-118" && fixture !== "five-large-signatures") {
        throw new Error("Usage: node scripts/verify-service-record-form.mjs <alternating-118|five-large-signatures>");
    }
    const alternating = fixture === "alternating-118";
    const signatures = alternating ? [signature(1305, 563, 0)] :
        Array.from({ length: 5 }, (_, i) => signature(2048, 2048, i));
    const data = source(alternating, signatures);
    const renderer = new ServiceRecordFormRenderer();
    const expectedCount = alternating ? 118 : 1;
    let count = 1;
    let slowestMs = 0;
    let largestPngBytes = 0;
    const started = performance.now();
    for (let page = 1; page <= count; page++) {
        const before = performance.now();
        const model = buildServiceRecordFormPages(data);
        const result = await renderer.render(model, page);
        if (page === 1) count = result.pageCount;
        if (result.pageCount !== count) throw new Error(`Page ${page} changed the count to ${result.pageCount}`);
        slowestMs = Math.max(slowestMs, performance.now() - before);
        largestPngBytes = Math.max(largestPngBytes, result.png.length);
    }
    const totalMs = performance.now() - started;
    const peakRssBytes = process.resourceUsage().maxRSS * 1024;
    const rows = {
        pageCount: { actual: count, expected: expectedCount, passed: count === expectedCount },
        slowestMs: { actual: slowestMs, max: 2000, passed: slowestMs <= 2000 },
        ...(alternating && { totalMs: { actual: totalMs, max: 120_000, passed: totalMs <= 120_000 } }),
        peakRssBytes: { actual: peakRssBytes, max: 500_000_000, passed: peakRssBytes <= 500_000_000 },
        largestPngBytes: { actual: largestPngBytes, max: 2_000_000, passed: largestPngBytes <= 2_000_000 },
    };
    console.log(JSON.stringify({ fixture, signatureLengths: signatures.map((value) => value.length), rows }, null, 2));
    if (Object.values(rows).some(({ passed }) => !passed)) process.exitCode = 1;
}

try {
    await verify(process.argv[2]);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
