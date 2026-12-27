import { ExecutionContext, UnauthorizedException } from "@nestjs/common";
import { ServiceRecordGuard } from "infrastructure/auth/service-record.guard";
import { tenantContextStore } from "infrastructure/tenant/tenant-context.store";
import { ServiceRecordEntryController } from "interface/controllers/service-record-entry.controller";

const caseId = "11111111-1111-4111-8111-111111111111";
const otherCaseId = "22222222-2222-4222-8222-222222222222";
const v1 = { tokenId: "token", branchId: "branch-1", scheduleId: 10, employeeId: 7, serviceRecordCaseId: caseId };
const bundle = { ...v1, bundle: { assignmentVersion: 2 } };

function setup(resolved: unknown, header?: string, options: {
    handler?: keyof ServiceRecordEntryController;
    headers?: Record<string, string | string[] | undefined>;
    headerLines?: Record<string, string[]>;
    collected?: unknown[];
} = {}) {
    const tokenService = {
        resolveAccess: jest.fn().mockResolvedValue(resolved),
        resolveAccessContexts: jest.fn().mockResolvedValue(options.collected ?? []),
    };
    const guard = new ServiceRecordGuard(tokenService as never);
    const request: { headers: Record<string, string | string[] | undefined>; headersDistinct?: Record<string, string[]>;
        serviceRecordContext?: unknown; serviceRecordContexts?: unknown[] } = {
        headers: { authorization: header, ...options.headers },
        headersDistinct: options.headerLines,
    };
    const context = {
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => ServiceRecordEntryController.prototype[options.handler ?? "getContext"],
    } as unknown as ExecutionContext;
    return { guard, request, context, tokenService };
}

// Every rejection is a registered AUTH_REQUIRED problem (401): the HTTP
// mapper keys on the body code, and the public body must not reveal which
// auth step failed (missing header, bad format, expired/unknown token).
async function expectAuthProblem(promise: Promise<unknown>): Promise<void> {
    const error: unknown = await promise.then(
        () => { throw new Error("expected the guard to reject"); },
        (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getStatus()).toBe(401);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
        code: "AUTH_REQUIRED",
        outcome: "NOT_APPLIED",
        recovery: { action: "NONE", retry: { mode: "NEVER" } },
    });
    expect((error as UnauthorizedException).getResponse()).not.toHaveProperty("errors");
}

describe("ServiceRecordGuard tenant propagation", () => {
    it("retains the verified token branch for downstream controller queries", async () => {
        const resolved = { tokenId: "token", branchId: "branch-1", scheduleId: 10, employeeId: 7 };
        const { guard, request, context } = setup(resolved, "Bearer test-access");
        await tenantContextStore.run({ origin: "http" }, async () => {
            expect(await guard.canActivate(context)).toBe(true);
            expect(request.serviceRecordContext).toEqual(resolved);
            expect(tenantContextStore.get()).toEqual({ origin: "http", branchId: "branch-1" });
        });
    });

    it("rejects a missing or malformed header with an AUTH_REQUIRED problem", async () => {
        const missing = setup(null);
        const malformed = setup(null, "Token abc");
        await expectAuthProblem(missing.guard.canActivate(missing.context));
        await expectAuthProblem(malformed.guard.canActivate(malformed.context));
    });

    it("does not install a branch or request context for invalid access", async () => {
        const { guard, request, context } = setup(null, "Bearer test-access");
        await tenantContextStore.run({ origin: "http" }, async () => {
            await expectAuthProblem(guard.canActivate(context));
            expect(request.serviceRecordContext).toBeUndefined();
            expect(tenantContextStore.get()).toEqual({ origin: "http" });
        });
    });
});

describe("ServiceRecordGuard link and case scope", () => {
    const link = "x-service-record-link";
    const selectedCase = "x-service-record-case-id";
    const bearer = "Bearer test-access";
    const bundleBearer = "Bearer efa_bundle__fixture";
    const caseHandlers = ["getContext", "saveHeader", "saveSession", "deleteSession", "submitSession", "finalize"] as const;

    it.each(["getContext", "getHolidays", "getCases", "saveHeader", "saveSession", "deleteSession", "submitSession", "finalize"] as const)(
        "accepts Bearer-only v1 on %s while refusing invalid access and a supplied foreign case", async (handler) => {
            for (const supplied of [undefined, caseId]) {
                const headers = supplied ? { [selectedCase]: supplied } : {};
                const { guard, context, request, tokenService } = setup(v1, bearer, { handler, headers });
                await expect(guard.canActivate(context)).resolves.toBe(true);
                expect(request.serviceRecordContext).toEqual(v1);
                expect(tokenService.resolveAccess).toHaveBeenCalledTimes(1);
                expect(tokenService.resolveAccess).toHaveBeenCalledWith("test-access");
                expect(tokenService.resolveAccessContexts).not.toHaveBeenCalled();
            }
            const invalid = setup(null, bearer, { handler });
            await expectAuthProblem(invalid.guard.canActivate(invalid.context));
            const foreign = setup(v1, bearer, { handler, headers: { [selectedCase]: otherCaseId } });
            await expectAuthProblem(foreign.guard.canActivate(foreign.context));
        },
    );

    it.each(["getCases", "getHolidays"] as const)("uses collection access only for linked %s", async (handler) => {
        const other = { ...bundle, serviceRecordCaseId: otherCaseId };
        const { guard, context, request, tokenService } = setup(null, bundleBearer, {
            handler, headers: { [link]: "bundle-link" }, collected: [bundle, other],
        });
        await expect(guard.canActivate(context)).resolves.toBe(true);
        expect(tokenService.resolveAccessContexts).toHaveBeenCalledTimes(1);
        expect(tokenService.resolveAccessContexts).toHaveBeenCalledWith("efa_bundle__fixture", "bundle-link");
        expect(tokenService.resolveAccess).not.toHaveBeenCalled();
        expect(request.serviceRecordContexts).toEqual([bundle, other]);

        const switched = setup(null, bundleBearer, { handler, headers: { [link]: "another-link" } });
        await expectAuthProblem(switched.guard.canActivate(switched.context));
        const unexpectedCase = setup(null, bundleBearer, { handler, headers: { [link]: "bundle-link", [selectedCase]: caseId } });
        await expectAuthProblem(unexpectedCase.guard.canActivate(unexpectedCase.context));
        expect(unexpectedCase.tokenService.resolveAccessContexts).not.toHaveBeenCalled();
    });

    it.each(caseHandlers)("binds linked v1 on %s to the link and any supplied case", async (handler) => {
        const matching = setup(v1, bearer, { handler, headers: { [link]: "v1-link" } });
        await expect(matching.guard.canActivate(matching.context)).resolves.toBe(true);
        expect(matching.request.serviceRecordContext).toEqual(v1);
        expect(matching.tokenService.resolveAccess).toHaveBeenCalledTimes(1);
        expect(matching.tokenService.resolveAccess).toHaveBeenCalledWith("test-access", "v1-link", undefined);
        expect(matching.tokenService.resolveAccessContexts).not.toHaveBeenCalled();

        const switched = setup(null, bearer, { handler, headers: { [link]: "another-v1-link" } });
        await expectAuthProblem(switched.guard.canActivate(switched.context));
        expect(switched.tokenService.resolveAccess).toHaveBeenCalledTimes(1);
        expect(switched.tokenService.resolveAccess).toHaveBeenCalledWith("test-access", "another-v1-link", undefined);
        expect(switched.request.serviceRecordContext).toBeUndefined();

        const foreign = setup(null, bearer, { handler, headers: { [link]: "v1-link", [selectedCase]: otherCaseId } });
        await expectAuthProblem(foreign.guard.canActivate(foreign.context));
        expect(foreign.tokenService.resolveAccess).toHaveBeenCalledTimes(1);
        expect(foreign.tokenService.resolveAccess).toHaveBeenCalledWith("test-access", "v1-link", otherCaseId);
        expect(foreign.request.serviceRecordContext).toBeUndefined();
    });

    it.each(caseHandlers)(
        "resolves a linked %s against its exact case once", async (handler) => {
            const { guard, context, tokenService } = setup(bundle, bundleBearer, {
                handler, headers: { [link]: "bundle-link", [selectedCase]: caseId },
            });
            await expect(guard.canActivate(context)).resolves.toBe(true);
            expect(tokenService.resolveAccess).toHaveBeenCalledTimes(1);
            expect(tokenService.resolveAccess).toHaveBeenCalledWith("efa_bundle__fixture", "bundle-link", caseId);
            expect(tokenService.resolveAccessContexts).not.toHaveBeenCalled();
            const missingCase = setup(bundle, bundleBearer, { handler, headers: { [link]: "bundle-link" } });
            await expectAuthProblem(missingCase.guard.canActivate(missingCase.context));
            expect(missingCase.tokenService.resolveAccess).not.toHaveBeenCalled();
        },
    );

    it.each(["getContext", "getCases", "getHolidays", "saveHeader", "saveSession", "deleteSession", "submitSession", "finalize"] as const)(
        "rejects a bundle Bearer without a link on %s", async (handler) => {
            const { guard, context, tokenService } = setup(bundle, bundleBearer, { handler });
            await expectAuthProblem(guard.canActivate(context));
            expect(tokenService.resolveAccess).not.toHaveBeenCalled();
            expect(tokenService.resolveAccessContexts).not.toHaveBeenCalled();
        },
    );

    it.each([
        { [link]: "" }, { [link]: ["one", "two"] }, { [link]: "one, two" },
        { [selectedCase]: "" }, { [selectedCase]: "not-a-uuid" }, { [selectedCase]: [caseId, otherCaseId] },
        { [selectedCase]: `${caseId}, ${otherCaseId}` }, { authorization: "Bearer one, Bearer two" },
    ])("rejects malformed headers before credential resolution (%p)", async (headers) => {
        const { guard, context, tokenService } = setup(v1, bearer, { headers });
        await expectAuthProblem(guard.canActivate(context));
        expect(tokenService.resolveAccess).not.toHaveBeenCalled();
        expect(tokenService.resolveAccessContexts).not.toHaveBeenCalled();
    });

    it("rejects duplicated Authorization lines even when Node presents only the first value", async () => {
        const { guard, context, tokenService } = setup(v1, bearer, { headerLines: { authorization: [bearer, "Bearer second"] } });
        await expectAuthProblem(guard.canActivate(context));
        expect(tokenService.resolveAccess).not.toHaveBeenCalled();
    });
});
