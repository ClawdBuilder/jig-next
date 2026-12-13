// Asking the server what a git rule means while it is typed: one request for a rule, a moment after the person stops typing,
// and the last answer kept while the next one is on its way, so the examples do not flicker. Nothing is asked where the
// workbench cannot answer (`enabled` is false) or while the rule says nothing yet.
import { useEffect, useState } from "react";
import type { UiRuleExplainRequest, UiRuleExplanation } from "../../src/types.ts";
import { useDebounced } from "./hooks.ts";

export type Explain = (request: UiRuleExplainRequest) => Promise<UiRuleExplanation>;

const QUIET_MS = 250;

export function useExplanation(request: UiRuleExplainRequest | undefined, enabled: boolean, explain: Explain): UiRuleExplanation | undefined {
  const key = request === undefined ? "" : JSON.stringify(request);
  const settled = useDebounced(key, QUIET_MS);
  const [said, setSaid] = useState<UiRuleExplanation | undefined>();
  useEffect(() => {
    if (!enabled || settled === "") {
      setSaid(undefined);
      return undefined;
    }
    let live = true;
    explain(JSON.parse(settled) as UiRuleExplainRequest).then(
      (answer) => {
        if (live) setSaid(answer);
      },
      () => {
        if (live) setSaid(undefined);
      },
    );
    return () => {
      live = false;
    };
    // `explain` is the page's own function and does not change.
  }, [settled, enabled]);
  return request === undefined || !enabled ? undefined : said;
}
