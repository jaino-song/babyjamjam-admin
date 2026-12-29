import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as crypto from "crypto";

import { ContractDataDto } from "application/dto/contract.dto";
import {
    EFORMSIGN_DELETE_TIMEOUT_MS,
    EFORMSIGN_DOWNLOAD_TIMEOUT_MS,
    EFORMSIGN_MAX_DOWNLOAD_BYTES,
    EformsignService,
    isStaffCompletionEndBeforeStartError,
} from "application/services/eformsign.service";
import type { EformsignTemplateWorkflow } from "application/utils/eformsign-template-workflow";
import { LIST_ONLY_HISTORICAL_MATERNITY_TEMPLATE_IDS } from "application/utils/eformsign-historical-template-policy";

function generateEformsignPrivateKeyHex(): string {
    const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    return (privateKey.export({ format: "der", type: "pkcs8" }) as Buffer).toString("hex");
}

function createConfigService(overrides: Record<string, string | undefined> = {}): ConfigService {
    return {
        get: jest.fn((key: string) => {
            const values: Record<string, string | undefined> = {
                EFORMSIGN_USER_EMAIL: "staff@example.com",
                EFORMSIGN_API_URL: "https://api.eformsign.example",
                EFORMSIGN_DOC_API_URL: "https://doc.eformsign.example",
                EFORMSIGN_API_KEY: "api-key",
                EFORMSIGN_PRIVATE_KEY: "00",
                EFORMSIGN_COMPANY_ID: "company-1",
                EFORMSIGN_TEMPLATE_ID: "template-1",
                ...overrides,
            };

            return values[key];
        }),
    } as unknown as ConfigService;
}

const CUSTOMER_PHONE = "010-2222-3333";
const ISSUER_PHONE = "010-4444-5555";

function createContractData(overrides: Partial<ContractDataDto> = {}): ContractDataDto {
    return {
        customerName: "김고객",
        customerContact: CUSTOMER_PHONE,
        customerDOB: "900101",
        customerAddress: "주소",
        caretaker1Name: "이담당",
        caretaker1Contact: "010-9999-8888",
        type: "A",
        days: "5",
        area: "Seoul",
        contractDuration: "2026-06-03 ~ 2026-06-07",
        startYear: "26",
        startMonth: "06",
        startDay: "03",
        startDate: "2026-06-03",
        endYear: "26",
        endMonth: "06",
        endDay: "07",
        endDate: "2026-06-07",
        paymentYear: "26",
        paymentMonth: "06",
        paymentDay: "03",
        fullPrice: "100000",
        grant: "50000",
        actualPrice: "50000",
        ...overrides,
    };
}

describe("EformsignService", () => {
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it("blocks recipient setup for dispatch but permits draft options without a send", () => {
        jest.replaceProperty(process, "env", { ...process.env, OUTBOUND_ALLOWLIST_REQUIRED: "true" });
        delete process.env["SMS_RECIPIENT_ALLOWLIST"];
        const service = new EformsignService(createConfigService());
        const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected provider call"));

        expect(() => service.generateDispatchOptions(createContractData(), "access", "refresh"))
            .toThrow(/^Blocked by staging recipient allowlist/);
        expect(() => service.generateDocumentOptions(createContractData(), "access", "refresh")).not.toThrow();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("checks the replacement phone before any eformsign call", async () => {
        jest.replaceProperty(process, "env", { ...process.env, SMS_RECIPIENT_ALLOWLIST: "01000000001" });
        const service = new EformsignService(createConfigService());
        const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected provider call"));
        const getDocument = jest.spyOn(service, "getDocumentById");

        for (const replacement of [
            { countryCode: "+82", phoneNumber: CUSTOMER_PHONE },
            { countryCode: "+1", phoneNumber: "01000000001" },
        ]) {
            await expect(service.reRequestOutsiderDocument("access", "doc", "05", "1", "", replacement))
                .rejects.toThrow(/^Blocked by staging recipient allowlist/);
        }
        expect(getDocument).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        { id: "blocked@example.test", sms: "01000000001", use_mail: true, use_sms: true },
        { id: "allowed@example.test", sms: "01000000002", use_mail: true, use_sms: true },
    ])("checks every stored re-request recipient before dispatch", async (blockedRecipient) => {
        jest.replaceProperty(process, "env", {
            ...process.env,
            OUTBOUND_ALLOWLIST_REQUIRED: "true",
            SMS_RECIPIENT_ALLOWLIST: "01000000001",
            EMAIL_RECIPIENT_ALLOWLIST: "allowed@example.test",
        });
        const service = new EformsignService(createConfigService());
        const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected provider call"));
        jest.spyOn(service, "getDocumentById").mockResolvedValue({
            current_status: {
                step_recipients: [{ id: "allowed@example.test", use_mail: true, use_sms: false }, blockedRecipient],
            },
        });

        await expect(service.reRequestOutsiderDocument("access", "doc", "05", "1"))
            .rejects.toThrow(/^Blocked by staging recipient allowlist/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("also checks the stored email reused by a phone override", async () => {
        jest.replaceProperty(process, "env", {
            ...process.env, SMS_RECIPIENT_ALLOWLIST: "01000000001", EMAIL_RECIPIENT_ALLOWLIST: "allowed@example.test",
        });
        const service = new EformsignService(createConfigService());
        const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected provider call"));
        jest.spyOn(service, "getDocumentById").mockResolvedValue({
            current_status: { step_recipients: [{ id: "blocked@example.test" }] },
        });

        await expect(service.reRequestOutsiderDocument("access", "doc", "05", "1", "", {
            countryCode: "+82", phoneNumber: "01000000001",
        })).rejects.toThrow(/^Blocked by staging recipient allowlist/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("allows re-requests when all stored recipients are listed", async () => {
        jest.replaceProperty(process, "env", {
            ...process.env, SMS_RECIPIENT_ALLOWLIST: "01000000001", EMAIL_RECIPIENT_ALLOWLIST: "allowed@example.test",
        });
        const service = new EformsignService(createConfigService());
        jest.spyOn(service, "getDocumentById").mockResolvedValue({
            current_status: { step_recipients: [{ id: "ALLOWED@example.test", sms: "01000000001" }] },
        });
        const fetchMock = jest.spyOn(global, "fetch")
            .mockResolvedValue(new Response(JSON.stringify({ result: true })));

        await expect(service.reRequestOutsiderDocument("access", "doc", "05", "1")).resolves.toEqual({ result: true });
        expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/re_request_outsider"),
            expect.objectContaining({ method: "POST" }));
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("rejects a malformed outsider phone override before reading or calling the provider", async () => {
        const service = new EformsignService(createConfigService());
        const getDocument = jest.spyOn(service, "getDocumentById");

        await expect(service.reRequestOutsiderDocument(
            "access-token",
            "doc-1",
            "05",
            "1",
            "재요청",
            { countryCode: "+82", phoneNumber: "not-a-phone" },
        )).rejects.toThrow("올바른 국내 전화번호 형식이 아닙니다.");

        expect(getDocument).not.toHaveBeenCalled();
    });

    it("aborts a mirrored PDF request that does not return before the deadline", async () => {
        jest.useFakeTimers();
        const service = new EformsignService(createConfigService());
        const fetchMock = jest.spyOn(global, "fetch").mockImplementation((_input, init) =>
            new Promise<Response>((_resolve, reject) => {
                const signal = (init as RequestInit).signal;
                signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            }),
        );

        const download = service.downloadDocumentFile("access-token", "stuck-request");
        const expectation = expect(download).rejects.toThrow(
            `timed out after ${EFORMSIGN_DOWNLOAD_TIMEOUT_MS}ms`,
        );
        await jest.advanceTimersByTimeAsync(EFORMSIGN_DOWNLOAD_TIMEOUT_MS);

        await expectation;
        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringContaining("stuck-request/download_files"),
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
    });

    it("bounds a permanent delete across both the request and response body", async () => {
        jest.useFakeTimers();
        const service = new EformsignService(createConfigService());
        let signal: AbortSignal | undefined;
        const responseBody = new Promise<never>((_resolve, reject) => {
            // The fetch promise has resolved, but its JSON body must still share
            // the same total timeout rather than waiting forever.
            queueMicrotask(() => signal?.addEventListener(
                "abort",
                () => reject(signal?.reason),
                { once: true },
            ));
        });
        const fetchMock = jest.spyOn(global, "fetch").mockImplementation((_input, init) => {
            signal = (init as RequestInit).signal as AbortSignal;
            return Promise.resolve({
                ok: true,
                json: jest.fn(() => responseBody),
            } as unknown as Response);
        });

        const deletion = service.deleteDocuments("access-token", ["stuck-document"], true);
        const expectation = expect(deletion).rejects.toThrow(
            `timed out after ${EFORMSIGN_DELETE_TIMEOUT_MS}ms`,
        );
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(EFORMSIGN_DELETE_TIMEOUT_MS);

        await expectation;
        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringContaining("is_permanent=true"),
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
    });

    it("bounds a permanent delete when the vendor never returns response headers", async () => {
        jest.useFakeTimers();
        const service = new EformsignService(createConfigService());
        const fetchMock = jest.spyOn(global, "fetch").mockImplementation(
            () => new Promise<Response>(() => undefined),
        );

        const deletion = service.deleteDocuments("access-token", ["stuck-request"], true);
        const expectation = expect(deletion).rejects.toThrow(
            `timed out after ${EFORMSIGN_DELETE_TIMEOUT_MS}ms`,
        );
        await jest.advanceTimersByTimeAsync(EFORMSIGN_DELETE_TIMEOUT_MS);

        await expectation;
        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringContaining("is_permanent=true"),
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
    });

    it("preserves a vendor deleted-document code from the actual delete response", async () => {
        const service = new EformsignService(createConfigService());
        jest.spyOn(global, "fetch").mockResolvedValue(new Response(
            JSON.stringify({
                code: "4000006",
                ErrorMessage: "The document has been deleted.",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
        ));

        await expect(service.deleteDocuments(
            "access-token",
            ["deleted-document"],
            true,
        )).rejects.toMatchObject({
            status: 400,
            vendorCode: "4000006",
        });
    });

    it("posts a cancellation to the vendor's cancel endpoint", async () => {
        jest.replaceProperty(process, "env", {
            ...process.env, OUTBOUND_ALLOWLIST_REQUIRED: "", SMS_RECIPIENT_ALLOWLIST: "", EMAIL_RECIPIENT_ALLOWLIST: "",
        });
        const service = new EformsignService(createConfigService());
        const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(
            JSON.stringify({ result: { success_result: ["doc-1"], fail_result: [] } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
        ));

        await expect(service.cancelDocuments("access-token", ["doc-1"], "관리자 삭제"))
            .resolves.toEqual({ result: { success_result: ["doc-1"], fail_result: [] } });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(
            "https://doc.eformsign.example/v2.0/api/documents/cancel",
            expect.objectContaining({
                method: "POST",
                // The vendor nests the payload under `input`; a flat body is rejected.
                body: JSON.stringify({
                    input: { document_ids: ["doc-1"], comment: "관리자 삭제" },
                }),
            }),
        );
    });

    describe("cancellation with recipient enforcement", () => {
        const allowedDocument = {
            current_status: { step_recipients: [{ id: "allowed@example.test" }] },
            previous_status: [],
        };
        let service: EformsignService;

        beforeEach(() => {
            jest.replaceProperty(process, "env", {
                ...process.env,
                OUTBOUND_ALLOWLIST_REQUIRED: "true",
                SMS_RECIPIENT_ALLOWLIST: "",
                EMAIL_RECIPIENT_ALLOWLIST: "allowed@example.test",
            });
            service = new EformsignService(createConfigService());
        });

        it("posts a cancellation after checking all documents in the batch", async () => {
            const getDocument = jest.spyOn(service, "getDocumentById").mockResolvedValue(allowedDocument);
            const result = { result: { success_result: ["doc-1", "doc-2"], fail_result: [] } };
            const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify(result)));

            await expect(service.cancelDocuments("access-token", ["doc-1", "doc-2"])).resolves.toEqual(result);

            expect(getDocument.mock.calls).toEqual([["access-token", "doc-1"], ["access-token", "doc-2"]]);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/documents/cancel"),
                expect.objectContaining({ method: "POST" }));
        });

        it("blocks the whole batch when a prior recipient of any document is unlisted", async () => {
            jest.spyOn(service, "getDocumentById")
                .mockResolvedValueOnce(allowedDocument)
                .mockResolvedValueOnce({
                    ...allowedDocument,
                    previous_status: [{ step_recipients: [{ id: "blocked@example.test" }] }],
                });
            const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected cancellation"));

            await expect(service.cancelDocuments("access-token", ["doc-1", "doc-2"]))
                .rejects.toThrow(/^Blocked by staging recipient allowlist/);
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it("blocks cancellation when document lookup fails", async () => {
            const lookupFailure = new Error("document lookup failed");
            jest.spyOn(service, "getDocumentById").mockRejectedValue(lookupFailure);
            const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected cancellation"));

            await expect(service.cancelDocuments("access-token", ["doc-1"])).rejects.toBe(lookupFailure);
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    it("surfaces a vendor rejection of a cancellation as an api error", async () => {
        const service = new EformsignService(createConfigService());
        jest.spyOn(global, "fetch").mockResolvedValue(new Response(
            JSON.stringify({ code: "4000164", ErrorMessage: "not authorized" }),
            { status: 400, headers: { "Content-Type": "application/json" } },
        ));

        await expect(service.cancelDocuments("access-token", ["doc-1"]))
            .rejects.toMatchObject({ status: 400, vendorCode: "4000164" });
    });

    it("reads the normalized status from the vendor detail current_status shape", async () => {
        const service = new EformsignService(createConfigService());
        const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(
            JSON.stringify({
                id: "doc-1",
                current_status: { status_type: "doc_accept_reviewer" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
        ));

        await expect(service.fetchDocumentStatusCode("doc-1", "access-token"))
            .resolves.toBe("072");
        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringContaining("/v2.0/api/documents/doc-1?"),
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
    });

    it("reads the normalized workflow step used to reconcile a non-terminal finalize", async () => {
        const service = new EformsignService(createConfigService());
        jest.spyOn(global, "fetch").mockResolvedValue(new Response(
            JSON.stringify({
                current_status: {
                    status_type: "doc_request_reviewer",
                    step_type: 6,
                    step_index: 4,
                    step_name: "제공기관 검토",
                },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
        ));

        await expect(service.fetchDocumentWorkflowState("doc-1", "access-token"))
            .resolves.toEqual({
                statusCode: "070",
                stepType: "6",
                stepIndex: "4",
                stepName: "제공기관 검토",
            });
    });

    it("aborts and cancels a mirrored PDF body that stops streaming before the deadline", async () => {
        jest.useFakeTimers();
        const service = new EformsignService(createConfigService());
        const cancel = jest.fn().mockResolvedValue(undefined);
        const reader = {
            read: jest.fn(() => new Promise(() => undefined)),
            cancel,
        };
        jest.spyOn(global, "fetch").mockResolvedValue({
            status: 200,
            headers: new Headers({ "content-type": "application/pdf" }),
            body: { getReader: () => reader },
        } as unknown as Response);

        const download = service.downloadDocumentFile("access-token", "stuck-body");
        const expectation = expect(download).rejects.toThrow(
            `timed out after ${EFORMSIGN_DOWNLOAD_TIMEOUT_MS}ms`,
        );
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(EFORMSIGN_DOWNLOAD_TIMEOUT_MS);

        await expectation;
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    it("rejects an oversized PDF from content-length before buffering it", async () => {
        const service = new EformsignService(createConfigService());
        const arrayBuffer = jest.fn();
        jest.spyOn(global, "fetch").mockResolvedValue({
            status: 200,
            headers: new Headers({
                "content-type": "application/pdf",
                "content-length": String(EFORMSIGN_MAX_DOWNLOAD_BYTES + 1),
            }),
            body: null,
            arrayBuffer,
        } as unknown as Response);

        await expect(service.downloadDocumentFile(
            "access-token",
            "doc-too-large",
            "document",
        )).rejects.toMatchObject({ response: { code: "PAYLOAD_TOO_LARGE" } });
        expect(arrayBuffer).not.toHaveBeenCalled();
    });

    it("stops reading a chunked PDF when it crosses the local mirror size limit", async () => {
        const service = new EformsignService(createConfigService());
        const cancel = jest.fn().mockResolvedValue(undefined);
        let reads = 0;
        const reader = {
            read: jest.fn().mockImplementation(async () => {
                reads += 1;
                if (reads === 1) {
                    return {
                        done: false,
                        value: new Uint8Array(EFORMSIGN_MAX_DOWNLOAD_BYTES),
                    };
                }
                return {
                    done: false,
                    value: new Uint8Array(1),
                };
            }),
            cancel,
        };
        jest.spyOn(global, "fetch").mockResolvedValue({
            status: 200,
            headers: new Headers({ "content-type": "application/pdf" }),
            body: { getReader: () => reader },
        } as unknown as Response);

        await expect(service.downloadDocumentFile(
            "access-token",
            "doc-chunked-too-large",
            "document",
        )).rejects.toMatchObject({ response: { code: "PAYLOAD_TOO_LARGE" } });
        expect(cancel).toHaveBeenCalled();
    });

    it("sorts merged document lists by eformsign created_date newest first", async () => {
        const service = new EformsignService(createConfigService());

        jest.spyOn(service, "getInProgressDocuments").mockResolvedValue({
            documents: [
                { id: "older", created_date: 1780000000000 },
                { id: "duplicate", created_date: 1780000003000 },
            ],
        });
        jest.spyOn(service, "getCompletedDocuments").mockResolvedValue({
            documents: [
                { id: "newest", created_date: 1780000005000 },
                { id: "duplicate", created_date: 1780000003000 },
            ],
        });
        jest.spyOn(service, "getRejectedDocuments").mockResolvedValue({
            documents: [
                { id: "middle", created_date: 1780000001000 },
            ],
        });

        const result = await service.getAllDocuments("access-token");

        expect(result.documents.map((document) => document.id)).toEqual([
            "newest",
            "duplicate",
            "middle",
            "older",
        ]);
        expect(result.total_rows).toBe(4);
    });

    it.each(LIST_ONLY_HISTORICAL_MATERNITY_TEMPLATE_IDS)(
        "rejects list-only historical template %s when explicitly requested for creation",
        (templateId) => {
            const service = new EformsignService(createConfigService());

            expect(() => service.resolveEffectiveTemplateId(templateId)).toThrow(
                "historical list-only",
            );
            expect(() => service.generateDocumentOptions(
                createContractData(),
                "access-token",
                "refresh-token",
                templateId,
            )).toThrow("historical list-only");
        },
    );

    it("rejects a configured list-only fallback when the area template is missing", () => {
        const service = new EformsignService(createConfigService({
            EFORMSIGN_TEMPLATE_ID: LIST_ONLY_HISTORICAL_MATERNITY_TEMPLATE_IDS[0],
        }));

        expect(() => service.resolveEffectiveTemplateId()).toThrow("historical list-only");
        expect(() => service.generateDocumentOptions(
            createContractData(),
            "access-token",
            "refresh-token",
        )).toThrow("historical list-only");
    });

    it("rejects a retired fallback before an incomplete provider configuration can mask it", () => {
        const service = new EformsignService(createConfigService({
            EFORMSIGN_TEMPLATE_ID: LIST_ONLY_HISTORICAL_MATERNITY_TEMPLATE_IDS[0],
            EFORMSIGN_API_URL: undefined,
        }));

        expect(() => service.generateDocumentOptions(
            createContractData(),
            "access-token",
            "refresh-token",
        )).toThrow("historical list-only");
    });

    it("uses payment collection date fields and reviewer step for provider confirmation", () => {
        const service = new EformsignService(createConfigService());
        const contractData: ContractDataDto = {
            customerName: "최가나",
            customerContact: "010-1234-5678",
            customerDOB: "900101",
            customerAddress: "인천 서구",
            caretaker1Name: "이관리",
            caretaker1Contact: "010-9999-8888",
            type: "A통합3형",
            days: "15",
            area: "Seogu",
            contractDuration: "2026-06-03 ~ 2026-06-23",
            startYear: "26",
            startMonth: "06",
            startDay: "03",
            startDate: "2026-06-03",
            endYear: "26",
            endMonth: "06",
            endDay: "23",
            endDate: "2026-06-23",
            paymentYear: "26",
            paymentMonth: "06",
            paymentDay: "03",
            fullPrice: "1000000",
            grant: "800000",
            actualPrice: "200000",
        };

        const options = service.generateDocumentOptions(
            contractData,
            "access-token",
            "refresh-token",
            "template-seogu",
        );

        expect(options.prefill.fields).toEqual(
            expect.arrayContaining([
                { id: "이용자 생년월일", value: "900101", enabled: true },
                { id: "본인부담금 수령 년도", value: "26" },
                { id: "본인부담금 수령 월", value: "06" },
                { id: "본인부담금 수령 일", value: "03" },
            ]),
        );
        expect(options.prefill.fields.map((field) => field.id)).not.toEqual(
            expect.arrayContaining(["영수증 년도", "영수증 월", "영수증 일"]),
        );
        expect(options.prefill.recipients).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    step_idx: "3",
                    step_type: "06",
                    name: "제공기관 확인",
                }),
            ]),
        );
    });

    it("maps validated participant and reviewer sequences without changing provider identities", () => {
        const service = new EformsignService(createConfigService());
        const workflow: EformsignTemplateWorkflow = {
            templateId: "template-override",
            steps: [],
            recipients: [
                { seq: "9", type: "participant", identity: "customer" },
                { seq: "12", type: "participant", identity: "institution" },
                { seq: "18", type: "reviewer", identity: "institution" },
            ],
        };

        const options = service.generateDocumentOptions(
            {
                customerName: "김고객",
                customerContact: "010-1234-5678",
                customerDOB: "900101",
                customerAddress: "주소",
                caretaker1Name: "이담당",
                caretaker1Contact: "010-9999-8888",
                type: "A",
                days: "5",
                area: "Seoul",
                contractDuration: "2026-06-03 ~ 2026-06-07",
                startYear: "26",
                startMonth: "06",
                startDay: "03",
                startDate: "2026-06-03",
                endYear: "26",
                endMonth: "06",
                endDay: "07",
                endDate: "2026-06-07",
                paymentYear: "26",
                paymentMonth: "06",
                paymentDay: "03",
                fullPrice: "100000",
                grant: "50000",
                actualPrice: "50000",
            },
            "access-token",
            "refresh-token",
            "template-override",
            workflow,
        );

        expect(options.mode.template_id).toBe("template-override");
        expect(options.prefill.recipients).toEqual([
            {
                step_idx: "9",
                step_type: "05",
                name: "김고객",
                id: "",
                sms: "010-1234-5678",
                use_sms: true,
            },
            {
                step_idx: "12",
                step_type: "05",
                name: "제공기관 확인",
                id: "staff@example.com",
                use_mail: false,
                use_sms: false,
            },
            {
                step_idx: "18",
                step_type: "06",
                name: "제공기관 확인",
                id: "staff@example.com",
                use_mail: false,
                use_sms: false,
            },
        ]);
        expect(JSON.stringify(options.prefill.recipients)).not.toContain("이담당");
    });

    it.each([
        ["a distinct issuer phone", ISSUER_PHONE],
        ["no issuer phone", undefined],
    ] as const)("prefills the customer phone in the PDF field with %s", (_caseName, issuerPhone) => {
        const service = new EformsignService(createConfigService());
        const options = service.generateDocumentOptions(
            createContractData(issuerPhone ? { issuerPhone } : {}),
            "access-token",
            "refresh-token",
        );

        expect(options.prefill.fields).toEqual(expect.arrayContaining([
            { id: "이용자 연락처", value: CUSTOMER_PHONE, enabled: true },
        ]));
        expect(options.prefill.recipients).toEqual(expect.arrayContaining([
            expect.objectContaining({
                name: "김고객",
                sms: CUSTOMER_PHONE,
                use_sms: true,
            }),
        ]));
    });

    it("round-trips formatted whole-won prices as canonical provider values", () => {
        const service = new EformsignService(createConfigService());
        const contractData: ContractDataDto = {
            customerName: "최가나",
            customerContact: "010-1234-5678",
            customerDOB: "900101",
            customerAddress: "인천 서구",
            caretaker1Name: "이관리",
            caretaker1Contact: "010-9999-8888",
            type: "A통합3형",
            days: "6",
            area: "Seogu",
            contractDuration: "2026-08-03 ~ 2026-08-10",
            startYear: "26",
            startMonth: "08",
            startDay: "03",
            startDate: "2026-08-03",
            endYear: "26",
            endMonth: "08",
            endDay: "10",
            endDate: "2026-08-10",
            paymentYear: "26",
            paymentMonth: "08",
            paymentDay: "03",
            fullPrice: " 1,000원 ",
            grant: "500원",
            actualPrice: "500",
        };

        const options = service.generateDocumentOptions(
            contractData,
            "access-token",
            "refresh-token",
            "template-seogu",
        );

        expect(options.prefill.fields).toEqual(expect.arrayContaining([
            { id: "서비스 비용", value: "1000" },
            { id: "정부지원금", value: "500" },
            { id: "본인부담금", value: "500" },
            { id: "서비스 가격", value: "1000" },
        ]));
    });

    it("uses a two-digit year when finalizing templates with a fixed century prefix", async () => {
        const service = new EformsignService(createConfigService());
        jest.spyOn(global, "fetch").mockResolvedValue(new Response(
            JSON.stringify({ detail_template_info: { id: "template-seogu" } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
        ));

        const options = await service.generateStaffCompletionOptions(
            "document-1",
            "access-token",
            "refresh-token",
            "2026-11-30",
        );

        expect(options.prefill?.fields).toEqual(expect.arrayContaining([
            { id: "계약 종료 년도", value: "26", enabled: true, required: false },
            { id: "계약 종료 월", value: "11", enabled: true, required: false },
            { id: "계약 종료 일", value: "30", enabled: true, required: false },
        ]));
    });

    describe("staff completion service period prefill", () => {
        type PrefillOptions = { prefill?: { fields: Array<{ id: string; value: string; enabled: boolean; required: boolean }> } };

        const mockDocumentFetch = (fields?: Array<{ id: string; value: string; type?: string }>) =>
            jest.spyOn(global, "fetch").mockImplementation(async () => new Response(
                JSON.stringify({
                    detail_template_info: { id: "template-seogu" },
                    ...(fields ? { fields } : {}),
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            ));

        const servicePeriodEntries = (options: PrefillOptions) =>
            options.prefill!.fields.filter((f) => f.id === "서비스 기간");

        it("rewrites only the end of a dashed service period to the completion end date", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: "2026-12-07 ~ 2026-12-11", type: "text" }]);

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-12-18",
            ) as PrefillOptions;

            expect(servicePeriodEntries(options)).toEqual([
                { id: "서비스 기간", value: "2026-12-07 ~ 2026-12-18", enabled: true, required: false },
            ]);
            expect(options.prefill!.fields.map((f) => f.id)).toEqual([
                "계약 종료 년도", "계약 종료 월", "계약 종료 일", "서비스 기간",
            ]);
        });

        it("rewrites only the end of a compact service period and keeps the compact format", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: "20261207 ~ 20261211", type: "text" }]);

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-12-18",
            ) as PrefillOptions;

            expect(servicePeriodEntries(options)).toEqual([
                { id: "서비스 기간", value: "20261207 ~ 20261218", enabled: true, required: false },
            ]);
        });

        it("prefills the service period alongside amounts when no explicit service period is given", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: "2026-12-07 ~ 2026-12-11", type: "text" }]);

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-12-18",
                { fullPrice: 1000, grant: 500, actualPrice: 500 },
            ) as PrefillOptions;

            expect(servicePeriodEntries(options)).toEqual([
                { id: "서비스 기간", value: "2026-12-07 ~ 2026-12-18", enabled: true, required: false },
            ]);
            expect(options.prefill!.fields.map((f) => f.id)).toEqual(expect.arrayContaining([
                "서비스 비용", "정부지원금", "본인부담금", "서비스 가격",
            ]));
        });

        it("lets an explicit service period win verbatim and keeps a single entry", async () => {
            const service = new EformsignService(createConfigService());
            const fetchMock = mockDocumentFetch([{ id: "서비스 기간", value: "2026-12-07 ~ 2026-12-11", type: "text" }]);

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-12-18",
                { fullPrice: 1000, grant: 500, actualPrice: 500, servicePeriod: "20261201 ~ 20261218" },
            ) as PrefillOptions;

            expect(servicePeriodEntries(options)).toEqual([
                { id: "서비스 기간", value: "20261201 ~ 20261218", enabled: true, required: false },
            ]);
            // The vendor value is not needed when the caller supplies the period.
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("prefills the end date only when the document has no service period field", async () => {
            const service = new EformsignService(createConfigService());
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
            mockDocumentFetch([{ id: "이용자 성명", value: "김고객", type: "text" }]);

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-12-18",
            ) as PrefillOptions;

            expect(options.prefill!.fields.map((f) => f.id)).toEqual(["계약 종료 년도", "계약 종료 월", "계약 종료 일"]);
            expect(warn).not.toHaveBeenCalled();
        });

        it.each([
            ["a duration", "10일"],
            ["an empty value", ""],
            ["a mixed-format range", "2026-12-07 ~ 20261211"],
            ["a single date", "2026-12-07"],
        ])("prefills the end date only and warns without the value for %s", async (_label, value) => {
            const service = new EformsignService(createConfigService());
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
            mockDocumentFetch([{ id: "서비스 기간", value, type: "text" }]);

            const options = await service.generateStaffCompletionOptions(
                "doc-secret-1", "access", "refresh", "2026-12-18",
            ) as PrefillOptions;

            expect(options.prefill!.fields.map((f) => f.id)).toEqual(["계약 종료 년도", "계약 종료 월", "계약 종료 일"]);
            expect(warn).toHaveBeenCalledTimes(1);
            const logged = JSON.stringify(warn.mock.calls);
            expect(logged).toContain("doc-secret-1");
            if (value) expect(logged).not.toContain(value);
        });

        it("asks the vendor for fields for the completion options", async () => {
            const service = new EformsignService(createConfigService());
            const fetchMock = mockDocumentFetch([{ id: "서비스 기간", value: "2026-12-07 ~ 2026-12-11", type: "text" }]);

            await service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-12-18");

            const url = new URL(String(fetchMock.mock.calls[0]![0]));
            expect(url.searchParams.get("include_fields")).toBe("true");
            expect(url.searchParams.get("include_detail_template_info")).toBe("true");
        });

        it("keeps the workflow-state request free of fields", async () => {
            const service = new EformsignService(createConfigService());
            const fetchMock = mockDocumentFetch();

            await service.fetchDocumentWorkflowState("doc-1", "access");

            const url = new URL(String(fetchMock.mock.calls[0]![0]));
            expect(url.searchParams.has("include_fields")).toBe(false);
            expect(url.searchParams.get("include_detail_template_info")).toBe("true");
            expect(fetchMock.mock.calls[0]![1]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal) }));
        });

        it("does not read the document fields when there is neither an end date nor amounts", async () => {
            const service = new EformsignService(createConfigService());
            const fetchMock = mockDocumentFetch([{ id: "서비스 기간", value: "2026-12-07 ~ 2026-12-11", type: "text" }]);

            const options = await service.generateStaffCompletionOptions("doc-1", "access", "refresh");

            expect(options).not.toHaveProperty("prefill");
            const url = new URL(String(fetchMock.mock.calls[0]![0]));
            expect(url.searchParams.has("include_fields")).toBe(false);
        });
    });

    describe("staff completion end date before the contract start", () => {
        const mockDocumentFetch = (fields?: Array<{ id: string; value: string; type?: string }>) =>
            jest.spyOn(global, "fetch").mockImplementation(async () => new Response(
                JSON.stringify({
                    detail_template_info: { id: "template-seogu" },
                    ...(fields ? { fields } : {}),
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            ));

        const startFields = (year: string, month: string, day: string) => [
            { id: "계약 시작 년도", value: year, type: "text" },
            { id: "계약 시작 월", value: month, type: "text" },
            { id: "계약 시작 일", value: day, type: "text" },
        ];

        const expectRefused = async (promise: Promise<unknown>) => {
            const error = await promise.then(() => undefined, (rejected: unknown) => rejected);
            expect(isStaffCompletionEndBeforeStartError(error)).toBe(true);
            expect(error).toMatchObject({
                status: 409,
                response: expect.objectContaining({
                    code: "CONTRACT_END_DATE_BEFORE_START",
                    outcome: "NOT_APPLIED",
                }),
            });
        };

        it("refuses an end date before the start of a dashed service period", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: "2026-12-07 ~ 2026-12-11", type: "text" }]);

            await expectRefused(service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-12-04"));
        });

        it("refuses an end date before the start of a compact service period", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: "20261207 ~ 20261211", type: "text" }]);

            await expectRefused(service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-12-04"));
        });

        it("refuses across a year boundary", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: "2027-01-03 ~ 2027-01-09", type: "text" }]);

            await expectRefused(service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-12-31"));
        });

        it("reads the start from the 계약 시작 fields when the document has no service period", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([...startFields("26", "12", "07"), { id: "이용자 성명", value: "김고객", type: "text" }]);

            await expectRefused(service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-12-04"));
        });

        it("reads a four-digit year and unpadded month and day from the 계약 시작 fields", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch(startFields("2026", "2", "7"));

            await expectRefused(service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-02-04"));
        });

        it("falls back to the 계약 시작 fields when the service period is not written as two dates", async () => {
            const service = new EformsignService(createConfigService());
            jest.spyOn(Logger.prototype, "warn").mockImplementation();
            mockDocumentFetch([{ id: "서비스 기간", value: "10일", type: "text" }, ...startFields("26", "12", "07")]);

            await expectRefused(service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-12-04"));
        });

        // 문서 수정 changes the two starts separately, so they can disagree.
        it.each([
            ["the 계약 시작 fields", "2026-12-01 ~ 2026-12-11", startFields("26", "12", "10")],
            ["the service period", "2026-12-10 ~ 2026-12-11", startFields("26", "12", "01")],
        ])("refuses an end date before the later start, printed in %s", async (_label, period, fields) => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: period, type: "text" }, ...fields]);

            await expectRefused(service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-12-05"));
        });

        it("allows an end date on the later of the two starts", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([
                { id: "서비스 기간", value: "2026-12-01 ~ 2026-12-11", type: "text" },
                ...startFields("26", "12", "10"),
            ]);

            const options = await service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-12-10");

            expect(options).toHaveProperty("prefill");
        });

        it.each([
            ["equal to", "2026-12-07"],
            ["later than", "2026-12-08"],
        ])("allows an end date %s the service period start", async (_label, endDate) => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: "2026-12-07 ~ 2026-12-11", type: "text" }]);

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", endDate,
            ) as { prefill?: { fields: Array<{ id: string; value: string }> } };

            expect(options.prefill!.fields.find((f) => f.id === "서비스 기간")?.value).toBe(`2026-12-07 ~ ${endDate}`);
        });

        it.each([
            ["equal to", "2026-12-07"],
            ["later than", "2026-12-08"],
        ])("allows an end date %s the 계약 시작 fields", async (_label, endDate) => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch(startFields("26", "12", "07"));

            const options = await service.generateStaffCompletionOptions("doc-1", "access", "refresh", endDate);

            expect(options).toHaveProperty("prefill");
        });

        it.each([
            ["an empty day", startFields("26", "12", "")],
            ["a missing month", [startFields("26", "12", "07")[0]!, startFields("26", "12", "07")[2]!]],
            ["a calendar day that does not exist", startFields("26", "02", "31")],
            ["a non-numeric year", startFields("이천", "12", "07")],
        ])("keeps today's behaviour when the 계약 시작 fields are not all valid: %s", async (_label, fields) => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch(fields);

            const options = await service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2026-01-01");

            expect(options).toHaveProperty("prefill");
        });

        it("keeps today's behaviour when neither the service period nor the start fields are readable", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "이용자 성명", value: "김고객", type: "text" }]);

            const options = await service.generateStaffCompletionOptions("doc-1", "access", "refresh", "2000-01-01");

            expect(options).toHaveProperty("prefill");
        });

        it("refuses against the start of an explicit service period without another request", async () => {
            const service = new EformsignService(createConfigService());
            const fetchMock = mockDocumentFetch(startFields("26", "01", "01"));

            await expectRefused(service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-12-04",
                { fullPrice: 1000, grant: 500, actualPrice: 500, servicePeriod: "20261207 ~ 20261211" },
            ));
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(new URL(String(fetchMock.mock.calls[0]![0])).searchParams.has("include_fields")).toBe(false);
        });

        it("allows an explicit service period that starts on the end date", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch();

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-12-07",
                { fullPrice: 1000, grant: 500, actualPrice: 500, servicePeriod: "20261207 ~ 20261207" },
            );

            expect(options).toHaveProperty("prefill");
        });

        it("does not read the document when an explicit service period is not two dates", async () => {
            const service = new EformsignService(createConfigService());
            const fetchMock = mockDocumentFetch(startFields("26", "12", "07"));

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-12-04",
                { fullPrice: 1000, grant: 500, actualPrice: 500, servicePeriod: "10일" },
            );

            expect(options).toHaveProperty("prefill");
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("does not check anything when there is no end date", async () => {
            const service = new EformsignService(createConfigService());
            mockDocumentFetch([{ id: "서비스 기간", value: "2026-12-07 ~ 2026-12-11", type: "text" }]);

            await expect(service.generateStaffCompletionOptions("doc-1", "access", "refresh"))
                .resolves.not.toHaveProperty("prefill");
        });
    });

    describe("staff completion amount prefill", () => {
        const mockTemplateFetch = () => jest.spyOn(global, "fetch").mockResolvedValue(new Response(
            JSON.stringify({ detail_template_info: { id: "template-seogu" } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
        ));

        it("prefills amounts and the service period at staff completion when given", async () => {
            const service = new EformsignService(createConfigService());
            mockTemplateFetch();

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-10-14",
                { fullPrice: 1015000, grant: 812000, actualPrice: 203000, servicePeriod: "20261005 ~ 20261014" },
            ) as { prefill?: { fields: Array<{ id: string; value: string }> } };

            const byId = Object.fromEntries(options.prefill!.fields.map((f) => [f.id, f.value]));
            expect(byId).toMatchObject({
                "계약 종료 년도": "26", "계약 종료 월": "10", "계약 종료 일": "14",
                "서비스 비용": "1015000", "정부지원금": "812000", "본인부담금": "203000",
                "서비스 가격": "1015000", "서비스 기간": "20261005 ~ 20261014",
            });
        });

        it("omits the service period field when no servicePeriod is given", async () => {
            const service = new EformsignService(createConfigService());
            mockTemplateFetch();

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-10-14",
                { fullPrice: 1015000, grant: 812000, actualPrice: 203000 },
            ) as { prefill?: { fields: Array<{ id: string }> } };

            const ids = options.prefill!.fields.map((f) => f.id);
            expect(ids).toEqual(expect.arrayContaining(["서비스 비용", "정부지원금", "본인부담금", "서비스 가격"]));
            expect(ids).not.toContain("서비스 기간");
        });

        it("emits only the amount fields when amounts are given without an end date", async () => {
            const service = new EformsignService(createConfigService());
            mockTemplateFetch();

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", undefined,
                { fullPrice: 1000, grant: 500, actualPrice: 500, servicePeriod: "20260101 ~ 20260107" },
            ) as { prefill?: { fields: Array<{ id: string }> } };

            expect(options.prefill!.fields.map((f) => f.id)).toEqual([
                "서비스 비용", "정부지원금", "본인부담금", "서비스 가격", "서비스 기간",
            ]);
        });

        it("keeps the end-date-only prefill when no amounts are given", async () => {
            const service = new EformsignService(createConfigService());
            mockTemplateFetch();

            const options = await service.generateStaffCompletionOptions(
                "doc-1", "access", "refresh", "2026-10-14",
            ) as { prefill?: { fields: Array<{ id: string }> } };

            expect(options.prefill!.fields.map((f) => f.id)).toEqual(["계약 종료 년도", "계약 종료 월", "계약 종료 일"]);
        });

        it("emits no prefill when neither an end date nor amounts are given", async () => {
            const service = new EformsignService(createConfigService());
            mockTemplateFetch();

            const options = await service.generateStaffCompletionOptions("doc-1", "access", "refresh");

            expect(options).not.toHaveProperty("prefill");
        });
    });

    it("uses e2e vendor stubs for document listing without network access", async () => {
        const fetchSpy = jest.spyOn(global, "fetch");
        const service = new EformsignService(createConfigService({
            E2E_VENDOR_STUBS: "1",
            EFORMSIGN_USER_EMAIL: undefined,
            EFORMSIGN_API_URL: undefined,
            EFORMSIGN_DOC_API_URL: undefined,
            EFORMSIGN_API_KEY: undefined,
            EFORMSIGN_PRIVATE_KEY: undefined,
            EFORMSIGN_COMPANY_ID: undefined,
            EFORMSIGN_TEMPLATE_ID: undefined,
        }));

        const documents = await service.getAllDocuments("ignored-token");

        expect(documents.documents.map((document) => document.id)).toEqual([
            "doc-delete-target",
            "doc-finalize-test",
            "doc-keep-1",
            "doc-create-test",
        ]);
        expect(documents.documents[0]).toEqual(expect.objectContaining({
            created_date: expect.stringMatching(/^\d+$/),
            current_status: expect.objectContaining({
                status_type: expect.any(Number),
                step_type: expect.any(Number),
            }),
        }));
        expect(fetchSpy).not.toHaveBeenCalled();

        fetchSpy.mockRestore();
    });

    it("builds iframe options in stub mode even when vendor env is absent", () => {
        const service = new EformsignService(createConfigService({
            E2E_VENDOR_STUBS: "1",
            EFORMSIGN_USER_EMAIL: undefined,
            EFORMSIGN_API_URL: undefined,
            EFORMSIGN_DOC_API_URL: undefined,
            EFORMSIGN_API_KEY: undefined,
            EFORMSIGN_PRIVATE_KEY: undefined,
            EFORMSIGN_COMPANY_ID: undefined,
            EFORMSIGN_TEMPLATE_ID: undefined,
        }));
        const contractData: ContractDataDto = {
            customerName: "최가나",
            customerContact: "010-1234-5678",
            customerDOB: "900101",
            customerAddress: "인천 서구",
            caretaker1Name: "이관리",
            caretaker1Contact: "010-9999-8888",
            type: "A통합3형",
            days: "15",
            area: "Seogu",
            contractDuration: "2026-06-03 ~ 2026-06-23",
            startYear: "26",
            startMonth: "06",
            startDay: "03",
            startDate: "2026-06-03",
            endYear: "26",
            endMonth: "06",
            endDay: "23",
            endDate: "2026-06-23",
            paymentYear: "26",
            paymentMonth: "06",
            paymentDay: "03",
            fullPrice: "1000000",
            grant: "800000",
            actualPrice: "200000",
        };

        const options = service.generateDocumentOptions(
            contractData,
            "stub-access-token",
            "stub-refresh-token",
        );

        expect(options.company.id).toBe("e2e-stub-company");
        expect(options.user.id).toBe("e2e-stub@babyjamjam.test");
        expect(options.mode.template_id).toBe("tpl-test");
    });
});

describe("internal configured contract identity", () => {
    it("returns only configured operational identifiers", () => {
        const service = new EformsignService(createConfigService());
        expect(service.getConfiguredContractIdentity()).toEqual({ companyId: "company-1", creatorId: "staff@example.com" });
    });
    it("asserts configuration rather than returning guessed identifiers", () => {
        const service = new EformsignService(createConfigService({ EFORMSIGN_COMPANY_ID: undefined }));
        expect(() => service.getConfiguredContractIdentity()).toThrow();
    });
});
