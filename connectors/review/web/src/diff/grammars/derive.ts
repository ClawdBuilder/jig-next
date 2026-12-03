// Shiki's JavaScript, JSX and TypeScript grammars are near-copies of its TSX grammar. VS Code makes its JavaScript and JSX
// grammars by renaming the TSX grammar's scopes (".tsx" to ".js" and to ".js.jsx"), and the TypeScript grammar differs
// from TSX in about 25 of its rules (TSX has JSX tags where TypeScript has `<Type>value` casts). So dist/ holds the TSX
// grammar once and the page rebuilds the other three from it, each with a recipe vite.config.ts works out from the
// installed grammars when the page is built. A rebuilt grammar is equal to Shiki's (the build checks it, and so do the
// tests), so code gets the same scopes and the same colours.

/** A TextMate grammar as Shiki registers it. */
export interface Grammar {
  readonly name: string;
  readonly patterns: readonly unknown[];
  readonly repository: object;
}

/** How to rebuild a grammar from a base grammar. */
export interface GrammarRecipe {
  /** The base grammar's scope suffix, and the suffix the rebuilt grammar has in its place. */
  readonly rename: readonly [from: string, to: string];
  /** The grammar's fields other than its rules: name, scopeName, displayName, aliases. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Its top-level patterns, when they are not the renamed base's. */
  readonly patterns?: readonly unknown[];
  /** The base's rules it does not have. */
  readonly drop: readonly string[];
  /** The rules it adds, or has in another form, as they are in the grammar. */
  readonly rules: Readonly<Record<string, unknown>>;
}

/** A copy of `value` with `from` replaced by `to` in every scope name: the `name` and `contentName` of each rule. */
export function renameScopes<T>(value: T, from: string, to: string): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => renameScopes(item, from, to)) as T;
  }

  if (value === null || typeof value !== "object") {
    return value;
  }

  const copy: Record<string, unknown> = {};

  for (const [key, item] of Object.entries(value)) {
    copy[key] =
      (key === "name" || key === "contentName") && typeof item === "string"
        ? item.replaceAll(from, to)
        : renameScopes(item, from, to);
  }

  return copy as T;
}

/** Whether two JSON values are equal, whatever the order of their keys. */
export function isEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }

  if (a === null || b === null || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);

  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && isEqual(left[key], right[key]));
}

/** The recipe that rebuilds `grammar` from `base`, whose scopes end in `from` where the grammar's end in `to`. */
export function makeRecipe(base: Grammar, grammar: Grammar, from: string, to: string): GrammarRecipe {
  const renamed = renameScopes(base, from, to);
  const renamedRules = renamed.repository as Record<string, unknown>;
  const { patterns, repository, ...fields } = grammar;
  const rules = repository as Record<string, unknown>;

  return {
    rename: [from, to],
    fields,
    ...(isEqual(renamed.patterns, patterns) ? {} : { patterns }),
    drop: Object.keys(renamedRules).filter((rule) => !Object.hasOwn(rules, rule)),
    rules: Object.fromEntries(Object.entries(rules).filter(([rule, value]) => !isEqual(renamedRules[rule], value))),
  };
}

/** The grammar `recipe` describes, rebuilt from `base`. Leaves `base` and `recipe` as they are. */
export function rebuildGrammar(base: Grammar, recipe: GrammarRecipe): Grammar {
  const [from, to] = recipe.rename;
  const repository = renameScopes(base.repository, from, to) as Record<string, unknown>;

  for (const rule of recipe.drop) {
    delete repository[rule];
  }

  Object.assign(repository, structuredClone(recipe.rules));

  return {
    ...structuredClone(recipe.fields),
    patterns: recipe.patterns === undefined ? renameScopes(base.patterns, from, to) : structuredClone(recipe.patterns),
    repository,
  } as Grammar;
}

/** The grammar `recipe` describes, rebuilt from the TSX grammar in Shiki's TSX grammar module (`@shikijs/langs/tsx`). */
export function rebuildFromTsx<G extends Grammar>(tsx: readonly G[], recipe: GrammarRecipe): G {
  const base = tsx.find((grammar) => grammar.name === "tsx");

  if (base === undefined) {
    throw new Error("Shiki's TSX grammar module holds no TSX grammar");
  }

  return rebuildGrammar(base, recipe) as G;
}
