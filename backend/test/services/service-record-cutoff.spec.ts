import { readServiceRecordCutoff } from "application/services/service-record-cutoff";

function settings(value?: string) {
    return { system_setting: { findUnique: jest.fn().mockResolvedValue(value === undefined ? null : { value }) } };
}

describe("readServiceRecordCutoff", () => {
    it.each([
        ["2026-12-14T03:00Z", "2026-12-14T03:00:00.000Z"],
        ["2026-12-14T12:00+09:00", "2026-12-14T03:00:00.000Z"],
        ["2026-12-13T20:30:45.12-06:30", "2026-12-14T03:00:45.120Z"],
        ["2028-02-29T03:00:00.001Z", "2028-02-29T03:00:00.001Z"],
    ])("parses %s as %s", async (value, expected) => {
        await expect(readServiceRecordCutoff(settings(value))).resolves.toEqual(new Date(expected));
    });

    it.each([
        "",
        "2026-12-14T12:00",
        "2026-02-30T12:00Z",
        "2026-02-29T12:00Z",
        "2026-12-14T12:00+9:00",
        "2026-12-14T12:00+24:00",
        "2026-12-14T12:00+09:60",
        "2026-12-14T24:00Z",
        "2026-12-14T12:00:60Z",
        "2026-12-14T12:00:00.1234Z",
        "2026-12-14T12:00Z\n",
    ])("rejects malformed cutoff %j", async (value) => {
        await expect(readServiceRecordCutoff(settings(value))).rejects.toMatchObject({ status: 500 });
    });

    it("reads only the cutoff key and re-reads it when a row appears", async () => {
        const tx = settings();
        await expect(readServiceRecordCutoff(tx)).resolves.toBeNull();
        tx.system_setting.findUnique.mockResolvedValue({ value: "2026-12-14T12:00+09:00" });
        await expect(readServiceRecordCutoff(tx)).resolves.toEqual(new Date("2026-12-14T03:00:00Z"));
        expect(tx.system_setting.findUnique.mock.calls).toEqual([
            [{ where: { key: "service_record_in_house_cutoff_at" } }],
            [{ where: { key: "service_record_in_house_cutoff_at" } }],
        ]);
    });
});
