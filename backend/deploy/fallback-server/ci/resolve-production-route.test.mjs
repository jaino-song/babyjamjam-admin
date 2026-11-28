import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DEFAULT_PUBLIC_API_HOST, resolveProductionRoute } from "./resolve-deploy-target.mjs";

const fallbackRecords = ["192.0.2.10", "192.0.2.11"];
const lightsailRecords = ["198.51.100.20"];
const unapprovedRecord = "192.0.2.30";
const mixedRecords = [...fallbackRecords, ...lightsailRecords];

function hash(records) {
  return createHash("sha256")
    .update(`${[...records].sort().join("\n")}\n`)
    .digest("hex");
}

const approvedHashes = {
  fallbackDnsSha256: hash(fallbackRecords),
  lightsailDnsSha256: hash(lightsailRecords),
};
const unapprovedRouteError = "The current production route does not match an approved production target.";
const invalidHashesError = "Both approved DNS hashes must be lowercase SHA-256 values.";
const equalHashesError = "The approved DNS hashes must be distinct.";
const invalidRecordsError = "Production routing must contain at least one valid IPv4 A record.";

test("the approved LightNode records resolve to lightnode", () => {
  assert.equal(resolveProductionRoute({ ...approvedHashes, dnsRecords: fallbackRecords }), "lightnode");
});

test("the approved Lightsail records resolve to lightsail", () => {
  assert.equal(resolveProductionRoute({ ...approvedHashes, dnsRecords: lightsailRecords }), "lightsail");
});

test("an unapproved address and a mixture of approved routes are refused", () => {
  for (const dnsRecords of [[unapprovedRecord], mixedRecords]) {
    assert.throws(() => resolveProductionRoute({ ...approvedHashes, dnsRecords }), { message: unapprovedRouteError });
  }
});

test("record order and duplicates do not change the route", () => {
  const [first, second] = fallbackRecords;
  assert.equal(resolveProductionRoute({
    ...approvedHashes,
    dnsRecords: [second, first, second],
  }), "lightnode");
});

test("missing and malformed hashes are refused before invalid records", () => {
  for (const fallbackDnsSha256 of [undefined, "not-a-hash"]) {
    assert.throws(() => resolveProductionRoute({
      ...approvedHashes,
      fallbackDnsSha256,
      dnsRecords: ["not-an-ip"],
    }), { message: invalidHashesError });
  }
});

test("equal hashes are refused", () => {
  assert.throws(() => resolveProductionRoute({
    ...approvedHashes,
    lightsailDnsSha256: approvedHashes.fallbackDnsSha256,
    dnsRecords: fallbackRecords,
  }), { message: equalHashesError });
});

test("empty record lists and non-IPv4 records are refused", () => {
  for (const dnsRecords of [[], ["2001:db8::1"]]) {
    assert.throws(() => resolveProductionRoute({ ...approvedHashes, dnsRecords }), { message: invalidRecordsError });
  }
});

const resolver = new URL("./resolve-production-route.mjs", import.meta.url);

function runCli(t, inputs, {
  args = [fileURLToPath(resolver)],
  expectedLookupHost,
  lookupError,
} = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "resolve-production-route-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  const preload = join(cwd, "dns-stub.mjs");
  writeFileSync(preload, `
    import { createRequire, syncBuiltinESMExports } from "node:module";

    const require = createRequire(import.meta.url);
    require("node:dns/promises").resolve4 = async (host) => {
      if (host !== ${JSON.stringify(expectedLookupHost)}) {
        throw new Error("Unexpected DNS lookup host");
      }
      const error = ${JSON.stringify(lookupError)};
      if (error) throw new Error(error);
      return ${JSON.stringify(lightsailRecords)};
    };
    syncBuiltinESMExports();
  `);

  const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      FALLBACK_DNS_SHA256: approvedHashes.fallbackDnsSha256,
      LIGHTSAIL_DNS_SHA256: approvedHashes.lightsailDnsSha256,
      ...inputs,
    },
  });
  assert.ifError(result.error);
  return result;
}

for (const [route, records] of [["lightnode", fallbackRecords], ["lightsail", lightsailRecords]]) {
  test(`the CLI prints only route=${route} from a directory without git`, (t) => {
    const { status, stdout, stderr } = runCli(t, { DEPLOY_DNS_RECORDS: records.join(",") });
    assert.equal(status, 0, stderr);
    assert.equal(stdout, `route=${route}\n`);
    assert.equal(stderr, "");
  });
}

function assertCliFailure({ status, stdout, stderr }, message) {
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.equal(stderr, `Production route resolution failed: ${message}\n`);
}

test("the CLI redacts a DNS lookup error when DEPLOY_DNS_RECORDS is unset", (t) => {
  const hostname = "missing.example.test";
  const address = "192.0.2.42";
  const result = runCli(t, {}, {
    expectedLookupHost: DEFAULT_PUBLIC_API_HOST,
    lookupError: `Lookup of ${hostname} at ${address} failed`,
  });

  assertCliFailure(result, "Unable to resolve the production IPv4 A records.");
  const output = result.stdout + result.stderr;
  for (const value of [hostname, address]) {
    assert.ok(!output.includes(value), "failure output exposed a DNS lookup detail");
  }
});

const customLookupHost = "api.example.test";
for (const [scenario, inputs, expectedLookupHost] of [
  ["DEPLOY_DNS_RECORDS is unset", {}, DEFAULT_PUBLIC_API_HOST],
  ["DEPLOY_DNS_RECORDS is empty", { DEPLOY_DNS_RECORDS: "" }, DEFAULT_PUBLIC_API_HOST],
  ["PUBLIC_API_HOST overrides the default host", { PUBLIC_API_HOST: customLookupHost }, customLookupHost],
]) {
  test(`the CLI resolves the Lightsail route by DNS when ${scenario}`, (t) => {
    const { status, stdout, stderr } = runCli(t, inputs, { expectedLookupHost });
    assert.equal(status, 0, stderr);
    assert.equal(stdout, "route=lightsail\n");
    assert.equal(stderr, "");
  });
}

test("the CLI rejects a malformed hash", (t) => {
  assertCliFailure(runCli(t, {
    DEPLOY_DNS_RECORDS: lightsailRecords.join(","),
    FALLBACK_DNS_SHA256: "invalid",
  }), invalidHashesError);
});

test("the CLI rejects equal hashes", (t) => {
  assertCliFailure(runCli(t, {
    DEPLOY_DNS_RECORDS: lightsailRecords.join(","),
    FALLBACK_DNS_SHA256: approvedHashes.lightsailDnsSha256,
  }), equalHashesError);
});

test("the CLI rejects records with no valid IPv4 address", (t) => {
  assertCliFailure(runCli(t, { DEPLOY_DNS_RECORDS: "not-an-ip" }), invalidRecordsError);
});

test("the CLI refuses mixed routes without revealing records or hashes", (t) => {
  const result = runCli(t, { DEPLOY_DNS_RECORDS: mixedRecords.join(",") });
  assertCliFailure(result, unapprovedRouteError);
  const output = result.stdout + result.stderr;
  for (const value of [...mixedRecords, ...Object.values(approvedHashes)]) {
    assert.ok(!output.includes(value), "failure output exposed a supplied record or hash");
  }
});

test("importing the CLI without a script argument has no side effects", (t) => {
  const { status, stdout, stderr } = runCli(t, {
    DEPLOY_DNS_RECORDS: lightsailRecords.join(","),
  }, {
    args: ["--input-type=module", "--eval", `await import(${JSON.stringify(resolver.href)})`],
  });
  assert.equal(status, 0, stderr);
  assert.equal(stdout, "");
  assert.equal(stderr, "");
});
