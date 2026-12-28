export const SESSION_INSERTION_HEADER = "x-service-record-insertion";

export function sessionInsertionHeaders(marker: string | null): Record<string, string> {
    return marker === null ? {} : { [SESSION_INSERTION_HEADER]: marker };
}
