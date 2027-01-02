import { Module } from "@nestjs/common";
import { ClientNoteService } from "application/services/client-note.service";
import {
    CreateClientUsecase,
    DeleteClientUsecase,
    FindClientByIdUsecase,
    GetClientDashboardSummaryUsecase,
    ListClientsUsecase,
    ListClientsPaginatedUsecase,
    SummarizeClientDocumentsUsecase,
    UpdateClientUsecase,
} from "application/usecases/client";
import { CLIENT_REPOSITORY } from "domain/repositories/client.repository.interface";
import { CLIENT_DASHBOARD_REPOSITORY } from "domain/repositories/client-dashboard.repository.interface";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";
import { PrismaClientDashboardRepository } from "infrastructure/database/repositories/prisma-client-dashboard.repository";
import { DatabaseModule } from "infrastructure/database/database.module";
import { ClientTerminationSettleStore } from "infrastructure/database/utils/client-termination-settle.store";
import { ClientService } from "application/services/client.service";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import { ClientTerminationSettleService } from "application/services/client-termination-settle.service";
import { ClientTerminationSettleSchedulerService } from "application/services/client-termination-settle-scheduler.service";
import { ServiceRecordEndDateChangeService } from "application/services/service-record-end-date-change.service";
import { ClientDueDateSchedulerService } from "application/services/client-due-date-scheduler.service";
import { ServiceRecordStartDateChangeService } from "application/services/service-record-start-date-change.service";
import { ClientController } from "interface/controllers/client.controller";
import { MessageModule } from "./message.module";
import { AligoModule } from "./aligo.module";
import { SystemSettingModule } from "./system-setting.module";
import { SystemTemplateModule } from "./system-template.module";
import { ServiceRecordEntryModule } from "./service-record-entry.module";
import { EformsignDocModule } from "./eformsign-doc.module";
import { ClientAgentCapabilitiesProvider } from "application/usecases/client/client-agent-capabilities.provider";
import { DashboardAgentCapabilitiesProvider } from "application/usecases/client/dashboard-agent-capabilities.provider";
import { ClientWriteAgentCapabilitiesProvider } from "application/usecases/client/client-write-agent-capabilities.provider";
import { VoucherPriceInfoModule } from "./voucher-price-info.module";
import { HolidayModule } from "./holiday.module";

@Module({
    imports: [
        DatabaseModule,
        MessageModule,
        AligoModule,
        SystemSettingModule,
        SystemTemplateModule,
        ServiceRecordEntryModule,
        EformsignDocModule,
        VoucherPriceInfoModule,
        HolidayModule,
    ],
    controllers: [ClientController],
    providers: [
        CreateClientUsecase,
        DeleteClientUsecase,
        FindClientByIdUsecase,
        GetClientDashboardSummaryUsecase,
        ListClientsUsecase,
        ListClientsPaginatedUsecase,
        SummarizeClientDocumentsUsecase,
        UpdateClientUsecase,
        ClientService,
        ClientNoteService,
        ClientEndDateChangeService,
        ClientTerminationSettleService,
        ClientTerminationSettleSchedulerService,
        ClientTerminationSettleStore,
        ServiceRecordEndDateChangeService,
        ServiceRecordStartDateChangeService,
        ClientDueDateSchedulerService,
        ClientAgentCapabilitiesProvider,
        DashboardAgentCapabilitiesProvider,
        ClientWriteAgentCapabilitiesProvider,
        {
            provide: CLIENT_REPOSITORY,
            useClass: SbClientRepository,
        },
        {
            provide: CLIENT_DASHBOARD_REPOSITORY,
            useClass: PrismaClientDashboardRepository,
        },
    ],
    exports: [ClientService, ClientEndDateChangeService],
})
export class ClientModule {}
