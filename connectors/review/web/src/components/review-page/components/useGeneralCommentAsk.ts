import { askAgent } from "@web/api.js";
import { useState } from "react";

type GeneralCommentAsk = {
  askGeneralComment: () => Promise<void>;
  isAsking: boolean;
};

type GeneralCommentAskOptions = {
  generalComment: string;
  onGeneralCommentChange: (value: string) => void;
  onReload: () => Promise<void>;
};

/**
 * "Ask" for the whole-review comment: sends it to the agent now, clears the box, and reloads. Used by the summary rail's box
 * and by the Finish review dialog's, which edit the same text.
 */
export function useGeneralCommentAsk(options: GeneralCommentAskOptions): GeneralCommentAsk {
  const [isAsking, setIsAsking] = useState(false);

  return {
    askGeneralComment: async (): Promise<void> => {
      const body = options.generalComment.trim();

      if (body.length === 0) {
        return;
      }

      setIsAsking(true);

      try {
        await askAgent({ id: crypto.randomUUID(), body });
        options.onGeneralCommentChange("");
        await options.onReload();
      } finally {
        setIsAsking(false);
      }
    },
    isAsking,
  };
}
