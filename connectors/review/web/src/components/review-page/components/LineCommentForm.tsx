import { Button } from "@web/components/ui/index.js";
import type { SelectedLine } from "@web/discussions/buildReviewThreads.js";
import type { ReviewFile } from "@web/review-file.js";
import type { FC, FormEvent, KeyboardEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { describeDiffLines, getDefaultSide, resolveCommentTarget } from "./commentTarget.js";

type LineCommentFormProps = {
  file: ReviewFile;
  id: string;
  /** Escape, or the Cancel button. */
  onCancel: () => void;
  /** A valid place was entered: open the normal composer there. */
  onOpen: (target: SelectedLine) => void;
};

/**
 * The keyboard path to a comment: a small form with a start line, an optional end line and a side, all native labelled inputs.
 * Tab moves between them, Enter opens the normal composer at that place, Escape cancels. It exists because the diff library
 * picks lines only with the pointer.
 */
export const LineCommentForm: FC<LineCommentFormProps> = ({ file, id, onCancel, onOpen }) => {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [side, setSide] = useState<"new" | "old">(getDefaultSide(file));
  const [error, setError] = useState<string>();
  const first = useRef<HTMLInputElement>(null);
  const names = useId();

  useEffect(() => {
    first.current?.focus();
  }, []);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();

    const result = resolveCommentTarget(file, { end, side, start });

    if (result.ok) {
      setError(undefined);
      onOpen(result.target);
    } else {
      setError(result.message);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === "Enter" && event.target instanceof HTMLSelectElement) {
      // A select does not submit a form on Enter by itself.
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  };

  return (
    <form aria-label="Comment on lines" className="kbd-form" id={id} onKeyDown={handleKeyDown} onSubmit={submit}>
      <div className="kbd-field">
        <label className="label" htmlFor={`${names}-start`}>
          Start line
        </label>
        <input
          aria-describedby={error === undefined ? undefined : `${names}-error`}
          className="field field-mono"
          id={`${names}-start`}
          inputMode="numeric"
          min={1}
          onChange={(event) => {
            setStart(event.target.value);
          }}
          ref={first}
          required
          step={1}
          type="number"
          value={start}
        />
      </div>
      <div className="kbd-field">
        <label className="label" htmlFor={`${names}-end`}>
          End line (optional)
        </label>
        <input
          className="field field-mono"
          id={`${names}-end`}
          inputMode="numeric"
          min={1}
          onChange={(event) => {
            setEnd(event.target.value);
          }}
          step={1}
          type="number"
          value={end}
        />
      </div>
      <div className="kbd-field">
        <label className="label" htmlFor={`${names}-side`}>
          Side
        </label>
        <select
          className="field"
          data-wide=""
          id={`${names}-side`}
          onChange={(event) => {
            setSide(event.target.value === "old" ? "old" : "new");
          }}
          value={side}
        >
          <option value="new">New (added side)</option>
          <option value="old">Old (deleted side)</option>
        </select>
      </div>
      <Button type="submit" variant="primary">
        Open composer
      </Button>
      <Button onClick={onCancel}>Cancel</Button>
      <p className="kbd-hint">
        Lines in this diff: new {describeDiffLines(file, "new")}; old {describeDiffLines(file, "old")}. Enter opens the
        composer, Esc cancels.
      </p>
      {error === undefined ? undefined : (
        <p className="note note-deny" id={`${names}-error`} role="alert">
          {error}
        </p>
      )}
    </form>
  );
};
