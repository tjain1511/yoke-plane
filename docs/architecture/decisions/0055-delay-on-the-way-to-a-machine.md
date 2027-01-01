# 0055 · The delay on the way to a machine

**Status:** accepted · 2027-01-02 · extends [0030](0030-typing-into-a-terminal-far-away.md) and [0040](0040-desktop-of-a-machine.md), keeps [0005](0005-in-vm-runtime-dials-out.md)

**Context.** Terminals and desktops felt slow (owner, 2027-01-01: 278 ms on a desktop, 44 ms to the installation alone). We measured each part on a hosted installation in Asia, with machines made for it (`HOSTED_CHECK=latency`, `e2e/src/hosted/latency.live.ts`). Medians in ms, 2027-01-01 and 02:

| Machine in | Person ↔ server | Server ↔ machine | Echo of a key | Pointer |
| --- | --- | --- | --- | --- |
| The region of the server (EC2) | 47 | 1 | 48 | 41 |
| Singapore (Railway) | 48 | 81 | 121 | 117 |
| Frankfurt (Daytona) | 37 | 124 | 161 | 167 |
| Amsterdam (Railway) | 43 | 131 | 178 | 181 |
| Railway without a region | 42 | 209 | 255 | 263 |
| Oregon (Daytona) | 38 | 232 | 270 | 275 |
| Virginia (Daytona) | 40 | 266 | 306 | 324 |

- **It is distance.** The two round trips add up to the echo; what is left is a few milliseconds. Inside the server, proxy, api and back take about 1.3 ms.
- **The person's own way** was 34 ms at best and 40 in the middle, up to 90 at times. TCP alone, without our software, takes as long. Part of it was the person's Wi-Fi, where the router itself took 3 ms at best and 16 on average.
- **A picture after a pause took four round trips instead of one.** Linux forgets how fast a connection was after a moment of silence and starts slowly again. 170 KiB over a way of 124 ms, in a container with an added delay: 501 ms after two seconds of silence, 129 ms without a pause, and 127 ms after silence with the setting below.
- **Typing was already shown at once** in a shell 44 ms away: 303 of 324 keys of a typical series. But the indicator showed only the distance, and the predicted keys were grey until their echo, which at this distance is a flicker.

**Decision.**

1. **The parts are measured all the time.** Each probe carries when it was sent, so several can be on their way; an answer that had to wait behind output does not count. The runtime is asked (`measure`) for the time bytes wait in it, and for the answer of the shell (input to the next output) or of the display (the smallest question of X11). Only a runtime that says `measures` is asked. The number in the bar opens the parts. At the end of a connection one log line has the percentiles, and `yoke_access_delay_seconds` has all of them.
2. **Near by default.** The api measures the way to the regions of each provider, and a new profile starts with the nearest. The form and the page of a profile warn from 100 ms on. The list is in `packages/compute-adapters/src/regions.ts` and has the regions that an account usually has without asking; others can be typed in, and a region of EC2 that a profile already has is measured too. Existing profiles are not changed.
3. **No slow start after a pause** (`net.ipv4.tcp_slow_start_after_idle=0`) in the containers of the proxy and the api, and on machines where root may set it.
4. **Keys look final at once.** They are dimmed only from 100 ms on, where somebody can see that the echo is still missing. Prediction begins at 20 ms instead of 35. A prompt is trusted when one with the same end (`$`, `#`, `%`, `❯`, `➜`, `»`, `>>>`) echoed before, so `cd` no longer costs a round trip. One that did not echo is forgotten with all that end like it. Questions end in `:` or `?` and are still never trusted.
5. **The picture of a desktop has three automatic levels** instead of two, and changes back only when the way is clearly shorter. A full screen of text takes 223, 169 or 137 KiB. The server needs 9 to 14 ms for each, so more compression buys nothing.
6. **A budget.** A test fails when the relay adds more than 4 ms (median) or 12 ms (95th percentile) to a key and its echo, over real sockets (`relay.latency.test.ts`).

**Not built.** What each would bring here, and cost:

| Option | Gain | Cost |
| --- | --- | --- |
| **Browser and machine connect directly** | With a machine in the region of the server: none, 1 ms. With one in Europe or the United States up to the detour over the server; for a person near the server that is next to nothing, for one near the machine most of it | Machines need an address that can be reached, or UDP through both firewalls with a relay as the fallback. Access could no longer be cut in one place (0005, 0018, 0038) |
| **An entry of a cloud network near the person** (a managed accelerator) | Less jitter on a bad way through the public internet. Not the distance: within one country the 33 to 36 ms at best stay | About 18 USD a month and 0.023 USD for each GB within one country there, on top of the traffic, at the list price of 2027-01 |
| **QUIC: HTTP/3 or WebTransport** | One lost packet does not hold up the next ones. Nothing without loss | UDP open at the proxy, a second transport beside WebSocket, and a proxy and server that support it. Worth it when the 95th percentile, not the median, is the complaint |
| **Another congestion control (BBR)** | Large pictures on ways with loss. Nothing for keys | A kernel module on the host; measurements of others disagree about the delay |
| **A server in each region** | The only thing that shortens the way of distant people | Several installations, or an api with replicas that have addresses of their own (0018) |

**Consequences and limits.**

- The targets that remain: about 40 to 50 ms for a machine in the region of the server and a person in its country; 110 to 130 to the next country with a region; 160 to 180 to Europe; 250 to 310 to the United States. Typing at a prompt does not wait for it. Clicks, programs with a full screen and pictures do.
- Distances to Daytona and Railway are estimates from the region of Amazon next to them. They were right about the nearest region. Virginia at Daytona was 80 ms farther than its estimate, and so farther than Oregon.
- To measure, the api opens three empty connections to each of 16 public addresses of Amazon, and one more for each other region in use, when somebody opens the form or a profile. Without the internet nothing is suggested.
- In a shell whose prompt is redrawn with each key, as the one of Python, some keys still wait for their echo. So do editors and the screens of harnesses.
- On Daytona and Railway root may not be allowed to change the setting of TCP. That was not checked.
