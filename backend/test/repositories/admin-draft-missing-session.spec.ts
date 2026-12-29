import { ServiceRecordEditConflictError } from "domain/errors/service-record-edit.error";
import { CreateServiceRecordEditDraftInput } from "domain/repositories/service-record-edit.repository.interface";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";

describe("admin draft starts around a missing-session insertion", () => {
    const input: CreateServiceRecordEditDraftInput = {
        branchId: "11111111-1111-4111-8111-111111111111",
        serviceRecordCaseId: "22222222-2222-4222-8222-222222222222",
        actorUserId: "33333333-3333-4333-8333-333333333333",
        sourceCaseVersion: 9,
        sourceFingerprint: "source",
        sourceSnapshot: {},
        changes: {},
    };

    function repositoryOver(version: number, insertions: number) {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ version }]),
            admin_audit_event: { count: jest.fn().mockResolvedValue(insertions) },
            service_record_edit_draft: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
        };
        const repository = new ServiceRecordEditRepository({
            $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
        } as never);
        return { repository, tx };
    }

    it.each(["createOrResumeDraft", "findActiveDraftForStart", "createDraftIfNoneActive"] as const)(
        "%s rejects empty stale and versionless requests under the case lock",
        async (start) => {
            const { repository, tx } = repositoryOver(10, 1);
            await expect(repository[start]({ ...input, expectedSourceCaseVersion: 9 }))
                .rejects.toBeInstanceOf(ServiceRecordEditConflictError);
            await expect(repository[start]({ ...input, sourceCaseVersion: 10 }))
                .rejects.toBeInstanceOf(ServiceRecordEditConflictError);
            expect(tx.admin_audit_event.count).toHaveBeenCalledWith({
                where: {
                    branchId: input.branchId,
                    targetType: "service_record_case",
                    targetId: input.serviceRecordCaseId,
                    action: "service_record.missing_session_insert",
                    outcome: "success",
                },
            });
            expect(tx.service_record_edit_draft.findFirst).not.toHaveBeenCalled();
            expect(tx.service_record_edit_draft.create).not.toHaveBeenCalled();
        },
    );

    it("preserves versionless resumes before insertion and accepts the current version after insertion", async () => {
        const old = repositoryOver(9, 0);
        await expect(old.repository.findActiveDraftForStart(input)).resolves.toBeNull();
        expect(old.tx.service_record_edit_draft.findFirst).toHaveBeenCalledTimes(1);
        const fresh = repositoryOver(10, 1);
        await expect(fresh.repository.findActiveDraftForStart({
            ...input, sourceCaseVersion: 10, expectedSourceCaseVersion: 10,
        })).resolves.toBeNull();
        expect(fresh.tx.service_record_edit_draft.findFirst).toHaveBeenCalledTimes(1);
    });
});
