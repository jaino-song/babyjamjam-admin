import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const port = Number(process.argv[2]);
const signer = randomBytes(32);
const users = new Map();
const sessions = new Map();
const roles = ["admin", "manager", "user"];

for (const [index, role] of roles.entries()) {
  const email = `windows-${role}@example.invalid`;
  users.set(email, {
    id: `windows-${role}`,
    name: `Windows ${role}`,
    email,
    role,
    branchRole: role,
    branchId: `windows-branch-${role}`,
    branchName: `Windows branch ${role}`,
    clientId: index + 1,
  });
}

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createSession(user) {
  const claims = encode({
    sub: user.id,
    sid: randomBytes(16).toString("hex"),
    role: user.role,
    branchRole: user.branchRole,
    branchId: user.branchId,
    type: "access",
    exp: Math.floor(Date.now() / 1000) + 600,
  });
  const unsignedToken = `${encode({ alg: "HS256", typ: "JWT" })}.${claims}`;
  const signature = createHmac("sha256", signer).update(unsignedToken).digest("base64url");
  const accessToken = `${unsignedToken}.${signature}`;
  sessions.set(`Bearer ${accessToken}`, user);
  return { success: true, accessToken, refreshToken: randomBytes(32).toString("base64url") };
}

function json(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

createServer({ requestTimeout: 10_000 }, async (request, response) => {
  const pathname = request.url?.split("?")[0];
  if (pathname === "/health") return json(response, 200, { ok: true });

  if (request.method === "POST" && pathname === "/auth/login") {
    let body = "";
    try {
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 4096) return json(response, 413, {});
      }
      const { email, password } = JSON.parse(body);
      const user = users.get(email);
      if (user && password === "windows-smoke-fixture") return json(response, 200, createSession(user));
    } catch {
      return json(response, 400, {});
    }
    return json(response, 401, {});
  }

  const user = sessions.get(request.headers.authorization);
  if (!user) return json(response, 401, {});
  if (request.method !== "GET") return json(response, 405, {});

  const { clientId, ...authUser } = user;
  switch (pathname) {
    case "/auth/me":
      return json(response, 200, authUser);
    case "/clients":
      return json(response, 200, {
        data: [{ id: clientId, name: `Windows client ${user.role}`, serviceStatus: "waiting" }],
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
    case "/clients/list-summary":
      return json(response, 200, {
        total: 1,
        byTab: { all: 1, pre_booking: 0, waiting: 1, replacement_requested: 0, active: 0, completed: 0, terminated: 0 },
        dueDate: { thisMonth: clientId, nextMonth: 0 },
        serviceEnd: { count: 0, from: "2026-11-01", to: "2026-11-04" },
      });
    case "/clients/service-record-missing":
      return json(response, 200, { count: 0, items: [] });
    case "/notifications/unread/count":
      return json(response, 200, { count: 0 });
    case "/consultation-inquiries":
      return json(response, 200, { data: [], total: 0, page: 1, limit: 1, totalPages: 1 });
    case "/eformsign-docs/jobs/summary":
      return json(response, 200, {
        activeCount: 0,
        requiresAttentionCount: 0,
        failedCount: 0,
        unresolvedCount: 0,
        unresolvedJobIds: [],
      });
    case "/notifications":
    case "/clients/alerts":
    case "/area-templates/available-areas":
    case "/voucher-price-infos/years":
    case "/out-of-pocket-price-infos":
      return json(response, 200, []);
    default:
      return json(response, 404, {});
  }
}).listen(port, "127.0.0.1");
