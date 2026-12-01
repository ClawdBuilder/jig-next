// The reading pane's reader is given names an agent can choose and files an agent can write: each way out of the
// ticket's folder is tried here and must be refused.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { isTicketFileName, isTicketKey, listTicketFiles, readConfinedTextFile, UiFileError } from "../src/index.ts";

const roots: string[] = [];
after(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A tickets folder with one ticket, ORDERS-12, and a secret beside it. */
function workspace() {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-ui-files-")));
    roots.push(root);
    const tickets = path.join(root, "tickets");
    const ticket = path.join(tickets, "ORDERS-12");
    mkdirSync(path.join(ticket, "design"), { recursive: true });
    writeFileSync(path.join(ticket, "plan.md"), "# Plan\n\nShip it.\n");
    writeFileSync(path.join(ticket, "notes.txt"), "notes\n");
    writeFileSync(path.join(ticket, "design", "api.md"), "## API\n");
    const secret = path.join(root, "secret.md");
    writeFileSync(secret, "the secret\n");
    return { root, tickets, ticket, secret };
}

const refused = (run: () => unknown, status: number, message?: RegExp) =>
    assert.throws(run, (error: unknown) => {
        assert.ok(error instanceof UiFileError, String(error));
        assert.equal(error.status, status, error.message);
        if (message !== undefined) assert.match(error.message, message);
        return true;
    });

describe("names", () => {
    test("a ticket key is a tracker key or one plain folder name", () => {
        for (const key of ["ORDERS-12", "A1-7", "orders_api", "feature.x"]) assert.ok(isTicketKey(key), key);
        for (const key of ["", "..", "../x", "a/b", "a\\b", ".hidden", "a..b", "a\0b", 12, null])
            assert.ok(!isTicketKey(key), String(key));
    });

    test("a file name is a .md or .txt path inside the ticket's folder", () => {
        for (const name of ["plan.md", "notes.txt", "design/api.md", "NOTES.MD", "a b.md"])
            assert.ok(isTicketFileName(name), name);
        for (const name of [
            "../x.md",
            "a/../b.md",
            "/etc/passwd.md",
            ".hidden.md",
            "x.json",
            "x.md\0.txt",
            "a\\b.md",
            "design/.git/x.md",
            "",
            "x.md/",
        ]) {
            assert.ok(!isTicketFileName(name), name);
        }
    });
});

describe("readConfinedTextFile", () => {
    test("reads a .md or .txt file of the ticket's folder, nested ones too", () => {
        const w = workspace();
        const plan = readConfinedTextFile(w.tickets, "ORDERS-12", "plan.md");
        assert.deepEqual([plan.name, plan.content, plan.size], ["plan.md", "# Plan\n\nShip it.\n", 17]);
        assert.ok(!Number.isNaN(Date.parse(plan.updatedAt)));
        assert.equal(readConfinedTextFile(w.tickets, "ORDERS-12", "design/api.md").content, "## API\n");
        assert.equal(readConfinedTextFile(w.tickets, "ORDERS-12", "notes.txt").content, "notes\n");
    });

    test("refuses .. in the name or the key", () => {
        const w = workspace();
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "../../secret.md"), 400);
        refused(() => readConfinedTextFile(w.tickets, "..", "secret.md"), 400);
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12/..", "secret.md"), 400);
    });

    test("refuses a file that is a link out of the folder", () => {
        const w = workspace();
        symlinkSync(w.secret, path.join(w.ticket, "leak.md"));
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "leak.md"), 403, /link/);
        // Even a link to a file inside the folder: the reader follows none.
        symlinkSync(path.join(w.ticket, "plan.md"), path.join(w.ticket, "again.md"));
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "again.md"), 403);
    });

    test("refuses a folder on the way that is a link, and a ticket folder that is one", () => {
        const w = workspace();
        mkdirSync(path.join(w.root, "elsewhere"));
        writeFileSync(path.join(w.root, "elsewhere", "x.md"), "outside\n");
        symlinkSync(path.join(w.root, "elsewhere"), path.join(w.ticket, "docs"));
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "docs/x.md"), 403);
        symlinkSync(path.join(w.root, "elsewhere"), path.join(w.tickets, "OTHER-1"));
        refused(() => readConfinedTextFile(w.tickets, "OTHER-1", "x.md"), 403);
    });

    test("refuses a hard link: a file with more than one link may be a secret elsewhere", () => {
        const w = workspace();
        linkSync(w.secret, path.join(w.ticket, "hard.md"));
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "hard.md"), 403, /more than one link/);
    });

    test("refuses other kinds of file, files too large and files that are not UTF-8", () => {
        const w = workspace();
        writeFileSync(path.join(w.ticket, "data.json"), "{}");
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "data.json"), 400);
        writeFileSync(path.join(w.ticket, "big.md"), "x".repeat(512 * 1024 + 1));
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "big.md"), 413);
        writeFileSync(path.join(w.ticket, "exact.md"), "x".repeat(512 * 1024));
        assert.equal(readConfinedTextFile(w.tickets, "ORDERS-12", "exact.md").size, 512 * 1024);
        writeFileSync(path.join(w.ticket, "binary.md"), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "binary.md"), 403, /UTF-8/);
        mkdirSync(path.join(w.ticket, "folder.md"));
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "folder.md"), 403);
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "missing.md"), 404);
        refused(() => readConfinedTextFile(w.tickets, "NOPE-1", "plan.md"), 404);
    });

    test("refuses a FIFO without waiting for a writer", { skip: process.platform === "win32" }, () => {
        const w = workspace();
        const made = spawnSync("mkfifo", [path.join(w.ticket, "pipe.md")]);
        if (made.status !== 0) return;
        refused(() => readConfinedTextFile(w.tickets, "ORDERS-12", "pipe.md"), 403, /regular file/);
    });

    test("a tickets folder reached through a link is still read, and still confines", () => {
        const w = workspace();
        const linked = path.join(w.root, "tickets-link");
        symlinkSync(w.tickets, linked);
        assert.equal(readConfinedTextFile(linked, "ORDERS-12", "plan.md").name, "plan.md");
        symlinkSync(w.secret, path.join(w.ticket, "leak.md"));
        refused(() => readConfinedTextFile(linked, "ORDERS-12", "leak.md"), 403);
    });
});

describe("listTicketFiles", () => {
    test("lists the files the reader could show, and nothing else", () => {
        const w = workspace();
        symlinkSync(w.secret, path.join(w.ticket, "leak.md"));
        linkSync(w.secret, path.join(w.ticket, "hard.md"));
        writeFileSync(path.join(w.ticket, ".hidden.md"), "x");
        writeFileSync(path.join(w.ticket, "data.json"), "{}");
        const { files, more } = listTicketFiles(w.tickets, "ORDERS-12");
        assert.deepEqual(
            files.map((file) => file.name),
            ["design/api.md", "notes.txt", "plan.md"],
        );
        assert.equal(more, false);
        assert.deepEqual(listTicketFiles(w.tickets, "NOPE-1"), { files: [], more: false });
        assert.deepEqual(listTicketFiles(w.tickets, "../x"), { files: [], more: false });
    });

    test("stops at the limit and says there are more", () => {
        const w = workspace();
        for (let i = 0; i < 5; i++) writeFileSync(path.join(w.ticket, `n${i}.md`), "x");
        const { files, more } = listTicketFiles(w.tickets, "ORDERS-12", 4);
        assert.equal(files.length, 4);
        assert.equal(more, true);
    });
});
