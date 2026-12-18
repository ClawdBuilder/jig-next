// The Connections overview, rendered on the server side as the other components are: a card for each connection, with every text
// from jig.json shown as text. The page changes nothing, so there is no control to press but a card and "Look again".
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { cardsOf } from "../connection-cards.ts";
import { loaded, row, section, status, vals } from "../connection-fixtures.ts";
import type { Loaded } from "../hooks.ts";
import type { UiStatus } from "../../../src/types.ts";
import { ConnectionCardView } from "./ConnectionCardView.tsx";
import { ConnectionsView } from "./ConnectionsView.tsx";

const page = (data: UiStatus | undefined, patch: Partial<Loaded<UiStatus>> = {}): string =>
  renderToStaticMarkup(<ConnectionsView status={loaded(data, patch)} onRefresh={() => undefined} onOpen={() => undefined} />);

const cardHtml = (html: string, id: string): string => {
  const at = html.indexOf(`data-connection="${id}"`);
  return html.slice(html.lastIndexOf("<button", at), html.indexOf("</button>", at));
};

describe("the Connections overview", () => {
  test("has a head with its count and sources, and a button card for each connection", () => {
    const html = page(status());
    expect(html).toContain('<h1 class="view-title">Connections</h1>');
    expect(html).toContain("4 connections · from jig.json and 1 extended file");
    expect(html).toContain("Look again");
    expect(html.match(/<button type="button" class="conn-card"/g)?.length).toBe(4);
    expect(html).toContain('<ul class="conn-grid" aria-label="Connections">');
    for (const title of ["Jira", "Mongo · staging", "Mongo · prod", "Logs"]) expect(html).toContain(`>${title}</span>`);
  });

  test("says where a connection came from once, on its card, and never repeats Company on each value", () => {
    const html = page(status());
    expect(cardHtml(html, "jira")).toContain('<span class="conn-origin">Set by company</span>');
    expect(cardHtml(html, "mongo:staging")).toContain('<span class="conn-origin">Company · 2 yours</span>');
    expect(html).not.toMatch(/>Company</);
    expect(html).not.toContain(">yours<");
  });

  test("gives a card its address on one line and its facts, a secret reference in mono", () => {
    const card = cardHtml(page(status()), "mongo:staging");
    expect(card).toContain('<span class="conn-address">db.example.com:27017</span>');
    expect(card).toContain('<span class="mono">agent</span>');
    expect(card).toContain('<span class="mono">pass:mongo/staging</span>');
    expect(card).not.toContain("•••");
  });

  test("shows a secret's state only when it is not fine, as a chip in the fact's line and one in the bottom row", () => {
    const html = page(status());
    expect(cardHtml(html, "mongo:staging")).toContain('<span class="chip chip-ask">missing</span>');
    expect(cardHtml(html, "mongo:staging")).toContain("Secret not there");
    // A found secret says nothing.
    expect(cardHtml(html, "mongo:prod")).not.toMatch(/found|chip-ask/);
    expect(cardHtml(html, "logs")).not.toContain("found");
  });

  test("names the environment with its kind: production in the deny pair, the rest a quiet outline", () => {
    const html = page(status());
    expect(cardHtml(html, "mongo:prod")).toMatch(/<span class="chip chip-deny" title="Production: reads run, writes are denied">prod · production<\/span>/);
    expect(cardHtml(html, "mongo:staging")).toContain('<span class="conn-env" title="Test: reads run, writes ask, masked">staging · test</span>');
    expect(cardHtml(html, "jira")).toContain('<span class="conn-env" title="External: reads run, writes ask">external</span>');
    // The log store is in several environments, so it names none.
    expect(cardHtml(html, "logs")).not.toContain("conn-env");
  });

  test("gives a backend that is off the deny chip", () => {
    const off = section("mongo", [row("connections.prod", vals("connections.prod", { password: { text: "file:/x", secret: "backend-off" } }))], { connector: "mongo" });
    const card = cardHtml(page(status({}, [off])), "mongo:prod");
    expect(card).toContain('<span class="chip chip-deny" title="file:/x: backend off">Backend off</span>');
  });

  test("gives a value that was held back the deny chip, and the note as an alert only on its page", () => {
    const hidden = section("jira", [row("auth", vals("auth", { token: "(hidden: not a secret reference)" }))], {
      connector: "jira",
      problems: ["jira.auth.token: holds a value where a secret reference belongs"],
    });
    const html = page(status({}, [hidden]));
    expect(cardHtml(html, "jira")).toContain("Hidden value");
    expect(html).not.toContain('role="alert"');
  });

  test("has tiles with the connector's mark where the page has one, and letters where not", () => {
    const html = page(status());
    expect(cardHtml(html, "jira")).toContain("icon-brand");
    expect(cardHtml(html, "logs")).toContain('<svg viewBox="0 0 24 24"');
    expect(cardHtml(html, "mongo:prod")).toContain(">MO<");
    expect(cardHtml(html, "jira")).toContain('data-fill="solid"');
    expect(cardHtml(html, "mongo:staging")).toContain('data-fill="ask"');
  });

  test("says a jig older than the page has to be updated, with no cards", () => {
    const html = page(status({ connections: undefined }));
    expect(html).toContain("This jig is older than the page: update it to see connections.");
    expect(html).not.toContain("conn-card");
    expect(html).not.toContain("view-meta");
  });

  test("with no connection shows a dashed note with a command to copy, and no control that writes", () => {
    const html = page(status({ commands: [{ label: "Check everything", command: "jig doctor --config-dir /x" }] }, []));
    expect(html).toContain("slot-later");
    expect(html).toContain("written in jig.json");
    expect(html).toContain("jig-v2 doctor --config-dir /x");
    expect(html).not.toContain("conn-card");
    expect(html).not.toMatch(/Save|Add connection|Test connection/);
  });

  test("shows a loading note, then nothing but an error when the status could not be read", () => {
    expect(page(undefined, { loading: true })).toContain("Loading connections…");
    const failed = page(undefined, { error: "The workbench answered 500." });
    expect(failed).toContain("The workbench answered 500.");
    expect(failed).toContain("Nothing to show");
  });

  test("shows text from jig.json as text, never as markup", () => {
    const hostile = section("<img src=x onerror=alert(1)>", [row("<script>alert(1)</script>", vals("", { "<script>alert(1)</script>": "<b>bold</b>" }))]);
    const html = page(status({}, [hostile]));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>bold");
    expect(html).toContain("&lt;img src=x");
  });
});

describe("a connection's card", () => {
  const card = (cardsOf(status().connections as never)[1]) as ReturnType<typeof cardsOf>[number];

  test("is one button, which opens its connection by its id", () => {
    const opened: string[] = [];
    const element = ConnectionCardView({ card, onOpen: (id) => opened.push(id) }) as ReactElement<{ onClick: () => void; type: string }>;
    expect(element.type).toBe("button");
    expect(element.props.type).toBe("button");
    element.props.onClick();
    expect(opened).toEqual(["mongo:staging"]);
  });

  test("holds no other control, and hides its arrow from assistive technology", () => {
    const html = renderToStaticMarkup(<ConnectionCardView card={card} onOpen={() => undefined} />);
    expect(html.match(/<button/g)?.length).toBe(1);
    expect(html).toContain('<span class="conn-go" aria-hidden="true">→</span>');
  });

  test("leaves out the address line and the facts when a connection has none", () => {
    const bare = cardsOf({ sections: [section("acme-tool", [])] })[0] as ReturnType<typeof cardsOf>[number];
    const html = renderToStaticMarkup(<ConnectionCardView card={bare} onOpen={() => undefined} />);
    expect(html).not.toContain("conn-address");
    expect(html).not.toContain("conn-facts");
    expect(html).toContain("Acme-tool");
  });
});
