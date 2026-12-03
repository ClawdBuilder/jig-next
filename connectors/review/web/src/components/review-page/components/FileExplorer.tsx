import { Chevron } from "@web/components/ui/index.js";
import type { FC, ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";

import type { FileReviewMetrics } from "./reviewMetrics.js";

type FileExplorerProps = {
  files: FileReviewMetrics[];
  isViewed: (filePath: string) => boolean;
  onViewedChange: (filePath: string, isViewed: boolean) => void;
  viewedCount: number;
};

type TreeNode = {
  children: Map<string, TreeNode>;
  file?: FileReviewMetrics;
  name: string;
  path: string;
};

/**
 * The left rail: how many files are viewed, and the file tree. Each file shows its added and deleted lines and its comments,
 * has a Viewed checkbox, and is marked with a lime square while it is the one open on the page.
 */
export const FileExplorer: FC<FileExplorerProps> = ({ files, isViewed, onViewedChange, viewedCount }) => {
  const tree = useMemo(() => buildFileTree(files), [files]);
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(() => new Set());
  const [currentAnchorId, setCurrentAnchorId] = useCurrentFile(files);

  const toggle = (path: string): void => {
    setCollapsedPaths((current) => {
      const next = new Set(current);

      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }

      return next;
    });
  };

  return (
    <aside aria-label="Files" className="rail rail-left">
      <div className="tree-head">
        <p className="tree-progress">
          <span className="label">Files</span>
          <span className="muted num">
            <b>{viewedCount.toString()}</b> of {files.length.toString()} viewed
          </span>
        </p>
        <div
          aria-label="Files viewed"
          aria-valuemax={files.length}
          aria-valuemin={0}
          aria-valuenow={viewedCount}
          className="meter"
          role="meter"
        >
          <i style={{ width: `${(files.length === 0 ? 0 : (viewedCount / files.length) * 100).toString()}%` }} />
        </div>
      </div>
      <nav aria-label="Changed files">
        <ul className="tree">
          {[...tree.children.values()].map((node) =>
            renderTreeNode({
              collapsedPaths,
              currentAnchorId,
              isViewed,
              node,
              onOpen: setCurrentAnchorId,
              onViewedChange,
              toggle,
            }),
          )}
        </ul>
      </nav>
    </aside>
  );
};

type RenderOptions = {
  collapsedPaths: Set<string>;
  currentAnchorId: string | undefined;
  isViewed: (filePath: string) => boolean;
  node: TreeNode;
  onOpen: (anchorId: string) => void;
  onViewedChange: (filePath: string, isViewed: boolean) => void;
  toggle: (path: string) => void;
};

function renderTreeNode(options: RenderOptions): ReactNode {
  const { node } = options;

  if (node.file !== undefined) {
    return renderFileNode(node.file, options);
  }

  const isCollapsed = options.collapsedPaths.has(node.path);

  return (
    <li key={node.path}>
      <button
        aria-expanded={!isCollapsed}
        className="tree-folder-btn"
        onClick={() => {
          options.toggle(node.path);
        }}
        title={node.path}
        type="button"
      >
        <Chevron size={12} />
        <span>{node.name}</span>
      </button>
      {isCollapsed ? undefined : (
        <ul>{[...node.children.values()].map((child) => renderTreeNode({ ...options, node: child }))}</ul>
      )}
    </li>
  );
}

function renderFileNode(file: FileReviewMetrics, options: RenderOptions): ReactNode {
  const viewed = options.isViewed(file.filePath);
  const isCurrent = options.currentAnchorId === file.anchorId;
  const name = file.filePath.split("/").at(-1) ?? file.filePath;

  return (
    <li
      className="tree-file"
      data-current={isCurrent ? "" : undefined}
      data-viewed={viewed ? "" : undefined}
      key={file.filePath}
    >
      <input
        aria-label={`Viewed: ${file.filePath}`}
        checked={viewed}
        className="tick"
        onChange={(event) => {
          options.onViewedChange(file.filePath, event.target.checked);
        }}
        type="checkbox"
      />
      <a
        aria-current={isCurrent ? "location" : undefined}
        className="tree-link"
        href={`#${file.anchorId}`}
        onClick={() => {
          options.onOpen(file.anchorId);
        }}
        title={file.filePath}
      >
        <span className="tree-name">
          {isCurrent ? <span aria-hidden="true" className="here" /> : undefined}
          <span>{name}</span>
        </span>
        <span className="tree-meta">
          <span className="add">+{file.stats.added}</span>
          <span className="del">−{file.stats.deleted}</span>
          <span>
            {file.messages.toString()} {file.messages === 1 ? "comment" : "comments"}
          </span>
          {file.changedSinceLastReview ? <span className="changed">changed</span> : undefined}
        </span>
      </a>
    </li>
  );
}

/**
 * The file the page is showing: the last one whose top has passed just under the top bar. A click on the tree sets it at
 * once; the next scroll takes over.
 */
function useCurrentFile(files: FileReviewMetrics[]): [string | undefined, (anchorId: string) => void] {
  const [current, setCurrent] = useState<string>();

  useEffect(() => {
    let frame = 0;
    const update = (): void => {
      frame = 0;

      const topbar = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--topbar-h"));
      const line = (Number.isFinite(topbar) ? topbar : 48) + 24;
      let found = files.at(0)?.anchorId;

      for (const file of files) {
        const element = document.getElementById(file.anchorId);

        if (element !== null && element.getBoundingClientRect().top <= line) {
          found = file.anchorId;
        }
      }

      setCurrent(found);
    };
    const schedule = (): void => {
      if (frame === 0) {
        frame = window.requestAnimationFrame(update);
      }
    };

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);

    return (): void => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [files]);

  return [current, setCurrent];
}

function buildFileTree(files: FileReviewMetrics[]): TreeNode {
  const root: TreeNode = { children: new Map(), name: "", path: "" };

  for (const file of files) {
    addFileToTree(root, file);
  }

  sortTree(root);

  return root;
}

function addFileToTree(root: TreeNode, file: FileReviewMetrics): void {
  const segments = file.filePath.split("/");
  let current = root;

  for (const [index, segment] of segments.entries()) {
    const path = current.path.length === 0 ? segment : `${current.path}/${segment}`;
    const isFile = index === segments.length - 1;
    const next: TreeNode = current.children.get(segment) ?? {
      children: new Map(),
      name: segment,
      path,
    };

    if (isFile) {
      next.file = file;
    }

    current.children.set(segment, next);
    current = next;
  }
}

function sortTree(node: TreeNode): void {
  node.children = new Map(
    [...node.children.entries()].sort(([, left], [, right]) => {
      if ((left.file === undefined) !== (right.file === undefined)) {
        return left.file === undefined ? -1 : 1;
      }

      return left.name.localeCompare(right.name);
    }),
  );

  for (const child of node.children.values()) {
    sortTree(child);
  }
}
