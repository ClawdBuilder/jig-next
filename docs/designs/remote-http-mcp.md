# Remote HTTP MCP transport

## Decision

Keep [local stdio providers](../company-extensions.md#vendors-mcp-servers) as the supported MCP integration.
A company that already operates an approved local bridge can use it as the upstream command. Defer native HTTP
until an integration needs it and the ownership questions below have answers.

| Connection | What Jig handles today |
| --- | --- |
| Agent to gateway | MCP over standard input and output |
| Gateway to local MCP server or bridge | Launch, discovery, tool pins, call policy, approvals, result handling and audit |
| Bridge to remote service | The bridge owns the network connection, remote identity and authentication |
| Gateway directly to remote MCP server | Unsupported. `upstreams` has no URL, transport, header or OAuth settings. |

A bridge is a local program running with the user's permissions. Review it and limit its credentials and network
access independently. A pin checks the tools the bridge advertises. It cannot establish which remote service
receives the request. A write preview shows the requested arguments, without checking the remote state.
Jig's production rule applies to calls classified as writes through the gateway. It cannot govern arbitrary
actions taken independently by the bridge.

## Before adding native HTTP

1. Identify a deployment where a local bridge is impractical. Choose a transport supported by the pinned SDK and
   a distinct configuration form that cannot mix remote settings with a local command.
2. Define who authorizes destinations, checks TLS identity and controls redirects, proxies and egress. Specify how
   authentication, token refresh, revocation and user identity work. Accept secret references and keep credentials
   out of URLs, diagnostics and records.
3. Bind discovery and pins to the correct provider. Specify behavior on reconnect, capability changes, session expiry,
   timeout and cancellation. Never replay a write automatically after an uncertain outcome.
4. Exercise a fake HTTP peer alongside a healthy local provider. Verify tool selection, pin drift, target classification,
   approval binding, production write denial, masking and audit. Retain the local stdio tests as compatibility checks.
