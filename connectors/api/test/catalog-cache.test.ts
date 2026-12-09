// A collection is read again only when one of its files changed: its size, its time or the file itself. Calls in between
// share what was read, and a change is seen by the next call.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createCollectionCache, loadCatalog } from "../src/catalog.ts";
import { readApi } from "../src/config.ts";
import type { ApiSettings } from "../src/config.ts";

let dir: string;
beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jig-api-cache-")));
    fs.writeFileSync(path.join(dir, "orders.http"), "### Get order\nGET https://api.example.test/orders/1\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function settings(): ApiSettings {
    const read = readApi({ collections: { orders: { http: dir } } }, { home: "/" });
    assert.deepEqual(read.errors, []);
    assert.ok(read.settings);
    return read.settings;
}

const names = (settings: ApiSettings, cache: ReturnType<typeof createCollectionCache>): string[] =>
    loadCatalog(settings, cache)
        .collection("orders")
        .requests.map((request) => request.name);

describe("the collection cache", () => {
    test("a collection whose files did not change is read once", () => {
        const configured = settings();
        const cache = createCollectionCache();
        const first = loadCatalog(configured, cache).collection("orders");
        assert.equal(loadCatalog(configured, cache).collection("orders"), first);
    });

    test("a file that changed is read again by the next call", () => {
        const configured = settings();
        const cache = createCollectionCache();
        assert.deepEqual(names(configured, cache), ["Get order"]);
        fs.appendFileSync(
            path.join(dir, "orders.http"),
            "\n### Delete order\nDELETE https://api.example.test/orders/1\n",
        );
        assert.deepEqual(names(configured, cache), ["Get order", "Delete order"]);
    });

    test("a change that keeps the size is seen through the file's time", () => {
        const configured = settings();
        const cache = createCollectionCache();
        const file = path.join(dir, "orders.http");
        const first = loadCatalog(configured, cache).collection("orders");
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("Get order", "Got order"));
        const later = new Date(Date.now() + 5000);
        fs.utimesSync(file, later, later);
        const second = loadCatalog(configured, cache).collection("orders");
        assert.notEqual(second, first);
        assert.deepEqual(
            second.requests.map((request) => request.name),
            ["Got order"],
        );
    });

    test("a new file in the folder, and a file put in place of another, are seen", () => {
        const configured = settings();
        const cache = createCollectionCache();
        assert.deepEqual(names(configured, cache), ["Get order"]);
        fs.writeFileSync(path.join(dir, "more.http"), "### List orders\nGET https://api.example.test/orders\n");
        assert.deepEqual(names(configured, cache).sort(), ["Get order", "List orders"]);
        const replacement = path.join(dir, "next.tmp");
        fs.writeFileSync(replacement, "### Get order\nGET https://api.example.test/orders/2\n");
        fs.renameSync(replacement, path.join(dir, "orders.http"));
        const urls = loadCatalog(configured, cache)
            .collection("orders")
            .requests.map((request) => request.url);
        assert.ok(urls.includes("https://api.example.test/orders/2"), urls.join(", "));
    });

    test("without a cache every catalog reads its collections itself", () => {
        const configured = settings();
        assert.notEqual(loadCatalog(configured).collection("orders"), loadCatalog(configured).collection("orders"));
    });
});
