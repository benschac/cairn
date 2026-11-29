/**
 * The longest Mermaid source lint accepts and the viewer draws, in characters. Pele's own limit is
 * 50,000, and the stack diagram `prd plan` writes into `spec.md` passed it at about 250 tasks, so
 * no plan could add a task. Lint and the viewer share this number: a block that passes lint draws.
 *
 * Raised as a stopgap. The diagram grows with every task; drawing fewer of them is the lasting fix.
 */
export const DIAGRAM_SOURCE_LIMIT = 200_000;
