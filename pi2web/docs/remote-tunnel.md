# Reaching a remote PC outside the LAN

A remote PC connects to the orchestrator's remote and pairing listeners
(default ports 31417 and 31418, TCP). These bind one LAN or tunnel address,
never a public one (threat model §5.5). A PC outside the LAN therefore needs a
tunnel. There are two ways: Pi2Web's own WireGuard setup (Settings › Remote ›
WireGuard), for which the orchestrator must be reachable from the internet on
one UDP port, or an existing mesh VPN such as Tailscale or Headscale, which
needs no open port.

## Pi2Web's WireGuard behind a home router

The orchestrator is the WireGuard server; the PCs connect to it (keepalive
25 s, so a PC behind NAT keeps its way open).

1. **A reachable address.** The endpoint in Settings › Remote › WireGuard is
   `host:port` as the PCs see the orchestrator: the router's public IPv4
   address, or a name for it. With a changing address, use the router's
   dynamic DNS (DynDNS, for example `myfritz.net` on a FRITZ!Box or a
   provider like deSEC) and enter that name.
2. **Port forwarding on the router.** Forward the WireGuard port (default
   UDP 51820) to the orchestrator's LAN address. Only this UDP port is
   needed: the remote and pairing ports stay closed to the internet, and the
   PCs reach them through the tunnel. Give the orchestrator a fixed LAN
   address (a DHCP reservation on the router) so the forwarding stays right.
3. **The orchestrator's firewall.** Allow the UDP port in, for example
   `sudo ufw allow 51820/udp` or
   `sudo firewall-cmd --add-port=51820/udp --permanent && sudo firewall-cmd --reload`.
4. **The tunnel on the orchestrator.** Download `p2w0.conf` from Settings ›
   Remote and start it with `sudo wg-quick up ./p2w0.conf`. To start it at
   boot, copy it to `/etc/wireguard/p2w0.conf` (mode 0600) and
   `sudo systemctl enable --now wg-quick@p2w0`. Settings › Remote can now bind
   the tunnel address (the network's first host, `10.77.0.1` by default).
5. **The PCs**, as in the README: `pi2web-runner wireguard key`, add the
   peer in Settings › Remote, `pi2web-runner wireguard setup p2w-wg:…`, then
   `sudo wg-quick up ~/.config/pi2web-runner/p2w0.conf`. A new peer reaches
   a running orchestrator tunnel once its file is applied again:
   `sudo wg syncconf p2w0 <(wg-quick strip ./p2w0.conf)`.

**Check:** `sudo wg show p2w0` on both sides lists a recent handshake;
`ping 10.77.0.1` from the PC answers.

**When it does not connect:**

- No handshake at all: the forwarding or the firewall blocks UDP, or the
  endpoint is wrong. Some providers give no public IPv4 address of your own
  (carrier-grade NAT, DS-Lite: the router's WAN address starts with `100.64`
  to `100.127`, or differs from what a "what is my IP" page shows). A port
  forward cannot work then; use a mesh VPN below.
- A handshake but no answer: the tunnel network overlaps a network one side
  already uses. Pick another private range in Settings › Remote (for
  example `10.78.0.0/24`) and set the peers up again.
- Mobile networks and hotel Wi-Fi sometimes block unusual UDP ports; a port
  like 443/udp can help (change both the setting and the forwarding).

## Tailscale or Headscale instead

A mesh VPN connects the machines directly or through its relays, with no
open port and no router setup. Pi2Web's WireGuard setting stays off.

1. Install Tailscale on the orchestrator and on every PC and log them into
   the same tailnet (`sudo tailscale up`). With Headscale, your own
   coordination server, add `--login-server https://headscale.example.org`
   and approve the machines there.
2. In Settings › Remote, choose the orchestrator's tailnet address (from
   `tailscale ip -4`, in `100.64.0.0/10`) as the listener address. Pi2Web
   accepts it like a LAN address.
3. Invite and pair the PC as usual; it reaches the orchestrator at that
   address. `pi2web-runner wireguard` is not needed.

**Restrict access in the tailnet.** Every machine in the tailnet can reach
the listener's ports. Pairing still needs an invitation and the confirmation
code, and every connection after it a paired device's certificate, but an
access rule keeps the rest of the tailnet away entirely. In the Tailscale
admin console (or Headscale's policy file) allow only the PCs, for example:

```json
{
  "tagOwners": { "tag:pi2web-pc": ["autogroup:admin"], "tag:pi2web-orchestrator": ["autogroup:admin"] },
  "acls": [
    { "action": "accept", "src": ["tag:pi2web-pc"], "dst": ["tag:pi2web-orchestrator:31417,31418"] }
  ]
}
```

with the tags given to the machines (`sudo tailscale up --advertise-tags=…`).

**MagicDNS names** do not work as the listener address: Pi2Web binds only an
IP address, since a name could later resolve elsewhere.
