import { PrismaService } from "infrastructure/database/prisma.service";
import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { DatabaseModule } from "infrastructure/database/database.module";
import { AligoModule } from "module/aligo.module";
import { MessageModule } from "module/message.module";
import { SystemTemplateModule } from "module/system-template.module";
import { SystemSettingModule } from "module/system-setting.module";
import { EformsignDocModule } from "module/eformsign-doc.module";
import { AdminServiceRecordController } from "interface/controllers/admin-service-record.controller";
import { AdminServiceRecordFormController } from "interface/controllers/admin-service-record-form.controller";
import { OWNER_RECORD_JSON_JWT_DECODER, OwnerRecordJsonBearerGuard, OwnerRecordJsonController } from "interface/controllers/owner-record-json.controller";
import { ServiceRecordEntryController } from "interface/controllers/service-record-entry.controller";
import { ServiceRecordPeriodMismatchService } from "application/services/service-record-period-mismatch.service";
import { AdminAuditEventWriter } from "application/services/admin-audit-event.service";
import { AdminServiceRecordService } from "application/services/admin-service-record.service";
import { AdminServiceRecordMissingSessionService } from "application/services/admin-service-record-missing-session.service";
import { AdminServiceRecordMissingSessionRepository } from "infrastructure/database/repositories/admin-service-record-missing-session.repository";
import { AdminServiceRecordEditService } from "application/services/admin-service-record-edit.service";
import { ServiceRecordFormService } from "application/services/service-record-form.service";
import { ServiceRecordCaseEventBus } from "application/services/service-record-case-event-bus.service";
import { ServiceRecordEntryService } from "application/services/service-record-entry.service";
import { ServiceRecordLinkBundleService } from "application/services/service-record-link-bundle.service";
import { createServiceRecordLinkBundleService, ServiceRecordTokenService } from "application/services/service-record-token.service";
import { ServiceRecordLinkGroupService } from "application/services/service-record-link-group.service";
import { ServiceRecordLinkService } from "application/services/service-record-link.service";
import { ServiceRecordReminderRuleService } from "application/services/service-record-reminder-rule.service";
import { ServiceRecordReminderService, ServiceRecordReminderUnitReader } from "application/services/service-record-reminder.service";
import { ServiceRecordReminderDeliveryEnricher } from "application/services/service-record-reminder-delivery-enricher.service";
import { ServiceRecordReminderSchedulerService } from "application/services/service-record-reminder-scheduler.service";
import { BRANCH_REPOSITORY } from "domain/repositories/branch.repository.interface";
import { SbBranchRepository } from "infrastructure/database/repositories/sb.branch.repository";
import { ServiceRecordGuard } from "infrastructure/auth/service-record.guard";
import { ServiceRecordEditAgentCapabilitiesProvider } from "application/usecases/service-record/service-record-edit-agent-capabilities.provider";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { ServiceRecordFinalizationSchedulerService } from "application/services/service-record-finalization-scheduler.service";
import { ServiceRecordLinkReconciliationService } from "application/services/service-record-link-reconciliation.service";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import { ServiceRecordSecurityEventService } from "application/services/service-record-security-event.service";
import { RateLimitGuard } from "infrastructure/auth/rate-limit.guard";
import { OwnerOrAdminGuard } from "infrastructure/auth/owner-or-admin.guard";
import { OwnerGuard } from "infrastructure/auth/owner.guard";
import { BranchManagerGuard } from "infrastructure/auth/branch-manager.guard";
import { SERVICE_RECORD_EDIT_REPOSITORY } from "domain/repositories/service-record-edit.repository.interface";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";
import { SERVICE_RECORD_FORM_SOURCE_REPOSITORY } from "domain/repositories/service-record-form-source.repository.interface";
import { ServiceRecordFormSourceRepository } from "infrastructure/database/repositories/service-record-form-source.repository";
import { ServiceRecordFormRenderer } from "infrastructure/pdf/service-record-form-renderer";
import { HolidayModule } from "./holiday.module";

/**
 * No-login daily service-record capture (BJJ-247).
 * Exports the token + link services so the assignment / replacement / termination
 * hooks (employee-schedule + client modules) can issue and revoke links.
 */
@Module({
    imports: [DatabaseModule, ConfigModule, AligoModule, MessageModule, SystemTemplateModule, SystemSettingModule, EformsignDocModule, HolidayModule],
    controllers: [ServiceRecordEntryController, AdminServiceRecordController, OwnerRecordJsonController, AdminServiceRecordFormController],
    providers: [
        AdminAuditEventWriter,
        AdminServiceRecordService,
        AdminServiceRecordEditService,
        AdminServiceRecordMissingSessionService,
        AdminServiceRecordMissingSessionRepository,
        ServiceRecordCaseEventBus,
        ServiceRecordEntryService,
        ServiceRecordTokenService,
        {
            provide: ServiceRecordLinkBundleService,
            useFactory: createServiceRecordLinkBundleService,
            inject: [PrismaService, ServiceRecordSecurityEventService],
        },
        ServiceRecordLinkService,
        ServiceRecordLinkGroupService,
        ServiceRecordReminderRuleService,
        ServiceRecordReminderUnitReader,
        ServiceRecordReminderService,
        ServiceRecordReminderDeliveryEnricher,
        ServiceRecordReminderSchedulerService,
        { provide: BRANCH_REPOSITORY, useClass: SbBranchRepository },
        ServiceRecordLifecycleService,
        ServiceRecordFinalizationSchedulerService,
        ServiceRecordLinkReconciliationService,
        MessageAutomationIntentService,
        ServiceRecordSecurityEventService,
        RateLimitGuard,
        OwnerOrAdminGuard,
        BranchManagerGuard,
        OwnerGuard,
        OwnerRecordJsonBearerGuard,
        {
            provide: OWNER_RECORD_JSON_JWT_DECODER,
            // Keep this decoder out of application-wide JwtService lookups.
            useFactory: (): Pick<JwtService, "decode"> => {
                const jwt = new JwtService();
                return { decode: jwt.decode.bind(jwt) };
            },
        },
        ServiceRecordGuard,
        ServiceRecordEditAgentCapabilitiesProvider,
        { provide: SERVICE_RECORD_EDIT_REPOSITORY, useClass: ServiceRecordEditRepository },
        ServiceRecordPeriodMismatchService,
        { provide: SERVICE_RECORD_FORM_SOURCE_REPOSITORY, useClass: ServiceRecordFormSourceRepository },
        ServiceRecordFormService,
        ServiceRecordFormRenderer,
    ],
    exports: [
        AdminAuditEventWriter,
        ServiceRecordTokenService,
        ServiceRecordLinkBundleService,
        ServiceRecordLinkService,
        ServiceRecordReminderRuleService,
        ServiceRecordLifecycleService,
        MessageAutomationIntentService,
        SERVICE_RECORD_EDIT_REPOSITORY,
    ],
})
export class ServiceRecordEntryModule {}
