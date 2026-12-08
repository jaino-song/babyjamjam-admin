import { HttpAdapterHost } from "@nestjs/core";
import { StandaloneReceiptIssueService } from "application/services/standalone-receipt-issue.service";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { ServiceRecordSentryExceptionFilter } from "infrastructure/observability/service-record-sentry-exception.filter";
import { BadRequestException, ExecutionContext, ForbiddenException, INestApplication, NotFoundException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { TenantGuard } from "infrastructure/tenant";
import { ReceiptLinkManualSendService } from "application/services/receipt-link-manual-send.service";
import { ReceiptLinkAdminController } from "interface/controllers/receipt-link-admin.controller";
import { GlobalValidationPipe } from "infrastructure/pipes/global-validation.pipe";

const BRANCH = "11111111-1111-1111-1111-111111111111";

describe("ReceiptLinkAdminController", () => {
    let app: INestApplication;
    const standaloneIssue = { issue: jest.fn() };
    const manualSendService = { send: jest.fn(), prepare: jest.fn() };

    beforeAll(async () => {
        // Stands in for both JwtGuard and TenantGuard: populates exactly what each real guard
        // would have set on the request (request.user from the JWT, request.tenant from the
        // resolved membership) so the controller's @CurrentTenant()/request.user reads are
        // exercised the same way they are in production.
        const mockGuard = {
            canActivate: (context: ExecutionContext) => {
                const req = context.switchToHttp().getRequest();
                req.user = { userId: "user-1" };
                req.tenant = { branchId: BRANCH, userId: "user-1", branchRole: req.headers["x-test-role"] ?? "manager" };
                return true;
            },
        };

        const moduleRef = await Test.createTestingModule({
            controllers: [ReceiptLinkAdminController],
            providers: [
                { provide: ReceiptLinkManualSendService, useValue: manualSendService },
                { provide: StandaloneReceiptIssueService, useValue: standaloneIssue },
            ],
        })
            .overrideGuard(JwtGuard)
            .useValue(mockGuard)
            .overrideGuard(TenantGuard)
            .useValue(mockGuard)
            .compile();

        app = moduleRef.createNestApplication();
        // Same pipe options as main.ts:61, so this test app's validation behavior
        // (whitelist + forbidNonWhitelisted + transform) matches production exactly.
        app.useGlobalPipes(new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        app.useGlobalFilters(new ServiceRecordSentryExceptionFilter(app.get(HttpAdapterHost)));
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    beforeEach(() => jest.clearAllMocks());

    it("declares JwtGuard and TenantGuard at the controller level", () => {
        const guards = Reflect.getMetadata("__guards__", ReceiptLinkAdminController) ?? [];
        expect(guards).toContain(JwtGuard);
        expect(guards).toContain(TenantGuard);
    });

    it("POST /receipt-links/send returns 200 (not 201) with the service result and derives branchId/userId from the tenant/auth context, not the body", async () => {
        manualSendService.send.mockResolvedValue({
            jobId: "job-1",
            scheduledFor: new Date("2026-09-03T00:00:00.000Z"),
            clientName: "김산모",
        });

        const res = await request(app.getHttpServer())
            .post("/receipt-links/send")
            .send({ documentId: "doc-ext-1" })
            .expect(200);

        expect(res.body).toEqual({ jobId: "job-1", scheduledFor: "2026-09-03T00:00:00.000Z", clientName: "김산모" });
        expect(manualSendService.send).toHaveBeenCalledWith({ branchId: BRANCH, documentId: "doc-ext-1", userId: "user-1" });
    });

    it("POST /receipt-links/prepare returns the authoritative prepared payload", async () => {
        manualSendService.prepare.mockResolvedValue({
            clientId: 7,
            clientName: "김산모",
            recipientPhone: "01012345678",
            documentId: "doc-ext-1",
            receiptUrl: "https://m.admin.babyjamjam.com/receipt/efr_abc",
            expiresAt: "2026-09-24T00:00:00.000Z",
        });

        const res = await request(app.getHttpServer())
            .post("/receipt-links/prepare")
            .send({ clientId: 7 })
            .expect(200);

        expect(res.body).toEqual({
            clientId: 7,
            clientName: "김산모",
            recipientPhone: "01012345678",
            documentId: "doc-ext-1",
            receiptUrl: "https://m.admin.babyjamjam.com/receipt/efr_abc",
            expiresAt: "2026-09-24T00:00:00.000Z",
        });
        expect(manualSendService.prepare).toHaveBeenCalledWith({
            branchId: BRANCH,
            clientId: 7,
            userId: "user-1",
        });
    });

    it("maps NotFoundException({ reason }) from the service to 404 with that body", async () => {
        manualSendService.send.mockRejectedValue(new NotFoundException({ reason: "document_not_found" }));
        await request(app.getHttpServer())
            .post("/receipt-links/send")
            .send({ documentId: "doc-ext-1" })
            .expect(404, { reason: "document_not_found" });
    });

    it("maps BadRequestException({ reason, message }) from the service to 400 with that body", async () => {
        manualSendService.send.mockRejectedValue(
            new BadRequestException({ reason: "missing_phone", message: "산모 연락처가 없거나 형식이 올바르지 않습니다" }),
        );
        await request(app.getHttpServer())
            .post("/receipt-links/send")
            .send({ documentId: "doc-ext-1" })
            .expect(400, { reason: "missing_phone", message: "산모 연락처가 없거나 형식이 올바르지 않습니다" });
    });

    it("rejects an empty body with 400 under the production validation pipe (documentId is required)", async () => {
        await request(app.getHttpServer()).post("/receipt-links/send").send({}).expect(400);
        expect(manualSendService.send).not.toHaveBeenCalled();
    });

    it("rejects a non-positive client id before calling preparation", async () => {
        await request(app.getHttpServer())
            .post("/receipt-links/prepare")
            .send({ clientId: 0 })
            .expect(400);
        expect(manualSendService.prepare).not.toHaveBeenCalled();
    });

    it("passes optional prepared identity pins to the send service", async () => {
        manualSendService.send.mockResolvedValue({
            jobId: "job-1",
            scheduledFor: new Date("2026-09-03T00:00:00.000Z"),
            clientName: "김산모",
        });

        await request(app.getHttpServer())
            .post("/receipt-links/send")
            .send({ documentId: "doc-ext-1", clientId: 7, recipientPhone: "01012345678" })
            .expect(200);

        expect(manualSendService.send).toHaveBeenCalledWith({
            branchId: BRANCH,
            documentId: "doc-ext-1",
            userId: "user-1",
            expectedClientId: 7,
            expectedRecipientPhone: "01012345678",
        });
    });

    const standaloneInput = {
        clientId: 7, copaymentReceivedDate: "2026-01-02", requestId: "c5555555-a111-4111-8111-111111111111",
    };

    it("returns the exact 200 response for fresh and repeated standalone requests", async () => {
        standaloneIssue.issue.mockResolvedValue({ jobId: "job-1", queued: true });
        for (let attempt = 0; attempt < 2; attempt++) {
            await request(app.getHttpServer()).post("/receipt-links/standalone")
                .set("X-Expected-Branch-Id", BRANCH).send(standaloneInput).expect(200, { jobId: "job-1", queued: true });
        }
        expect(standaloneIssue.issue).toHaveBeenCalledWith({ ...standaloneInput, branchId: BRANCH, userId: "user-1" });
    });

    it.each([
        ["RECEIPT_TEMPLATE_UNAVAILABLE", "이 지점의 영수증 양식을 사용할 수 없어요. 관리자에게 양식 등록을 요청해 주세요."],
        ["MESSAGE_SENDER_NOT_APPROVED", "문자 발신번호 승인이 끝나지 않아 보낼 수 없어요. 설정에서 승인 상태를 확인해 주세요."],
        ["ACCESS_DENIED", "이 작업을 할 권한이 없어요."],
    ] as const)("keeps the %s refusal as a top-level code through the production filter", async (code, message) => {
        standaloneIssue.issue.mockRejectedValue(new ForbiddenException(codeOnlyProblemBody(code)));
        const res = await request(app.getHttpServer()).post("/receipt-links/standalone").send(standaloneInput).expect(403);
        expect(res.body).toMatchObject({ code, message });
    });

    it.each([
        ["MISSING_RECEIPT_FIELDS", "영수증에 필요한 고객 정보가 비어 있거나 올바르지 않아요. 확인할 항목: 생년월일, 총 서비스 금액, 본인부담금"],
        ["INVALID_RECEIVED_DATE", "본인부담금 납부일이 올바른 날짜인지 확인해 주세요."],
    ])("keeps the %s code and detail unchanged through the production filter", async (code, detail) => {
        standaloneIssue.issue.mockRejectedValue(new BadRequestException({ code, detail }));
        const res = await request(app.getHttpServer()).post("/receipt-links/standalone").send(standaloneInput).expect(400);
        expect(res.body).toEqual({ code, detail });
    });

    it("rejects a changed branch, a non-staff role and caller-supplied branding before admission", async () => {
        const issue = () => request(app.getHttpServer()).post("/receipt-links/standalone");
        await issue().set("X-Expected-Branch-Id", "foreign").send(standaloneInput).expect(403);
        await issue().set("x-test-role", "user").send(standaloneInput).expect(403);
        await issue().send({ ...standaloneInput, issuerName: "other" }).expect(400);
        expect(standaloneIssue.issue).not.toHaveBeenCalled();
    });

});
