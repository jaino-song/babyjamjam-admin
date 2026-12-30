import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
    CreateUserUsecase,
    FindUserByIdUsecase,
    FindUserByKakaoIdUsecase,
    UpdateUserUsecase,
    DeleteUserUsecase,
} from "application/usecases/user";
import { UserEntity } from "domain/entities/user.entity";
import { Email } from "domain/value-objects/email.vo";
import { PrismaService } from "infrastructure/database/prisma.service";
import { AdminAuditActor, AdminAuditEventWriter } from "application/services/admin-audit-event.service";
import { UserMapper } from "infrastructure/database/mapper/user.mapper";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import { currentAdminAuditActor } from "application/services/admin-audit-context";
import { isTransactionConflict } from "application/utils/transaction-conflict";

const MAX_ACCOUNT_ASSIGNMENT_TRANSACTION_ATTEMPTS = 3;

type AccountAssignmentRole = "admin" | "manager" | "user";

/** Higher ranks grant every lower branch privilege as well. */
const ACCOUNT_ASSIGNMENT_ROLE_RANK: Readonly<Record<AccountAssignmentRole, number>> = {
    user: 0,
    manager: 1,
    admin: 2,
};

/** Explicit allowlist gate so an object-prototype key (e.g. "constructor") can never
 *  be mistaken for an assignable role by a bracket-index lookup. Mirrors ASSIGNABLE_ROLES
 *  in application/usecases/user/update-user.usecase.ts. */
const ASSIGNABLE_ACCOUNT_ASSIGNMENT_ROLES = new Set<AccountAssignmentRole>(["admin", "manager", "user"]);

function getAccountAssignmentRoleRank(role: string | null | undefined): number | undefined {
    if (!role || !ASSIGNABLE_ACCOUNT_ASSIGNMENT_ROLES.has(role as AccountAssignmentRole)) {
        return undefined;
    }

    return ACCOUNT_ASSIGNMENT_ROLE_RANK[role as AccountAssignmentRole];
}

/**
 * 권한-04: roles delegate top-down, owner > admin(지점장) > manager > user. A non-owner may
 * only grant, change or remove a role that ranks strictly below their own branch role.
 * Unknown strings have no rank and fail closed.
 */
const BRANCH_DELEGATION_ROLE_RANK: ReadonlyMap<string, number> = new Map([
    ["user", 0],
    ["manager", 1],
    ["admin", 2],
]);

/** A missing role is the lowest rank; an unrecognised role string has none (undefined). */
function getBranchDelegationRank(role: string | null | undefined): number | undefined {
    if (role === null || role === undefined) {
        return 0;
    }

    return BRANCH_DELEGATION_ROLE_RANK.get(role);
}

type BranchCaller =
    | { isOwner: true }
    | { isOwner: false; userId: string; rank: number };

function isAccountAssignmentRoleDemotion(
    currentGlobalRole: string | null | undefined,
    selectedGlobalRole: AccountAssignmentRole,
): boolean {
    const currentGlobalRoleRank = getAccountAssignmentRoleRank(currentGlobalRole);
    return currentGlobalRoleRank !== undefined
        && ACCOUNT_ASSIGNMENT_ROLE_RANK[selectedGlobalRole] < currentGlobalRoleRank;
}

function getRetainedMembershipRole(
    currentRole: string | null | undefined,
    currentGlobalRole: string | null | undefined,
    selectedGlobalRole: AccountAssignmentRole,
): string {
    // A role ceiling applies only when the owner explicitly lowers the global
    // role. Same-role edits and promotions preserve deliberate branch roles.
    if (isAccountAssignmentRoleDemotion(currentGlobalRole, selectedGlobalRole)) {
        const currentRoleRank = getAccountAssignmentRoleRank(currentRole);
        if (
            currentRoleRank === undefined
            || currentRoleRank > ACCOUNT_ASSIGNMENT_ROLE_RANK[selectedGlobalRole]
        ) {
            return selectedGlobalRole;
        }
    }

    return currentRole ?? selectedGlobalRole;
}

export interface UserDirectoryBranch {
    id: string;
    name: string;
    role: string | null;
}

export interface UserDirectoryItem {
    id: string;
    email: string | null;
    name: string | null;
    phone: string | null;
    birthDate: string | null;
    profileImage: string | null;
    role: string | null;
    createdAt: Date;
    emailVerified: boolean;
    authProvider: string;
    approvalStatus: string;
    requestedRole: string | null;
    smsAutomationEnabled: boolean;
    branches: UserDirectoryBranch[];
}

export interface UserApprovalSummary {
    id: string;
    name: string | null;
    email: string | null;
    role: string | null;
    approvalStatus: string;
    approvedAt: Date | null;
    approvedBy: string | null;
    requestedRole: string | null;
    tokenVersion: number;
    smsAutomationEnabled?: boolean;
}

@Injectable()
export class UserService {
    constructor(
        private readonly createUserUsecase: CreateUserUsecase,
        private readonly findUserByIdUsecase: FindUserByIdUsecase,
        private readonly findUserByKakaoIdUsecase: FindUserByKakaoIdUsecase,
        private readonly updateUserUsecase: UpdateUserUsecase,
        private readonly deleteUserUsecase: DeleteUserUsecase,
        private readonly prismaService: PrismaService,
        private readonly auditWriter?: AdminAuditEventWriter,
    ) {}

    create(params: { kakaoId: string, name?: string, email?: string, profileImage?: string }): Promise<UserEntity> {
        return this.createUserUsecase.execute(params.kakaoId, params.name, params.email, params.profileImage);
    }

    findById(id: string, branchId?: string): Promise<UserEntity | null> {
        return this.findUserByIdUsecase.execute(id, branchId);
    }

    findByKakaoId(kakaoId: string): Promise<UserEntity | null> {
        return this.findUserByKakaoIdUsecase.execute(kakaoId);
    }

    async update(id: string, params: {
        name?: string;
        email?: string;
        profileImage?: string;
        role?: string | null;
        branchRole?: string;
        callerRole?: string;
        branchId?: string;
        actor?: AdminAuditActor;
    }): Promise<UserEntity> {
        const actor = params.actor ?? currentAdminAuditActor();
        if (params.branchId && params.branchRole !== undefined) {
            return this.updateBranchMembership(id, params.branchId, params.branchRole, actor);
        }
        if (params.branchId) {
            // branchId without branchRole is not a recognized branch-scoped update; the
            // global-user path below does not accept (or apply) branchId, so refuse rather
            // than silently discarding it and letting the caller believe it scoped anything.
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/branchRole",
                code: "REQUIRED",
                detail: "지점을 지정하려면 지점 역할도 함께 지정해 주세요.",
            }));
        }
        if (params.role !== undefined && !actor) {
            // A role change with no audit actor would fall through to updateUserUsecase,
            // which applies the role change without writing an audit event.
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/actor",
                code: "REQUIRED",
                detail: "역할 변경에는 감사 주체 정보가 필요해요.",
            }));
        }
        if (actor) {
            return this.updateGlobalUser(id, params, actor);
        }
        return this.updateUserUsecase.execute(id, params);
    }

    async updateAccountAssignment(
        id: string,
        params: {
            role: "admin" | "manager" | "user";
            branchIds: string[];
            expectedRole: "admin" | "manager" | "user";
            expectedBranchIds: string[];
            callerRole: string;
            actor?: AdminAuditActor;
        },
    ): Promise<UserApprovalSummary> {
        // Authorization is decided on the caller row re-read inside the transaction
        // (assertCallerStillOwner); the callerRole parameter is deliberately not trusted.
        if (
            !Array.isArray(params.branchIds)
            || params.branchIds.length === 0
            || new Set(params.branchIds).size !== params.branchIds.length
        ) {
            throw new BadRequestException(this.branchSelectionProblem("지점을 한 개 이상 선택해 주세요."));
        }
        if (
            !Array.isArray(params.expectedBranchIds)
            || new Set(params.expectedBranchIds).size !== params.expectedBranchIds.length
        ) {
            throw new BadRequestException(this.branchSelectionProblem("예상 지점 정보가 올바르지 않아요.", "/expectedBranchIds"));
        }

        const callerId = (params.actor ?? currentAdminAuditActor())?.userId;
        const runTransaction = () => this.prismaService.$transaction(async (tx) => {
            await this.assertCallerStillOwner(tx, callerId);
            await this.lockRow(tx, "user", id);
            const target = await tx.user.findUnique({
                where: { id },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    role: true,
                    approvalStatus: true,
                    approvedAt: true,
                    approvedBy: true,
                    requestedRole: true,
                    tokenVersion: true,
                    adminBranches: {
                        select: {
                            id: true,
                            isActive: true,
                        },
                    },
                    userBranches: {
                        select: {
                            branchId: true,
                            role: true,
                            branch: {
                                select: { isActive: true },
                            },
                        },
                    },
                },
            });
            if (!target) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            for (const adminBranch of target.adminBranches) {
                await this.lockRow(tx, "branch", adminBranch.id);
            }
            if (target.role === "owner") {
                throw new ForbiddenException(this.ownerRoleChangeProblem());
            }
            if (target.approvalStatus !== "approved") {
                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                    pointer: "/id",
                    code: "INVALID_VALUE",
                    detail: "승인된 계정만 수정할 수 있어요.",
                }));
            }
            if (getAccountAssignmentRoleRank(target.role) === undefined) {
                throw new ConflictException(
                    this.staleAccountProblem(),
                );
            }

            const currentBranchIds = target.userBranches.map(
                (membership) => membership.branchId,
            );
            const currentBranchIdSet = new Set(currentBranchIds);
            const currentMembershipRoleByBranchId = new Map(
                target.userBranches.map(
                    (membership) => [membership.branchId, membership.role] as const,
                ),
            );
            const expectedSnapshotMatches = target.role === params.expectedRole
                && currentBranchIds.length === params.expectedBranchIds.length
                && params.expectedBranchIds.every(
                    (branchId) => currentBranchIdSet.has(branchId),
                );
            if (!expectedSnapshotMatches) {
                throw new ConflictException(
                    this.staleAccountProblem(),
                );
            }

            if (params.role === "admin" && target.role !== "admin") {
                throw new ForbiddenException(
                    problemBody("ACCESS_DENIED", {
                        pointer: "/role",
                        code: "INVALID_VALUE",
                        detail: "지점장 역할은 기존 지점장 계정에서만 유지할 수 있어요.",
                    }),
                );
            }

            const inactiveAdminBranchIds = params.role === "admin"
                ? target.adminBranches
                    .filter((adminBranch) => adminBranch.isActive !== true)
                    .map((adminBranch) => adminBranch.id)
                : [];
            const inactiveExistingMembershipIds = target.userBranches
                .filter((membership) => membership.branch.isActive !== true)
                .map((membership) => membership.branchId);
            const allowedInactiveBranchIdSet = new Set([
                ...inactiveAdminBranchIds,
                ...inactiveExistingMembershipIds,
            ]);
            if (
                params.role === "admin"
                && target.adminBranches.some(
                    (adminBranch) => adminBranch.isActive === true
                        && !params.branchIds.includes(adminBranch.id),
                )
            ) {
                throw new BadRequestException(
                    this.branchSelectionProblem("지점장 역할을 유지하려면 담당 지점을 모두 포함해 주세요."),
                );
            }

            const effectiveBranchIds = params.role === "admin"
                ? [
                    ...params.branchIds,
                    ...inactiveAdminBranchIds.filter(
                        (branchId) => !params.branchIds.includes(branchId),
                    ),
                ]
                : params.branchIds;
            const branchIdsRequiringActiveValidation = effectiveBranchIds.filter(
                (branchId) => !allowedInactiveBranchIdSet.has(branchId),
            );
            if (branchIdsRequiringActiveValidation.length === 0) {
                throw new BadRequestException(
                    this.branchSelectionProblem("활성 지점을 한 개 이상 선택해 주세요."),
                );
            }
            const activeBranches = await tx.branch.findMany({
                where: {
                    id: { in: branchIdsRequiringActiveValidation },
                    isActive: true,
                },
                select: { id: true },
            });
            if (activeBranches.length !== branchIdsRequiringActiveValidation.length) {
                throw new BadRequestException(this.branchSelectionProblem());
            }

            const effectiveBranchIdSet = new Set(effectiveBranchIds);
            const adminBranchIdSet = new Set(target.adminBranches.map((branch) => branch.id));
            const membershipSetMatches = currentBranchIds.length === effectiveBranchIds.length
                && currentBranchIds.every(
                    (branchId) => effectiveBranchIdSet.has(branchId),
                );
            const membershipRolesMatch = !isAccountAssignmentRoleDemotion(target.role, params.role)
                || target.userBranches.every((membership) =>
                    getRetainedMembershipRole(membership.role, target.role, params.role)
                    === membership.role,
                );
            if (
                target.role === params.role
                && membershipSetMatches
                && membershipRolesMatch
            ) {
                return {
                    id: target.id,
                    name: target.name,
                    email: target.email,
                    role: target.role,
                    approvalStatus: target.approvalStatus,
                    approvedAt: target.approvedAt,
                    approvedBy: target.approvedBy,
                    requestedRole: target.requestedRole,
                    tokenVersion: target.tokenVersion,
                };
            }

            if (target.role === "admin" && params.role !== "admin") {
                await tx.branch.updateMany({
                    where: { adminId: id },
                    data: { adminId: null },
                });
            }

            const updatedUser = await tx.user.update({
                where: { id },
                data: {
                    role: params.role,
                    tokenVersion: { increment: 1 },
                },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    role: true,
                    approvalStatus: true,
                    approvedAt: true,
                    approvedBy: true,
                    requestedRole: true,
                    tokenVersion: true,
                },
            });

            await tx.user_branch.deleteMany({
                where: {
                    userId: id,
                    branchId: { notIn: effectiveBranchIds },
                },
            });
            for (const branchId of effectiveBranchIds) {
                const currentMembershipRole = currentMembershipRoleByBranchId.get(branchId);
                const membershipRole = params.role === "admin" && adminBranchIdSet.has(branchId)
                    ? "admin"
                    : getRetainedMembershipRole(
                        currentMembershipRole,
                        target.role,
                        params.role,
                    );
                await tx.user_branch.upsert({
                    where: {
                        userId_branchId: { userId: id, branchId },
                    },
                    update: { role: membershipRole },
                    create: {
                        userId: id,
                        branchId,
                        role: membershipRole,
                    },
                });
            }

            await tx.auth_session.updateMany({
                where: { userId: id, revokedAt: null },
                data: {
                    revokedAt: new Date(),
                    revokedReason: "account_assignment_changed",
                },
            });

            await this.appendAudit(tx, params.actor ?? currentAdminAuditActor(), {
                action: "user.account_assignment.updated",
                targetType: "user",
                targetId: id,
                before: {
                    id,
                    role: target.role,
                    branchIds: currentBranchIds,
                },
                after: {
                    id,
                    role: params.role,
                    branchIds: effectiveBranchIds,
                },
            });

            return updatedUser;
        }, {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });

        for (
            let attempt = 1;
            attempt <= MAX_ACCOUNT_ASSIGNMENT_TRANSACTION_ATTEMPTS;
            attempt += 1
        ) {
            try {
                return await runTransaction();
            } catch (error) {
                if (!isTransactionConflict(error)) {
                    throw error;
                }
                if (attempt === MAX_ACCOUNT_ASSIGNMENT_TRANSACTION_ATTEMPTS) {
                    throw new ConflictException(
                        this.concurrentChangeProblem(),
                    );
                }
            }
        }

        throw new ConflictException(
            this.concurrentChangeProblem(),
        );
    }

    async findDirectory(params?: {
        branchId?: string,
        status?: string,
        includeUnassigned?: boolean,
        // The authenticated caller's current global role. Owner accounts (global role
        // "owner") are invisible to every caller who is not an owner; a missing role is
        // treated as a non-owner so a forgotten argument fails closed.
        callerRole?: string,
    }): Promise<UserDirectoryItem[]> {
        const where: Prisma.userWhereInput = {};

        if (params?.branchId) {
            const scopes: Prisma.userWhereInput[] = [
                { userBranches: { some: { branchId: params.branchId } } },
                { adminBranches: { some: { id: params.branchId } } },
            ];
            if (params.includeUnassigned) {
                // Pending sign-ups have no branch membership until an approver assigns one
                // (ApproveUserDto.branchId), so scoping them away would make approval impossible.
                scopes.push({ userBranches: { none: {} }, adminBranches: { none: {} } });
            }
            where.OR = scopes;
        }

        if (params?.status) {
            where.approvalStatus = params.status;
        }

        if (params?.callerRole !== "owner") {
            // `role` is nullable, and a bare `not: "owner"` would also drop role-less users
            // (SQL NULL), so the null case is spelled out. This covers owners reached through
            // adminBranches and owners who are plain members alike: both are users whose
            // global role is "owner".
            where.AND = [{ OR: [{ role: null }, { role: { not: "owner" } }] }];
        }

        const users = await this.prismaService.user.findMany({
            where: Object.keys(where).length > 0 ? where : undefined,
            orderBy: { createdAt: "desc" },
            select: {
                id: true,
                email: true,
                name: true,
                phone: true,
                birthDate: true,
                profileImage: true,
                role: true,
                createdAt: true,
                emailVerified: true,
                authProvider: true,
                approvalStatus: true,
                requestedRole: true,
                smsAutomationEnabled: true,
                userBranches: {
                    orderBy: { joinedAt: "asc" },
                    select: {
                        role: true,
                        branch: {
                            select: {
                                id: true,
                                name: true,
                            },
                        },
                    },
                },
            },
        });

        return users.map((user) => {
            const branches = user.userBranches.map((membership) => ({
                id: membership.branch.id,
                name: membership.branch.name,
                role: user.role === "owner" ? "owner" : membership.role ?? null,
            }));

            return {
                id: user.id,
                email: user.email,
                name: user.name,
                phone: user.phone,
                birthDate: user.birthDate,
                profileImage: user.profileImage,
                role: user.role,
                createdAt: user.createdAt,
                emailVerified: user.emailVerified,
                authProvider: user.authProvider,
                approvalStatus: user.approvalStatus,
                requestedRole: user.requestedRole,
                smsAutomationEnabled: user.smsAutomationEnabled,
                branches,
            };
        });
    }

    async delete(id: string, branchId?: string, actor?: AdminAuditActor): Promise<void> {
        actor = actor ?? currentAdminAuditActor();
        if (!branchId) {
            await this.deleteGlobalUser(id, actor);
            return;
        }
        await this.deleteBranchMembership(id, branchId, actor);
    }

    private async updateGlobalUser(
        id: string,
        params: {
            name?: string;
            email?: string;
            profileImage?: string;
            role?: string | null;
            callerRole?: string;
        },
        actor: AdminAuditActor,
    ): Promise<UserEntity> {
        return runSerializableTransaction(this.prismaService, async (tx) => {
            await this.lockRow(tx, "user", id);
            const current = await tx.user.findUnique({ where: { id } });
            if (!current) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            if (params.role !== undefined && params.callerRole !== "owner") {
                throw new ForbiddenException(problemBody("ACCESS_DENIED", {
                    pointer: "/role",
                    code: "INVALID_VALUE",
                    detail: "역할 변경은 소유자만 할 수 있어요.",
                }));
            }
            if (params.role !== undefined && current.role === "owner") {
                throw new ForbiddenException(this.ownerRoleChangeProblem());
            }
            if (
                params.role !== undefined
                && params.role !== null
                && getAccountAssignmentRoleRank(params.role) === undefined
            ) {
                // Owner promotion is exclusive to the system-admin flow. Audit the rejected
                // attempt outside this transaction so the record survives the rollback that
                // throwing here triggers.
                await this.appendRejectedRoleGrantAudit(actor, id, current.role, params.role);
                throw new ForbiddenException(problemBody("ACCESS_DENIED", {
                    pointer: "/role",
                    code: "INVALID_VALUE",
                    detail: "오너 역할은 이 경로로 부여할 수 없어요.",
                }));
            }

            const roleChanged = params.role !== undefined && params.role !== current.role;
            const data: Prisma.userUpdateInput = {
                ...(params.name !== undefined ? { name: params.name } : {}),
                ...(params.email !== undefined ? { email: Email.normalize(params.email) } : {}),
                ...(params.profileImage !== undefined ? { profileImage: params.profileImage } : {}),
                ...(params.role !== undefined ? { role: params.role } : {}),
                ...(roleChanged ? { tokenVersion: { increment: 1 } } : {}),
            };
            const updated = await tx.user.update({ where: { id }, data });

            if (roleChanged && current.role === "admin" && params.role !== "admin") {
                const adminBranches = await tx.branch.findMany({
                    where: { adminId: id },
                    select: { id: true },
                });
                if (adminBranches.length > 0) {
                    const branchIds = adminBranches.map((branch) => branch.id);
                    await tx.branch.updateMany({
                        where: { id: { in: branchIds }, adminId: id },
                        data: { adminId: null },
                    });
                    await tx.user_branch.updateMany({
                        where: { userId: id, branchId: { in: branchIds }, role: "admin" },
                        data: { role: params.role === "manager" ? "manager" : "user" },
                    });
                }
                await tx.auth_session.updateMany({
                    where: { userId: id, revokedAt: null },
                    data: { revokedAt: new Date(), revokedReason: "role_changed" },
                });
            }

            if (roleChanged) {
                await this.appendAudit(tx, actor ?? currentAdminAuditActor(), {
                    action: "user.role_change",
                    targetType: "user",
                    targetId: id,
                    before: current.role,
                    after: updated.role,
                });
            } else {
                await this.appendAudit(tx, actor ?? currentAdminAuditActor(), {
                    action: "user.profile.updated",
                    targetType: "user",
                    targetId: id,
                    before: { id, role: current.role, name: current.name, profileImage: current.profileImage },
                    after: { id, role: updated.role, name: updated.name, profileImage: updated.profileImage },
                });
            }
            return UserMapper.toDomain(updated);
        });
    }

    private async updateBranchMembership(
        id: string,
        branchId: string,
        branchRole: string,
        actor?: AdminAuditActor,
    ): Promise<UserEntity> {
        return runSerializableTransaction(this.prismaService, async (tx) => {
            await this.lockRow(tx, "branch", branchId);
            const branch = await tx.branch.findUnique({ where: { id: branchId }, select: { adminId: true } });
            if (!branch) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            // 권한-04: the caller's authority is read again here, inside the write
            // transaction, so a caller demoted a moment ago cannot complete a change.
            const caller = await this.readBranchCaller(tx, actor, branchId);
            const current = await tx.user.findUnique({ where: { id } });
            if (!current) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            if (current.role === "owner" && !caller.isOwner) {
                // Owner targets stay hidden behind a 404 for non-owner callers.
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }

            const membership = await tx.user_branch.findUnique({
                where: { userId_branchId: { userId: id, branchId } },
            });
            if (!caller.isOwner) {
                if (!membership && branch.adminId !== id) {
                    throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
                }
                this.assertDelegatedBranchChange(caller, {
                    targetId: id,
                    targetGlobalRole: current.role,
                    targetApprovalStatus: current.approvalStatus,
                    targetMembershipRole: membership?.role,
                    branchAdminId: branch.adminId,
                    requestedRole: branchRole,
                });
            }
            if (current.role === "owner" && branchRole !== "admin") {
                throw new ConflictException(this.ownerRoleChangeProblem());
            }
            if (branch.adminId === id && branchRole !== "admin") {
                throw new ConflictException(this.branchAdminProblem());
            }

            if (!membership && branch.adminId !== id) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            const beforeRole = membership?.role ?? null;
            if (membership || branch.adminId !== id) {
                const updatedMembership = await tx.user_branch.updateMany({
                    where: { userId: id, branchId },
                    data: { role: branchRole },
                });
                if (updatedMembership.count !== 1) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            } else {
                await tx.user_branch.upsert({
                    where: { userId_branchId: { userId: id, branchId } },
                    create: { userId: id, branchId, role: branchRole },
                    update: { role: branchRole },
                });
            }
            const persisted = await tx.user.findUnique({ where: { id } });
            if (!persisted) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            await this.appendAudit(tx, actor ?? currentAdminAuditActor(), {
                action: "user.membership_role.updated",
                branchId,
                targetType: "user_branch",
                targetId: `${id}:${branchId}`,
                before: { userId: id, branchId, role: beforeRole, adminId: branch.adminId },
                after: { userId: id, branchId, role: branchRole, adminId: branch.adminId },
            });
            return UserMapper.toDomain(persisted);
        });
    }

    /**
     * Reads the caller's CURRENT authority inside the transaction: the global role for an
     * owner, otherwise the caller's membership role in this branch. Nothing the controller
     * or token carried is trusted. A missing caller id, a vanished account or membership,
     * or a branch role below manager all refuse with 403 before anything is written.
     */
    private async readBranchCaller(
        tx: Prisma.TransactionClient,
        actor: AdminAuditActor | undefined,
        branchId: string,
    ): Promise<BranchCaller> {
        const callerId = (actor ?? currentAdminAuditActor())?.userId;
        if (!callerId) {
            throw new ForbiddenException(codeOnlyProblemBody("ACCESS_DENIED"));
        }
        const caller = await tx.user.findUnique({ where: { id: callerId }, select: { role: true } });
        if (!caller) {
            throw new ForbiddenException(codeOnlyProblemBody("ACCESS_DENIED"));
        }
        if (caller.role === "owner") {
            return { isOwner: true };
        }
        const callerMembership = await tx.user_branch.findUnique({
            where: { userId_branchId: { userId: callerId, branchId } },
            select: { role: true },
        });
        const rank = callerMembership ? getBranchDelegationRank(callerMembership.role) : undefined;
        if (rank === undefined || rank < 1) {
            throw new ForbiddenException(this.delegationDeniedProblem());
        }
        return { isOwner: false, userId: callerId, rank };
    }

    /**
     * The one rank rule behind changing and removing a branch member: the caller's branch
     * role must rank strictly above BOTH the target's current role and (for a change) the
     * requested role, and a non-owner never acts on their own membership. The target's rank
     * is the highest of its role in this branch and its global role; the branch's appointed
     * 지점장 ranks as admin. Runs before the branch-admin 409s so a non-owner is answered with
     * 403 rather than a conflict that describes the branch.
     */
    private assertDelegatedBranchChange(
        caller: Extract<BranchCaller, { isOwner: false }>,
        target: {
            targetId: string;
            targetGlobalRole: string | null | undefined;
            targetApprovalStatus: string | null | undefined;
            targetMembershipRole: string | null | undefined;
            branchAdminId: string | null;
            requestedRole?: string;
        },
    ): void {
        if (caller.userId === target.targetId) {
            throw new ForbiddenException(this.delegationDeniedProblem());
        }
        const membershipRank = getBranchDelegationRank(target.targetMembershipRole);
        const globalRank = getBranchDelegationRank(target.targetGlobalRole);
        if (membershipRank === undefined || globalRank === undefined) {
            throw new ForbiddenException(this.delegationDeniedProblem());
        }
        const targetRank = Math.max(
            membershipRank,
            globalRank,
            target.branchAdminId === target.targetId ? BRANCH_DELEGATION_ROLE_RANK.get("admin")! : 0,
        );
        if (targetRank >= caller.rank) {
            throw new ForbiddenException(this.delegationDeniedProblem());
        }
        if (target.requestedRole !== undefined) {
            const requestedRank = BRANCH_DELEGATION_ROLE_RANK.get(target.requestedRole);
            if (requestedRank === undefined || requestedRank >= caller.rank) {
                throw new ForbiddenException(this.delegationDeniedProblem());
            }
        }
        if (target.targetApprovalStatus !== "approved") {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/id",
                code: "INVALID_VALUE",
                detail: "승인된 계정만 수정할 수 있어요.",
            }));
        }
    }

    /**
     * The owner-only global paths (approve, reject, account assignment) stay owner-only, but
     * the caller's global role is read again inside the transaction, so an owner demoted a
     * moment ago cannot complete the write.
     */
    private async assertCallerStillOwner(
        tx: Prisma.TransactionClient,
        callerId: string | null | undefined,
    ): Promise<void> {
        if (!callerId) {
            throw new ForbiddenException(codeOnlyProblemBody("ACCESS_DENIED"));
        }
        const caller = await tx.user.findUnique({ where: { id: callerId }, select: { role: true } });
        if (caller?.role !== "owner") {
            throw new ForbiddenException(codeOnlyProblemBody("ACCESS_DENIED"));
        }
    }

    /** 403 body: the caller's branch role does not outrank the target or the requested role. */
    private delegationDeniedProblem() {
        return problemBody("ACCESS_DENIED", {
            pointer: "/role",
            code: "INVALID_VALUE",
            detail: "내 역할보다 낮은 역할의 계정만 지정하거나 해제할 수 있어요.",
        });
    }

    private async deleteGlobalUser(id: string, actor?: AdminAuditActor): Promise<void> {
        await runSerializableTransaction(this.prismaService, async (tx) => {
            let target = await tx.user.findUnique({
                where: { id },
                select: { id: true, role: true, approvalStatus: true, adminBranches: { select: { id: true } } },
            });
            if (!target) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            if (target.role === "owner") {
                const effectiveActor = actor ?? currentAdminAuditActor();
                if (!effectiveActor?.userId || effectiveActor.userId === id) {
                    throw new ConflictException(
                        problemBody("REQUEST_CONFLICT", {
                            pointer: "/id",
                            code: "INVALID_VALUE",
                            detail: "글로벌 소유자 계정은 독립적으로 인증된 successor를 통해서만 삭제할 수 있어요.",
                        }),
                    );
                }
                const owners = await tx.user.findMany({
                    where: { role: "owner" },
                    select: { id: true },
                });
                // Lock every owner in deterministic order so concurrent deletes
                // cannot both observe a two-owner world and leave zero owners.
                for (const owner of owners.map(({ id: ownerId }) => ownerId).sort()) {
                    await this.lockRow(tx, "user", owner);
                }
                target = await tx.user.findUnique({
                    where: { id },
                    select: { id: true, role: true, approvalStatus: true, adminBranches: { select: { id: true } } },
                });
                if (!target) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
                const lockedOwners = await tx.user.findMany({
                    where: { role: "owner" },
                    select: { id: true },
                });
                if (lockedOwners.length <= 1) {
                    throw new ConflictException(
                        problemBody("REQUEST_CONFLICT", {
                            pointer: "/id",
                            code: "INVALID_VALUE",
                            detail: "마지막 글로벌 소유자는 삭제할 수 없어요. 먼저 승인된 successor를 지정해 주세요.",
                        }),
                    );
                }
                if (target.adminBranches.length > 0) {
                    throw new ConflictException(this.branchAdminProblem());
                }
            } else {
                await this.lockRow(tx, "user", id);
            }
            await this.appendAudit(tx, actor ?? currentAdminAuditActor(), {
                action: "user.deleted",
                targetType: "user",
                targetId: id,
                before: { id, role: target.role, approvalStatus: target.approvalStatus, adminBranchCount: target.adminBranches.length },
                after: null,
            });
            await tx.user.delete({ where: { id } });
        });
    }

    private async deleteBranchMembership(
        id: string,
        branchId: string,
        actor?: AdminAuditActor,
    ): Promise<void> {
        await runSerializableTransaction(this.prismaService, async (tx) => {
            await this.lockRow(tx, "branch", branchId);
            const branch = await tx.branch.findUnique({
                where: { id: branchId },
                select: { adminId: true, isActive: true },
            });
            if (!branch) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            // 권한-04: same in-transaction caller re-read and rank rule as a role change.
            const caller = await this.readBranchCaller(tx, actor, branchId);
            // The branch must still be active when the delete runs, not only when the guard
            // admitted the request. Checked after the caller re-read so a caller who lost
            // authority still gets 403, and before any target lookup or write.
            if (branch.isActive !== true) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            if (!caller.isOwner) {
                const target = await tx.user.findUnique({
                    where: { id },
                    select: { role: true, approvalStatus: true },
                });
                if (!target || target.role === "owner") {
                    throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
                }
                const targetMembership = await tx.user_branch.findUnique({
                    where: { userId_branchId: { userId: id, branchId } },
                    select: { role: true },
                });
                if (!targetMembership && branch.adminId !== id) {
                    throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
                }
                this.assertDelegatedBranchChange(caller, {
                    targetId: id,
                    targetGlobalRole: target.role,
                    targetApprovalStatus: target.approvalStatus,
                    targetMembershipRole: targetMembership?.role,
                    branchAdminId: branch.adminId,
                });
            }
            if (branch.adminId === id) {
                throw new ConflictException(this.branchAdminProblem());
            }
            const deleted = await tx.user_branch.deleteMany({ where: { userId: id, branchId } });
            if (deleted.count !== 1) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            await tx.auth_session.updateMany({
                where: { userId: id, revokedAt: null },
                data: { revokedAt: new Date(), revokedReason: "membership_deleted" },
            });
            await this.appendAudit(tx, actor ?? currentAdminAuditActor(), {
                action: "user.membership.deleted",
                branchId,
                targetType: "user_branch",
                targetId: `${id}:${branchId}`,
                before: { userId: id, branchId, adminId: branch.adminId },
                after: null,
            });
        });
    }

    private async lockRow(
        tx: Prisma.TransactionClient,
        table: "branch" | "user",
        id: string,
    ): Promise<void> {
        if (typeof tx.$queryRaw !== "function") return;
        const query = table === "branch"
            ? Prisma.sql`SELECT "id" FROM "branch" WHERE "id" = ${id}::uuid FOR UPDATE`
            : Prisma.sql`SELECT "id" FROM "user" WHERE "id" = ${id}::uuid FOR UPDATE`;
        await tx.$queryRaw(query);
    }

    /** 400 body for a rejected branch selection, pointed at the offending list. */
    private branchSelectionProblem(
        detail = "선택한 지점을 찾을 수 없어요. 지점 목록을 다시 확인해 주세요.",
        pointer = "/branchIds",
    ) {
        return problemBody("VALIDATION_FAILED", {
            pointer,
            code: "INVALID_VALUE",
            detail,
        });
    }

    private ownerRoleChangeProblem() {
        return problemBody("ACCESS_DENIED", {
            pointer: "/role",
            code: "INVALID_VALUE",
            detail: "오너 계정의 역할은 변경할 수 없어요.",
        });
    }

    private branchAdminProblem() {
        return problemBody("REQUEST_CONFLICT", {
            pointer: "/branchIds",
            code: "INVALID_VALUE",
            detail: "지점장 지정을 먼저 다른 승인된 계정으로 넘겨 주세요.",
        });
    }

    private staleAccountProblem() {
        return problemBody("REQUEST_CONFLICT", {
            pointer: "/expectedBranchIds",
            code: "INVALID_VALUE",
            detail: "계정 정보가 변경되었어요. 새로고침 후 다시 시도해 주세요.",
        });
    }

    private concurrentChangeProblem() {
        return problemBody("REQUEST_CONFLICT", {
            pointer: "/id",
            code: "INVALID_VALUE",
            detail: "계정 정보가 동시에 변경되었어요. 최신 정보를 확인한 뒤 다시 시도해 주세요.",
        });
    }

    private async appendAudit(
        tx: Prisma.TransactionClient,
        actor: AdminAuditActor | undefined,
        event: Omit<Parameters<AdminAuditEventWriter["append"]>[1], "actor" | "outcome" | "source">,
    ): Promise<void> {
        if (!this.auditWriter) {
            // Internal audit-wiring invariant, not a client-facing failure: it
            // stays a plain Error so the boundary remaps it to INTERNAL_ERROR.
            if (actor) throw new Error("Admin audit writer is required for audited user mutations");
            return;
        }
        if (!actor?.userId) {
            throw new Error("Authenticated actor is required for audited user mutations");
        }
        await this.auditWriter.append(tx, { ...event, actor: actor ?? null, outcome: "success", source: "backend" });
    }

    /**
     * Best-effort audit for a rejected owner-grant attempt. Writes through the plain
     * (non-transactional) Prisma client so the record survives even though the caller
     * throws right after this resolves, which rolls back the enclosing $transaction.
     * A failure here must never mask the ForbiddenException the caller is about to throw.
     */
    private async appendRejectedRoleGrantAudit(
        actor: AdminAuditActor,
        targetId: string,
        beforeRole: string | null,
        attemptedRole: string,
    ): Promise<void> {
        if (!this.auditWriter) {
            return;
        }
        try {
            await this.auditWriter.append(this.prismaService, {
                actor,
                action: "user.role_change",
                targetType: "user",
                targetId,
                before: beforeRole,
                after: attemptedRole,
                outcome: "rejected",
                reason: "owner 역할은 이 경로로 부여할 수 없습니다.",
                source: "backend",
            });
        } catch {
            // Best-effort: an audit-write failure must not mask the ForbiddenException.
        }
    }

    approve(
        id: string,
        params: {
            role: string;
            approvedBy: string;
            branchId: string;
            adminBranchId?: string;
            /** Omitted leaves the stored value (column default true for a fresh sign-up). */
            smsAutomationEnabled?: boolean;
            actor?: AdminAuditActor;
        },
    ): Promise<UserApprovalSummary> {
        return runTransactionWithConflictRetry(this.prismaService, async (tx) => {
            await this.assertCallerStillOwner(tx, params.approvedBy);
            await this.lockRow(tx, "user", id);
            const target = await tx.user.findUnique({
                where: { id },
                select: { id: true, role: true, approvalStatus: true },
            });
            if (!target) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            if (target.id === params.approvedBy || target.id === params.actor?.userId) {
                throw new ForbiddenException(this.selfApprovalProblem());
            }
            if (target.role === "owner") {
                throw new ForbiddenException(this.ownerApprovalProblem());
            }

            // 지점장 지정은 먼저 명시적으로 넘겨야 해요. 승인으로 지점장을 강등하지 않아요.
            // admin is the only branch-admin-capable role accepted by ApproveUserDto.
            if (params.role !== "admin") {
                const adminBranch = await tx.branch.findFirst({ where: { adminId: id }, select: { id: true } });
                if (adminBranch) {
                    throw new ConflictException(this.branchAdminProblem());
                }
            }

            const branch = await tx.branch.findUnique({
                where: { id: params.branchId },
                select: { id: true },
            });
            if (!branch) {
                throw new BadRequestException(this.branchSelectionProblem("유효하지 않은 지점이에요.", "/branchId"));
            }

            if (params.role === "admin") {
                if (!params.adminBranchId) {
                    throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                        pointer: "/adminBranchId",
                        code: "REQUIRED",
                        detail: "지점장 승인에는 임명할 지점이 필요해요.",
                    }));
                }

                await this.lockRow(tx, "branch", params.adminBranchId);

                const adminBranch = await tx.branch.findUnique({
                    where: { id: params.adminBranchId },
                    select: { id: true, adminId: true },
                });
                if (!adminBranch) {
                    throw new BadRequestException(this.branchSelectionProblem("유효하지 않은 지점이에요.", "/adminBranchId"));
                }
                if (adminBranch.adminId) {
                    throw new ConflictException(problemBody("REQUEST_CONFLICT", {
                        pointer: "/adminBranchId",
                        code: "INVALID_VALUE",
                        detail: "이미 지점장이 있는 지점이에요.",
                    }));
                }
            }

            const user = await tx.user.update({
                where: { id },
                data: {
                    approvalStatus: "approved",
                    approvedAt: new Date(),
                    approvedBy: params.approvedBy,
                    role: params.role,
                    tokenVersion: { increment: 1 },
                    ...(params.smsAutomationEnabled !== undefined
                        ? { smsAutomationEnabled: params.smsAutomationEnabled }
                        : {}),
                },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    role: true,
                    approvalStatus: true,
                    approvedAt: true,
                    approvedBy: true,
                    requestedRole: true,
                    tokenVersion: true,
                    smsAutomationEnabled: true,
                },
            });

            await tx.user_branch.deleteMany({
                where: {
                    userId: id,
                    role: null,
                    branchId: { not: params.branchId },
                },
            });
            await tx.user_branch.upsert({
                where: {
                    userId_branchId: { userId: id, branchId: params.branchId },
                },
                update: { role: params.role },
                create: {
                    userId: id,
                    branchId: params.branchId,
                    role: params.role,
                },
            });
            if (params.role === "admin" && params.adminBranchId) {
                await tx.branch.update({
                    where: { id: params.adminBranchId },
                    data: { adminId: id },
                });
                await tx.user_branch.upsert({
                    where: {
                        userId_branchId: { userId: id, branchId: params.adminBranchId },
                    },
                    update: { role: "admin" },
                    create: {
                        userId: id,
                        branchId: params.adminBranchId,
                        role: "admin",
                    },
                });
            }

            await tx.auth_session.updateMany({
                where: { userId: id, revokedAt: null },
                data: {
                    revokedAt: new Date(),
                    revokedReason: "approval_changed",
                },
            });

            // adminBranchId is only validated for the admin role; for any other role it is
            // ignored above, so it must not reach the audit row either.
            const assignedAdminBranchId = params.role === "admin" ? params.adminBranchId : undefined;
            await this.appendAudit(tx, params.actor ?? currentAdminAuditActor(), {
                action: assignedAdminBranchId
                    ? "branch.owner_assigned"
                    : "user.approved",
                branchId: assignedAdminBranchId ?? params.branchId,
                targetType: "user",
                targetId: id,
                before: { id, role: target.role, approvalStatus: target.approvalStatus },
                after: {
                    id,
                    role: user.role,
                    approvalStatus: user.approvalStatus,
                    adminBranchId: assignedAdminBranchId ?? null,
                },
            });

            return user;
        });
    }

    /**
     * Toggles whether automatic SMS may be sent to this user. Same authority as
     * approval: the caller must still be a global owner when the write runs.
     */
    setSmsAutomationEnabled(id: string, enabled: boolean, callerId: string): Promise<UserEntity> {
        return this.prismaService.$transaction(async (tx) => {
            await this.assertCallerStillOwner(tx, callerId);
            await this.lockRow(tx, "user", id);
            const current = await tx.user.findUnique({
                where: { id },
                select: { id: true, smsAutomationEnabled: true },
            });
            if (!current) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            const updated = await tx.user.update({
                where: { id },
                data: { smsAutomationEnabled: enabled },
            });
            await this.appendAudit(tx, currentAdminAuditActor() ?? { userId: callerId, globalRole: "owner" }, {
                action: "user.sms_automation.updated",
                targetType: "user",
                targetId: id,
                before: { id, smsAutomationEnabled: current.smsAutomationEnabled },
                after: { id, smsAutomationEnabled: updated.smsAutomationEnabled },
            });
            return UserMapper.toDomain(updated);
        });
    }

    reject(id: string, actor?: AdminAuditActor): Promise<UserApprovalSummary> {
        return runTransactionWithConflictRetry(this.prismaService, async (tx) => {
            const effectiveActor = actor ?? currentAdminAuditActor();
            await this.assertCallerStillOwner(tx, effectiveActor?.userId);
            if (effectiveActor?.userId && effectiveActor.userId === id) {
                throw new ForbiddenException(this.selfRejectionProblem());
            }

            await this.lockRow(tx, "user", id);

            const target = await tx.user.findUnique({
                where: { id },
                select: { id: true, role: true, approvalStatus: true },
            });
            if (!target) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            if (target.role === "owner") {
                throw new ForbiddenException(this.ownerRejectionProblem());
            }

            const removedMemberships = await tx.user_branch.findMany({
                where: { userId: id },
                select: { branchId: true, role: true, joinedAt: true },
            });
            const adminBranches = await tx.branch.findMany({
                where: { adminId: id },
                select: { id: true },
            });

            const user = await tx.user.update({
                where: { id },
                data: {
                    approvalStatus: "rejected",
                    tokenVersion: { increment: 1 },
                },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    role: true,
                    approvalStatus: true,
                    approvedAt: true,
                    approvedBy: true,
                    requestedRole: true,
                    tokenVersion: true,
                },
            });

            await tx.user_branch.deleteMany({ where: { userId: id } });

            await tx.branch.updateMany({
                where: { adminId: id },
                data: { adminId: null },
            });

            await tx.auth_session.updateMany({
                where: { userId: id, revokedAt: null },
                data: {
                    revokedAt: new Date(),
                    revokedReason: "approval_rejected",
                },
            });
            await this.appendAudit(tx, effectiveActor, {
                action: "user.rejected",
                targetType: "user",
                targetId: id,
                before: {
                    id,
                    approvalStatus: target.approvalStatus,
                    role: target.role,
                    memberships: removedMemberships.map((membership) => ({
                        branchId: membership.branchId,
                        role: membership.role,
                    })),
                    adminBranchIds: adminBranches.map((branch) => branch.id),
                },
                after: {
                    id,
                    approvalStatus: "rejected",
                    removedBranchIds: removedMemberships.map((membership) => membership.branchId),
                    clearedAdminBranchIds: adminBranches.map((branch) => branch.id),
                },
            });
            return user;
        });
    }

    /** 403 body: an actor may not approve their own admission. */
    private selfApprovalProblem() {
        return problemBody("ACCESS_DENIED", {
            pointer: "/id",
            code: "INVALID_VALUE",
            detail: "본인 계정은 승인할 수 없어요.",
        });
    }

    /** 403 body: a global owner's admission may not be changed through approval. */
    private ownerApprovalProblem() {
        return problemBody("ACCESS_DENIED", {
            pointer: "/id",
            code: "INVALID_VALUE",
            detail: "오너 계정은 이 경로로 승인/역할을 바꿀 수 없어요.",
        });
    }

    /** 403 body: an actor may not reject their own admission. */
    private selfRejectionProblem() {
        return problemBody("ACCESS_DENIED", {
            pointer: "/id",
            code: "INVALID_VALUE",
            detail: "본인 계정은 거절할 수 없어요.",
        });
    }

    /** 403 body: a global owner's admission may not be rejected through this path. */
    private ownerRejectionProblem() {
        return problemBody("ACCESS_DENIED", {
            pointer: "/id",
            code: "INVALID_VALUE",
            detail: "오너 계정은 거절할 수 없어요.",
        });
    }
}

async function runSerializableTransaction<T>(
    prisma: PrismaService,
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
    return runTransactionWithConflictRetry(prisma, callback, Prisma.TransactionIsolationLevel.Serializable);
}

/** Retry only rolled-back database conflicts; admission keeps the database's default isolation. */
async function runTransactionWithConflictRetry<T>(
    prisma: PrismaService,
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
    isolationLevel?: Prisma.TransactionIsolationLevel,
): Promise<T> {
    for (let attempt = 1; attempt <= MAX_ACCOUNT_ASSIGNMENT_TRANSACTION_ATTEMPTS; attempt += 1) {
        try {
            return await prisma.$transaction(callback, isolationLevel ? { isolationLevel } : undefined);
        } catch (error) {
            if (!isTransactionConflict(error)) throw error;
        }
    }
    throw new ConflictException(problemBody("REQUEST_CONFLICT", {
        pointer: "/id",
        code: "INVALID_VALUE",
        detail: "계정 정보가 동시에 변경되었어요. 최신 정보를 확인한 뒤 다시 시도해 주세요.",
    }));
}
