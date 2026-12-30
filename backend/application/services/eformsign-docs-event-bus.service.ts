import { Injectable, Logger } from "@nestjs/common";
import { Observable, Subject } from "rxjs";

export interface EformsignDocsChangedEvent {
    branchId: string;
    documentId?: string;
    reason: string;
}

interface EformsignSnapshotInvalidation {
    branchId: string;
    generation: number;
}

@Injectable()
export class EformsignDocsEventBus {
    private readonly logger = new Logger(EformsignDocsEventBus.name);
    private readonly subject = new Subject<EformsignDocsChangedEvent>();
    private readonly snapshotInvalidations = new Subject<EformsignSnapshotInvalidation>();

    readonly events$: Observable<EformsignDocsChangedEvent> = this.subject.asObservable();
    // Process-local and non-replaying, like the explicit document events.
    readonly snapshotInvalidations$ = this.snapshotInvalidations.asObservable();

    emit(event: EformsignDocsChangedEvent): void {
        this.logger.debug(`emit ${event.reason} branch=${event.branchId} doc=${event.documentId ?? "-"}`);
        this.subject.next(event);
    }

    invalidateSnapshot(branchId: string, generation: number): void {
        if (!branchId?.trim()) return;
        this.snapshotInvalidations.next({ branchId, generation });
    }
}
