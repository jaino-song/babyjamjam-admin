import { Inject, Injectable } from "@nestjs/common";
import {
    CLIENT_REPOSITORY,
    type ClientListPage,
    ClientListTab,
    IClientRepository,
} from "domain/repositories/client.repository.interface";

@Injectable()
export class ListClientsPaginatedUsecase {
    constructor(
        @Inject(CLIENT_REPOSITORY)
        private readonly clientRepository: IClientRepository,
    ) {}

    execute(
        branchid: string,
        page: number,
        limit: number,
        search?: string,
        tab?: ClientListTab,
        now?: Date,
        clientIds?: readonly number[],
    ): Promise<ClientListPage> {
        return this.clientRepository.findAllPaginated(branchid, page, limit, search, tab, now, clientIds);
    }
}
