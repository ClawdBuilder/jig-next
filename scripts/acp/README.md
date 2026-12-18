# Check an OpenCode ACP turn on Linux

Use this opt-in Agent Client Protocol (ACP) trial to check whether a worker can keep a session alive across
a daemon restart. The agent is real. A local simulator supplies model replies, so no provider account is needed.

![A real OpenCode turn survives a daemon restart. The trial then loads the saved session.](../../docs/assets/worker-turn.svg)

## Run the experiment

This opt-in experiment uses the installed OpenCode executable. It needs Linux with Bubblewrap and user namespaces,
Node 26, Git and the workspace dependencies. It was exercised with OpenCode 2.5.1 on WSL2. From the repository root
after `npm ci --ignore-scripts`, run

```bash
JIG_OPENCODE_BIN="$(command -v opencode)" node --test scripts/acp/opencode.test.mjs
```

Set `JIG_ACP_SLOW_GATEWAY=1` on the same command to delay each gateway startup by 6.3 seconds. The worker
waits up to 15 seconds for the current client to request the tool list before submitting its prompt. The model
still requires the direct tool on both the initial and resumed turns.

Use a trusted installation outside the test checkout. A missing executable, unavailable sandbox, missing direct
gateway tool or unsupported session load fails the check. This test is outside `npm test` and registers no launcher
in the product.

## What the test does

- Creates a disposable Git checkout, agent profile and daemon state folder. A loopback HTTP server supplies scripted
  streaming replies. The host proxy injects a random test credential. OpenCode gets a dummy credential, a local relay
  inside the sandbox and no general network access. No provider subscription or existing agent profile is needed.
- Starts the daemon with a test launcher and opens an authenticated workbench event stream. A detached worker reads
  the private prompt file on stdin. It passes two pipes to a separate supervisor that calls `runOuterSession` with
  inherited stdio. The worker owns the [ACP connection](https://opencode.ai/docs/acp/) and writes events to the
  private run stream. The daemon can reopen that stream without reconnecting to the agent.
- The profile registers one MCP bridge with `codemode: false` to expose the tool directly. The bridge connects to the
  session's one-shot socket. A real host gateway refuses a synthetic production write. The test checks the denial
  returned to the model, one blocked audit entry and the absence of any write effect.
- Closes the workbench event stream and waits for new progress. Then stops and restarts the daemon while the model
  reply is still open. Checks that the process identity and session ID survive, followed by more progress and one result.
- Resumes the completed run in a fresh sandbox with the same profile. Checks the previous assistant reply during
  [session load](https://agentclientprotocol.com/protocol/v1/session-setup), keeps replay out of new progress and
  cancels the next turn through the daemon. The peer must report `cancelled`.

## Limits

This exercises the browser's event connection with an HTTP client. It does not drive a browser window. It tests the
installed agent against a simulated model and a single test connector. It does not load the production OpenCode plugin,
delegate terminal or filesystem operations to the ACP client, test paid providers, recover a dead worker or prove
compatibility with another agent or OS. Keep this launcher out of the default path.

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
