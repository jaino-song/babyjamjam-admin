import { ConfigService } from "@nestjs/config";
import { Logger } from "@nestjs/common";

import { AligoApiClient, DEFAULT_ALIGO_SENDER_PHONE } from "infrastructure/api/aligo-api.client";

describe("AligoApiClient SMS", () => {
    const createClient = (values: Record<string, string> = {}) => {
        const config = {
            get: jest.fn((key: string) => values[key]),
        };
        return {
            client: new AligoApiClient(config as unknown as ConfigService),
            config,
        };
    };

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it.each(["list", "sms_list"] as const)("posts %s with existing credentials and a ten second signal", async endpoint => {
        const { client } = createClient({ ALIGO_API_KEY: "synthetic-key", ALIGO_USER_ID: "synthetic-user" });
        const timeout = jest.spyOn(AbortSignal, "timeout");
        const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ result_code: 1, message: "ok", list: [], next_yn: "N" })));
        if (endpoint === "list") await client.listHistory({ page: 1, page_size: 500, start_date: "20261012", limit_day: 1 });
        else await client.listSmsHistory({ mid: "123", page: 1, page_size: 500 });
        expect(fetchMock.mock.calls[0]?.[0]).toBe(`https://apis.aligo.in/${endpoint}/`);
        const form = fetchMock.mock.calls[0]?.[1]?.body as FormData;
        expect(form.get("key")).toBe("synthetic-key"); expect(form.get("user_id")).toBe("synthetic-user");
        expect(timeout).toHaveBeenCalledWith(10_000);
    });

    it.each(["not JSON", "{}", JSON.stringify({ result_code: -1, message: "failure" }), JSON.stringify({ result_code: 1, message: "ok", list: [], next_yn: "bad" })])("rejects malformed/failed history (%s)", async body => {
        const { client } = createClient({ ALIGO_API_KEY: "synthetic-key", ALIGO_USER_ID: "synthetic-user" });
        jest.spyOn(global, "fetch").mockResolvedValue(new Response(body));
        await expect(client.listHistory({ page: 1, page_size: 500, start_date: "20261012", limit_day: 1 })).rejects.toThrow();
    });

    it("does not log response bodies or credentials on history HTTP failure", async () => {
        const { client } = createClient({ ALIGO_API_KEY: "synthetic-key", ALIGO_USER_ID: "synthetic-user" });
        const error = jest.spyOn(Logger.prototype, "error");
        jest.spyOn(global, "fetch").mockResolvedValue(new Response("private body", { status: 500 }));
        await expect(client.listSmsHistory({ mid: "123", page: 1, page_size: 500 })).rejects.toThrow("Aligo history HTTP failure");
        expect(error).not.toHaveBeenCalled();
    });

    it.each([
        { receiver: "01000000001,01000000002" },
        { receiver: "01000000001", destination: "01000000002|QA" },
    ])("blocks an SMS addressed outside the allowlist before calling Aligo", async (addresses) => {
        jest.replaceProperty(process, "env", { ...process.env, SMS_RECIPIENT_ALLOWLIST: "01000000001" });
        const { client } = createClient({ ALIGO_API_KEY: "test-key", ALIGO_USER_ID: "test-user" });
        const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected provider call"));

        await expect(client.sendSms({ ...addresses, message: "test" }))
            .rejects.toThrow(/^Blocked by staging recipient allowlist/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends SMS without Alimtalk-only environment variables", async () => {
        const { client } = createClient({
            ALIGO_API_KEY: "api-key",
            ALIGO_USER_ID: "user-id",
            ALIGO_SENDER_PHONE: "010-1111-2222",
        });
        const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
            new Response(JSON.stringify({
                result_code: "1",
                message: "success",
                msg_id: "123",
                success_cnt: "1",
                error_cnt: "0",
                msg_type: "SMS",
            }), { status: 200 }),
        );

        const result = await client.sendSms({
            receiver: "01033334444",
            message: "테스트",
        });

        expect(fetchMock).toHaveBeenCalledWith(
            "https://apis.aligo.in/send/",
            expect.objectContaining({ method: "POST" }),
        );
        expect(result).toMatchObject({
            result_code: 1,
            msg_id: 123,
            success_cnt: 1,
            error_cnt: 0,
        });
    });

    it("masks the receiver number when sending an SMS", async () => {
        const debugSpy = jest.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
        const { client } = createClient({
            ALIGO_API_KEY: "api-key",
            ALIGO_USER_ID: "user-id",
        });
        jest.spyOn(global, "fetch").mockResolvedValue(
            new Response(JSON.stringify({ result_code: 1, message: "success" }), { status: 200 }),
        );

        await client.sendSms({ receiver: "01033334444", message: "테스트" });

        expect(debugSpy).toHaveBeenCalledWith("[Aligo] Sending sms to ***4444");
        expect(JSON.stringify(debugSpy.mock.calls)).not.toContain("01033334444");
    });

    it.each([true, false])("handles the rejected HTTP response with confidential=%s", async confidential => {
        const { client } = createClient({
            ALIGO_SMS_API_URL: "https://provider.invalid", ALIGO_API_KEY: "fake-key",
            ALIGO_USER_ID: "fake-user", ALIGO_SENDER_PHONE: "01000005431",
        });
        const receiver = "01000005432";
        const url = "https://receipt.invalid/receipt/efr_synthetic_bearer";
        const reflected = "synthetic HTTP rejection";
        const response = new Response([receiver, url, reflected].join(" "), { status: 503 });
        const readBody = jest.spyOn(response, "text");
        jest.spyOn(global, "fetch").mockResolvedValue(response);
        const debug = jest.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
        const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);

        const error: Error & { cause?: unknown } = await client.sendSms({
            receiver, message: url, confidential,
        }).then(() => { throw new Error("Expected HTTP rejection"); }, reason => reason);
        if (confidential) {
            expect(error.message).toBe("Aligo confidential SMS API error (503)");
            expect(readBody).not.toHaveBeenCalled();
            expect(debug).not.toHaveBeenCalled();
            const diagnostic = JSON.stringify([error.stack, error.cause, ...[debug, errorLog, warn, log].map(spy => spy.mock.calls)]);
            for (const sentinel of [receiver, url, reflected]) expect(diagnostic).not.toContain(sentinel);
        } else {
            expect(readBody).toHaveBeenCalledTimes(1);
            expect(debug).toHaveBeenCalledWith("[Aligo] Sending sms to ***5432");
            expect(error.message).toContain(reflected);
            expect(error.message).not.toContain(receiver);
            expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("503"));
            expect(JSON.stringify(errorLog.mock.calls)).not.toContain(receiver);
        }
    });

    it("uses the default sender phone when no override is configured", async () => {
        const { client } = createClient({
            ALIGO_API_KEY: "api-key",
            ALIGO_USER_ID: "user-id",
        });
        const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
            new Response(JSON.stringify({ result_code: 1, message: "success" }), { status: 200 }),
        );

        await client.sendSms({ receiver: "01033334444", message: "테스트" });

        const formData = fetchMock.mock.calls[0]?.[1]?.body as FormData;
        expect(formData.get("sender")).toBe(DEFAULT_ALIGO_SENDER_PHONE.replace(/\D/g, ""));
    });

    it("rejects SMS when required SMS credentials are missing", async () => {
        const { client } = createClient();
        const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected provider call"));

        await expect(
            client.sendSms({ receiver: "01033334444", message: "테스트" }),
        ).rejects.toThrow("Aligo SMS integration is not configured.");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("reads the actual normalized default sender and endpoint as an opaque policy without calling the provider", () => {
        const values = { ALIGO_API_KEY: "synthetic-key", ALIGO_USER_ID: "synthetic-user", ALIGO_SENDER_PHONE: "010-0000-0031" };
        const fetchMock = jest.spyOn(global, "fetch");
        const first = createClient(values).client.getDefaultSenderPolicy();
        expect(first).toMatchObject({ availability: "available", provider: "aligo", mode: "live", identityDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
        expect(createClient({ ...values, ALIGO_SENDER_PHONE: "01000000031" }).client.getDefaultSenderPolicy()).toEqual(first);
        expect(createClient({ ...values, ALIGO_SENDER_PHONE: "01000000032" }).client.getDefaultSenderPolicy()).not.toEqual(first);
        expect(createClient({ ...values, ALIGO_SMS_API_URL: "https://synthetic-provider.invalid" }).client.getDefaultSenderPolicy()).not.toEqual(first);
        // Credential rotation is not exposed or copied into a persisted consent digest.
        expect(createClient({ ...values, ALIGO_API_KEY: "rotated-synthetic-key" }).client.getDefaultSenderPolicy()).toEqual(first);
        expect(createClient({ ALIGO_USER_ID: "synthetic-user" }).client.getDefaultSenderPolicy()).toEqual({ availability: "unavailable" });
        for (const raw of [...Object.values(values), "01000000031", "https://apis.aligo.in"]) expect(JSON.stringify(first)).not.toContain(raw);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    describe("getSmsDeliveryDetails", () => {
        const credentials = { ALIGO_API_KEY: "api-key", ALIGO_USER_ID: "user-id" };
        const jsonResponse = (body: unknown, status = 200, headers?: HeadersInit) =>
            new Response(JSON.stringify(body), { status, headers });
        const failureItem = { receiver: "01011112222", sms_state: "가입자없음" };
        const successItem = { receiver: "01033334444", sms_state: "발송완료" };
        const failureRow = { mdid: null, receiver: "01011112222", smsState: "가입자없음", sendDate: null };
        const successRow = { mdid: null, receiver: "01033334444", smsState: "발송완료", sendDate: null };

        it("posts mid/page/page_size to /sms_list/ and normalizes rows", async () => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(jsonResponse({
                result_code: "1",
                message: "success",
                next_yn: "N",
                list: [
                    { mdid: 987, receiver: "010-1111-2222", sms_state: " 발송완료 ", send_date: "2026-10-14 10:00:00" },
                    { receiver: 1033334444, sms_state: null },
                ],
            }));

            const result = await client.getSmsDeliveryDetails("987");

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(fetchMock.mock.calls[0]?.[0]).toBe("https://apis.aligo.in/sms_list/");
            const formData = fetchMock.mock.calls[0]?.[1]?.body as FormData;
            expect(formData.get("key")).toBe("api-key");
            expect(formData.get("user_id")).toBe("user-id");
            expect(formData.get("mid")).toBe("987");
            expect(formData.get("page")).toBe("1");
            expect(formData.get("page_size")).toBe("500");
            expect(result).toEqual({
                resultCode: 1,
                message: "success",
                complete: false,
                rows: [
                    { mdid: "987", receiver: "01011112222", smsState: "발송완료", sendDate: "2026-10-14 10:00:00" },
                    { mdid: null, receiver: "1033334444", smsState: "", sendDate: null },
                ],
            });
        });

        it("reports a well-formed terminal page as complete", async () => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(jsonResponse({
                result_code: 1,
                message: "ok",
                next_yn: "N",
                list: [{ receiver: "01011112222", sms_state: "가입자없음" }],
            }));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(result).toEqual({
                resultCode: 1,
                message: "ok",
                complete: true,
                rows: [{ mdid: null, receiver: "01011112222", smsState: "가입자없음", sendDate: null }],
            });
        });

        it("follows next_yn across pages and concatenates rows", async () => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch")
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "ok", next_yn: "Y", list: [{ receiver: "01011112222", sms_state: "발송완료" }] }))
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "ok", next_yn: "N", list: [{ receiver: "01033334444", sms_state: "결번" }] }));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect((fetchMock.mock.calls[1]?.[1]?.body as FormData).get("page")).toBe("2");
            expect(result.rows.map((r) => r.receiver)).toEqual(["01011112222", "01033334444"]);
            expect(result).toMatchObject({ complete: true });
        });

        it.each([
            { label: "the last page", lists: [[failureItem], []], rows: [failureRow] },
            { label: "the first page", lists: [[], [failureItem]], rows: [failureRow] },
            { label: "a middle page", lists: [[failureItem], [], [successItem]], rows: [failureRow, successRow] },
            { label: "the only page", lists: [[]], rows: [] },
        ])("keeps rows and pagination but reports incomplete when $label is empty", async ({ lists, rows }) => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected Aligo request"));
            for (const [index, list] of lists.entries()) {
                const last = index === lists.length - 1;
                fetchMock.mockResolvedValueOnce(jsonResponse({
                    result_code: 1, message: last ? "last" : "more", next_yn: last ? "N" : "Y", list,
                }));
            }

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(lists.length);
            expect(result).toEqual({ resultCode: 1, message: "last", complete: false, rows });
        });

        it.each([206, 201])("keeps rows but reports incomplete for a terminal HTTP %i", async (status) => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected Aligo request"))
                .mockResolvedValueOnce(jsonResponse({
                    result_code: 1, message: "ok", next_yn: "N", list: [failureItem],
                }, status));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(result).toEqual({ resultCode: 1, message: "ok", complete: false, rows: [failureRow] });
        });

        it("keeps both pages' rows but reports incomplete when only the second response is HTTP 206", async () => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected Aligo request"))
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "first", next_yn: "Y", list: [failureItem] }))
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "last", next_yn: "N", list: [successItem] }, 206));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result).toEqual({
                resultCode: 1, message: "last", complete: false, rows: [failureRow, successRow],
            });
        });

        it("keeps both pages' rows but reports incomplete when only the first response is HTTP 206", async () => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected Aligo request"))
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "first", next_yn: "Y", list: [failureItem] }, 206))
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "last", next_yn: "N", list: [successItem] }));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result).toEqual({
                resultCode: 1, message: "last", complete: false, rows: [failureRow, successRow],
            });
        });

        it.each([
            { label: "missing", pagination: {} },
            { label: "invalid", pagination: { next_yn: "n" } },
        ])("stops on $label next_yn but does not report completeness", async ({ pagination }) => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(jsonResponse({
                result_code: 1,
                message: "ok",
                list: [{ receiver: "01011112222", sms_state: "가입자없음" }],
                ...pagination,
            }));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(result).toEqual({
                resultCode: 1,
                message: "ok",
                complete: false,
                rows: [{ mdid: null, receiver: "01011112222", smsState: "가입자없음", sendDate: null }],
            });
        });

        it("keeps prior rows when the terminal page has a non-array list", async () => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch")
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "first", next_yn: "Y", list: [{ receiver: "01011112222", sms_state: "가입자없음" }] }))
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "last", next_yn: "N", list: {} }));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result).toEqual({
                resultCode: 1,
                message: "last",
                complete: false,
                rows: [{ mdid: null, receiver: "01011112222", smsState: "가입자없음", sendDate: null }],
            });
        });

        it.each([
            { label: "a non-array list", list: {}, firstRows: [] },
            {
                label: "a malformed item",
                list: [{ sms_state: "결번" }],
                firstRows: [{ mdid: null, receiver: "", smsState: "결번", sendDate: null }],
            },
        ])("reports incomplete after $label on the first page even when the last page is valid", async ({ list, firstRows }) => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected Aligo request"))
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "first", next_yn: "Y", list }))
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "last", next_yn: "N", list: [successItem] }));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result).toEqual({
                resultCode: 1, message: "last", complete: false, rows: [...firstRows, successRow],
            });
        });

        it.each([
            { label: "a primitive item", item: "not an object", receiver: "", smsState: "" },
            { label: "a null item", item: null, receiver: "", smsState: "" },
            { label: "an array item", item: [], receiver: "", smsState: "" },
            { label: "a missing receiver", item: { sms_state: "결번" }, receiver: "", smsState: "결번" },
            { label: "a numeric receiver", item: { receiver: 1033334444, sms_state: "결번" }, receiver: "1033334444", smsState: "결번" },
            { label: "a missing sms_state", item: { receiver: "01033334444" }, receiver: "01033334444", smsState: "" },
            { label: "a numeric sms_state", item: { receiver: "01033334444", sms_state: 1 }, receiver: "01033334444", smsState: "" },
        ])("keeps the normalized row but reports incomplete for $label", async ({ item, receiver, smsState }) => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(jsonResponse({
                result_code: 1,
                message: "ok",
                next_yn: "N",
                list: [{ receiver: "01011112222", sms_state: "가입자없음" }, item],
            }));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(result).toEqual({
                resultCode: 1,
                message: "ok",
                complete: false,
                rows: [
                    { mdid: null, receiver: "01011112222", smsState: "가입자없음", sendDate: null },
                    { mdid: null, receiver, smsState, sendDate: null },
                ],
            });
        });

        const uncertifiedPages: {
            label: string;
            headers?: HeadersInit;
            redirected?: boolean;
            resultCode?: string;
            item?: typeof failureItem & { mid?: unknown };
            row?: typeof failureRow;
        }[] = [
            { label: "T2: a redirect", redirected: true },
            { label: "T3: Content-Range", headers: { "Content-Range": "bytes 0-99/200" } },
            { label: "T3: multipart/byteranges", headers: { "Content-Type": "multipart/byteranges; boundary=x" } },
            { label: "T3: mixed-case multipart", headers: { "Content-Type": "  MuLtIpArT/mixed; boundary=x" } },
            { label: "B2: a rounded result code", resultCode: "1.00000000000000001" },
            { label: "B2: a hex result code", resultCode: "0x1" },
            { label: "B2: a padded result code", resultCode: " 1" },
            ...[
                { label: "a comma in the receiver", receiver: "0100001,0001", normalized: "01000010001" },
                { label: "spaces inside the receiver", receiver: "010 0001 0001", normalized: "01000010001" },
                { label: "a plus sign in the receiver", receiver: "+821000010001", normalized: "821000010001" },
                { label: "an empty receiver", receiver: "", normalized: "" },
            ].map(({ label, receiver, normalized }) => ({
                label: `I2: ${label}`,
                item: { ...failureItem, receiver },
                row: { ...failureRow, receiver: normalized },
            })),
            { label: "I4: a different mid", item: { ...failureItem, mid: "2" } },
            { label: "I4: an object mid", item: { ...failureItem, mid: { id: 1 } } },
        ];

        describe.each([
            { position: "the only page", hasNext: false },
            { position: "the first page before a clean terminal page", hasNext: true },
        ])("uncertified response on $position", ({ hasNext }) => {
            it.each(uncertifiedPages)("keeps rows but reports incomplete for $label", async ({
                headers, redirected, resultCode = 1, item = failureItem, row = failureRow,
            }) => {
                const { client } = createClient(credentials);
                const firstResponse = jsonResponse({
                    result_code: resultCode, message: "first", next_yn: hasNext ? "Y" : "N", list: [item],
                }, 200, headers);
                if (redirected) {
                    Object.defineProperty(firstResponse, "redirected", { value: true });
                }
                const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected Aligo request"))
                    .mockResolvedValueOnce(firstResponse);
                if (hasNext) {
                    fetchMock.mockResolvedValueOnce(jsonResponse({
                        result_code: 1, message: "last", next_yn: "N", list: [successItem],
                    }));
                }

                const result = await client.getSmsDeliveryDetails("1");

                expect(fetchMock).toHaveBeenCalledTimes(hasNext ? 2 : 1);
                expect(result).toEqual({
                    resultCode: 1, message: hasNext ? "last" : "first", complete: false,
                    rows: hasNext ? [row, successRow] : [row],
                });
            });
        });

        it.each([
            { label: "numeric code, plain receiver, omitted mid, and HTML content type",
                resultCode: 1, item: { receiver: "01000010001" }, mid: "1", contentType: "text/html; charset=UTF-8" },
            { label: "string code, hyphenated receiver, matching string mid, and JSON content type",
                resultCode: "1", item: { receiver: "010-0001-0001", mid: " 1 " }, mid: "1", contentType: "application/json" },
            { label: "padded receiver and matching numeric mid",
                resultCode: 1, item: { receiver: " 01000010001 ", mid: 987 }, mid: " 987 ", contentType: "application/json" },
        ])("reports complete with $label", async ({ resultCode, item, mid, contentType }) => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected Aligo request"))
                .mockResolvedValueOnce(jsonResponse({
                    result_code: resultCode, message: "ok", next_yn: "N", list: [{ ...failureItem, ...item }],
                }, 200, { "Content-Type": contentType }));

            const result = await client.getSmsDeliveryDetails(mid);

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect((fetchMock.mock.calls[0]?.[1]?.body as FormData).get("mid")).toBe(mid);
            expect(result).toEqual({
                resultCode: 1, message: "ok", complete: true, rows: [{ ...failureRow, receiver: "01000010001" }],
            });
        });

        it("caps paging at 20 pages", async () => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch").mockImplementation(() =>
                Promise.resolve(jsonResponse({ result_code: 1, message: "ok", next_yn: "Y", list: [{ receiver: "01011112222", sms_state: "발송완료" }] })),
            );

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(20);
            expect(result.rows).toHaveLength(20);
            expect(result).toMatchObject({ complete: false });
        });

        it("returns a non-1 result_code without throwing and stops paging", async () => {
            const { client } = createClient(credentials);
            const fetchMock = jest.spyOn(global, "fetch")
                .mockResolvedValueOnce(jsonResponse({ result_code: 1, message: "ok", next_yn: "Y", list: [{ receiver: "01011112222", sms_state: "발송완료" }] }))
                .mockResolvedValueOnce(jsonResponse({ result_code: -101, message: "인증오류" }));

            const result = await client.getSmsDeliveryDetails("1");

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result).toEqual({ resultCode: -101, message: "인증오류", complete: false, rows: [] });
        });

        it("throws on HTTP non-OK responses", async () => {
            const { client } = createClient(credentials);
            jest.spyOn(global, "fetch").mockResolvedValue(new Response("boom", { status: 500 }));

            await expect(client.getSmsDeliveryDetails("1")).rejects.toThrow("Aligo SMS list API error (500): boom");
        });

        it("rejects when credentials are missing", async () => {
            const { client } = createClient();
            const fetchMock = jest.spyOn(global, "fetch");

            await expect(client.getSmsDeliveryDetails("1")).rejects.toThrow("Aligo SMS integration is not configured.");
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });
});
