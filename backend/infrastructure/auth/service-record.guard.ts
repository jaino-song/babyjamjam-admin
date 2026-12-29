import {
    Injectable,
    CanActivate,
    ExecutionContext,
    UnauthorizedException,
    SetMetadata,
} from "@nestjs/common";
import { Request } from "express";
import { SERVICE_RECORD_CASE_ID_HEADER, SERVICE_RECORD_LINK_HEADER } from "@babyjamjam/shared/types/service-record";
import { BUNDLE_ACCESS_TOKEN_PREFIX, bundleCaseId } from "application/policies/service-record-link-bundle.policy";
import { tenantContextStore } from "infrastructure/tenant/tenant-context.store";
import {
    ServiceRecordTokenService,
    ServiceRecordTokenContext,
} from "application/services/service-record-token.service";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";

const COLLECTION_ACCESS = Symbol("serviceRecordCollectionAccess");
export const ServiceRecordCollectionAccess = () => SetMetadata(COLLECTION_ACCESS, true);

const CASE_HEADER = SERVICE_RECORD_CASE_ID_HEADER.toLowerCase();
const LINK_HEADER = SERVICE_RECORD_LINK_HEADER.toLowerCase();

export type ServiceRecordRequest = Request & {
    serviceRecordContext: ServiceRecordTokenContext;
    serviceRecordContexts: ServiceRecordTokenContext[];
};

function authRequired(): never {
    throw new UnauthorizedException(codeOnlyProblemBody("AUTH_REQUIRED"));
}

/**
 * DB-backed bearer guard for the no-login service-record data endpoints (BJJ-247).
 * Resolves the access token minted by the phone challenge and binds linked
 * requests to the issued link. Case routes use a single resolved assignment.
 */
@Injectable()
export class ServiceRecordGuard implements CanActivate {
    constructor(private readonly tokenService: ServiceRecordTokenService) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest<ServiceRecordRequest>();
        const { authorization, [CASE_HEADER]: caseId, [LINK_HEADER]: linkToken } = request.headers;
        const collection = Reflect.getMetadata(COLLECTION_ACCESS, context.getHandler()) === true;
        // Node can discard a second Authorization header. Reject duplicates before resolving access.
        if (["authorization", CASE_HEADER, LINK_HEADER].some((name) =>
            (request.headersDistinct?.[name]?.length ?? 0) > 1)) authRequired();
        const token = typeof authorization === "string"
            ? /^Bearer[ \t]+([A-Za-z0-9_-]{1,256})[ \t]*$/.exec(authorization)?.[1] : undefined;
        if (!token || (caseId !== undefined && (typeof caseId !== "string" || !bundleCaseId.safeParse(caseId).success))
            || (linkToken !== undefined && (typeof linkToken !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(linkToken)))) {
            authRequired();
        }

        const bundleAccess = token.startsWith(BUNDLE_ACCESS_TOKEN_PREFIX);
        let contexts: ServiceRecordTokenContext[];
        if (linkToken === undefined) {
            if (bundleAccess) authRequired();
            const resolved = await this.tokenService.resolveAccess(token);
            if (!resolved || resolved.bundle || (caseId !== undefined && resolved.serviceRecordCaseId !== caseId)) authRequired();
            contexts = [resolved];
        } else if (collection) {
            if (caseId !== undefined) authRequired();
            contexts = await this.tokenService.resolveAccessContexts(token, linkToken);
        } else {
            if (bundleAccess && caseId === undefined) authRequired();
            const resolved = await this.tokenService.resolveAccess(token, linkToken, caseId);
            contexts = resolved ? [resolved] : [];
        }

        const [selected] = contexts;
        if (!selected) authRequired();
        tenantContextStore.setBranchId(selected.branchId);
        request.serviceRecordContext = selected;
        request.serviceRecordContexts = contexts;
        return true;
    }
}
