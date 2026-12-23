import { beginServiceRecordSendAttempt, type ServiceRecordSendAttempt } from "./service-record-send-attempt";

const target = { employeeId: 31, members: [{ caseId: "a" }, { caseId: "b" }] };
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

it.each([new Error("Network Error"), { response: { status: 503 } }])(
    "reuses the UUID for the same set after an uncertain response (%j)",
    async (error) => {
        const ref = { current: null as ServiceRecordSendAttempt | null };
        const send = jest.fn().mockRejectedValueOnce(error).mockResolvedValueOnce("sent");
        await expect(beginServiceRecordSendAttempt(ref, 11, target)(send)).rejects.toBe(error);
        const reordered = { ...target, members: [...target.members].reverse() };
        await expect(beginServiceRecordSendAttempt(ref, 11, reordered)(send)).resolves.toBe("sent");
        expect(send.mock.calls[0][0]).toMatch(uuid);
        expect(send.mock.calls[1][0]).toBe(send.mock.calls[0][0]);
        expect(ref.current).toBeNull();
    },
);

it("renews the UUID after a definite refusal or success", async () => {
    const ref = { current: null as ServiceRecordSendAttempt | null };
    const refusal = { response: { status: 409 } };
    const send = jest.fn().mockRejectedValueOnce(refusal).mockResolvedValue("sent");
    await expect(beginServiceRecordSendAttempt(ref, 11, target)(send)).rejects.toBe(refusal);
    await beginServiceRecordSendAttempt(ref, 11, target)(send);
    await beginServiceRecordSendAttempt(ref, 11, target)(send);
    expect(new Set(send.mock.calls.map(([id]) => id)).size).toBe(3);
});

it.each([
    [12, target],
    [11, { ...target, employeeId: 32 }],
    [11, { ...target, members: [{ caseId: "a" }] }],
] as const)("renews the UUID for a different schedule or selection", async (scheduleId, changed) => {
    const ref = { current: null as ServiceRecordSendAttempt | null };
    const send = jest.fn().mockRejectedValueOnce(new Error("Network Error")).mockResolvedValue("sent");
    await expect(beginServiceRecordSendAttempt(ref, 11, target)(send)).rejects.toThrow("Network Error");
    await beginServiceRecordSendAttempt(ref, scheduleId, changed)(send);
    expect(send.mock.calls[1][0]).not.toBe(send.mock.calls[0][0]);
});
