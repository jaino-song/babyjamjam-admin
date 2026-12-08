import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { client as Client } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { StandaloneReceiptIssueService } from "application/services/standalone-receipt-issue.service";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { StandaloneReceiptTemplateLoader } from "infrastructure/pdf/standalone-receipt-template.loader";
import { FileStorageObjectNotFoundError } from "domain/ports/file-storage.port";

const branchId = randomUUID();
const otherBranch = randomUUID();
const pinnedDigest = "ab20ef494186f1bc3d480dcb96facc67c753de72d6d03dc3a7b7fc85f639548f";
const key = (branch: string) => `standalone-receipt-templates/${branch}/${pinnedDigest}.png`;
const fixture = readFileSync(join(__dirname, "../fixtures/standalone-receipt-synthetic.png"));
const input = { branchId, userId: randomUUID(), clientId: 41, requestId: randomUUID(), copaymentReceivedDate: "2026-01-02" };
const fieldDetail = "영수증에 필요한 고객 정보가 비어 있거나 올바르지 않아요. 확인할 항목: ";
const birthdayDetail = `${fieldDetail}생년월일`;

async function expectBadRequest(issue: Promise<unknown>, body: { code: string; detail?: string }) {
    await expect(issue).rejects.toHaveProperty("status", 400);
    await expect(issue).rejects.toHaveProperty("response", body);
}

function arrange() {
    const stored = { objects: new Map<string, Buffer>() };
    const storage = {
        download: jest.fn(async (path: string) => {
            const object = stored.objects.get(path);
            if (!object) throw new FileStorageObjectNotFoundError(path, "download");
            return object;
        }),
        createPrivateObject: jest.fn(),
    };
    const provider = jest.fn();
    const render = jest.fn();
    const branch = { findFirst: jest.fn().mockResolvedValue({ id: branchId }) };
    const client = { findFirst: jest.fn().mockResolvedValue({ id: input.clientId }), update: jest.fn() };
    const jobs = { findFirst: jest.fn().mockResolvedValue(null) };
    const transaction = jest.fn();
    const approval = { ensureApproved: jest.fn().mockResolvedValue(undefined) };
    const hashBirthday = jest.fn().mockReturnValue("synthetic-birthday-hash");
    const ensureSystemRule = jest.fn();
    const loader = new StandaloneReceiptTemplateLoader(storage);
    const service = new StandaloneReceiptIssueService(
        { branch, client, message_trigger_job: jobs, $transaction: transaction } as never,
        approval as never, loader, { hashBirthday } as never,
        { ensureSystemRule } as never,
    );
    return { service, stored, storage, transaction, approval, branch, client, jobs, provider, render, hashBirthday, loader, ensureSystemRule };
}

type ClientOverrides = Partial<Pick<Client, "name" | "phone" | "birthday" | "startDate" | "endDate" | "fullPrice" | "grant" | "actualPrice" | "serviceStatus">>;

function arrangeLockedClient(birthday: string, overrides: ClientOverrides = {}, issuer = "QA-지점") {
    const f = arrange();
    jest.spyOn(f.loader, "load").mockResolvedValue(fixture);
    f.client.findFirst.mockResolvedValueOnce({ id: input.clientId }).mockResolvedValueOnce({
        id: input.clientId, name: "QA-고객", phone: "01000004121", birthday,
        startDate: new Date("2025-12-01T00:00:00Z"), endDate: new Date("2025-12-31T00:00:00Z"),
        fullPrice: "100000", grant: "70000", actualPrice: "30000", serviceStatus: "completed",
        ...overrides,
    });
    const insert = jest.fn().mockResolvedValue(1);
    const tx = {
        client: f.client,
        message_trigger_job: f.jobs,
        $queryRaw: jest.fn().mockResolvedValueOnce([{ name: issuer }]).mockResolvedValueOnce([{ id: input.clientId }]),
        $executeRaw: insert,
    };
    f.transaction.mockImplementation((callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));
    return { ...f, insert, freshInput: { ...input, requestId: randomUUID() } };
}

function expectNoWrite(f: ReturnType<typeof arrangeLockedClient>) {
    expect(f.hashBirthday).not.toHaveBeenCalled();
    expect(f.ensureSystemRule).not.toHaveBeenCalled();
    expect(f.insert).not.toHaveBeenCalled();
    expect(f.client.update).not.toHaveBeenCalled();
}

describe("StandaloneReceiptIssueService fresh-key admission", () => {
    beforeEach(() => jest.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") }));
    afterEach(() => jest.useRealTimers());

    it.each([
        ["no private artwork", null],
        ["artwork provisioned in a different branch", key(otherBranch)],
        ["wrong digest at the expected key", key(branchId)],
    ])("refuses %s before entering the write transaction", async (_case, provisionedPath) => {
        const f = arrange();
        if (provisionedPath) f.stored.objects.set(provisionedPath, fixture);
        const before = [...f.stored.objects];
        await expect(f.service.issue(input)).rejects.toMatchObject({
            status: 403, response: { code: "RECEIPT_TEMPLATE_UNAVAILABLE" },
        });
        expect(f.storage.download.mock.calls).toEqual([[key(branchId)]]);
        expect(f.transaction).not.toHaveBeenCalled();
        expect(f.client.update).not.toHaveBeenCalled();
        expect([...f.stored.objects]).toEqual(before);
        expect(f.render).not.toHaveBeenCalled();
        expect(f.storage.createPrivateObject).not.toHaveBeenCalled();
        expect(f.provider).not.toHaveBeenCalled();
    });

    it.each(["2026-02-30", "2026-1-2", "2100-01-01"])("refuses invalid calendar input %s", async date => {
        const f = arrange();
        await expectBadRequest(f.service.issue({ ...input, copaymentReceivedDate: date }), {
            code: "INVALID_RECEIVED_DATE",
            detail: "본인부담금 납부일이 올바른 날짜인지 확인해 주세요.",
        });
        expect(f.transaction).not.toHaveBeenCalled();
        expect(f.storage.download).not.toHaveBeenCalled();
    });

    it.each([
        ["clientId", { clientId: 0 }],
        ["requestId", { requestId: "not-a-uuid" }],
    ] as const)("keeps invalid %s refusals code-only", async (_field, overrides) => {
        const f = arrange();
        await expectBadRequest(f.service.issue({ ...input, ...overrides }), { code: "MISSING_RECEIPT_FIELDS" });
        expect(f.branch.findFirst).not.toHaveBeenCalled();
        expect(f.transaction).not.toHaveBeenCalled();
    });

    it("checks sender authority and client visibility before reading the request binding", async () => {
        const f = arrange();
        f.approval.ensureApproved.mockRejectedValueOnce(new ForbiddenException(codeOnlyProblemBody("ACCESS_DENIED")));
        await expect(f.service.issue(input)).rejects.toMatchObject({
            status: 403, response: { code: "MESSAGE_SENDER_NOT_APPROVED" },
        });
        f.client.findFirst.mockResolvedValueOnce(null);
        await expect(f.service.issue(input)).rejects.toMatchObject({ status: 404 });
        expect(f.jobs.findFirst).not.toHaveBeenCalled();
        expect(f.storage.download).not.toHaveBeenCalled();
        expect(f.transaction).not.toHaveBeenCalled();
    });

    it("propagates a non-forbidden sender approval error unchanged", async () => {
        const f = arrange();
        const error = new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        f.approval.ensureApproved.mockRejectedValueOnce(error);

        await expect(f.service.issue(input)).rejects.toBe(error);
        expect(f.client.findFirst).not.toHaveBeenCalled();
        expect(f.transaction).not.toHaveBeenCalled();
    });

    it("keeps the inactive branch refusal as ACCESS_DENIED", async () => {
        const f = arrange();
        f.branch.findFirst.mockResolvedValueOnce(null);

        await expect(f.service.issue(input)).rejects.toMatchObject({
            status: 403, response: { code: "ACCESS_DENIED" },
        });
        expect(f.branch.findFirst).toHaveBeenCalledWith({ where: { id: branchId, isActive: true }, select: { id: true } });
        expect(f.approval.ensureApproved).not.toHaveBeenCalled();
        expect(f.transaction).not.toHaveBeenCalled();
    });

    it("keeps the in-transaction issuer recheck refusal as ACCESS_DENIED", async () => {
        const f = arrange();
        jest.spyOn(f.loader, "load").mockResolvedValue(fixture);
        const tx = { $queryRaw: jest.fn().mockResolvedValueOnce([]), $executeRaw: jest.fn() };
        f.transaction.mockImplementation((callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));

        await expect(f.service.issue(input)).rejects.toMatchObject({
            status: 403, response: { code: "ACCESS_DENIED" },
        });
        expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
        expect(tx.$executeRaw).not.toHaveBeenCalled();
        expect(f.client.update).not.toHaveBeenCalled();
    });

    it.each([
        ["legacy customer", "940304", "19940304"],
        ["legacy leap day", "280229", "19280229"],
        ["explicit full year", "19940304", "19940304"],
    ])("hashes the canonical birthday for a %s on fresh issuance", async (_case, stored, canonical) => {
        jest.setSystemTime(new Date("2026-11-24T03:00:00Z"));
        const f = arrangeLockedClient(stored);

        await expect(f.service.issue(f.freshInput)).resolves.toMatchObject({ queued: true });

        expect(f.hashBirthday).toHaveBeenCalledTimes(1);
        expect(f.hashBirthday).toHaveBeenCalledWith(canonical);
        expect(f.insert).toHaveBeenCalledTimes(1);
        expect(f.client.update).toHaveBeenCalledTimes(1);
    });

    it.each<[string, ClientOverrides, string, { now?: string; issuer?: string }?]>([
        ["future day this year", { birthday: "261125" }, birthdayDetail, { now: "2026-11-24T03:00:00Z" }],
        ["invalid calendar date", { birthday: "940230" }, birthdayDetail, { now: "2026-11-24T03:00:00Z" }],
        ["invalid raw spacing", { birthday: "9403 04" }, birthdayDetail, { now: "2026-11-24T03:00:00Z" }],
        ["future leap day after the century pivot changes", { birthday: "280229" }, birthdayDetail, { now: "2028-01-15T03:00:00Z" }],
        ["name rejected by the renderer", { name: " QA-고객" }, `${fieldDetail}이름`],
        ["missing phone", { phone: "" }, `${fieldDetail}연락처`],
        ["phone rejected by the value object", { phone: "09900004121" }, `${fieldDetail}연락처`],
        ["missing service start date", { startDate: null }, `${fieldDetail}서비스 시작일`],
        ["missing service start date with a valid end date",
            { startDate: null, endDate: new Date("2025-12-31T00:00:00Z") }, `${fieldDetail}서비스 시작일`],
        ["unrepresentable service start date", { startDate: new Date(NaN) }, `${fieldDetail}서비스 시작일`],
        ["missing service end date with a valid start date",
            { startDate: new Date("2025-12-01T00:00:00Z"), endDate: null }, `${fieldDetail}서비스 종료일`],
        ["service end date outside the supported years", { endDate: new Date("2100-01-01T00:00:00Z") }, `${fieldDetail}서비스 종료일`],
        ["reversed service period", { startDate: new Date("2026-01-01T00:00:00Z") }, `${fieldDetail}서비스 기간`],
        ["missing total amount", { fullPrice: null }, `${fieldDetail}총 서비스 금액`],
        ["malformed grant", { grant: "not an amount" }, `${fieldDetail}정부지원금`],
        ["copayment above the limit", { actualPrice: "999999999999999" }, `${fieldDetail}본인부담금`],
        ["client with multiple missing fields", { actualPrice: null, fullPrice: null, birthday: null },
            `${fieldDetail}생년월일, 총 서비스 금액, 본인부담금`],
        ["client with all individual receipt fields missing",
            { name: "", birthday: null, phone: "", startDate: null, endDate: null, fullPrice: null, grant: null, actualPrice: null },
            "영수증에 필요한 고객 정보가 비어 있거나 올바르지 않아요. 확인할 항목: 이름, 생년월일, 연락처, 서비스 시작일, 서비스 종료일, 총 서비스 금액, 정부지원금, 본인부담금"],
        ["terminated client with missing fields", { serviceStatus: "terminated", birthday: null, fullPrice: null },
            "서비스가 중단된 고객에게는 영수증을 보낼 수 없어요.", { issuer: " " }],
        ["blank issuer name", { birthday: null },
            "지점 이름이 비어 있어 영수증을 만들 수 없어요. 지점 정보를 확인해 주세요.", { issuer: " " }],
    ])("refuses a %s before hashing or writing", async (_case, overrides, detail, options = undefined) => {
        if (options?.now) jest.setSystemTime(new Date(options.now));
        const f = arrangeLockedClient("19940304", overrides, options?.issuer);

        await expectBadRequest(f.service.issue(f.freshInput), { code: "MISSING_RECEIPT_FIELDS", detail });
        expectNoWrite(f);
    });

    it("keeps a validator refusal with no failing customer field code-only", async () => {
        // The snapshot's issue date is outside the renderer's supported years.
        jest.setSystemTime(new Date("2099-12-31T15:00:00Z"));
        const f = arrangeLockedClient("19940304");

        await expectBadRequest(f.service.issue(f.freshInput), { code: "MISSING_RECEIPT_FIELDS" });
        expectNoWrite(f);
    });
});
