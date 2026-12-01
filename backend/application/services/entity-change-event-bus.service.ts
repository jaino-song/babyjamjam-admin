import { Injectable, Logger } from "@nestjs/common";
import { Observable, Subject } from "rxjs";

/** Closed set shared with the web/mobile clients; never widen it without updating both. */
export type EntityChangeKind =
    | "client"
    | "employee"
    | "document"
    | "message"
    | "service-record"
    | "inquiry"
    | "call"
    | "file"
    | "holiday"
    | "settings"
    | "notification";

export interface EntityChangeInput {
    /** `null` means "branch unknown / system scope": delivered to every subscriber. */
    branchId: string | null;
    kind: EntityChangeKind;
}

export interface EntityChangedEvent {
    branchId: string | null;
    entities: EntityChangeKind[];
}

/**
 * The normal window coalesces writes into one hint per key. A sustained publishing streak uses the
 * longer window to keep clients from refetching once per second. The Prisma extension holds a
 * transaction's hints until it commits.
 */
export const ENTITY_CHANGE_COALESCE_MS = 300;
export const ENTITY_CHANGE_BURST_STREAK = 8;
export const ENTITY_CHANGE_BURST_GAP_MS = 2_000;
export const ENTITY_CHANGE_BURST_WINDOW_MS = 5_000;

interface PendingBatch {
    branchId: string | null;
    kinds: Set<EntityChangeKind>;
    timer: ReturnType<typeof setTimeout>;
    carriedStreak: number;
}

interface PublishState {
    publishedAt: number;
    streak: number;
}

/**
 * In-process hint bus behind `GET /realtime/events`. Each branch and the broadcast key normally
 * coalesce watched writes for `windowMs`. After eight back-to-back publishes, that key uses a
 * five-second window so sustained writes cannot make clients refetch once per second. Each fixed
 * window publishes one hint carrying the distinct kinds.
 */
@Injectable()
export class EntityChangeEventBus {
    private readonly logger = new Logger(EntityChangeEventBus.name);
    private readonly subject = new Subject<EntityChangedEvent>();
    private readonly pending = new Map<string, PendingBatch>();
    private readonly lastPublishes = new Map<string, PublishState>();

    readonly events$: Observable<EntityChangedEvent> = this.subject.asObservable();

    constructor(private readonly windowMs: number = ENTITY_CHANGE_COALESCE_MS) {}

    emit(input: EntityChangeInput): void {
        const key = input.branchId ?? "\u0000null";
        const existing = this.pending.get(key);
        if (existing) {
            // Fixed window: later writes join the batch but never reset the timer, so a steady
            // burst cannot postpone the event forever.
            existing.kinds.add(input.kind);
            return;
        }

        const lastPublish = this.lastPublishes.get(key);
        let carriedStreak = 0;
        if (lastPublish) {
            const gapMs = Date.now() - lastPublish.publishedAt;
            if (gapMs >= 0 && gapMs <= ENTITY_CHANGE_BURST_GAP_MS) {
                carriedStreak = lastPublish.streak;
            }
        }
        const windowMs = carriedStreak >= ENTITY_CHANGE_BURST_STREAK ? ENTITY_CHANGE_BURST_WINDOW_MS : this.windowMs;

        const batch: PendingBatch = {
            branchId: input.branchId,
            kinds: new Set([input.kind]),
            timer: setTimeout(() => this.flush(key), windowMs),
            carriedStreak,
        };
        // A pending hint must not keep the process (or a test run) alive on its own.
        batch.timer.unref?.();
        this.pending.set(key, batch);
    }

    private flush(key: string): void {
        const batch = this.pending.get(key);
        if (!batch) return;
        this.pending.delete(key);
        this.lastPublishes.set(key, { publishedAt: Date.now(), streak: batch.carriedStreak + 1 });
        const event: EntityChangedEvent = { branchId: batch.branchId, entities: [...batch.kinds] };
        this.logger.debug(`publish branch=${event.branchId ?? "*"} entities=${event.entities.join(",")}`);
        this.subject.next(event);
    }
}

/**
 * Module-level singleton. The Prisma extension is built inside `@Global DatabaseModule`'s
 * factory, which must not inject from `RealtimeModule` (that would close a
 * DatabaseModule -> RealtimeModule -> guards -> PrismaService cycle), so both sides share this
 * instance instead: the extension imports it, `RealtimeModule` provides it via `useValue`.
 */
export const entityChangeEventBus = new EntityChangeEventBus();
