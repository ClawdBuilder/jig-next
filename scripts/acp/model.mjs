// Script only the model's streaming replies. The installed agent must discover the tool, call it, and
// return the denial. Holding the response open gives the test control over when the turn can finish.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";

export const FIRST = "Demonstrate the note tool.";
export const NEXT = "Start another turn.";

function stream(res) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish_reason = null) => {
        const event = {
            id: "example",
            object: "chat.completion.chunk",
            created: 1,
            model: "example-model",
            choices: [{ index: 0, delta, finish_reason }],
        };
        res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    chunk({ role: "assistant" });
    return {
        chunk,
        end(reason = "stop") {
            chunk({}, reason);
            res.end("data: [DONE]\n\n");
        },
    };
}

export async function startModel(t, credential) {
    const requests = [];
    let held;
    let failure;
    const server = createServer(async (req, res) => {
        try {
            assert.ok(req.headers.authorization === `Bearer ${credential}`, "host proxy did not inject its credential");
            assert.equal(req.url, "/v1/chat/completions");
            const raw = await text(req);
            assert.ok(!raw.includes(credential));
            const body = JSON.parse(raw);
            const reply = stream(res);
            if (!body.tools?.length) {
                // OpenCode also generates a title independently of the agent turn.
                reply.chunk({ content: "Sample title" });
                reply.end();
                return;
            }
            const tool = "jig_publish_note";
            assert.ok(
                body.tools.some((t) => t.function?.name === tool),
                "missing direct gateway tool",
            );
            const last = body.messages.at(-1);
            const content = JSON.stringify(last.content);
            if (last.role === "tool") {
                assert.match(content, /Blocked by Jig: publish_note .*production/);
                requests.push("denied");
                held = reply;
                reply.chunk({ content: "before disconnect" });
            } else if (content.includes(FIRST)) {
                requests.push("prompt");
                reply.chunk({
                    tool_calls: [
                        { index: 0, id: "call_example", type: "function", function: { name: tool, arguments: "{}" } },
                    ],
                });
                reply.end("tool_calls");
            } else {
                assert.ok(content.includes(NEXT));
                requests.push("resume");
                reply.chunk({ content: "waiting for cancellation" });
            }
        } catch (error) {
            failure ??= error;
            res.destroy();
        }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    return {
        port: server.address().port,
        requests,
        check() {
            if (failure) throw failure;
        },
        disconnected() {
            held.chunk({ content: "before restart" });
        },
        restarted() {
            held.chunk({ content: "after restart" });
            held.end();
        },
    };
}
