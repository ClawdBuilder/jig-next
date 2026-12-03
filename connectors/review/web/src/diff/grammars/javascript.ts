// Shiki's JavaScript grammar, rebuilt from its TSX grammar (see derive.ts). The HTML grammar's embedded JavaScript is this one
// too (vite.config.ts).
import tsx from "@shikijs/langs/tsx";
import recipe from "virtual:review-grammar-recipe/javascript";

import { rebuildFromTsx } from "./derive.js";

export default [rebuildFromTsx(tsx, recipe)];
