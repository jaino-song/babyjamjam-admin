import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import { IUserRepository, USER_REPOSITORY } from "domain/repositories/user.repository.interface";
import { UserEntity } from "domain/entities/user.entity";
import { Email } from "domain/value-objects/email.vo";

export type UpdateUserParams = {
    name?: string | null;
    email?: string | null;
    profileImage?: string | null;
    role?: string | null;
    branchRole?: string;
    callerRole?: string;
    branchId?: string;
};

/** Roles that may be granted through this path. Owner promotion is exclusive to the system-admin flow. */
const ASSIGNABLE_ROLES = new Set(["admin", "manager", "user"]);

@Injectable()
export class UpdateUserUsecase {
    constructor(
        @Inject(USER_REPOSITORY)
        private readonly userRepository: IUserRepository,
    ) {}

    async execute(id: string, updates: UpdateUserParams): Promise<UserEntity> {
        const user = updates.branchId
            ? await this.userRepository.findByIdInBranch(id, updates.branchId)
            : await this.userRepository.findById(id);
        if (!user) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }

        if (updates.branchId && user.role === "owner" && updates.callerRole !== "owner") {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }

        if (updates.name !== undefined) {
            user.name = updates.name;
        }
        if (updates.email !== undefined) {
            user.email = updates.email === null ? null : Email.normalize(updates.email);
        }
        if (updates.profileImage !== undefined) {
            user.profileImage = updates.profileImage;
        }
        if (updates.role !== undefined) {
            if (updates.callerRole !== "owner") {
                throw new ForbiddenException(problemBody("ACCESS_DENIED", {
                    pointer: "/role",
                    code: "INVALID_VALUE",
                    detail: "역할 변경은 소유자만 가능합니다.",
                }));
            }
            if (user.role === "owner") {
                throw new ForbiddenException(problemBody("ACCESS_DENIED", {
                    pointer: "/role",
                    code: "INVALID_VALUE",
                    detail: "오너 계정의 역할은 변경할 수 없습니다.",
                }));
            }
            if (updates.role !== null && !ASSIGNABLE_ROLES.has(updates.role)) {
                throw new ForbiddenException(problemBody("ACCESS_DENIED", {
                    pointer: "/role",
                    code: "INVALID_VALUE",
                    detail: "owner 역할은 이 경로로 부여할 수 없습니다.",
                }));
            }
            user.role = updates.role;
            const membershipRole = updates.role === "admin" || updates.role === "manager"
                ? updates.role
                : "user";
            await this.userRepository.clearBranchAdminAssignments(user.id, membershipRole);
        }

        if (updates.branchId) {
            const updated = await this.userRepository.updateInBranch(
                user,
                updates.branchId,
                updates.branchRole,
            );
            if (!updated) {
                throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            }
            return updated;
        }

        return this.userRepository.update(user);
    }
}
