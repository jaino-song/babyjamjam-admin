import { Inject, Injectable, Logger } from "@nestjs/common";
import { EformsignDocumentSnapshotService } from "./eformsign-document-snapshot.service";
import { AreaTemplateService } from "./area-template.service";
import { EformsignService } from "./eformsign.service";
import { sha256CanonicalJson } from "./eformsign-document-job.service";
import { EformsignCredentialBoundary, assertEformsignProviderCapability, type EformsignProviderPrincipal, type EformsignProviderCredentials } from "./eformsign-credential-boundary.service";
import { parseEformsignTemplateWorkflow, type EformsignTemplateWorkflow } from "application/utils/eformsign-template-workflow";
import type { ContractDataDto, EmbeddedContractPrefill } from "application/dto/contract.dto";
import { EFORMSIGN_CLIENT_REPOSITORY, type EformsignApiDocumentResponse, type IEformsignClientRepository } from "domain/repositories/eformsign.client.interface";
import { EFORMSIGN_CONTRACT_RECOVERY_REPOSITORY, EFORMSIGN_CONTRACT_DRAFT_DISPATCH, EMBEDDED_CONTRACT_CREATE_EXPOSED, assertEmbeddedContractCreateWindow,
    embeddedContractTitleSuffix, matchesEmbeddedContractExposure, ContractRecoveryError,
    type IEformsignContractRecoveryRepository, type ContractDraftDispatch, type ContractRecoveryState,
    type ContractRecoveryClaim, type ContractWorkerContext, type ContractDocumentEvidence } from "domain/repositories/eformsign-contract-recovery.repository.interface";
import { eformsignExpiryDateFromRemainingDays } from "domain/utils/eformsign-expiry-date";
import { assertEformsignCreationOptions, assertStoredEformsignRecipients } from "infrastructure/config/eformsign-recipient-policy";
import { OutboundRecipientBlockedError } from "infrastructure/config/outbound-recipient-policy";
import { resolveReviewStageStatusCode } from "domain/utils/eformsign-status-code";
import { normalizePhone } from "domain/utils/normalize-phone";

const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const publicId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.exec(value)?.[0] === value;
function unsupported(reason = "document_mismatch"): never { throw new ContractRecoveryError("RECOVERY_UNSUPPORTED", 409, reason); }
type Context = { options: Record<string, unknown>; companyId: string; creatorId: string; templateId: string; workflow: EformsignTemplateWorkflow };

function embeddedPrefill(context: Context, customerName: string, jobId: string): EmbeddedContractPrefill {
    const prefill = object(context.options["prefill"]);
    const baseTitle = prefill?.["document_name"];
    if (typeof baseTitle !== "string" || !baseTitle || !Array.isArray(prefill?.["fields"]) || !Array.isArray(prefill["recipients"])) unsupported("draft_unavailable");
    const fields = prefill["fields"].map((value: unknown) => {
        const field = object(value);
        const id = field?.["id"], text = field?.["value"], enabled = field?.["enabled"];
        if (typeof id !== "string" || typeof text !== "string" || (enabled !== undefined && typeof enabled !== "boolean")) unsupported("draft_unavailable");
        return { id, value: text, ...(enabled === undefined ? {} : { enabled }) };
    });
    const recipients = prefill["recipients"].map((value: unknown): EmbeddedContractPrefill["recipients"][number] => {
        const recipient = object(value);
        const step_idx = recipient?.["step_idx"], step_type = recipient?.["step_type"], name = recipient?.["name"], id = recipient?.["id"];
        const sms = recipient?.["sms"], use_sms = recipient?.["use_sms"], use_mail = recipient?.["use_mail"];
        if (typeof step_idx !== "string" || (step_type !== "05" && step_type !== "06") || typeof name !== "string" || typeof id !== "string"
            || (sms !== undefined && typeof sms !== "string") || typeof use_sms !== "boolean" || (use_mail !== undefined && typeof use_mail !== "boolean")) unsupported("draft_unavailable");
        return { step_idx, step_type, name, id, use_sms, ...(sms === undefined ? {} : { sms }), ...(use_mail === undefined ? {} : { use_mail }) };
    });
    const document_name = `${customerName.startsWith("QA-") ? "QA-" : ""}${baseTitle}${embeddedContractTitleSuffix(jobId)}`;
    return { document_name, fields, recipients };
}

function contact(value: unknown) {
    return typeof value === "string" && /^\+?[\d ().-]+$/.test(value) ? normalizePhone(value) : null;
}

function fieldValue(doc: EformsignApiDocumentResponse, id: string): unknown {
    const matches = Array.isArray(doc.fields) ? doc.fields.filter(field => field?.id === id) : [];
    return matches.length === 1 ? matches[0]?.value : undefined;
}

function hasCustomerRequestHistory(histories: unknown, name: string, phone: string): boolean {
    if (histories === undefined) return false;
    if (!Array.isArray(histories)) unsupported();

    let deliveredRequests = 0;
    for (const value of histories) {
        const history = object(value);
        if (!history) unsupported();
        if (history["step_type"] !== "05") continue;

        const action = history["action_type"], messages = history["sms_histories"];
        const requestsParticipant = action === "060" || action === "063";
        if (!requestsParticipant && messages == null) continue;
        if (!Array.isArray(messages) || (requestsParticipant && messages.length === 0)) unsupported();

        for (const entry of messages) {
            const message = object(entry);
            if (!message || message["name"] !== name || contact(message["phone_number"]) !== phone) unsupported();
            if (action === "060" && message["type"] === "alimtalk"
                && message["send_success"] === true && message["delivery_success"] === true) deliveredRequests++;
        }
    }
    if (deliveredRequests > 1) unsupported();
    return deliveredRequests === 1;
}

@Injectable()
export class EformsignDocumentJobManualRecoveryService {
    private readonly logger = new Logger(EformsignDocumentJobManualRecoveryService.name);
    constructor(
        @Inject(EFORMSIGN_CONTRACT_RECOVERY_REPOSITORY) private readonly repository: IEformsignContractRecoveryRepository,
        @Inject(EFORMSIGN_CONTRACT_DRAFT_DISPATCH) private readonly draft: ContractDraftDispatch,
        private readonly credentials: EformsignCredentialBoundary,
        private readonly options: EformsignService,
        private readonly templates: AreaTemplateService,
        @Inject(EFORMSIGN_CLIENT_REPOSITORY) private readonly provider: IEformsignClientRepository,
        private readonly snapshots: EformsignDocumentSnapshotService,
    ) {}
    private invalidate(branchId: string) {
        const failed = () => this.logger.warn("Failed to invalidate document snapshot after verified completion");
        try { void this.snapshots.bumpVersion(branchId).catch(failed); } catch { failed(); }
    }
    private claim(state: ContractRecoveryState, userId: string): ContractRecoveryClaim {
        return { jobId: state.jobId, branchId: state.branchId, userId, claimEpoch: state.claimEpoch };
    }
    private response(state: ContractRecoveryState) {
        if (state.claimEpoch < 1n || !state.claimExpiresAt) unsupported("claim_conflict");
        return { jobId: state.jobId, claimEpoch: state.claimEpoch.toString(), claimExpiresAt: state.claimExpiresAt.toISOString() };
    }
    private async bounded<T>(run: (fresh: () => void) => Promise<T>, onTimeout?: () => Promise<void>): Promise<T> {
        let expired = false;
        const deadline = Date.now() + 160_000;
        const fresh = () => { if (expired || Date.now() >= deadline) throw new ContractRecoveryError("RECOVERY_UNAVAILABLE", 503); };
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([run(fresh), new Promise<never>((_, reject) => { timer = setTimeout(() => {
                expired = true; void onTimeout?.().catch(() => undefined); reject(new ContractRecoveryError("RECOVERY_UNAVAILABLE", 503));
            }, 160_000); })]);
        } catch (error) { if (error instanceof ContractRecoveryError) throw error; throw new ContractRecoveryError("RECOVERY_UNAVAILABLE", 503); }
        finally { if (timer) clearTimeout(timer); }
    }
    private async withCredentials<T>(principal: EformsignProviderPrincipal, run: (credentials: EformsignProviderCredentials) => Promise<T>) {
        return this.credentials.withCredentials(principal, "contract.dispatch", async credentials => {
            try { return await run(credentials); } catch (error) {
                if (error instanceof ContractRecoveryError) throw error;
                throw new ContractRecoveryError("RECOVERY_UNAVAILABLE", 503);
            }
        });
    }
    private async context(state: ContractRecoveryState, credentials: EformsignProviderCredentials, fresh: () => void): Promise<Context> {
        if (state.verificationOnly) {
            const saved = state.verificationOnly, identity = this.options.getConfiguredContractIdentity();
            if (!publicId(saved.templateId) || !publicId(identity.companyId) || !identity.creatorId
                || (saved.companyId && saved.companyId !== identity.companyId) || (saved.creatorId && saved.creatorId !== identity.creatorId)) unsupported();
            const config = await this.provider.getTemplateWorkflowConfig(credentials.accessToken, saved.templateId); fresh();
            const workflow = parseEformsignTemplateWorkflow(config, saved.templateId);
            if (saved.workflow && sha256CanonicalJson(saved.workflow) !== sha256CanonicalJson(workflow)) unsupported();
            return { options: {}, ...identity, templateId: saved.templateId, workflow };
        }
        const data = object(state.payload["contractData"]); if (!data) unsupported("payload_expired");
        const frozen = object(state.payload["contractDraft"]) ?? (state.providerDocumentId || state.creationIntent?.providerDocumentId ? object(state.payload["contractDispatch"]) : null);
        const area = typeof data["area"] === "string" && data["area"] ? await this.templates.findByArea(state.branchId, data["area"]) : null;
        fresh();
        const effective = frozen?.["effectiveTemplateId"] ?? frozen?.["templateId"] ?? this.options.resolveEffectiveTemplateId(area?.templateId);
        if (!publicId(effective)) unsupported();
        const config = await this.provider.getTemplateWorkflowConfig(credentials.accessToken, effective); fresh();
        const workflow = parseEformsignTemplateWorkflow(config, effective);
        if (frozen?.["workflow"] && sha256CanonicalJson(frozen["workflow"]) !== sha256CanonicalJson(workflow)) unsupported();
        const documentOption = this.options.generateDocumentOptions(data as unknown as ContractDataDto, credentials.accessToken, credentials.refreshToken, effective, workflow) as Record<string, unknown>;
        const companyId = object(documentOption["company"])?.["id"], creatorId = object(documentOption["user"])?.["id"];
        if (!publicId(companyId) || typeof creatorId !== "string" || !creatorId || (frozen?.["companyId"] && frozen["companyId"] !== companyId)
            || (frozen?.["creatorId"] && frozen["creatorId"] !== creatorId)) unsupported();
        return { options: documentOption, companyId, creatorId, templateId: effective, workflow };
    }
    private async evidence(
        credentials: EformsignProviderCredentials,
        context: Context,
        id: string,
        fresh: () => void,
        forExposure = false,
    ): Promise<{ evidence: ContractDocumentEvidence; doc: EformsignApiDocumentResponse; exposureBlock?: OutboundRecipientBlockedError }> {
        if (!publicId(id)) unsupported();
        const doc = await this.provider.getDocument(credentials.accessToken, id); fresh();
        if (!doc || doc.id !== id || doc.template?.id !== context.templateId || doc.creator?.id !== context.creatorId || doc.creator.recipient_type !== "01"
            || !Number.isFinite(doc.created_date) || !Number.isFinite(doc.updated_date)) unsupported();
        const status = doc.current_status;
        const isDraft = status?.status_type === "001" && status.step_type === "00";
        const confirmed = context.workflow.steps.some(step => step.seq === status?.step_index && step.stepGroup === status.step_group && (
            (step.type === "participant" && ["060", "061", "062", "063", "064"].includes(status.status_type) && status.step_type === "05")
            || (step.type === "reviewer" && ["070", "071", "072", "073", "074"].includes(resolveReviewStageStatusCode(status.status_type, status.step_type)) && status.step_type === "06")
            || (step.type === "complete" && status.status_type === "003" && status.step_type === "01")
        ));
        if ((!isDraft && !confirmed) || (isDraft && doc.current_status?._expired === true)) unsupported();
        let exposureBlock: OutboundRecipientBlockedError | undefined;
        if (forExposure && isDraft) {
            try {
                assertStoredEformsignRecipients(doc);
            } catch (error) {
                if (!(error instanceof OutboundRecipientBlockedError)) throw error;
                exposureBlock = error;
            }
        }
        const evidence = { documentId: id, templateId: context.templateId, companyId: context.companyId, creatorId: context.creatorId,
            documentName: doc.document_name ?? null, documentNumber: doc.document_number ?? null, templateName: doc.template.name ?? null,
            creatorName: doc.creator.name ?? null, lastEditorName: doc.last_editor?.name ?? null,
            stepRecipientTypes: exposureBlock ? [] : [...new Set((status.step_recipients ?? []).map(recipient => recipient.recipient_type))],
            statusType: status.status_type, stepType: status.step_type, stepIndex: status.step_index, stepName: status.step_name,
            confirmed, expired: status._expired === true, createdAt: new Date(doc.created_date), updatedAt: new Date(doc.updated_date),
            expiresAt: eformsignExpiryDateFromRemainingDays(status.expired_date, Date.now()) };
        return { evidence, doc, exposureBlock };
    }
    private async verifyEmbedded(
        state: ContractRecoveryState,
        claim: ContractRecoveryClaim,
        credentials: EformsignProviderCredentials,
        fresh: () => void,
    ): Promise<boolean> {
        const embedded = state.embeddedCreate, intent = state.draftIntent;
        if (!embedded || !intent || embedded.intentId !== intent.id) unsupported();
        if (intent.status === "started" && state.phase === "creation_pending") return false;
        const operatorBound = intent.status === "reconciled_delivered" && intent.providerDocumentId;
        if (state.phase !== "creation_uncertain" || (intent.status !== "uncertain" && !operatorBound) || !intent.uncertainAt
            || intent.uncertainReason !== EMBEDDED_CONTRACT_CREATE_EXPOSED || !this.provider.findDocumentsByTitle) return false;
        const matches = (await this.provider.findDocumentsByTitle(credentials.accessToken, embedded.title))
            .filter(doc => doc.document_name === embedded.title);
        fresh();
        if (!matches.length) return false;
        if (matches.length !== 1 || matches[0]!.id === state.priorDocumentId || (operatorBound && matches[0]!.id !== operatorBound)) unsupported();

        const context = await this.context(state, credentials, fresh);
        const { evidence, doc } = await this.evidence(credentials, context, matches[0]!.id, fresh);
        if (evidence.documentName !== embedded.title || doc.created_date < intent.uncertainAt.getTime() || doc.updated_date < doc.created_date) unsupported();
        if (!evidence.confirmed) return false;

        const data = object(state.payload["contractData"]);
        const name = data?.["customerName"], customerPhone = contact(data?.["customerContact"]), caretakerPhone = contact(data?.["caretaker1Contact"]);
        const customer = context.workflow.recipients.find(recipient => recipient.identity === "customer");
        const recipients = doc.current_status.step_recipients;
        const recipient = Array.isArray(recipients) && recipients.length === 1 ? recipients[0] : undefined;
        if (typeof name !== "string" || !name || !customerPhone || !caretakerPhone || !customer
            || fieldValue(doc, "이용자 성명") !== name || contact(fieldValue(doc, "이용자 연락처")) !== customerPhone
            || contact(fieldValue(doc, "제공인력 1 연락처")) !== caretakerPhone) unsupported();

        const isCustomerStep = evidence.stepIndex === customer.seq && evidence.stepType === "05";
        const matchesCurrentRecipient = recipient?.recipient_type === "02" && recipient.name === name && contact(recipient.sms) === customerPhone;
        if (isCustomerStep && ["060", "063", "064"].includes(evidence.statusType)) {
            if (!matchesCurrentRecipient) unsupported();
        } else {
            const customerAccepted = isCustomerStep && evidence.statusType === "062";
            const pastCustomer = (evidence.stepType === "06" && ["070", "072"].includes(resolveReviewStageStatusCode(evidence.statusType, evidence.stepType)))
                || (evidence.stepType === "01" && evidence.statusType === "003");
            if (!customerAccepted && !pastCustomer) unsupported();
            if (customerAccepted && recipients?.length && !matchesCurrentRecipient) unsupported();

            // History identifies the participant by step type, so the template must have exactly one participant.
            if (context.workflow.steps.filter(step => step.type === "participant").length !== 1) unsupported();
            const matchesHistory = hasCustomerRequestHistory(doc.histories, name, customerPhone);
            if (!matchesHistory && !(customerAccepted && matchesCurrentRecipient)) unsupported();
        }

        await this.repository.completeManual(claim, evidence, intent.id);
        this.invalidate(state.branchId);
        return true;
    }
    private async verifyExpiredEmbedded(
        state: ContractRecoveryState,
        saved: NonNullable<ContractRecoveryState["verificationOnly"]>,
        claim: ContractRecoveryClaim,
        credentials: EformsignProviderCredentials,
        fresh: () => void,
    ): Promise<boolean> {
        const exposure = saved.embeddedExposure;
        if (!exposure) unsupported();
        const context = await this.context(state, credentials, fresh);
        const { evidence } = await this.evidence(credentials, context, saved.documentId, fresh);
        if (!matchesEmbeddedContractExposure(state.jobId, exposure.exposedAt, evidence)) unsupported();
        if (!evidence.confirmed) return false;
        await this.repository.completeManual(claim, evidence, exposure.intentId);
        this.invalidate(state.branchId);
        return true;
    }
    async open(jobId: string, principal: EformsignProviderPrincipal, embeddedCreate = false) {
        assertEformsignProviderCapability(principal, "contract.dispatch");
        if (!principal.userId) throw new ContractRecoveryError("AUTH_REQUIRED", 401);
        let startedDraft: { claim: ContractRecoveryClaim; intentId: string } | undefined;
        return this.bounded(async fresh => {
            let state = await this.repository.open(jobId, principal.branchId!, principal.userId!); fresh();
            const claim = this.claim(state, principal.userId!), response = this.response(state);
            if (["verified", "closed"].includes(state.phase) || state.embeddedCreate) return { kind: "verify_only" as const, ...response };
            return this.withCredentials(principal, async credentials => {
                if (state.verificationOnly) {
                    if (state.verificationOnly.embeddedExposure) {
                        await this.verifyExpiredEmbedded(state, state.verificationOnly, claim, credentials, fresh);
                        return { kind: "verify_only" as const, ...response };
                    }
                    const context = await this.context(state, credentials, fresh);
                    const { evidence } = await this.evidence(credentials, context, state.verificationOnly.documentId, fresh);
                    if (!state.providerDocumentId) state = await this.repository.bindDocument(claim, evidence, state.draftIntent?.providerDocumentId ? state.draftIntent.id : undefined);
                    if (evidence.confirmed) { await this.repository.completeManual(claim, evidence); this.invalidate(state.branchId); }
                    return { kind: "verify_only" as const, ...response };
                }
                if (state.phase === "human_exposed") {
                    let evidence: ContractDocumentEvidence;
                    try {
                        if (!state.providerDocumentId) unsupported();
                        const context = await this.context(state, credentials, fresh);
                        const result = await this.evidence(credentials, context, state.providerDocumentId, fresh, true);
                        if (result.exposureBlock) throw result.exposureBlock;
                        evidence = result.evidence;
                    } catch (error) {
                        if (error instanceof ContractRecoveryError && error.code === "RECOVERY_UNSUPPORTED") {
                            throw new ContractRecoveryError("PROVIDER_STATE_UNAVAILABLE", 503);
                        }
                        throw error;
                    }
                    if (evidence.confirmed) {
                        await this.repository.completeManual(claim, evidence); this.invalidate(state.branchId);
                        return { kind: "verify_only" as const, ...response };
                    }
                    await this.repository.reexposeHuman(claim, evidence); fresh();
                    return { kind: "editable" as const, ...response, document: { companyId: evidence.companyId, templateId: evidence.templateId, documentId: evidence.documentId } };
                }
                const context = await this.context(state, credentials, fresh);
                let id = state.providerDocumentId ?? state.draftIntent?.providerDocumentId ?? state.creationIntent?.providerDocumentId;
                let draftIntentId: string | undefined;
                if (!id) {
                    const identity = { companyId: context.companyId, creatorId: context.creatorId, workflow: context.workflow };
                    if (embeddedCreate && state.phase === "reserved" && !state.creationIntent && !state.draftIntent && !state.hasReleasedDraft
                        && context.workflow.recipients.map(recipient => recipient.type).join(",") === "participant,reviewer") {
                        assertEmbeddedContractCreateWindow(state.payloadExpiresAt, state.claimExpiresAt);
                        const customerName = object(state.payload["contractData"])?.["customerName"];
                        if (!this.provider.findDocumentsByTitle || typeof customerName !== "string" || !customerName) unsupported("draft_unavailable");
                        const prefill = embeddedPrefill(context, customerName, state.jobId);
                        try {
                            assertEformsignCreationOptions({ mode: context.options["mode"], prefill });
                        } catch (error) {
                            if (error instanceof OutboundRecipientBlockedError) unsupported("draft_unavailable");
                            throw error;
                        }
                        const intent = await this.repository.beginDraft(claim, context.templateId, identity, prefill.document_name);
                        fresh();
                        const allowed = await this.repository.beforeDraftOpen(claim, intent.id, prefill.document_name);
                        fresh();
                        if (!allowed) unsupported("draft_unavailable");
                        assertEmbeddedContractCreateWindow(state.payloadExpiresAt, state.claimExpiresAt);
                        return { kind: "compose" as const, ...response, document: { companyId: context.companyId, templateId: context.templateId, prefill } };
                    }
                    const intent = await this.repository.beginDraft(claim, context.templateId, identity);
                    startedDraft = { claim, intentId: intent.id };
                    draftIntentId = intent.id; fresh();
                    try {
                        const result = await this.draft.dispatchDraft({ documentOption: context.options, beforeOpen: async () => {
                            fresh(); const allowed = await this.repository.beforeDraftOpen(claim, intent.id); fresh(); return allowed;
                        } });
                        fresh();
                        if (!result.ok || !publicId(result.candidateDocumentId)) {
                            if (!result.ok && result.uncertain === false) { await this.repository.releaseDraftBeforeOpen(claim, intent.id); startedDraft = undefined; }
                            else await this.repository.markDraftUncertain(claim, intent.id);
                            unsupported("draft_unavailable");
                        }
                        id = result.candidateDocumentId;
                        await this.repository.recordDraftCandidate(claim, intent.id, id); fresh();
                    } catch (error) {
                        if (error instanceof OutboundRecipientBlockedError) {
                            await this.repository.releaseDraftBeforeOpen(claim, intent.id);
                            startedDraft = undefined;
                            unsupported("draft_unavailable");
                        }
                        await this.repository.markDraftUncertain(claim, intent.id).catch(() => undefined);
                        throw error;
                    }
                }
                const { evidence, exposureBlock } = await this.evidence(credentials, context, id, fresh, state.phase !== "creation_uncertain");
                if (exposureBlock) {
                    if (!draftIntentId) throw exposureBlock;
                    // Keep the saved provider draft bound and prevent the timeout handler from marking it uncertain.
                    startedDraft = undefined;
                    await this.repository.bindDocument(claim, evidence, draftIntentId);
                    unsupported("draft_unavailable");
                }
                if (draftIntentId && evidence.confirmed) unsupported();
                if (!state.providerDocumentId) state = await this.repository.bindDocument(claim, evidence, draftIntentId ?? state.draftIntent?.id);
                fresh();
                if (evidence.confirmed) { await this.repository.completeManual(claim, evidence); this.invalidate(state.branchId); return { kind: "verify_only" as const, ...response }; }
                if (state.phase === "creation_uncertain") return { kind: "verify_only" as const, ...response };
                const exposed = await this.repository.expose(claim, evidence); fresh();
                if (!exposed) return { kind: "verify_only" as const, ...response };
                return { kind: "editable" as const, ...response, document: { companyId: evidence.companyId, templateId: evidence.templateId, documentId: evidence.documentId } };
            });
        }, async () => { if (startedDraft) await this.repository.markDraftUncertain(startedDraft.claim, startedDraft.intentId); });
    }
    async verify(jobId: string, principal: EformsignProviderPrincipal, epoch: bigint) {
        assertEformsignProviderCapability(principal, "contract.dispatch");
        if (!principal.userId) throw new ContractRecoveryError("AUTH_REQUIRED", 401);
        return this.bounded(async fresh => {
            const claim = { jobId, branchId: principal.branchId!, userId: principal.userId!, claimEpoch: epoch };
            const state = await this.repository.readClaim(claim); fresh();
            if (["verified", "closed"].includes(state.phase)) return { kind: "verified" as const, jobId, claimEpoch: epoch.toString() };
            if (state.embeddedCreate) {
                const verified = await this.withCredentials(principal, credentials => this.verifyEmbedded(state, claim, credentials, fresh));
                return { kind: verified ? "verified" as const : "pending" as const, jobId, claimEpoch: epoch.toString() };
            }
            const saved = state.verificationOnly;
            if (saved?.embeddedExposure) {
                const verified = await this.withCredentials(principal, credentials => this.verifyExpiredEmbedded(state, saved, claim, credentials, fresh));
                return { kind: verified ? "verified" as const : "pending" as const, jobId, claimEpoch: epoch.toString() };
            }
            if (!state.providerDocumentId || !["human_exposed", "creation_uncertain", "document_ready"].includes(state.phase)) unsupported("unverified_creation");
            return this.withCredentials(principal, async credentials => {
                const context = await this.context(state, credentials, fresh);
                const { evidence } = await this.evidence(credentials, context, state.providerDocumentId!, fresh);
                if (!evidence.confirmed) return { kind: "pending" as const, jobId, claimEpoch: epoch.toString() };
                await this.repository.completeManual(claim, evidence); this.invalidate(state.branchId);
                return { kind: "verified" as const, jobId, claimEpoch: epoch.toString() };
            });
        });
    }
    async completeAutomatic(worker: ContractWorkerContext, documentId: string, principal: EformsignProviderPrincipal) {
        return this.bounded(async fresh => {
            const state = await this.repository.readWorker(worker); fresh();
            return this.withCredentials(principal, async credentials => {
                const context = await this.context(state, credentials, fresh);
                const { evidence } = await this.evidence(credentials, context, documentId, fresh);
                if (!evidence.confirmed) unsupported("unverified_creation");
                await this.repository.completeAutomatic(worker, evidence); this.invalidate(state.branchId);
            });
        });
    }
}
