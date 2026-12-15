import { getServiceRecordKstDay } from "domain/constants/service-record-link-message";

describe("getServiceRecordKstDay", () => {
    const originalTimezone = process.env["TZ"];

    afterEach(() => {
        if (originalTimezone === undefined) delete process.env["TZ"];
        else process.env["TZ"] = originalTimezone;
    });

    it.each([
        ["Asia/Seoul", "2099-12-20T14:59:59.999Z", "2099-12-20T00:00:00Z", "2099-12-19T15:00:00Z"],
        ["America/Los_Angeles", "2099-12-20T15:00:00.000Z", "2099-12-21T00:00:00Z", "2099-12-20T15:00:00Z"],
        ["UTC", "2099-12-31T15:00:00.001Z", "2100-01-01T00:00:00Z", "2099-12-31T15:00:00Z"],
    ])("returns the date and midnight in %s at %s", (timezone, instant, date, midnight) => {
        process.env["TZ"] = timezone;
        expect(getServiceRecordKstDay(new Date(instant))).toEqual({
            kstDate: new Date(date),
            kstDayStart: new Date(midnight),
        });
    });
});
