// The recipes vite.config.ts works out when the page is built, one for each grammar rebuilt from TSX (see derive.ts).
declare module "virtual:review-grammar-recipe/*" {
  const recipe: import("./derive.ts").GrammarRecipe;
  export default recipe;
}
