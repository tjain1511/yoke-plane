# 0030 · Typing into a terminal that is far away

**Status:** accepted · 2026-12-30 · extends [0018](0018-remote-access-relay.md) · thresholds and prompts changed by [0055](0055-delay-on-the-way-to-a-machine.md)

**Context.** Typing into the web terminal felt as slow as the network. We measured where the time goes, with the real relay, runtime and shell on one laptop and a delay added on both connections (`apps/api/src/access/terminal.bench.ts`, [testing.md](../../development/testing.md#how-smooth-a-terminal-is)):

- **The echo of a key takes the distance and little more.** With 50, 150 and 300 ms for the round trip the median was 60, 172 and 337 ms, without a delay 11 ms, of which the shell itself needs 2. The path already had what usually makes it slow taken care of: binary frames, no compression, `TCP_NODELAY`, no database or permission work for a frame, no timer that collects bytes. No change to it can bring the machine closer.
- **Output had no limit from end to end.** Each hop held back at its own buffer, but a browser takes a WebSocket's messages as fast as they come. In a flood of output, 24 to 29 MB waited in the tab, and Ctrl+C showed after 8 to 10 seconds.
- **A connection that broke took the shell with it.**

**Decision.**

1. **The path stays as it is:** binary frames for bytes, JSON text frames for control, each a schema in `packages/contracts/src/access.ts`. Nothing is collected on the way, in either direction.
2. **A window, from the screen to the shell.** The browser says how much output it has drawn (`ack`, a running total, about every 64 KiB). The runtime stops reading the shell when 512 KiB are not drawn yet, so the kernel stops the program that writes. That still allows about 1 MB/s at 300 ms.
3. **A connection that breaks can be taken up again.** The api keeps what is not acknowledged, at most the window. `ready` has a key; a browser whose connection broke opens the same address with that key and the number of bytes it has, gets the rest, and sends again what the api did not get. The shell waits for 60 seconds. The api keeps hashes of the keys only, gives a new one each time, and still wants the cookie of the same sign-in and the `Origin`. A grant that is taken away ends in the meantime as always. A browser that closes the connection in order ends the shell at once.
4. **Keys are shown before the echo** (`prediction.ts`), as Mosh and VS Code do. The state machine is pure: it takes what was typed, the real screen after each output, and the time, and says which cells to draw. They are drawn, dimmed, in a layer above the emulator. The emulator only ever holds what the shell said, so taking a prediction back means not drawing it.
5. **Prediction is careful, not complete.** It is on by itself when a key takes more than 20 ms there and back, and off again below 12 ms (35 and 25 before 0055). A person can turn it on or off always. It covers printable characters, Backspace, and Left and Right inside what was typed. It shows nothing
   - before the shell echoed a key on this line, unless the line starts with a prompt where it did before, or with one that ends in the same sign of a shell (0055). Lines that end in `:` or `?`, or are empty, are never remembered, so a password is not shown;
   - after Enter, Tab, Ctrl+… or a paste, until the answer came;
   - on the alternate screen, with a hidden cursor, or while a program takes the mouse;
   - in the last column;
   - after a mismatch, until an echo is confirmed again. An answer may come in pieces, so a screen may look wrong for 80 ms first.
6. **Versions are negotiated by what they say.** The control plane offers a window in `access.open`, a runtime that keeps it answers `opened` with `flow: true`, the web app asks for it with `flow=1`, and the api answers with `flow` in `ready`. Where one of them is older, the api fills in: it holds an older machine at the window itself, and acknowledges to a newer machine for an older web app. Runtimes on machines that already run keep working.

**Measured after,** the same bench on the same laptop:

| Round trip | Echo, median | Ctrl+C in a flood, before | after | Most in the tab, before | after |
| --- | --- | --- | --- | --- | --- |
| 0 ms | 11 → 9 ms | 9.1 s | 0.22 s | 25.7 MB | 0.57 MB |
| 50 ms | 60 → 59 ms | 8.4 s | 0.15 s | 24.0 MB | 0.42 MB |
| 150 ms | 172 → 169 ms | 9.2 s | 0.25 s | 25.2 MB | 0.36 MB |
| 300 ms | 337 → 343 ms | 10.5 s | 0.45 s | 29.1 MB | 0.31 MB |

The echo did not change, as expected. What changed for the person who types is in the browser test: in Chromium, with 800 ms to the machine and back, a predicted key was ready for the next frame of the screen after 3 ms (median, 15 ms at most), where its echo takes 800.

**Alternatives.** _Writing predictions into the emulator_ and correcting them with escape sequences, as VS Code does: every mistake is then in the real screen, and has to be undone exactly. _WebRTC or WebTransport_ would avoid that one lost packet holds up the next ones, not the distance, and need inbound UDP. _Mosh itself_ needs UDP to the machine and a program there. _`xterm-addon-attach`_ knows neither windows nor resuming. _Collecting output for a few milliseconds_ saves frames, and costs latency for every key; the emulator already draws once for each frame of the screen.

**Consequences and limits.**

- The first key at a prompt that was not seen before takes the real round trip. So does everything that is not covered: history, completion, editors.
- A shell that echoes something else than was typed shows the prediction until its answer comes.
- Coming back needs the same api process, as the rest of a grant does (0018). When it restarts, the shell is over.
- A shell now outlives a broken connection by up to 60 seconds. It still counts as an open grant then, and ends with everything that ends one.
- With 300 ms between browser and machine the window limits a flood to 1.1 MB/s, where it was 2.8. Nobody reads faster.
- A program that ignores its output being held up, or a detached one, is not slowed down by the window.
- The numbers are from one laptop with an added delay. A real distance, with real loss, was not measured, and neither were terminals on Daytona, EC2 and Railway with this change.
