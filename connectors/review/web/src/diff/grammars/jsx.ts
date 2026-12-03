// Shiki's JSX grammar, rebuilt from its TSX grammar (see derive.ts).
import tsx from "@shikijs/langs/tsx";
import recipe from "virtual:review-grammar-recipe/jsx";

import { rebuildFromTsx } from "./derive.js";

export default [rebuildFromTsx(tsx, recipe)];
