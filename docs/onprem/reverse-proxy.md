# Reverse proxy and the client IP address

SiteKeep records the client's IP address in the audit log and the security log, and uses it for
sign-in lockouts and per-IP rate limits (OAuth token errors, invitation links). Behind a reverse proxy
(nginx, Caddy, IIS ARR) the connection comes from the proxy, so the real address must come from the
`X-Forwarded-For` header — but only when the header was written by **our** proxy. Otherwise anyone
could send their own `X-Forwarded-For` and pick the address that is logged and locked out.

## CDE_TRUST_PROXY

The proxies whose `X-Forwarded-For` / `X-Forwarded-Proto` the server believes. The client IP is the
right-most address in `X-Forwarded-For` that is not one of these proxies.

| Value | Trusted | When |
|---|---|---|
| *(unset, default)* | `loopback`, `172.16.0.0/12` | A proxy on the same host reaching the container through the Docker bridge (gateway `172.17–172.31.x.x`), or the Caddy container of the installation bundle |
| `1` / `true` | `loopback`, `linklocal`, `uniquelocal` (10/8, 172.16/12, 192.168/16, fc00::/7) | A proxy elsewhere on the internal network |
| a list, e.g. `127.0.0.1,10.0.5.20/32` | exactly these addresses / CIDRs (keywords `loopback`, `linklocal`, `uniquelocal` allowed) | Anything else |
| `0` / `false` | nobody: the socket address | No proxy in front |

"Trust every hop" is not offered (earlier releases read `1` that way).

**Keep the application port private.** Anyone who can connect to the application port directly from a
trusted address can set their own `X-Forwarded-For`. The default `docker-compose.yml` publishes
`8080` on all interfaces: behind a proxy, bind it to the host only (`127.0.0.1:8080:8080`) or close
it in the firewall. The installation bundle publishes no application port.

## What the proxy must send

The proxy must **replace** (or append to) `X-Forwarded-For`; a proxy that passes the client's own
header through unchanged lets clients choose their address.

nginx (the proxy is the first hop — no CDN in front):

```nginx
proxy_set_header Host              $host;
proxy_set_header X-Forwarded-For   $remote_addr;   # replaces anything the client sent
proxy_set_header X-Real-IP         $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
```

`$proxy_add_x_forwarded_for` (append) also works: SiteKeep takes the right-most untrusted address,
which is the one nginx appended.

Caddy (`reverse_proxy`) sets `X-Forwarded-For` and `X-Forwarded-Proto` itself and drops the
client's header unless `trusted_proxies` is set. IIS ARR: enable "Preserve client IP in the following
header" = `X-Forwarded-For`.

## CDN / Cloudflare

With Cloudflare **DNS only** (grey cloud) clients connect straight to the proxy; nothing else is
needed. With the Cloudflare proxy on (orange cloud) every connection comes from Cloudflare: let nginx
restore the visitor address first (`set_real_ip_from` for each
[Cloudflare range](https://www.cloudflare.com/ips/) + `real_ip_header CF-Connecting-IP;`), then send
`X-Forwarded-For $remote_addr` as above. SiteKeep does not read `CF-Connecting-IP` itself: any client
can send that header.

## Checking

Sign in from outside, then Administration → Security Log: the row shows your public address, not
`172.x.x.x` or `127.0.0.1`. A request with a made-up header must not change it:
a failed sign-in sent with `curl -H 'X-Forwarded-For: 203.0.113.9' …/api/v1/auth/login` is logged with your own address.
Only rows written after the change carry the real address.
