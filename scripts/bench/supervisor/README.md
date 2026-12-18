# Compare direct, Node and Rust process launches

How much startup time and memory does a separate supervisor add to a detached worker?
This benchmark keeps the scripted peer constant and varies the process between it and the worker.

![Compare a direct launch, a Node supervisor and a Rust supervisor against the same scripted peer.](../../../docs/assets/supervisors.svg)

## Run the benchmark

An opt-in Linux/WSL2 experiment around the detached ACP worker's extra supervisor process. It is outside the default
suite and is imported by no package. It needs Node and, for the Rust arm, a `rustc` with the standard library on
`PATH`, in `~/.cargo/bin`, or named by `RUSTC`. It builds `supervisor.rs` into a temporary folder and leaves no binary
or target folder in the checkout.

```bash
node scripts/bench/supervisor/bench.mjs
node scripts/bench/supervisor/bench.mjs --no-rust --trials 3 --warmup 1 --settle-ms 150 --json
```

Run from the repository root. The command runs every check and exits non-zero if a process is left behind, an exit
status is wrong, or a bounded wait times out.

## What is measured

- **Arms**: `direct` is the benchmark worker spawning the scripted peer directly. `node` inserts
  `supervisor-node.mjs` between them. `rust` inserts the compiled `supervisor.rs`. `node` and `rust` receive the peer's
  stdio with inherited descriptors, so the peer reads and writes the same pipes; the supervisor adds a resident process
  and its startup time, not a copying relay.
- **Worker-ready latency**: from spawning the detached benchmark worker until its `init` line, after the scripted
  ACP `initialize` and `session/new` round trips.
- **Memory** sums RSS and proportional set size (PSS) from `/proc/<pid>/smaps_rollup` for the worker and its
  descendants after the settle delay, with the scripted prompt held open. RSS counts shared pages in each process.
  PSS divides their cost among the processes using them. Missing samples or an unexpected process count fail the run.
- **Normal exit**: releases a gate file; the peer ends the turn, the worker emits one result, closes stdin, and all
  tracked processes must be gone. The reported time is from the result line to all processes gone.
- **Cancellation**: sends `SIGTERM` to the worker during a held turn; the worker sends `session/cancel`, the peer answers
  `cancelled` and exits, and all processes must be gone. The reported time is from `SIGTERM` to all gone.
- **Failure and forced cleanup checks**: a peer that exits without a result (`peer-eof`), a missing peer executable
  (`spawn-fail`), and a peer that ignores cancellation (the worker's cancel timer is shortened to 400 ms for this check
  and its process group is terminated after a bounded wait). The Node and Rust supervisors are also invoked directly to
  check exit-status propagation (`7`), missing-child status (`127`), and `SIGTERM` mapping (`143`).
- **Bounded waits and tracking**: every wait has a timeout; the harness tracks process identities (`pid` and `/proc`
  start time) and kills any leftovers on failure.

## What is simulated

The worker is a benchmark copy of the detached ACP worker's initialize, session, prompt, result and cancellation loop.
The peer is a disposable Node script speaking only newline-delimited JSON-RPC for `initialize`, `session/new`,
`session/prompt`, `session/update` and `session/cancel`. It has no real agent, model, filesystem, terminal, gateway,
policy engine, proxy, connectors, Bubblewrap/Seatbelt or network, and the daemon/run-host file streams are replaced by
ordinary pipes. No shipped runtime, policy, proxy, gateway, sandbox or TypeScript API changes.

This does not measure a real OpenCode or other agent process, sandbox startup, gateway cost, other operating systems,
or sustained multi-turn memory growth. Both comparisons include the same Node peer; timings depend on host load.

## Packaging and platform limits

The report gives the Node script size and the size of the optimized Rust binary built for this host. The existing
installation already requires Node. A native supervisor would also need a compatible binary per platform and
architecture, provenance checks, upgrades and a fallback. Neither implementation in this folder ships in the CLI.
The benchmark uses Linux `/proc` and Unix signals. Only Linux on WSL2 has been exercised.

These wrappers only launch and wait for a child. The real supervisor also enforces isolation, owns the proxy and
gateway socket, and audits the session. Savings in this benchmark cannot be projected onto those responsibilities.

[Jig guides](../../../docs/README.md) · [Project home](../../../README.md)
