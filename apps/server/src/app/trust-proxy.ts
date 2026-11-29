/**
 * Which reverse proxies the server believes about the client address (CDE_TRUST_PROXY, Fastify
 * `trustProxy`, docs/onprem/reverse-proxy.md). `req.ip` — used by the audit log, the security log,
 * sign-in lockouts and the per-IP rate limits — is the right-most X-Forwarded-For address that is NOT
 * one of these proxies. A client never on this list cannot set its own address with the header.
 *
 *   unset          loopback + 172.16.0.0/12: the host's proxy reaching the container through the
 *                  Docker bridge (the gateway is 172.17–172.31.x.x) or on the same machine
 *   0 / false / off  nobody: the socket address (no proxy in front)
 *   1 / true       loopback, link-local and the private ranges (10/8, 172.16/12, 192.168/16, fc00::/7):
 *                  a proxy elsewhere on the internal network. Never "every hop" — that would let
 *                  anyone who reaches the port directly set their own address.
 *   a list         comma-separated addresses / CIDRs / the keywords loopback, linklocal, uniquelocal
 */
export const DEFAULT_TRUSTED_PROXIES = ["loopback", "172.16.0.0/12"] as const;
export const PRIVATE_TRUSTED_PROXIES = ["loopback", "linklocal", "uniquelocal"] as const;

export function trustProxyFromEnv(value: string | undefined): string[] | undefined {
  const v = value?.trim().toLowerCase();
  if (!v) return [...DEFAULT_TRUSTED_PROXIES];
  if (v === "0" || v === "false" || v === "off" || v === "no") return undefined;
  if (v === "1" || v === "true" || v === "on" || v === "yes") return [...PRIVATE_TRUSTED_PROXIES];
  const list = value!
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : [...DEFAULT_TRUSTED_PROXIES];
}
