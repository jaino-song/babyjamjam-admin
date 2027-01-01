import { ContractRecoveryError } from "domain/repositories/eformsign-contract-recovery.repository.interface";
import { OutboundRecipientBlockedError } from "infrastructure/config/outbound-recipient-policy";
import { SbEformsignDocumentJobRepository } from "infrastructure/database/repositories/sb.eformsign-document-job.repository";
import { runtimeFixture, freshManualFixture, B, U, J, G, I, F, data, worker, principal, intentInput, workflowPlan } from "../utils/eformsign-contract-recovery.fixture";

describe("one-shot embedded contract creation", () => {
    function providerCandidate(f: ReturnType<typeof freshManualFixture>) {
        const marker = f.state.jobs[0].payload.contractDraft.embeddedCreate;
        const intent = f.state.intents.find((row: { id: string }) => row.id === marker.intentId);
        const created = intent.uncertainAt.getTime() + 1;
        f.forward();
        Object.assign(f.remote, {
            document_name: marker.title, created_date: created, updated_date: created,
            fields: [
                { id: "이용자 성명", value: data.customerName },
                { id: "이용자 연락처", value: "+82 10-1234-5678" },
                { id: "제공인력 1 연락처", value: "010-9876-5432" },
            ],
        });
        f.remote.current_status.step_recipients = [{ recipient_type: "02", name: data.customerName, sms: "010-1234-5678" }];
        f.provider.findDocumentsByTitle.mockResolvedValue([{ id: f.remote.id, document_name: marker.title }]);
        return { intent, title: marker.title };
    }

    const customerMessage = {
        name: data.customerName, phone_number: "+82 10-1234-5678",
        send_success: true, type: "alimtalk", delivery_success: true,
    };
    const customerRequest = { step_type: "05", action_type: "060", sms_histories: [customerMessage] };
    const identity = { companyId: "company-abc", creatorId: "service@example.test", workflow: workflowPlan };
    const retentionMs = 7 * 24 * 60 * 60_000;
    const claimMs = 10 * 60_000;
    const legacyTitle = "계약서 [ba7c72c5b78be878c3b111eb19c583bf]";

    async function releaseDraft(f: ReturnType<typeof freshManualFixture>) {
        const state = await f.repository.open(J, B, U);
        const claim = { jobId: J, branchId: B, userId: U, claimEpoch: state.claimEpoch };
        const draft = await f.repository.beginDraft(claim, "template_ABC", identity);
        await f.repository.releaseDraftBeforeOpen(claim, draft.id);
        return draft.id;
    }

    async function bindOperatorCandidate(f: ReturnType<typeof freshManualFixture>, intentId: string, providerDocumentId: string) {
        const dispatch = new SbEformsignDispatchIntentRepository(f.prisma);
        await dispatch.reconcileForOperator({
            intentId, branchId: B, outcome: "delivered", actorUserId: I, providerDocumentId, reason: "Operator confirmed delivery",
        });
    }

    function webhookMirror(f: ReturnType<typeof freshManualFixture>) {
        return {
            id: 22, documentId: f.remote.id, documentName: f.remote.document_name, templateId: f.remote.template.id,
            branchId: null, clientId: null, documentKind: null, employeeScheduleId: null, autoRegisteredClient: false,
            serviceRecordCaseId: null, revisionId: null, snapshotVersion: null, snapshotChunkIndex: null,
            createdDate: new Date(f.remote.created_date), updatedDate: new Date(f.remote.updated_date),
            statusType: f.remote.current_status.status_type, permanentPurgeRequestedAt: null, voidedAt: null,
        };
    }

    it.each(["Fixture", "QA-Fixture"])("persists an uncertain intent before exposing a strict compose response for %s", async customerName => {
        const f = freshManualFixture(customerName);
        const result = await f.service.open(J, principal, true);
        const { intent, title } = providerCandidate(f);
        expect(title).toBe(`${customerName.startsWith("QA-") ? "QA-" : ""}계약서 [job] [22222222222242228222222222222222]`);
        expect(result).toEqual({
            kind: "compose", jobId: J, claimEpoch: "1", claimExpiresAt: expect.any(String),
            document: {
                companyId: "company-abc", templateId: "template_ABC",
                prefill: {
                    document_name: title,
                    fields: [
                        { id: "이용자 성명", value: customerName, enabled: true },
                        { id: "이용자 연락처", value: data.customerContact },
                        { id: "제공인력 1 연락처", value: data.caretaker1Contact },
                    ],
                    recipients: [
                        { step_idx: "2", step_type: "05", name: customerName, id: "", sms: data.customerContact, use_sms: true },
                        { step_idx: "3", step_type: "06", name: "제공기관 확인", id: "service@example.test", use_sms: false, use_mail: false },
                    ],
                },
            },
        });
        expect(intent).toMatchObject({ status: "uncertain", attemptCount: 1, providerDocumentId: null, providerReceipt: null, uncertainAt: expect.any(Date) });
        expect(f.state.authorities[0]).toMatchObject({ phase: "creation_uncertain", draftIntentId: intent.id, humanIntentId: null });
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        expect(f.provider.getDocument).not.toHaveBeenCalled();
    });

    it("keeps opted-in opens on the existing path for a reconciled creation intent", async () => {
        const f = runtimeFixture();
        f.manual();
        await expect(f.service.open(J, principal, true)).resolves.toMatchObject({ kind: "editable" });
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
    });

    it.each(["completedAt", "createdAt"] as const)("refuses to start embedded inside the final minute using %s", async timestamp => {
        const f = freshManualFixture();
        f.state.jobs[0].completedAt = null;
        f.state.jobs[0][timestamp] = new Date(Date.now() - retentionMs + 60_000);
        const before = structuredClone(f.state.intents);

        await expect(f.service.open(J, principal, true)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED", reason: "draft_unavailable" });
        expect(f.state.intents).toEqual(before);
        expect(f.state.authorities[0]).toMatchObject({ phase: "reserved", draftIntentId: null });
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });

    it("returns the issued claim deadline when the full claim fits exactly inside retention", async () => {
        jest.useFakeTimers();
        try {
            const f = freshManualFixture(), cutoff = Date.now() + claimMs;
            f.state.jobs[0].completedAt = new Date(cutoff - retentionMs);
            await expect(f.service.open(J, principal, true)).resolves.toMatchObject({
                kind: "compose", claimExpiresAt: new Date(cutoff).toISOString(),
            });
            expect(f.state.authorities[0].claimExpiresAt).toEqual(new Date(cutoff));
        } finally {
            jest.useRealTimers();
        }
    });

    it.each(["payload", "claim"])("withholds prefill when the %s expires before the exposure response", async expiration => {
        jest.useFakeTimers();
        try {
            const f = freshManualFixture(), cutoff = Date.now() + 1_000;
            const open = f.repository.open.bind(f.repository);
            const gate = f.repository.beforeDraftOpen.bind(f.repository);
            jest.spyOn(f.repository, "open").mockImplementationOnce(async (...args) => {
                const state = await open(...args);
                // Model a response that reaches the commit with a nearly exhausted issued window.
                f.state.authorities[0].claimExpiresAt = state.claimExpiresAt = new Date(cutoff);
                if (expiration === "payload") {
                    f.state.jobs[0].completedAt = new Date(cutoff - retentionMs);
                    state.payloadExpiresAt = cutoff;
                }
                return state;
            });
            jest.spyOn(f.repository, "beforeDraftOpen").mockImplementationOnce(async (...args) => {
                expect(await gate(...args)).toBe(true);
                jest.setSystemTime(cutoff);
                return true;
            });

            await expect(f.service.open(J, principal, true)).rejects.toMatchObject({
                code: expiration === "payload" ? "RECOVERY_PAYLOAD_EXPIRED" : "RECOVERY_STALE",
            });
            expect(f.state.intents[1]).toMatchObject({ status: "uncertain", attemptCount: 1, providerDocumentId: null });
            expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it("reuses a proven released intent through legacy dispatch for an opted-in open", async () => {
        const f = freshManualFixture();
        const id = await releaseDraft(f);
        expect(f.state.intents[1]).toMatchObject({ id, status: "prepared", attemptCount: 1, reconciliationReason: "draft_released_before_open" });

        await expect(f.service.open(J, principal, true)).resolves.toMatchObject({ kind: "editable", document: { documentId: "bound-doc" } });
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
        expect(f.state.intents[1]).toMatchObject({ id, attemptCount: 2, reconciliationReason: null });
        expect(f.state.jobs[0].payload.contractDraft).not.toHaveProperty("embeddedCreate");
    });

    it.each(["unproven release", "provider receipt", "other uncertain draft"])("does not dispatch around %s", async defect => {
        const f = freshManualFixture();
        await releaseDraft(f);
        if (defect === "unproven release") f.state.intents[1].reconciliationReason = null;
        if (defect === "provider receipt") f.state.intents[1].providerReceipt = { documentId: "other" };
        if (defect === "other uncertain draft") f.state.intents.push({ ...f.state.intents[1], id: "another", businessKey: "another", status: "uncertain" });
        const before = structuredClone(f.state.intents);

        await expect(f.service.open(J, principal, true)).rejects.toMatchObject({ reason: "unverified_creation" });
        expect(f.state.intents).toEqual(before);
        expect(f.state.authorities[0]).toMatchObject({ phase: "reserved", draftIntentId: null });
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });

    it("enforces the creation recipient policy before starting an intent", async () => {
        const f = freshManualFixture();
        const env = jest.replaceProperty(process, "env", {
            ...process.env, OUTBOUND_ALLOWLIST_REQUIRED: "true", SMS_RECIPIENT_ALLOWLIST: "01000000001",
        });
        try {
            await expect(f.service.open(J, principal, true)).rejects.toMatchObject({ reason: "draft_unavailable" });
        } finally {
            env.restore();
        }
        expect(f.state.authorities[0]).toMatchObject({ phase: "reserved", draftIntentId: null });
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });

    it.each(["before", "after"])("never re-exposes a compose session interrupted %s the exposure commit", async interrupted => {
        const f = freshManualFixture();
        const gate = f.repository.beforeDraftOpen.bind(f.repository);
        jest.spyOn(f.repository, "beforeDraftOpen").mockImplementationOnce(async (...args) => {
            if (interrupted === "after") expect(await gate(...args)).toBe(true);
            throw new Error("response interrupted");
        });
        await expect(f.service.open(J, principal, true)).rejects.toMatchObject({ code: "RECOVERY_UNAVAILABLE" });
        const marker = structuredClone(f.state.jobs[0].payload.contractDraft.embeddedCreate);
        f.state.authorities[0].claimExpiresAt = new Date(0);
        await expect(f.service.open(J, { ...principal, userId: I }, true)).resolves.toMatchObject({ kind: "verify_only", claimEpoch: "2" });
        await expect(f.service.open(J, { ...principal, userId: I })).resolves.toMatchObject({ kind: "verify_only", claimEpoch: "3" });
        expect(f.state.jobs[0].payload.contractDraft.embeddedCreate).toEqual(marker);
        expect(f.state.intents.filter((row: { action: string }) => row.action === "create_draft")).toEqual([
            expect.objectContaining({ id: marker.intentId, attemptCount: 1, status: "uncertain", providerDocumentId: null }),
        ]);
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        expect(f.provider.findDocumentsByTitle).not.toHaveBeenCalled();
    });

    it("keeps a missing candidate or a correlated provider draft pending", async () => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        await expect(f.service.verify(J, principal, 1n)).resolves.toEqual({ kind: "pending", jobId: J, claimEpoch: "1" });
        expect(f.provider.getDocument).not.toHaveBeenCalled();
        const { intent } = providerCandidate(f);
        Object.assign(f.remote.current_status, { status_type: "001", step_type: "00", step_index: "1", step_group: 0 });
        await expect(f.service.verify(J, principal, 1n)).resolves.toMatchObject({ kind: "pending" });
        expect(intent).toMatchObject({ status: "uncertain", providerDocumentId: null, providerReceipt: null });
        expect(f.state.jobs[0].status).toBe("failed");
        expect(f.state.clients[0].eDocId).toBe("prior-doc");
    });

    it.each(["handoff", "draft", "wrong recipient"])("checks retained provider proof for an expired %s", async outcome => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        f.remote.current_status._expired = true;
        if (outcome === "draft") {
            Object.assign(f.remote.current_status, { status_type: "001", step_type: "00", step_index: "1", step_group: 0 });
        }
        if (outcome === "wrong recipient") f.remote.current_status.step_recipients[0].sms = "01000000002";
        const before = structuredClone(f.state);

        if (outcome === "handoff") {
            await expect(f.service.verify(J, principal, 1n)).resolves.toMatchObject({ kind: "verified" });
            expect(f.state.jobs[0]).toMatchObject({ status: "completed", documentId: "bound-doc" });
            expect(f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc")).toMatchObject({ expired: true });
        } else {
            await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED", reason: "document_mismatch" });
            expect(f.state).toEqual(before);
        }
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });

    it("still verifies a legacy random title against the retained exact title and contacts", async () => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        f.state.jobs[0].payload.contractDraft.embeddedCreate.title = legacyTitle;
        providerCandidate(f);

        await expect(f.service.verify(J, principal, 1n)).resolves.toMatchObject({ kind: "verified" });
        expect(f.provider.findDocumentsByTitle).toHaveBeenCalledWith("PRIVATE_ACCESS", legacyTitle);
        expect(f.state.jobs[0]).toMatchObject({ status: "completed", documentId: "bound-doc" });
    });

    it.each([
        "multiple", "id", "title", "template", "creator", "too old", "customer name", "customer contact", "caretaker contact",
        "duplicate field", "recipient name", "recipient sms", "recipient type", "extra recipient", "workflow", "inactive customer",
    ])("rejects mismatched %s evidence without recording a candidate", async defect => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const { intent, title } = providerCandidate(f);
        const status = f.remote.current_status;
        if (defect === "multiple") f.provider.findDocumentsByTitle.mockResolvedValue([{ id: "bound-doc", document_name: title }, { id: "another", document_name: title }]);
        if (defect === "id") f.remote.id = "different";
        if (defect === "title") f.remote.document_name = "different";
        if (defect === "template") f.remote.template.id = "different";
        if (defect === "creator") f.remote.creator.id = "different";
        if (defect === "too old") f.remote.created_date = intent.uncertainAt.getTime() - 1;
        if (defect === "customer name") f.remote.fields[0].value = "different";
        if (defect === "customer contact") f.remote.fields[1].value = "01000000002";
        if (defect === "caretaker contact") f.remote.fields[2].value = "01000000002";
        if (defect === "duplicate field") f.remote.fields.push(f.remote.fields[0]);
        if (defect === "recipient name") status.step_recipients[0].name = "different";
        if (defect === "recipient sms") status.step_recipients[0].sms = "01000000002";
        if (defect === "recipient type") status.step_recipients[0].recipient_type = "01";
        if (defect === "extra recipient") status.step_recipients.push(status.step_recipients[0]);
        if (defect === "workflow") status.step_group = 999;
        if (defect === "inactive customer") status.status_type = "061";
        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED", reason: "document_mismatch" });
        expect(f.state.intents.find((row: { id: string }) => row.id === intent.id)).toMatchObject({ status: "uncertain", providerDocumentId: null, providerReceipt: null });
        expect(f.state.clients[0].eDocId).toBe("prior-doc");
    });

    it("settles the exact provider candidate after claim rotation and verifies idempotently", async () => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const { title } = providerCandidate(f);
        await f.service.open(J, principal, true);
        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        await expect(f.service.verify(J, principal, 2n)).resolves.toEqual({ kind: "verified", jobId: J, claimEpoch: "2" });
        await expect(f.service.verify(J, principal, 2n)).resolves.toMatchObject({ kind: "verified" });
        expect(f.provider.findDocumentsByTitle).toHaveBeenCalledTimes(1);
        expect(f.provider.findDocumentsByTitle).toHaveBeenCalledWith("PRIVATE_ACCESS", title);
        expect(f.provider.getDocument).toHaveBeenCalledTimes(1);
        expect(f.provider.getDocument).toHaveBeenCalledWith("PRIVATE_ACCESS", "bound-doc");
        expect(f.state.authorities[0]).toMatchObject({ phase: "closed", providerDocumentId: "bound-doc" });
        expect(f.state.jobs[0]).toMatchObject({ status: "completed", documentId: "bound-doc", payload: null });
        expect(f.state.clients[0].eDocId).toBe("bound-doc");
        expect(f.state.intents[1]).toMatchObject({ status: "reconciled_delivered", providerDocumentId: "bound-doc", attemptCount: 1 });
        expect(f.state.intents[1].providerReceipt).toEqual({
            source: "provider_get_document", documentId: "bound-doc", statusType: "060", stepType: "05", stepIndex: "2",
        });
        expect(f.snapshots.bumpVersion).toHaveBeenCalledTimes(1);
    });

    it("completes a verified operator-bound delivery and preserves the reconciliation", async () => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const { intent, title } = providerCandidate(f);
        await bindOperatorCandidate(f, intent.id, "bound-doc");
        const reconciled = structuredClone(f.state.intents[1]);

        await expect(f.service.open(J, principal, true)).resolves.toMatchObject({ kind: "verify_only", claimEpoch: "2" });
        await expect(f.service.verify(J, principal, 2n)).resolves.toMatchObject({ kind: "verified" });
        expect(f.provider.findDocumentsByTitle).toHaveBeenCalledWith("PRIVATE_ACCESS", title);
        expect(f.provider.getDocument).toHaveBeenCalledWith("PRIVATE_ACCESS", "bound-doc");
        expect(f.state.intents[1]).toEqual(reconciled);
        expect(f.state.jobs[0]).toMatchObject({ status: "completed", documentId: "bound-doc", payload: null });
        expect(f.state.clients[0].eDocId).toBe("bound-doc");
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });

    it.each(["different ID", "duplicate title", "wrong detail title", "wrong recipient"])("refuses operator-bound evidence with %s", async defect => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const { intent, title } = providerCandidate(f);
        await bindOperatorCandidate(f, intent.id, defect === "different ID" ? "different" : "bound-doc");
        if (defect === "duplicate title") f.provider.findDocumentsByTitle.mockResolvedValue([
            { id: "bound-doc", document_name: title }, { id: "other", document_name: title },
        ]);
        if (defect === "wrong detail title") f.remote.document_name = "different";
        if (defect === "wrong recipient") f.remote.current_status.step_recipients[0].sms = "01000000002";
        const before = structuredClone(f.state);

        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED", reason: "document_mismatch" });
        expect(f.state).toEqual(before);
    });

    it.each(["retained legacy", "retained job marker", "purged job marker"])("verifies operator-bound delivery with %s proof", async proof => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        if (proof === "retained legacy") f.state.jobs[0].payload.contractDraft.embeddedCreate.title = legacyTitle;
        const { intent } = providerCandidate(f);
        await bindOperatorCandidate(f, intent.id, "bound-doc");
        const reconciled = structuredClone(f.state.intents[1]);
        const mirror = { ...f.state.docs[0], id: 22, documentId: "bound-doc", documentKind: "contract", templateId: "template_ABC",
            customerName: "Stored name", customerPhone: "stored-phone" };
        f.state.docs.push(mirror);
        f.state.jobs[0].completedAt = new Date(Date.now() - retentionMs - 1);
        if (proof === "purged job marker") f.state.jobs[0].payload = null;
        // Expired verification has no contact payload or provider recipient evidence.
        delete f.remote.fields;
        delete f.remote.current_status.step_recipients;
        f.remote.current_status._expired = true;
        f.options.generateDocumentOptions.mockClear();
        f.provider.getTemplateWorkflowConfig.mockClear();

        await expect(f.service.open(J, principal, true)).resolves.toEqual({
            kind: "verify_only", jobId: J, claimEpoch: "2", claimExpiresAt: expect.any(String),
        });
        await expect(f.service.verify(J, principal, 2n)).resolves.toMatchObject({ kind: "verified" });
        expect(f.provider.getTemplateWorkflowConfig).toHaveBeenCalledWith("PRIVATE_ACCESS", "template_ABC");
        expect(f.provider.getDocument).toHaveBeenCalledTimes(1);
        expect(f.provider.getDocument).toHaveBeenCalledWith("PRIVATE_ACCESS", "bound-doc");
        expect(f.provider.findDocumentsByTitle).not.toHaveBeenCalled();
        expect(f.options.generateDocumentOptions).not.toHaveBeenCalled();
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        expect(f.state.intents[1]).toEqual(reconciled);
        expect(f.state.authorities[0]).toMatchObject({ phase: "closed", providerDocumentId: "bound-doc" });
        expect(f.state.jobs[0]).toMatchObject({ status: "completed", documentId: "bound-doc", payload: null });
        expect(f.state.clients[0].eDocId).toBe("bound-doc");
        expect(mirror).toMatchObject({ customerName: "Stored name", customerPhone: "stored-phone", expired: true });
    });

    it.each([false, true])("binds an unassigned operator candidate only after provider handoff (purged=%s)", async purged => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const { intent } = providerCandidate(f);
        await bindOperatorCandidate(f, intent.id, "bound-doc");
        const reconciled = structuredClone(f.state.intents[1]);
        const mirror = webhookMirror(f);
        f.state.docs.push(mirror);
        f.state.jobs[0].completedAt = new Date(Date.now() - retentionMs - 1);
        if (purged) f.state.jobs[0].payload = null;
        f.options.generateDocumentOptions.mockClear();

        Object.assign(f.remote.current_status, { status_type: "001", step_type: "00", step_index: "1", step_group: 0 });
        await expect(f.service.open(J, principal, true)).resolves.toEqual({
            kind: "verify_only", jobId: J, claimEpoch: "2", claimExpiresAt: expect.any(String),
        });
        expect(f.state.authorities[0]).toMatchObject({ phase: "creation_uncertain", providerDocumentId: null });
        expect(mirror).toMatchObject({ branchId: null, clientId: null, documentKind: null });
        expect(f.state.clients[0].eDocId).toBe("prior-doc");

        f.forward();
        f.flags.jobZero = true;
        const beforeCompletion = structuredClone(f.state);
        await expect(f.service.verify(J, principal, 2n)).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        expect(f.state).toEqual(beforeCompletion);
        f.flags.jobZero = false;
        await expect(f.service.verify(J, principal, 2n)).resolves.toMatchObject({ kind: "verified" });
        expect(f.state.authorities[0]).toMatchObject({ phase: "closed", providerDocumentId: "bound-doc" });
        expect(f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc"))
            .toMatchObject({ branchId: B, clientId: f.state.clients[0].id, documentKind: "contract" });
        expect(f.state.clients[0].eDocId).toBe("bound-doc");
        expect(f.state.jobs[0]).toMatchObject({ status: "completed", documentId: "bound-doc", payload: null });
        expect(f.state.intents[1]).toEqual(reconciled);
        expect(f.options.generateDocumentOptions).not.toHaveBeenCalled();
        expect(f.provider.findDocumentsByTitle).not.toHaveBeenCalled();
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });

    it.each([
        ["foreign branch", { branchId: U }],
        ["branch without kind", { branchId: B }],
        ["partial assignment", { clientId: 2 }],
        ["foreign client", { clientId: 3 }],
        ["service record kind", { documentKind: "service_record_snapshot" }],
        ["service record case", { serviceRecordCaseId: I }],
        ["service record revision", { revisionId: I }],
        ["snapshot provenance", { snapshotChunkIndex: 0 }],
        ["schedule provenance", { employeeScheduleId: 9 }],
        ["different template", { templateId: "other_template" }],
        ["no template", { templateId: null }],
        ["voided", { voidedAt: new Date() }],
        ["deleted", { statusType: "doc_delete" }],
        ["purge requested", { permanentPurgeRequestedAt: new Date() }],
    ])("rejects the webhook candidate with %s", async (_defect, patch) => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const { intent } = providerCandidate(f);
        await bindOperatorCandidate(f, intent.id, f.remote.id);
        f.state.docs.push({ ...webhookMirror(f), ...patch });
        f.state.jobs[0].payload = null;
        const before = structuredClone(f.state);

        await expect(f.service.open(J, principal, true)).rejects.toMatchObject({ code: "REQUEST_CONFLICT", reason: "document_mismatch" });
        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "REQUEST_CONFLICT", reason: "document_mismatch" });
        expect(f.state).toEqual(before);
        expect(f.provider.getDocument).not.toHaveBeenCalled();
    });

    it.each(["foreign pointer", "foreign authority", "other intent", "other creation job", "service record chunk", "deleted client"])(
        "rechecks webhook candidate ownership when %s appears during the provider read", async conflict => {
            const f = freshManualFixture();
            await f.service.open(J, principal, true);
            const { intent } = providerCandidate(f);
            await bindOperatorCandidate(f, intent.id, f.remote.id);
            f.state.docs.push(webhookMirror(f));
            f.state.jobs[0].payload = null;
            let concurrentState: unknown;
            f.provider.getDocument.mockImplementationOnce(async () => {
                if (conflict === "foreign pointer") f.state.clients.push({ id: 3, branchId: U, eDocId: f.remote.id });
                if (conflict === "foreign authority") f.state.authorities.push({ clientId: 3, branchId: U, providerDocumentId: f.remote.id });
                if (conflict === "other intent") Object.assign(f.state.intents[0], { providerDocumentId: f.remote.id });
                if (conflict === "other creation job") f.state.jobs.push({ id: I, documentId: f.remote.id, jobType: "create_document" });
                if (conflict === "service record chunk") f.state.recordChunks.push({ id: I, eformsignDocumentId: f.remote.id });
                if (conflict === "deleted client") f.state.clients[0].deletedAt = new Date();
                concurrentState = structuredClone(f.state);
                return structuredClone(f.remote);
            });

            await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "REQUEST_CONFLICT", reason: "document_mismatch" });
            expect(concurrentState).toBeDefined();
            expect(f.state).toEqual(concurrentState);
            expect(f.prisma.eformsign_doc.updateMany).not.toHaveBeenCalled();
        },
    );

    it.each(["changed", "purged"])("rechecks the frozen legacy title if it is %s during the provider read", async transition => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        f.state.jobs[0].payload.contractDraft.embeddedCreate.title = legacyTitle;
        const { intent } = providerCandidate(f);
        await bindOperatorCandidate(f, intent.id, f.remote.id);
        f.state.docs.push(webhookMirror(f));
        f.state.jobs[0].completedAt = new Date(Date.now() - retentionMs - 1);
        f.provider.getDocument.mockImplementationOnce(async () => {
            if (transition === "purged") f.state.jobs[0].payload = null;
            else f.state.jobs[0].payload.contractDraft.embeddedCreate.title = `different ${legacyTitle}`;
            return structuredClone(f.remote);
        });

        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "REQUEST_CONFLICT", reason: "document_mismatch" });
        expect(f.state.authorities[0]).toMatchObject({ phase: "creation_uncertain", providerDocumentId: null });
        expect(f.state.clients[0].eDocId).toBe("prior-doc");
        expect(f.state.docs[1]).toMatchObject({ branchId: null, clientId: null, documentKind: null });
    });

    describe.each([false, true])("operator candidate after retention (purged=%s)", purged => {
        it.each(["older title", "predates exposure", "legacy title without matching frozen proof"])("rejects %s without binding or moving the pointer", async defect => {
            const f = freshManualFixture();
            await f.service.open(J, principal, true);
            const { intent } = providerCandidate(f);
            const historical = defect !== "legacy title without matching frozen proof";
            const id = historical ? "older-contract" : "bound-doc";
            const mirror = { ...f.state.docs[0], id: 22, documentId: id, documentKind: "contract", templateId: "template_ABC",
                clientId: historical ? f.state.clients[0].id : null };
            f.state.docs.push(mirror);
            if (defect === "older title") f.remote.document_name = legacyTitle;
            if (historical) f.remote.created_date = intent.uncertainAt.getTime() - 1;
            if (!historical) {
                f.state.jobs[0].payload.contractDraft.embeddedCreate.title = legacyTitle;
                f.remote.document_name = purged ? legacyTitle : `different ${legacyTitle}`;
            }
            f.remote.id = id;
            await bindOperatorCandidate(f, intent.id, id);
            f.state.jobs[0].completedAt = new Date(Date.now() - retentionMs - 1);
            if (purged) f.state.jobs[0].payload = null;
            f.options.generateDocumentOptions.mockClear();
            const before = structuredClone(f.state);
            const rejected = { code: "RECOVERY_UNSUPPORTED", reason: "document_mismatch" };

            await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject(rejected);
            expect(f.state).toEqual(before);
            await expect(f.service.open(J, principal, true)).rejects.toMatchObject(rejected);
            expect(f.state.authorities[0]).toMatchObject({ phase: "creation_uncertain", providerDocumentId: null });
            expect(f.state.jobs[0]).toEqual(before.jobs[0]);
            expect(f.state.clients[0].eDocId).toBe("prior-doc");
            expect(f.state.docs).toEqual(before.docs);
            expect(f.provider.getDocument).toHaveBeenCalledWith("PRIVATE_ACCESS", id);
            expect(f.provider.findDocumentsByTitle).not.toHaveBeenCalled();
            expect(f.options.generateDocumentOptions).not.toHaveBeenCalled();
            expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        });
    });

    it.each([false, true])("refuses an unbound embedded draft after retention (purged=%s)", async purged => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        f.state.jobs[0].completedAt = new Date(Date.now() - retentionMs - 1);
        if (purged) f.state.jobs[0].payload = null;
        const before = structuredClone(f.state);

        await expect(f.service.open(J, principal, true)).rejects.toMatchObject({ code: "RECOVERY_PAYLOAD_EXPIRED", status: 410 });
        expect(f.state).toEqual(before);
        expect(f.provider.findDocumentsByTitle).not.toHaveBeenCalled();
        expect(f.provider.getDocument).not.toHaveBeenCalled();
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });

    it.each([false, true])("rejects an operator-bound prior contract after retention (purged=%s)", async purged => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const { intent } = providerCandidate(f);
        const priorMirror = f.state.docs[0];
        Object.assign(priorMirror, { documentKind: "contract", templateId: "template_ABC" });
        Object.assign(f.remote, { id: priorMirror.documentId, document_name: "Prior contract",
            created_date: priorMirror.createdDate.getTime(), updated_date: priorMirror.updatedDate.getTime() });
        await bindOperatorCandidate(f, intent.id, priorMirror.documentId);
        f.state.jobs[0].completedAt = new Date(Date.now() - retentionMs - 1);
        if (purged) f.state.jobs[0].payload = null;
        f.provider.getTemplateWorkflowConfig.mockClear();
        const before = structuredClone(f.state);
        const conflict = { code: "REQUEST_CONFLICT", status: 409, reason: "document_mismatch" };

        await expect(f.service.open(J, principal, true)).rejects.toMatchObject(conflict);
        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject(conflict);
        expect(f.state).toEqual(before);
        expect(f.provider.getTemplateWorkflowConfig).not.toHaveBeenCalled();
        expect(f.provider.getDocument).not.toHaveBeenCalled();
        expect(f.provider.findDocumentsByTitle).not.toHaveBeenCalled();
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });

    it.each(["063", "064", "062"])("verifies status %s with the exact current customer recipient", async statusType => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        f.remote.current_status.status_type = statusType;

        await expect(f.service.verify(J, principal, 1n)).resolves.toMatchObject({ kind: "verified" });
        expect(f.state.jobs[0]).toMatchObject({ status: "completed", documentId: "bound-doc" });
    });

    it.each([
        ["062", "05", "2", 1],
        ["001", "06", "3", 2],
        ["070", "06", "3", 2],
        ["072", "06", "3", 2],
        ["003", "01", "4", 3],
    ])("verifies status %s with the provider's delivered customer request", async (statusType, stepType, stepIndex, stepGroup) => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        Object.assign(f.remote.current_status, {
            status_type: statusType, step_type: stepType, step_index: stepIndex, step_group: stepGroup, step_recipients: [],
        });
        f.remote.previous_status = [{ status_type: "060", step_type: "05" }];
        f.remote.histories = [customerRequest, { ...customerRequest, action_type: "063" }, { step_type: "05", action_type: "062" }];
        if (stepType === "06") {
            f.remote.current_status.step_recipients = [{ recipient_type: "01", name: "제공기관 확인", id: "service@example.test" }];
        }

        await expect(f.service.verify(J, principal, 1n)).resolves.toMatchObject({ kind: "verified" });
        expect(f.state.jobs[0]).toMatchObject({ status: "completed", documentId: "bound-doc" });
        expect(f.state.clients[0].eDocId).toBe("bound-doc");
        expect(f.state.intents[1].providerReceipt).toMatchObject({ statusType, stepType, stepIndex });
    });

    it("requires delivered customer history for a reviewer temporary save", async () => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        Object.assign(f.remote.current_status, { status_type: "001", step_type: "06", step_index: "3", step_group: 2 });

        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ reason: "document_mismatch" });
        expect(f.state.clients[0].eDocId).toBe("prior-doc");
    });

    it.each([
        ["missing", undefined],
        ["malformed", {}],
        ["ambiguous", [customerRequest, customerRequest]],
        ["wrong step", [{ ...customerRequest, step_type: "06" }]],
        ["wrong action", [{ ...customerRequest, action_type: "062" }]],
        ["wrong channel", [{ ...customerRequest, sms_histories: [{ ...customerMessage, type: "sms" }] }]],
        ["wrong name", [{ ...customerRequest, sms_histories: [{ ...customerMessage, name: "different" }] }]],
        ["wrong phone", [{ ...customerRequest, sms_histories: [{ ...customerMessage, phone_number: "01000000002" }] }]],
        ["failed send", [{ ...customerRequest, sms_histories: [{ ...customerMessage, send_success: false }] }]],
        ["failed delivery", [{ ...customerRequest, sms_histories: [{ ...customerMessage, delivery_success: false }] }]],
        ["conflicting rerequest", [customerRequest, {
            step_type: "05", action_type: "063", sms_histories: [{ ...customerMessage, phone_number: "01000000002" }],
        }]],
    ])("refuses a later document with %s customer history", async (_defect, histories) => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        f.remote.previous_status = [structuredClone(f.remote.current_status)];
        Object.assign(f.remote.current_status, { status_type: "003", step_type: "01", step_index: "4", step_group: 3, step_recipients: [] });
        f.remote.histories = histories;
        const before = structuredClone(f.state);

        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED", reason: "document_mismatch" });
        expect(f.state).toEqual(before);
        expect(f.snapshots.bumpVersion).not.toHaveBeenCalled();
    });

    it.each(["060", "062"])("refuses a conflicting current customer recipient at %s despite matching history", async statusType => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        f.remote.current_status.status_type = statusType;
        f.remote.current_status.step_recipients[0].sms = "01000000002";
        f.remote.histories = [customerRequest];

        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED" });
        expect(f.state.clients[0].eDocId).toBe("prior-doc");
    });

    it.each([
        ["061", "05", "2", 1],
        ["001", "05", "2", 1],
        ["071", "06", "3", 2],
        ["001", "06", "3", 1],
        ["999", "06", "3", 2],
    ])("refuses status %s even with delivered customer history", async (statusType, stepType, stepIndex, stepGroup) => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        Object.assign(f.remote.current_status, { status_type: statusType, step_type: stepType, step_index: stepIndex, step_group: stepGroup });
        f.remote.histories = [customerRequest];
        const before = structuredClone(f.state);

        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED" });
        expect(f.state).toEqual(before);
    });

    it("rolls back the candidate and receipt if completion loses its job CAS", async () => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        providerCandidate(f);
        const before = structuredClone(f.state);
        f.flags.jobZero = true;
        await expect(f.service.verify(J, principal, 1n)).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        expect(f.state).toEqual(before);
        f.flags.jobZero = false;
        await expect(f.service.verify(J, principal, 1n)).resolves.toMatchObject({ kind: "verified" });
    });
});

describe("manual recovery with recipient enforcement", () => {
    const allowed = { sms: "01000000001", use_sms: true };
    const unlisted = { sms: "01000000002", use_sms: true };

    function setup() {
        const f = runtimeFixture();
        f.manual();
        f.remote.previous_status = [];
        f.remote.current_status.step_recipients = [allowed];
        return {
            ...f,
            expose: jest.spyOn(f.repository, "expose"),
            reexposeHuman: jest.spyOn(f.repository, "reexposeHuman"),
        };
    }

    beforeEach(() => {
        jest.replaceProperty(process, "env", {
            ...process.env, OUTBOUND_ALLOWLIST_REQUIRED: "true", SMS_RECIPIENT_ALLOWLIST: allowed.sms,
        });
    });
    afterEach(() => jest.restoreAllMocks());

    it("exposes and reopens the same draft when stored recipients are allowlisted", async () => {
        const f = setup();
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "editable" });
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "editable" });
        expect(f.expose).toHaveBeenCalledTimes(1);
        expect(f.reexposeHuman).toHaveBeenCalledTimes(1);
        expect(f.provider.getDocument).toHaveBeenCalledTimes(2);
    });

    describe.each([
        ["an unlisted current recipient", { step_recipients: [unlisted] }, []],
        ["an unlisted previous recipient", { step_recipients: [allowed] }, [{ step_recipients: [unlisted] }]],
        ["missing history", { step_recipients: [allowed] }, undefined],
        ["malformed history", { step_recipients: [allowed] }, {}],
        ["missing current recipients", { step_recipients: undefined }, []],
        ["empty current recipients", { step_recipients: [] }, []],
        ["malformed current recipients", { step_recipients: [null] }, []],
    ])("with %s", (_name, currentStatus, previousStatus) => {
        it("settles a newly saved draft without exposing it", async () => {
            const f = setup();
            const markDraftUncertain = jest.spyOn(f.repository, "markDraftUncertain");
            Object.assign(f.remote.current_status, currentStatus);
            f.remote.previous_status = previousStatus;

            await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED", reason: "draft_unavailable" });
            expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
            expect(f.state.intents[1]).toMatchObject({ status: "accepted", providerDocumentId: "bound-doc" });
            expect(f.state.authorities[0]).toMatchObject({ phase: "document_ready", providerDocumentId: "bound-doc", humanIntentId: null });
            expect(markDraftUncertain).not.toHaveBeenCalled();
            expect(f.expose).not.toHaveBeenCalled();
            expect(f.reexposeHuman).not.toHaveBeenCalled();
        });

        it("refuses to reopen an exposed draft", async () => {
            const f = setup();
            await f.service.open(J, principal);
            Object.assign(f.remote.current_status, currentStatus);
            f.remote.previous_status = previousStatus;

            await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "RECOVERY_UNAVAILABLE" });
            expect(f.expose).toHaveBeenCalledTimes(1);
            expect(f.reexposeHuman).not.toHaveBeenCalled();
        });
    });

    it("releases the draft intent when dispatch blocks before opening", async () => {
        const f = setup();
        f.draft.dispatchDraft.mockRejectedValueOnce(new OutboundRecipientBlockedError("SMS recipient ***0002"));

        await expect(f.service.open(J, principal)).rejects.toMatchObject({ reason: "draft_unavailable" });
        expect(f.state.authorities[0]).toMatchObject({ phase: "reserved", draftIntentId: null });
        expect(f.state.intents[1].status).toBe("prepared");
        expect(f.provider.getDocument).not.toHaveBeenCalled();
        expect(f.expose).not.toHaveBeenCalled();
    });

    it("verifies an already sent document when recipient details are absent", async () => {
        const f = setup();
        await f.service.open(J, principal);
        f.forward();
        delete f.remote.previous_status;
        delete f.remote.current_status.step_recipients;

        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "verify_only" });
        expect(f.reexposeHuman).not.toHaveBeenCalled();
    });
});

describe("manual recovery connected service with real authority adapter", () => {
    it("saves exactly one verified draft, persists exposure before editable, and returns only public IDs", async () => {
        const f = runtimeFixture(); f.manual();
        const result = await f.service.open(J, principal);
        expect(result).toEqual({ kind: "editable", jobId: J, claimEpoch: "1", claimExpiresAt: expect.any(String), document: { companyId: "company-abc", templateId: "template_ABC", documentId: "bound-doc" } });
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1); expect(f.provider.getDocument).toHaveBeenCalledWith("PRIVATE_ACCESS", "bound-doc");
        expect(f.state.authorities[0]).toMatchObject({ phase: "human_exposed", providerDocumentId: "bound-doc", humanIntentId: expect.any(String) });
        expect(f.state.jobs[0].status).toBe("failed"); expect(f.state.clients[0].eDocId).toBe("prior-doc"); expect(f.state.docs.find((row: any) => row.documentId === "bound-doc").clientId).toBeNull();
        expect(f.events.indexOf("intents.create")).toBeLessThan(f.events.indexOf("draft.beforeOpen"));
        expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|contractData|generation|leaseToken|creatorId/);
    });
    it.each(["started", "uncertain", "prepared", "no-reference"])("does not create a draft from %s or a failed error label", async status => {
        const f = runtimeFixture(); f.manual(); f.state.intents[0].status = status;
        if (status === "no-reference") Object.assign(f.state.authorities[0], { creationIntentId: null, phase: "creation_pending" });
        await expect(f.service.open(J, principal)).rejects.toBeInstanceOf(ContractRecoveryError); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        expect(f.state.clients[0].eDocId).toBe("prior-doc");
    });
    it("reopening an exposed draft, including after expiry by another user, is editable with no second SDK", async () => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal);
        const id = f.state.authorities[0].humanIntentId;
        const humanIntent = () => f.state.intents.find((row: { id: string }) => row.id === f.state.authorities[0].humanIntentId);
        expect(humanIntent()).toMatchObject({ id, attemptCount: 1 });
        const second = await f.service.open(J, principal); expect(second).toMatchObject({ kind: "editable", document: { documentId: "bound-doc" } });
        expect(humanIntent()).toMatchObject({ id, attemptCount: 2 });
        f.state.authorities[0].claimExpiresAt = new Date(Date.now() - 1);
        const third = await f.service.open(J, { ...principal, userId: I }); expect(third).toMatchObject({ kind: "editable", document: { documentId: "bound-doc" } });
        expect(humanIntent()).toMatchObject({ id, attemptCount: 3 });
        expect(f.state.intents.filter((row: { action: string }) => row.action === "manual_process")).toHaveLength(1);
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
    });
    it("rejects a reopen when the claim epoch advances during the provider read", async () => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal);
        const before = structuredClone(f.state.intents);
        const epoch = f.state.authorities[0].claimEpoch;
        f.provider.getDocument.mockImplementationOnce(async () => {
            await f.repository.open(J, principal.branchId, principal.userId);
            return structuredClone(f.remote);
        });
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        expect(f.state.authorities[0].claimEpoch).toBe(epoch + 2n);
        expect(f.state.intents).toEqual(before);
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
    });
    it.each(["participant", "reviewer", "complete"])("reopening sent %s evidence completes and returns verify-only", async step => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal);
        const id = f.state.authorities[0].humanIntentId;
        if (step === "participant") f.forward();
        if (step === "reviewer") Object.assign(f.remote.current_status, { status_type: "070", step_type: "06", step_index: "3", step_group: 2 });
        if (step === "complete") Object.assign(f.remote.current_status, { status_type: "003", step_type: "01", step_index: "4", step_group: 3 });
        const bind = jest.spyOn(f.repository, "bindDocument"), expose = jest.spyOn(f.repository, "expose"), reexpose = jest.spyOn(f.repository, "reexposeHuman");
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "verify_only" });
        expect(f.state.jobs[0].status).toBe("completed"); expect(f.state.authorities[0]).toMatchObject({ phase: "closed", humanIntentId: id });
        expect(bind).not.toHaveBeenCalled(); expect(expose).not.toHaveBeenCalled(); expect(reexpose).not.toHaveBeenCalled();
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1); expect(f.state.intents).toHaveLength(3);
        f.provider.getDocument.mockClear(); f.provider.getTemplateWorkflowConfig.mockClear(); f.credentials.withCredentials.mockClear();
        await expect(f.service.verify(J, principal, f.state.authorities[0].claimEpoch)).resolves.toMatchObject({ kind: "verified" });
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "verify_only" });
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
        expect(f.provider.getDocument).not.toHaveBeenCalled(); expect(f.provider.getTemplateWorkflowConfig).not.toHaveBeenCalled(); expect(f.credentials.withCredentials).not.toHaveBeenCalled();
    });
    it.each(["unknown", "expired", "id", "template", "creator", "other-step", "missing-id", "read", "workflow-read"])("reopening refuses untrusted %s without bind/expose/complete", async defect => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal);
        const before = structuredClone(f.state.authorities[0]);
        const bind = jest.spyOn(f.repository, "bindDocument"), expose = jest.spyOn(f.repository, "expose"), reexpose = jest.spyOn(f.repository, "reexposeHuman"), complete = jest.spyOn(f.repository, "completeManual");
        if (defect === "unknown") f.remote.current_status.status_type = "002";
        if (defect === "expired") f.remote.current_status._expired = true;
        if (defect === "id") f.remote.id = "another";
        if (defect === "template") f.remote.template.id = "another";
        if (defect === "creator") f.remote.creator.id = "another";
        if (defect === "other-step") f.remote.current_status.step_type = "05";
        if (defect === "missing-id") f.state.authorities[0].providerDocumentId = null;
        if (defect === "read") f.provider.getDocument.mockRejectedValue(new Error("provider offline"));
        if (defect === "workflow-read") f.provider.getTemplateWorkflowConfig.mockRejectedValue(new Error("provider offline"));
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: ["read", "workflow-read"].includes(defect) ? "RECOVERY_UNAVAILABLE" : "PROVIDER_STATE_UNAVAILABLE", status: 503 });
        expect(bind).not.toHaveBeenCalled(); expect(expose).not.toHaveBeenCalled(); expect(reexpose).not.toHaveBeenCalled(); expect(complete).not.toHaveBeenCalled();
        expect(f.state.authorities[0].claimEpoch).toBe(before.claimEpoch + 1n); expect(f.state.authorities[0].phase).toBe("human_exposed");
        expect(f.state.jobs[0].status).toBe("failed"); expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1); expect(f.state.intents).toHaveLength(3);
    });
    it("another user's live exposed claim conflicts before any provider read", async () => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal);
        f.provider.getDocument.mockClear(); f.provider.getTemplateWorkflowConfig.mockClear();
        await expect(f.service.open(J, { ...principal, userId: I })).rejects.toMatchObject({ code: "MANUAL_RECOVERY_CLAIMED", status: 409 });
        expect(f.provider.getDocument).not.toHaveBeenCalled(); expect(f.provider.getTemplateWorkflowConfig).not.toHaveBeenCalled(); expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
    });
    it("a live other claimant conflicts before credentials or SDK calls", async () => {
        const f = runtimeFixture(); f.manual(); Object.assign(f.state.authorities[0], { claimUserId: I, claimEpoch: 42n, claimExpiresAt: new Date(Date.now() + 60000) });
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "MANUAL_RECOVERY_CLAIMED" });
        expect(f.credentials.withCredentials).not.toHaveBeenCalled(); expect(f.events).toEqual([]); expect(f.snapshots.bumpVersion).not.toHaveBeenCalled();
    });
    it.each(["id", "template", "creator", "unknown-state", "missing-date"])("refuses mismatched or missing provider %s without exposure or completion", async field => {
        const f = runtimeFixture(); f.manual();
        if (field === "id") f.remote.id = "caller-document";
        if (field === "template") f.remote.template.id = "other";
        if (field === "creator") f.remote.creator.id = "other@example.test";
        if (field === "unknown-state") f.remote.current_status.status_type = "002";
        if (field === "missing-date") delete f.remote.created_date;
        await expect(f.service.open(J, principal)).rejects.toBeInstanceOf(ContractRecoveryError);
        expect(f.state.authorities[0].humanIntentId).toBeNull(); expect(f.state.clients[0].eDocId).toBe("prior-doc"); expect(f.state.jobs[0].status).toBe("failed");
    });
    it("an unavailable advertised draft action remains uncertain and is never resent", async () => {
        const f = runtimeFixture(); f.manual(); f.draft.dispatchDraft.mockResolvedValue({ ok: false, reason: "unsupported-action", uncertain: true, durationMs: 0 });
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ reason: "draft_unavailable" });
        await expect(f.service.open(J, principal)).rejects.toBeInstanceOf(ContractRecoveryError);
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1); expect(f.state.authorities[0].phase).toBe("creation_uncertain");
        expect(f.state.intents[1].status).toBe("uncertain");
    });
    it("a lost exact GET retains the callback ID in the intent and only retries that GET", async () => {
        const f = runtimeFixture(); f.manual(); f.provider.getDocument.mockRejectedValueOnce(new Error("PRIVATE_PROVIDER_DETAIL"));
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "RECOVERY_UNAVAILABLE" });
        expect(f.state.intents[1]).toMatchObject({ status: "accepted", providerDocumentId: "bound-doc" });
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "editable" });
        expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1); expect(f.provider.getDocument).toHaveBeenCalledTimes(2);
    });
    it("callback verification is pending for a draft, then only exact confirmed forward state completes atomically", async () => {
        const f = runtimeFixture(); f.manual(); const opened = await f.service.open(J, principal);
        expect(await f.service.verify(J, principal, BigInt(opened.claimEpoch))).toMatchObject({ kind: "pending" });
        expect(f.state.clients[0].eDocId).toBe("prior-doc"); expect(f.state.jobs[0].status).toBe("failed");
        f.forward(); await expect(f.service.verify(J, principal, BigInt(opened.claimEpoch))).resolves.toMatchObject({ kind: "verified" });
        expect(f.state.clients[0].eDocId).toBe("bound-doc"); expect(f.state.jobs[0].status).toBe("completed"); expect(f.state.jobs[0].payload).toBeNull();
        expect(f.state.authorities[0].phase).toBe("closed"); expect(f.state.docs.find((row: any) => row.documentId === "bound-doc").clientId).toBe(2);
        await expect(f.service.verify(J, principal, BigInt(opened.claimEpoch))).resolves.toMatchObject({ kind: "verified" });
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "verify_only" });
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue({ branchId: B, clientId: 2, jobType: "create_document", source: "staff", requestKey: "next", activeKey: "next", payload: { clientId: 2, contractData: data }, payloadFingerprint: F })).resolves.toMatchObject({ existing: false });
    });
    it("completed closed reopen renews a fenced claim without credentials, provider context or another draft", async () => {
        const f = runtimeFixture(); f.manual(); const opened = await f.service.open(J, principal); f.forward();
        await f.service.verify(J, principal, BigInt(opened.claimEpoch));
        const before = structuredClone({ jobs: f.state.jobs, docs: f.state.docs, intents: f.state.intents, clients: f.state.clients });
        f.credentials.withCredentials.mockClear(); f.credentials.withCredentials.mockRejectedValue(new Error("credentials unavailable"));
        f.provider.getDocument.mockClear(); f.provider.getTemplateWorkflowConfig.mockClear(); f.options.generateDocumentOptions.mockClear(); f.draft.dispatchDraft.mockClear();
        const reopened = await f.service.open(J, principal);
        expect(reopened).toEqual({ kind: "verify_only", jobId: J, claimEpoch: "2", claimExpiresAt: expect.any(String) });
        await expect(f.service.verify(J, principal, BigInt(opened.claimEpoch))).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        await expect(f.service.verify(J, principal, BigInt(reopened.claimEpoch))).resolves.toMatchObject({ kind: "verified" });
        await expect(f.service.open(J, { ...principal, userId: I })).rejects.toMatchObject({ code: "MANUAL_RECOVERY_CLAIMED" });
        f.state.authorities[0].claimExpiresAt = new Date(Date.now() - 1);
        await expect(f.service.verify(J, principal, BigInt(reopened.claimEpoch))).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        await expect(f.service.open(J, { ...principal, userId: I })).resolves.toMatchObject({ kind: "verify_only", claimEpoch: "3" });
        expect(f.state.authorities[0]).toMatchObject({ phase: "closed", claimUserId: I, claimEpoch: 3n });
        expect({ jobs: f.state.jobs, docs: f.state.docs, intents: f.state.intents, clients: f.state.clients }).toEqual(before);
        expect(f.credentials.withCredentials).not.toHaveBeenCalled(); expect(f.provider.getDocument).not.toHaveBeenCalled();
        expect(f.provider.getTemplateWorkflowConfig).not.toHaveBeenCalled(); expect(f.options.generateDocumentOptions).not.toHaveBeenCalled(); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });
    it.each(["failed", "requires_attention", "processing", "blocked", "missing-document", "job-document", "pointer", "generation", "fingerprint", "job", "branch", "cas"])("completed reopen refuses %s without provider effects or claim writes", async defect => {
        const f = runtimeFixture(); f.manual(); const opened = await f.service.open(J, principal); f.forward();
        await f.service.verify(J, principal, BigInt(opened.claimEpoch));
        if (["failed", "requires_attention", "processing"].includes(defect)) f.state.jobs[0].status = defect;
        if (defect === "blocked") f.state.authorities[0].phase = "blocked";
        if (defect === "missing-document") f.state.authorities[0].providerDocumentId = null;
        if (defect === "job-document") f.state.jobs[0].documentId = "another";
        if (defect === "pointer") f.state.clients[0].eDocId = "prior-doc";
        if (defect === "generation") f.state.jobs[0].contractGeneration = I;
        if (defect === "fingerprint") f.state.jobs[0].payloadFingerprint = "wrong";
        if (defect === "job") f.state.authorities[0].creationJobId = I;
        if (defect === "branch") f.state.clients[0].branchId = I;
        if (defect === "cas") f.flags.casZero = true;
        const before = structuredClone(f.state);
        f.credentials.withCredentials.mockClear(); f.provider.getDocument.mockClear(); f.provider.getTemplateWorkflowConfig.mockClear(); f.draft.dispatchDraft.mockClear();
        await expect(f.service.open(J, principal)).rejects.toBeInstanceOf(ContractRecoveryError);
        expect(f.state).toEqual(before); expect(f.credentials.withCredentials).not.toHaveBeenCalled(); expect(f.provider.getDocument).not.toHaveBeenCalled();
        expect(f.provider.getTemplateWorkflowConfig).not.toHaveBeenCalled(); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });
    it("new enqueue fences completed generation reopen and verify before provider access", async () => {
        const f = runtimeFixture(); f.manual(); const opened = await f.service.open(J, principal); f.forward();
        await f.service.verify(J, principal, BigInt(opened.claimEpoch));
        const next = await new SbEformsignDocumentJobRepository(f.prisma).enqueue({ branchId: B, clientId: 2, jobType: "create_document", source: "staff", requestKey: "next", activeKey: "next", payload: { clientId: 2, contractData: data }, payloadFingerprint: F });
        expect(next.job.contractGeneration).not.toBe(G);
        const before = structuredClone(f.state);
        f.credentials.withCredentials.mockClear(); f.provider.getDocument.mockClear(); f.provider.getTemplateWorkflowConfig.mockClear(); f.draft.dispatchDraft.mockClear();
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        await expect(f.service.verify(J, principal, BigInt(opened.claimEpoch))).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        expect(f.state).toEqual(before); expect(f.credentials.withCredentials).not.toHaveBeenCalled(); expect(f.provider.getDocument).not.toHaveBeenCalled();
        expect(f.provider.getTemplateWorkflowConfig).not.toHaveBeenCalled(); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });
    it.each(["generation", "epoch", "user", "branch", "expiry", "pointer"])("wrong %s causes zero verify writes", async field => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal); f.forward(); f.events.length = 0;
        let actor = principal, epoch = 1n;
        if (field === "generation") f.state.jobs[0].contractGeneration = I;
        if (field === "epoch") epoch = 2n;
        if (field === "user") actor = { ...principal, userId: I };
        if (field === "branch") actor = { ...principal, branchId: I };
        if (field === "expiry") f.state.authorities[0].claimExpiresAt = new Date(Date.now() - 1);
        if (field === "pointer") f.state.clients[0].eDocId = "other";
        await expect(f.service.verify(J, actor, epoch)).rejects.toBeInstanceOf(ContractRecoveryError); expect(f.events).toEqual([]);
    });
    it.each(["authority-cas", "job-cas", "tombstone"])("%s prevents partial completion", async defect => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal); f.forward();
        if (defect === "authority-cas") f.flags.casZero = true;
        if (defect === "job-cas") f.flags.jobZero = true;
        if (defect === "tombstone") f.state.docs.find((row: any) => row.documentId === "bound-doc").permanentPurgeRequestedAt = new Date();
        await expect(f.service.verify(J, principal, 1n)).rejects.toBeInstanceOf(ContractRecoveryError);
        expect(f.state.clients[0].eDocId).toBe("prior-doc"); expect(f.state.jobs[0].status).toBe("failed"); expect(f.state.authorities[0].phase).toBe("human_exposed"); expect(f.snapshots.bumpVersion).not.toHaveBeenCalled();
    });
    it("settled automatic success closes only its unexposed generation and permits the next one", async () => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        Object.assign(f.state.intents[0], { status: "accepted", providerDocumentId: "bound-doc" }); f.forward();
        await f.service.completeAutomatic(worker, "bound-doc", { branchId: B, source: "worker" });
        expect(f.state.authorities[0].phase).toBe("closed"); expect(f.state.clients[0].eDocId).toBe("bound-doc");
        const next = await new SbEformsignDocumentJobRepository(f.prisma).enqueue({ branchId: B, clientId: 2, jobType: "create_document", source: "staff", requestKey: "next", activeKey: "next", payload: { clientId: 2, contractData: data }, payloadFingerprint: F });
        expect(next.job.contractGeneration).not.toBe(G); expect(f.state.jobs[0].contractGeneration).toBe(G);
    });
    it("a known uncertain automatic ID permits exact verification only, never another editable frame", async () => {
        const f = runtimeFixture(); f.manual(); Object.assign(f.state.intents[0], { status: "uncertain", providerDocumentId: "bound-doc" });
        const opened = await f.service.open(J, principal); expect(opened.kind).toBe("verify_only"); expect(opened).not.toHaveProperty("document");
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled(); expect(f.state.authorities[0].phase).toBe("creation_uncertain");
        expect(await f.service.verify(J, principal, BigInt(opened.claimEpoch))).toMatchObject({ kind: "pending" });
        f.forward(); expect(await f.service.verify(J, principal, BigInt(opened.claimEpoch))).toMatchObject({ kind: "verified" });
        expect(f.state.authorities[0].phase).toBe("closed");
    });
    it("a draft callback that is already forwarded cannot be adopted as an initial draft", async () => {
        const f = runtimeFixture(); f.manual(); f.forward();
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ reason: "document_mismatch" });
        expect(f.state.authorities[0].providerDocumentId).toBeNull(); expect(f.state.clients[0].eDocId).toBe("prior-doc");
    });
    it("legacy NULL and expired payloads never acquire an editable session", async () => {
        const f = runtimeFixture(); f.manual(); f.state.jobs[0].contractGeneration = null;
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ reason: "legacy_unbound" });
        f.state.jobs[0].contractGeneration = G; f.state.jobs[0].completedAt = new Date(Date.now() - 8 * 86400000);
        await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "RECOVERY_PAYLOAD_EXPIRED" }); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
    });
});

import { DispatchDocumentHeadlessUsecase } from "application/usecases/eformsign-doc/dispatch-document-headless.usecase";
import { EformsignDispatchBoundaryService } from "application/services/eformsign-dispatch-boundary.service";
import { EformsignDocumentJobWorkerService } from "application/services/eformsign-document-job-worker.service";
import { ContractClientAssignmentGuardService } from "application/services/contract-client-assignment-guard.service";
import { SbEformsignDispatchIntentRepository } from "infrastructure/database/repositories/sb.eformsign-dispatch-intent.repository";
function connectedWorker(f: ReturnType<typeof runtimeFixture>, result: any) {
    const sdk = { dispatchCreation: jest.fn().mockResolvedValue(result) }, generic = { execute: jest.fn() }, search = { execute: jest.fn() };
    const boundary = new EformsignDispatchBoundaryService(new SbEformsignDispatchIntentRepository(f.prisma), f.repository);
    const options = { ...f.options, generateDispatchOptions: f.options.generateDocumentOptions };
    const usecase = new DispatchDocumentHeadlessUsecase(options, sdk as never, { findByArea: jest.fn().mockResolvedValue(null) } as never, f.credentials,
        generic as never, { execute: jest.fn() } as never, { emit: jest.fn() } as never, { findById: jest.fn().mockResolvedValue(f.state.clients[0]) } as never,
        new ContractClientAssignmentGuardService(f.prisma), { findByClientId: jest.fn(async () => f.state.docs) } as never, search as never, f.provider, undefined, boundary);
    const oldReconciliation = { reconcile: jest.fn() };
    const service: any = Object.assign(Object.create(EformsignDocumentJobWorkerService.prototype), { dispatchUsecase: usecase,
        repository: new SbEformsignDocumentJobRepository(f.prisma), manualRecovery: f.service, contractRecovery: f.repository,
        reconciliationService: oldReconciliation, supersedeAfterReissue: jest.fn(), notifyTransition: jest.fn(), recordProgress: jest.fn() });
    return { usecase, service, sdk, generic, search, oldReconciliation };
}
describe("new-generation worker connection", () => {
    it("passes the fourth DB context and completes client/mirror/job/authority atomically without generic persistence", async () => {
        const f = runtimeFixture(); f.forward(); const connected = connectedWorker(f, { ok: true, documentId: "bound-doc", durationMs: 1 });
        const execute = jest.spyOn(connected.usecase, "execute");
        await connected.service.processCreation({ ...f.state.jobs[0] }, {});
        expect(execute.mock.calls[0]![3]).toEqual(worker); expect(connected.sdk.dispatchCreation).toHaveBeenCalledTimes(1);
        expect(connected.generic.execute).not.toHaveBeenCalled(); expect(connected.search.execute).not.toHaveBeenCalled();
        expect(f.state.jobs[0].status).toBe("completed"); expect(f.state.clients[0].eDocId).toBe("bound-doc"); expect(f.state.authorities[0].phase).toBe("closed");
    });
    it("unknown ambiguous creation never searches/adopts/retries and leaves authority held", async () => {
        const f = runtimeFixture(), connected = connectedWorker(f, { ok: false, reason: "timeout", durationMs: 1 });
        await connected.service.processCreation({ ...f.state.jobs[0] }, {});
        expect(connected.sdk.dispatchCreation).toHaveBeenCalledTimes(1); expect(connected.search.execute).not.toHaveBeenCalled();
        expect(connected.oldReconciliation.reconcile).not.toHaveBeenCalled(); expect(connected.generic.execute).not.toHaveBeenCalled();
        expect(f.state.jobs[0].status).toBe("requires_attention"); expect(f.state.authorities[0].phase).toBe("creation_uncertain"); expect(f.state.clients[0].eDocId).toBe("prior-doc");
    });
    it("an exact accepted receipt replays only GET/atomic completion, with zero second SDK calls", async () => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan }); f.forward();
        Object.assign(f.state.intents[0], { status: "accepted", providerDocumentId: "bound-doc" });
        const connected = connectedWorker(f, { ok: true, documentId: "not-used", durationMs: 1 });
        await connected.service.processCreation({ ...f.state.jobs[0] }, {});
        expect(connected.sdk.dispatchCreation).not.toHaveBeenCalled(); expect(connected.oldReconciliation.reconcile).not.toHaveBeenCalled();
        expect(f.provider.getDocument).toHaveBeenCalledWith("PRIVATE_ACCESS", "bound-doc"); expect(f.state.jobs[0].status).toBe("completed");
    });
    it("the160second response budget marks a started draft uncertain and does not issue another SDK", async () => {
        jest.useFakeTimers();
        try {
            const f = runtimeFixture(); f.manual(); f.draft.dispatchDraft.mockImplementation(async (params: { beforeOpen: () => Promise<boolean> }) => { await params.beforeOpen(); return new Promise(() => undefined); });
            const refusal = expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "RECOVERY_UNAVAILABLE" });
            await jest.advanceTimersByTimeAsync(160000); await refusal;
            expect(f.state.intents[1].status).toBe("uncertain"); expect(f.state.authorities[0].phase).toBe("creation_uncertain");
            await expect(f.service.open(J, principal)).rejects.toBeInstanceOf(ContractRecoveryError); expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
        } finally { jest.useRealTimers(); }
    });
});
import { EformsignOperationLockUnavailableError } from "infrastructure/locking/eformsign-operation-lock.service";
it("a durable reserved/no-intent pre-effect failure retries, then exhausted failure remains manually recoverable", async () => {
    const f = runtimeFixture(), connected = connectedWorker(f, { ok: true, documentId: "unused", durationMs: 1 });
    (connected.usecase as any).operationLock = { runExclusive: jest.fn().mockRejectedValue(new EformsignOperationLockUnavailableError("offline")) };
    f.state.jobs[0].attempts = 1; await connected.service.processCreation({ ...f.state.jobs[0] }, {});
    expect(connected.sdk.dispatchCreation).not.toHaveBeenCalled(); expect(f.state.jobs[0].status).toBe("queued"); expect(f.state.authorities[0]).toMatchObject({ phase: "reserved", creationIntentId: null });
    Object.assign(f.state.jobs[0], { status: "processing", leaseToken: worker.leaseToken, attempts: 4 }); await connected.service.processCreation({ ...f.state.jobs[0] }, {});
    expect(f.state.jobs[0].status).toBe("failed"); expect(f.state.authorities[0].phase).toBe("reserved");
    await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "editable" }); expect(f.events.filter(event => event === "draft.sdk")).toHaveLength(1);
});
it.each(["terminated", "missing", "changed", "beforeOpen"])("manual draft enforces current assignment: %s", async defect => {
    const f = runtimeFixture(); f.manual();
    if (defect === "terminated") f.state.clients[0].serviceStatus = "terminated";
    if (defect === "missing") f.tx.employee_schedule.findFirst.mockResolvedValue(null);
    if (defect === "changed") f.tx.employee_schedule.findFirst.mockResolvedValue({ id: 9, terminatedAt: null, primaryEmployee: { phone: "01011112222" } });
    if (defect === "beforeOpen") f.draft.dispatchDraft.mockImplementation(async (params: { beforeOpen: () => Promise<boolean> }) => { f.state.clients[0].serviceStatus = "terminated"; expect(await params.beforeOpen()).toBe(false); return { ok: false, uncertain: false, reason: "open-denied" }; });
    await expect(f.service.open(J, principal)).rejects.toBeInstanceOf(ContractRecoveryError); expect(f.events).not.toContain("draft.sdk"); expect(f.state.authorities[0].humanIntentId).toBeNull();
    if (defect === "beforeOpen") {
        expect(f.state.authorities[0].phase).toBe("reserved"); expect(f.state.intents[1].status).toBe("prepared"); f.state.clients[0].serviceStatus = "active";
        f.draft.dispatchDraft.mockImplementation(async (params: { beforeOpen: () => Promise<boolean> }) => { expect(await params.beforeOpen()).toBe(true); return { ok: true, candidateDocumentId: "bound-doc", durationMs: 0 }; });
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "editable" }); expect(f.state.intents[1].attemptCount).toBe(2);
    }
    else expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
});
it("atomic verification preserves saved customer and trusted GET projection", async () => {
    const f = runtimeFixture(); f.manual(); f.remote.document_name = "Trusted title"; f.remote.template.name = "Template name"; f.remote.document_number = "DOCUMENT-1";
    f.remote.creator.name = "Service creator"; f.remote.last_editor = { name: "Last editor" }; f.remote.current_status.step_recipients = [{ recipient_type: "01" }, { recipient_type: "02" }];
    const opened = await f.service.open(J, principal); f.forward(); await f.service.verify(J, principal, BigInt(opened.claimEpoch));
    expect(f.snapshots.bumpVersion).toHaveBeenCalledTimes(1); expect(f.snapshots.bumpVersion).toHaveBeenCalledWith(B);
    expect(f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc")).toMatchObject({ documentName: "Trusted title", documentNumber: "DOCUMENT-1", templateName: "Template name", creatorName: "Service creator", lastEditorName: "Last editor", stepRecipientTypes: "01,02", createdDate: new Date(f.remote.created_date), updatedDate: new Date(f.remote.updated_date), customerName: data.customerName, statusType: "060", statusDetail: "060", stepRecipientName: data.customerName, stepRecipientSms: data.customerContact, documentKind: "contract" });
});
it("snapshot failure cannot undo committed verification or issue another SDK", async () => {
    const f = runtimeFixture(); f.manual(); const opened = await f.service.open(J, principal); f.forward(); f.snapshots.bumpVersion.mockRejectedValue(new Error("PRIVATE_CACHE"));
    await expect(f.service.verify(J, principal, BigInt(opened.claimEpoch))).resolves.toMatchObject({ kind: "verified" });
    expect(f.state.jobs[0].status).toBe("completed"); expect(f.state.clients[0].eDocId).toBe("bound-doc"); expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
});
it("a stale lease cannot transition a no-effect generation", async () => {
    const f = runtimeFixture(); f.state.jobs[0].leaseToken = I;
    await expect(f.repository.recoverBeforeCreation(worker, new Date(), "failure")).rejects.toBeInstanceOf(ContractRecoveryError); expect(f.events).toEqual([]);
});
it.each(["started", "uncertain"])("reserved own-ref absence cannot override a legacy %s contract effect", async status => {
    const f = runtimeFixture(); f.state.jobs[0].status = "failed"; f.state.jobs[0].leaseToken = null; f.state.intents[0].status = status;
    await expect(f.service.open(J, principal)).rejects.toMatchObject({ reason: "unverified_creation" }); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
});

describe("post-TTL same-document verification without contact payload", () => {
    async function retained(purged: boolean) {
        const f = runtimeFixture(); f.manual(); const opened = await f.service.open(J, principal);
        f.state.jobs[0].completedAt = new Date(Date.now() - 8 * 86400000);
        if (purged) f.state.jobs[0].payload = null;
        f.options.generateDocumentOptions.mockClear(); f.draft.dispatchDraft.mockClear();
        return { f, opened };
    }
    it.each([false, true])("day8 human exposure purged=%s remains verify-only and preserves stored customer metadata", async purged => {
        const { f } = await retained(purged), mirror = f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc");
        Object.assign(mirror, { customerName: "Stored name", customerPhone: "stored-phone", stepRecipientName: "Stored recipient", stepRecipientSms: "stored-sms" });
        const response = await f.service.open(J, principal); expect(response.kind).toBe("verify_only"); expect(response).not.toHaveProperty("document");
        expect(f.options.generateDocumentOptions).not.toHaveBeenCalled(); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        expect(await f.service.verify(J, principal, BigInt(response.claimEpoch))).toMatchObject({ kind: "pending" });
        f.forward();
        await expect(f.service.verify(J, principal, BigInt(response.claimEpoch))).resolves.toMatchObject({ kind: "verified" });
        expect(f.state.authorities[0].phase).toBe("closed"); expect(f.state.jobs[0].payload).toBeNull();
        expect(mirror).toMatchObject({ customerName: "Stored name", customerPhone: "stored-phone", stepRecipientName: "Stored recipient", stepRecipientSms: "stored-sms" });
        expect(f.options.generateDocumentOptions).not.toHaveBeenCalled(); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        expect(JSON.stringify(response)).not.toMatch(/contractData|creatorId|Stored|customer/);
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "verify_only" });
    });
    it.each(["060", "061", "062", "063", "064", "070", "071", "072", "073", "074", "003"])("matches workflow and confirms handed-off status %s even after provider expiry", async status => {
        const { f } = await retained(true);
        const reviewer = status.startsWith("07"), completed = status === "003";
        Object.assign(f.remote.current_status, { status_type: status, step_type: completed ? "01" : reviewer ? "06" : "05",
            step_index: completed ? "4" : reviewer ? "3" : "2", step_group: completed ? 3 : reviewer ? 2 : 1, _expired: true });
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "verify_only" });
        expect(f.state.authorities[0].phase).toBe("closed"); expect(f.state.jobs[0].status).toBe("completed");
    });
    it("confirms a reviewer-step temp save (001/06) as handed off, like 070", async () => {
        const { f } = await retained(true);
        Object.assign(f.remote.current_status, { status_type: "001", step_type: "06", step_index: "3", step_group: 2, _expired: false });
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "verify_only" });
        expect(f.state.jobs[0].status).toBe("completed");
    });
    it.each(["creator", "template", "step", "group", "draft-expired", "status", "missing", "void", "purge", "foreign", "config", "frozen-config"])("postTTL %s fails closed without restoring payload or sending", async defect => {
        const { f } = await retained(defect !== "frozen-config"), doc = f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc"); f.forward();
        if (defect === "creator") f.remote.creator.id = "other";
        if (defect === "template") f.remote.template.id = "other";
        if (defect === "step") f.remote.current_status.step_type = "06";
        if (defect === "group") f.remote.current_status.step_group = 7;
        if (defect === "draft-expired") Object.assign(f.remote.current_status, { status_type: "001", step_type: "00", _expired: true });
        if (defect === "status") f.remote.current_status.status_type = "080";
        if (defect === "missing") f.provider.getDocument.mockResolvedValue(null);
        if (defect === "void") doc.voidedAt = new Date();
        if (defect === "purge") doc.permanentPurgeRequestedAt = new Date();
        if (defect === "foreign") doc.clientId = 3;
        if (["config", "frozen-config"].includes(defect)) f.options.getConfiguredContractIdentity.mockReturnValue({ companyId: "company-abc", creatorId: "new@example.test" });
        const payload = structuredClone(f.state.jobs[0].payload);
        await expect(f.service.open(J, principal)).rejects.toThrow();
        expect(f.state.jobs[0].payload).toEqual(payload); expect(f.state.jobs[0].status).toBe("failed");
        expect(f.state.clients[0].eDocId).toBe("prior-doc"); expect(f.draft.dispatchDraft).not.toHaveBeenCalled(); expect(f.options.generateDocumentOptions).not.toHaveBeenCalled();
    });
    it.each([false, true])("operator-delivered draft closes without human ref, purged=%s", async purged => {
        const f = runtimeFixture(); f.manual(); const state = await f.repository.open(J, B, U);
        const claim = { jobId: J, branchId: B, userId: U, claimEpoch: state.claimEpoch };
        const draft = await f.repository.beginDraft(claim, "template_ABC", { companyId: "company-abc", creatorId: "service@example.test", workflow: workflowPlan });
        await f.repository.recordDraftCandidate(claim, draft.id, "bound-doc");
        const evidence = { documentId: "bound-doc", templateId: "template_ABC", companyId: "company-abc", creatorId: "service@example.test", statusType: "001", stepType: "00", stepIndex: "1", stepName: "write", confirmed: false, createdAt: new Date(), updatedAt: new Date(), expiresAt: new Date() };
        await f.repository.bindDocument(claim, evidence, draft.id);
        Object.assign(f.state.intents[1], { status: "reconciled_delivered", reconciledOutcome: "delivered", reconciledAt: new Date(), reconciledByUserId: U });
        if (purged) { f.state.jobs[0].payload = null; f.state.jobs[0].completedAt = new Date(Date.now() - 8 * 86400000); }
        f.forward(); f.options.generateDocumentOptions.mockClear();
        await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "verify_only" });
        expect(f.state.authorities[0]).toMatchObject({ phase: "closed", humanIntentId: null }); expect(f.state.intents[0].status).toBe("reconciled_not_delivered");
        expect(f.draft.dispatchDraft).not.toHaveBeenCalled(); if (purged) expect(f.options.generateDocumentOptions).not.toHaveBeenCalled();
    });
});


it("completed+closed with all three document pointers NULL never becomes a recovery claim", async () => {
    const f = runtimeFixture(); Object.assign(f.state.jobs[0], { status: "completed", documentId: null, leaseToken: null, activeKey: null, payload: null });
    Object.assign(f.state.authorities[0], { phase: "closed", providerDocumentId: null }); f.state.clients[0].eDocId = null;
    const before = structuredClone(f.state);
    await expect(f.service.open(J, principal)).rejects.toMatchObject({ code: "RECOVERY_UNSUPPORTED" });
    expect(f.state).toEqual(before); expect(f.provider.getDocument).not.toHaveBeenCalled(); expect(f.credentials.withCredentials).not.toHaveBeenCalled();
});
