/**
 * The real client IP behind the reverse proxy (#206 §0, docs/onprem/reverse-proxy.md): the audit /
 * security log and the per-IP sign-in lockout use X-Forwarded-For only when the connection comes
 * from a trusted proxy (default: loopback + the Docker bridge 172.16.0.0/12). A client that
 * connects directly cannot choose its address with the header.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { desc, eq } from "drizzle-orm";
import { buildApp } from "../../src/app/build-app.js";
import { DEFAULT_TRUSTED_PROXIES, PRIVATE_TRUSTED_PROXIES, trustProxyFromEnv } from "../../src/app/trust-proxy.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, auditPersonal, users } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";

describe("CDE_TRUST_PROXY", () => {
  it("defaults to loopback + the Docker bridge and never trusts every hop", () => {
    expect(trustProxyFromEnv(undefined)).toEqual([...DEFAULT_TRUSTED_PROXIES]);
    expect(trustProxyFromEnv("  ")).toEqual(["loopback", "172.16.0.0/12"]);
    expect(trustProxyFromEnv("1")).toEqual([...PRIVATE_TRUSTED_PROXIES]);
    expect(trustProxyFromEnv("true")).toEqual(["loopback", "linklocal", "uniquelocal"]);
    expect(trustProxyFromEnv("0")).toBeUndefined();
    expect(trustProxyFromEnv("false")).toBeUndefined();
    expect(trustProxyFromEnv("127.0.0.1, 10.0.5.20/32")).toEqual(["127.0.0.1", "10.0.5.20/32"]);
  });
});

describe("client IP from the proxy", () => {
  let handle: DbHandle;
  let app: FastifyInstance;
  let dir: string;
  const PW = "Sifre-1234567";

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "7dcde-clientip-"));
    handle = await openDb("memory://");
    const storage = new LocalStorage(path.join(dir, "storage"));
    // As the server starts with CDE_TRUST_PROXY unset.
    app = await buildApp({ db: handle.db, storage, jobs: new JobQueue(handle.db, storage), trustProxy: trustProxyFromEnv(undefined) });
    await handle.db.insert(users).values({ email: "member@7d.test", name: "Member", passwordHash: await hashPassword(PW) });
  });

  afterAll(async () => {
    await app.close();
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const login = (peer: string, xff: string | undefined, password = "wrong-password-1", email = "member@7d.test") =>
    app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      remoteAddress: peer,
      headers: xff ? { "x-forwarded-for": xff } : {},
      payload: { email, password },
    });

  /** The IP recorded with the latest failed sign-in (audit_personal). */
  async function lastFailedIp(): Promise<string | null> {
    const [row] = await handle.db
      .select({ ip: auditPersonal.ip })
      .from(auditLog)
      .innerJoin(auditPersonal, eq(auditPersonal.auditId, auditLog.id))
      .where(eq(auditLog.action, "auth.login_failed"))
      .orderBy(desc(auditLog.at), desc(auditPersonal.auditId))
      .limit(1);
    return row?.ip ?? null;
  }

  it("records the client behind the Docker gateway, not the gateway", async () => {
    await login("172.21.0.1", "198.51.100.23");
    expect(await lastFailedIp()).toBe("198.51.100.23");
    // nginx appending ($proxy_add_x_forwarded_for) to a client's made-up header: the address nginx saw wins.
    await login("172.21.0.1", "6.6.6.6, 198.51.100.24");
    expect(await lastFailedIp()).toBe("198.51.100.24");
    await login("127.0.0.1", "198.51.100.25");
    expect(await lastFailedIp()).toBe("198.51.100.25");
  });

  it("ignores X-Forwarded-For from an untrusted peer (no spoofing)", async () => {
    await login("203.0.113.50", "1.2.3.4");
    expect(await lastFailedIp()).toBe("203.0.113.50");
    // A LAN client outside the default list cannot pick its address either.
    await login("192.168.1.40", "1.2.3.4");
    expect(await lastFailedIp()).toBe("192.168.1.40");
  });

  it("keys the per-IP lockout on the real client, so one client cannot lock out everyone behind the proxy", async () => {
    // 50 failures (the default IP limit) from one client, all through the proxy.
    for (let i = 0; i < 50; i++) await login("172.21.0.1", "198.51.100.77", "wrong-password-1", `guess${i}@7d.test`);
    expect((await login("172.21.0.1", "198.51.100.77", PW)).statusCode).toBe(429);
    // Another client through the same proxy signs in.
    expect((await login("172.21.0.1", "198.51.100.78", PW)).statusCode).toBe(200);
    // The locked client cannot escape by sending its own header straight to the app port.
    expect((await login("198.51.100.77", "198.51.100.99", PW)).statusCode).toBe(429);
  });
});
