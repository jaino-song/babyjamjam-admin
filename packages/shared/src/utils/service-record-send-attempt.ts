export interface ServiceRecordSendAttempt {
    selection: string;
    requestId: string;
}

export function beginServiceRecordSendAttempt(
    ref: { current: ServiceRecordSendAttempt | null },
    scheduleId: number,
    target: { employeeId: number; members: readonly { caseId: string }[] },
) {
    const caseIds = Array.from(new Set(target.members.map(({ caseId }) => caseId.toLowerCase()))).sort();
    const selection = JSON.stringify([scheduleId, target.employeeId, caseIds]);
    const requestId = ref.current?.selection === selection ? ref.current.requestId : crypto.randomUUID();
    const attempt = { selection, requestId };
    ref.current = attempt;

    return async <T>(send: (requestId: string) => Promise<T>): Promise<T> => {
        let uncertain = false;
        try {
            return await send(requestId);
        } catch (error) {
            // Both API clients expose HTTP status on the Axios response.
            const status = (error as { response?: { status?: number } } | null)?.response?.status;
            uncertain = status === undefined || (status >= 500 && status < 600);
            throw error;
        } finally {
            if (!uncertain && ref.current === attempt) ref.current = null;
        }
    };
}
