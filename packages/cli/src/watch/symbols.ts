import type { TaskStatus } from "@prddd/contract";

/** What a status is drawn as: its symbol everywhere, and its word beside it in the detail pane. */
export interface StatusSymbol {
  readonly symbol: string;
  readonly word: string;
}

export interface Symbols {
  readonly status: { readonly [S in TaskStatus]: StatusSymbol };
  /** The tree connector before a row that has later siblings. */
  readonly branch: string;
  /** The tree connector before the last row of its siblings. */
  readonly lastBranch: string;
  /** Beside a task that waits for a human before it lands. */
  readonly gate: string;
  /** Before the selected row. */
  readonly selected: string;
  /** The column between the two panes. */
  readonly divider: string;
}

const words = {
  pending: "pending",
  running: "running",
  blocked_on_human: "blocked on a human",
  failed: "failed",
  done: "done",
  landed: "landed",
} as const;

const unicodeSymbols: Symbols = {
  branch: "├─ ",
  divider: "│",
  gate: "⚑",
  lastBranch: "└─ ",
  selected: ">",
  status: {
    blocked_on_human: { symbol: "⚑", word: words.blocked_on_human },
    done: { symbol: "✓", word: words.done },
    failed: { symbol: "✕", word: words.failed },
    landed: { symbol: "⇡", word: words.landed },
    pending: { symbol: "○", word: words.pending },
    running: { symbol: "◐", word: words.running },
  },
};

const asciiSymbols: Symbols = {
  branch: "|- ",
  divider: "|",
  gate: "G!",
  lastBranch: "\\- ",
  selected: ">",
  status: {
    blocked_on_human: { symbol: "!", word: words.blocked_on_human },
    done: { symbol: "v", word: words.done },
    failed: { symbol: "x", word: words.failed },
    landed: { symbol: "^", word: words.landed },
    pending: { symbol: "o", word: words.pending },
    running: { symbol: "~", word: words.running },
  },
};

/** The Unicode set, or the ASCII set for a terminal that is not UTF-8. */
export const symbolsFor = (unicode: boolean): Symbols => (unicode ? unicodeSymbols : asciiSymbols);
