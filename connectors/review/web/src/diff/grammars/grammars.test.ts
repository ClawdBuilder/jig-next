import { readdirSync, readFileSync } from "node:fs";

import html from "@shikijs/langs/html";
import shikiJavascript from "@shikijs/langs/javascript";
import shikiJsx from "@shikijs/langs/jsx";
import shikiTsx from "@shikijs/langs/tsx";
import shikiTypescript from "@shikijs/langs/typescript";
import typescriptRecipe from "virtual:review-grammar-recipe/typescript";
import { describe, expect, it } from "vitest";

import { type Grammar, isEqual, makeRecipe, rebuildFromTsx, rebuildGrammar, renameScopes } from "./derive.js";
import javascript from "./javascript.js";
import jsx from "./jsx.js";
import typescript from "./typescript.js";

describe("grammars rebuilt from TSX", () => {
  it("are Shiki's JavaScript, JSX and TypeScript grammars, field for field", () => {
    expect(javascript).toEqual(shikiJavascript);
    expect(jsx).toEqual(shikiJsx);
    expect(typescript).toEqual(shikiTypescript);
  });

  it("leave Shiki's TSX grammar as it was", () => {
    const before = structuredClone(shikiTsx);

    rebuildFromTsx(shikiTsx, typescriptRecipe);

    expect(shikiTsx).toEqual(before);
    expect(shikiTsx[0]?.scopeName).toBe("source.tsx");
  });

  it("give the HTML grammar the rebuilt JavaScript grammar to embed", () => {
    expect(html.find((grammar) => grammar.name === "javascript")).toEqual(shikiJavascript[0]);
  });
});

describe("makeRecipe and rebuildGrammar", () => {
  const base: Grammar & { scopeName: string } = {
    name: "base",
    scopeName: "source.b",
    patterns: [{ include: "#keep" }, { include: "#gone" }],
    repository: {
      keep: { match: "k", name: "keyword.b", captures: { 1: { name: "string.b" } } },
      gone: { begin: "<", end: ">", contentName: "meta.tag.b" },
      changed: { match: "c", name: "constant.b" },
    },
  };
  const grammar: Grammar & { scopeName: string; aliases: string[] } = {
    name: "other",
    scopeName: "source.o",
    aliases: ["o"],
    patterns: [{ include: "#keep" }],
    repository: {
      keep: { match: "k", name: "keyword.o", captures: { 1: { name: "string.o" } } },
      changed: { match: "C", name: "constant.o" },
      added: { match: "a", name: "variable.o" },
    },
  };

  it("rebuild the grammar from its base", () => {
    const recipe = makeRecipe(base, grammar, ".b", ".o");

    expect(recipe.drop).toEqual(["gone"]);
    expect(Object.keys(recipe.rules).sort()).toEqual(["added", "changed"]);
    expect(rebuildGrammar(base, recipe)).toEqual(grammar);
  });

  it("change neither the base nor the recipe", () => {
    const before = structuredClone(base);
    const recipe = makeRecipe(base, grammar, ".b", ".o");
    const saved = structuredClone(recipe);
    const rebuilt = rebuildGrammar(base, recipe) as typeof grammar;

    rebuilt.aliases.push("changed");
    (rebuilt.repository as Record<string, { name: string }>).added!.name = "changed";

    expect(base).toEqual(before);
    expect(recipe).toEqual(saved);
  });

  it("rename only scope names", () => {
    expect(renameScopes({ name: "a.b", contentName: "c.b", include: "#x.b", match: "\\.b" }, ".b", ".o")).toEqual({
      name: "a.o",
      contentName: "c.o",
      include: "#x.b",
      match: "\\.b",
    });
  });

  it("compare values whatever the order of their keys", () => {
    expect(isEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(isEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(isEqual([1, 2], [2, 1])).toBe(false);
    expect(isEqual([], {})).toBe(false);
  });
});

describe("the built page", () => {
  const assets = new URL("../../../dist/assets/", import.meta.url);
  const withText = (text: string): string[] =>
    readdirSync(assets).filter((file) => file.endsWith(".js") && readFileSync(new URL(file, assets), "utf8").includes(text));

  it("holds the TSX grammar once, and no JavaScript, JSX or TypeScript copy of it", () => {
    expect(withText("entity.other.attribute-name.tsx")).toHaveLength(1);
    expect(withText("entity.other.attribute-name.js")).toEqual([]);
  });
});
