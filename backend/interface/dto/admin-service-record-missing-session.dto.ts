import { IsBoolean, IsDateString, IsInt, Matches, Max, Min, ValidateIf } from "class-validator";

export class AdminMissingSessionRequestDto {
    @Matches(/^\d{4}-\d{2}-\d{2}$/)
    @IsDateString({ strict: true })
    serviceDate!: string;

    @IsInt()
    @Min(0)
    @Max(2_147_483_647)
    expectedVersion!: number;

    @IsBoolean()
    confirm!: boolean;

    @ValidateIf((request: AdminMissingSessionRequestDto, value) => request.confirm || value !== undefined)
    @Matches(/^[a-f0-9]{64}$/)
    fingerprint?: string;
}

export interface MissingSessionMove {
    serviceDate: string;
    from: number;
    to: number;
}

export interface MissingSessionHistoryItem {
    id: string;
    createdAt: string;
    actorName: string | null;
    serviceDate: string;
    sessionIndex: number;
    moves: MissingSessionMove[];
}

export interface AdminMissingSessionOptions {
    caseId: string;
    expectedVersion: number;
    eligibleDates: string[];
    sessions: { sessionIndex: number; serviceDate: string; locked: boolean }[];
    totalSessions: number;
    history: MissingSessionHistoryItem[];
}

export interface AdminMissingSessionResult {
    caseId: string;
    serviceDate: string;
    sessionIndex: number;
    moves: MissingSessionMove[];
    fingerprint: string;
}
