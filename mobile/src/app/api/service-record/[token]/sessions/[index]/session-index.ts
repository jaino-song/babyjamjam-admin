export function isServiceRecordSessionIndex(index: string): boolean {
    return /^\d+$/.test(index) && Number.isSafeInteger(Number(index)) && Number(index) > 0;
}
