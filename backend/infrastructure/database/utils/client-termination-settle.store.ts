import { Injectable } from "@nestjs/common";
import { PrismaService } from "infrastructure/database/prisma.service";
import {
    appendTerminationResolutionMarker,
    CLIENT_TERMINATION_REQUESTED_ACTION,
    CLIENT_TERMINATION_SETTLED_ACTION,
    CLIENT_TERMINATION_SETTLE_FAILED_ACTION,
    CLIENT_TERMINATION_SKIPPED_ACTION,
    type TerminationScope,
} from "./client-termination-latch";

export type DueTerminationClient = TerminationScope & { requestedId: string; closesAt: Date };

@Injectable()
export class ClientTerminationSettleStore {
    constructor(private readonly prisma: PrismaService) {}

    async findDueTerminationClients(now: Date, limit = 100): Promise<DueTerminationClient[]> {
        // The request writer stores closesAt as fixed-width UTC ISO text, so text order is time order.
        const rows = await this.prisma.$queryRaw<Array<{
            branchId: string; targetId: string; requestedId: string; closesAt: string;
        }>>`
            WITH due AS (
                SELECT r.branch_id AS "branchId", r.target_id AS "targetId", r.id AS "requestedId",
                    r.after_payload->>'closesAt' AS "closesAt",
                    row_number() OVER (
                        PARTITION BY r.branch_id, r.target_id ORDER BY r.created_at DESC, r.id DESC
                    ) AS rank,
                    min(r.after_payload->>'closesAt') OVER (PARTITION BY r.branch_id, r.target_id) AS earliest
                FROM "admin_audit_event" r
                WHERE r.action = ${CLIENT_TERMINATION_REQUESTED_ACTION}
                  AND r.target_type = 'client'
                  AND r.tenant_id = r.branch_id
                  AND r.target_id IS NOT NULL
                  AND r.created_at <= ${now}
                  AND r.after_payload->>'closesAt' <= ${now.toISOString()}
                  AND NOT EXISTS (
                      SELECT 1 FROM "admin_audit_event" f
                      WHERE f.action IN (${CLIENT_TERMINATION_SETTLED_ACTION}, ${CLIENT_TERMINATION_SKIPPED_ACTION})
                        AND f.branch_id = r.branch_id AND f.tenant_id = r.tenant_id
                        AND f.target_type = r.target_type AND f.target_id = r.target_id
                        AND f.correlation_id = r.id::text
                  )
            )
            SELECT "branchId", "targetId", "requestedId", "closesAt"
            FROM due
            WHERE rank = 1
            ORDER BY earliest, "branchId", "targetId"
            LIMIT ${limit}
        `;
        return rows.map(({ branchId, targetId, requestedId, closesAt }) =>
            ({ branchId, clientId: Number(targetId), requestedId, closesAt: new Date(closesAt) }));
    }

    async appendSettleFailedOnce(scope: TerminationScope, requestedId: string, reason: string, now: Date): Promise<boolean> {
        return this.prisma.$transaction(async (tx) => {
            // The audit ledger has no uniqueness constraint on resolutions.
            await tx.$executeRaw`
                SELECT pg_advisory_xact_lock(hashtextextended(${`babyjamjam:termination-settle-failed:${requestedId}`}, 0))
            `;
            const failure = await tx.admin_audit_event.findFirst({
                where: {
                    action: CLIENT_TERMINATION_SETTLE_FAILED_ACTION,
                    tenantId: scope.branchId, branchId: scope.branchId,
                    targetType: "client", targetId: String(scope.clientId), correlationId: requestedId,
                },
                select: { id: true },
            });
            if (failure) return false;
            await appendTerminationResolutionMarker(tx, { ...scope, id: requestedId }, {
                kind: "settle_failed", reason, actorUserId: null, createdAt: now,
            });
            return true;
        });
    }
}
