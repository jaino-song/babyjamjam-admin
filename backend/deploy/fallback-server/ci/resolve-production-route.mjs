#!/usr/bin/env node

import { resolve4 } from "node:dns/promises";
import { pathToFileURL } from "node:url";

async function main() {
  const { DEFAULT_PUBLIC_API_HOST, resolveProductionRoute } = await import("./resolve-deploy-target.mjs");
  const apiHost = process.env.PUBLIC_API_HOST ?? DEFAULT_PUBLIC_API_HOST;
  const override = process.env.DEPLOY_DNS_RECORDS;
  let dnsRecords;
  if (override) {
    dnsRecords = override.split(",");
  } else {
    try {
      dnsRecords = await resolve4(apiHost);
    } catch {
      // Lookup errors can include the supplied hostname.
      throw new Error("Unable to resolve the production IPv4 A records.");
    }
  }

  const route = resolveProductionRoute({
    dnsRecords,
    fallbackDnsSha256: process.env.FALLBACK_DNS_SHA256,
    lightsailDnsSha256: process.env.LIGHTSAIL_DNS_SHA256,
  });
  process.stdout.write(`route=${route}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`Production route resolution failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
