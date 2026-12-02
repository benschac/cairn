import { PrdSectionId, SectionId, TaskId, TaskStatus, type Trace } from "@prddd/contract";
import { UiSchema } from "@effect/ui";
import { Array, HashSet, MutableRef, Number, Option, Order, Schema, String } from "effect";

import { stackBoxesOf } from "./boxes.ts";
import { codeScreenOf } from "./codeView.ts";
import { nodeShownBy, planNodeOf } from "./detail.ts";
import { copyLinksOf } from "./links.ts";
import { Message } from "./message.ts";
import { Screen, loadedTraceOf, type Menu, type MenuPage, type Model } from "./model.ts";
import { Range } from "./range.ts";
import { currentOf, searchedSectionOf } from "./reader.ts";
import {
  SearchResult,
  activeNodeOf,
  buildIndex,
  fieldOf,
  resultOrder,
  search,
  searchTrace,
} from "./search.ts";
import { Node, chainOf, nodeTitleOf } from "./trace.ts";

/** The trigger in the toolbar, which a click on opens the menu from and focus returns to. */
export const MENU_TRIGGER_ID = "menu-trigger";

/** The menu's query input. */
export const MENU_INPUT_ID = "menu-input";

/** The menu's listbox, which the input controls. */
export const MENU_LISTBOX_ID = "menu-results";

/** The option for the result at `index`, which the input names as its active descendant. */
export const menuOptionId = (index: number): string => `menu-option-${index}`;

/** What a result is, which decides its group. */
export type MenuKind = "prd" | "spec" | "task" | "command";

/** The groups a query's results come in, always in this order. */
export const GROUP_ORDER: ReadonlyArray<MenuKind> = ["prd", "spec", "task", "command"];

export const GROUP_LABELS = {
  command: "Commands",
  prd: "PRD",
  spec: "Spec",
  task: "Tasks",
} satisfies Record<MenuKind, string>;

/** The commands: the controls the viewer already has, and the pages the menu can open. */
export const CommandId = Schema.Literals([
  "copyLink",
  "foldTrunks",
  "full",
  "models",
  "openCode",
  "searchPrd",
  "searchSpec",
  "searchTasks",
  "summary",
  "titles",
  "unfoldTrunks",
]);
export type CommandId = typeof CommandId.Type;

/** What running a result does: selects a node as search does, or runs a command. */
export const MenuAction = UiSchema.TaggedEnum({
  Run: { command: CommandId },
  Select: { node: Node },
});
export type MenuAction = typeof MenuAction.Type;

/** A task result's status and ID, for the dot and the tag before its title. */
export const TaskMark = Schema.Struct({ id: TaskId, status: TaskStatus });
export type TaskMark = typeof TaskMark.Type;

/**
 * One row of the menu: its kind, its title with the ranges the query matched in it, what ran it
 * matched when that was not the title, and what running it does. A task also has its status and ID.
 */
export const MenuResult = Schema.Struct({
  action: MenuAction,
  kind: Schema.Literals(["prd", "spec", "task", "command"]),
  maybeMatch: Schema.Option(SearchResult),
  maybeTask: Schema.Option(TaskMark),
  ranges: Schema.Array(Range),
  title: Schema.String,
});
export type MenuResult = typeof MenuResult.Type;

/**
 * A row as the menu builds it: the result, and the search match that ranks it when the query found
 * it. A command's match is in its own title, so it ranks against the trace's matches alike.
 */
interface Row {
  readonly maybeRank: Option.Option<SearchResult>;
  readonly result: MenuResult;
}

const unranked = (result: MenuResult): Row => ({ maybeRank: Option.none(), result });

// COMMANDS

interface MenuCommand {
  readonly id: CommandId;
  /** The message running it sends, or none when it does not apply to what is in view. */
  readonly maybeMessageOf: (model: Model) => Option.Option<Message>;
  readonly titleOf: (model: Model) => string;
}

const onReader = (model: Model): boolean => Screen.guards.Reader(model.screen);

const onStacks = (model: Model): boolean => onReader(model) && model.layout === "stacks";

/** The last trunks laid out, for the trace and folds they were laid out for. */
const trunksCache = MutableRef.make<
  Option.Option<{
    readonly trace: Trace;
    readonly trunks: ReturnType<typeof trunksFor>;
    readonly unfolded: Model["reader"]["unfolded"];
  }>
>(Option.none());

const trunksFor = (trace: Trace, unfolded: Model["reader"]["unfolded"]) =>
  Array.flatMap(stackBoxesOf(trace.tasks, unfolded), (box) => Array.fromOption(box.maybeTrunk));

/**
 * The finished trunks of the stacks pane, folded or open as the reader has them. Laying the stacks
 * out is not cheap and every command asks, so the last answer is kept.
 */
export const trunksOf = (model: Model): ReturnType<typeof trunksFor> =>
  Option.match(loadedTraceOf(model.trace), {
    onNone: () => [],
    onSome: (trace) =>
      Option.match(
        Option.filter(
          MutableRef.get(trunksCache),
          (cached) => cached.trace === trace && cached.unfolded === model.reader.unfolded,
        ),
        {
          onNone: () => {
            const trunks = trunksFor(trace, model.reader.unfolded);
            MutableRef.set(
              trunksCache,
              Option.some({ trace, trunks, unfolded: model.reader.unfolded }),
            );
            return trunks;
          },
          onSome: (cached) => cached.trunks,
        },
      ),
  });

/** A Stacks command that applies while some finished trunk is folded or open. */
const trunkCommand = (
  id: CommandId,
  title: string,
  isFoldedWanted: boolean,
  message: Message,
): MenuCommand => ({
  id,
  maybeMessageOf: (model) =>
    onStacks(model) && Array.some(trunksOf(model), (trunk) => trunk.isFolded === isFoldedWanted)
      ? Option.some(message)
      : Option.none(),
  titleOf: () => title,
});

/** A command that applies whenever the Stacks layout is visible. */
const stacksCommand = (
  id: CommandId,
  titleOf: (model: Model) => string,
  message: Message,
): MenuCommand => ({
  id,
  maybeMessageOf: (model) => (onStacks(model) ? Option.some(message) : Option.none()),
  titleOf,
});

const pageCommand = (id: CommandId, title: string, page: MenuPage): MenuCommand => ({
  id,
  maybeMessageOf: () => Option.some(Message.OpenedMenuPage({ page })),
  titleOf: () => title,
});

/** The task the detail panel shows, when it has commits to open the code view on. */
const codeTaskOf = (model: Model): Option.Option<TaskId> =>
  Option.flatMap(
    Option.all({
      node: Option.flatMap(nodeShownBy(model.detail), planNodeOf),
      trace: loadedTraceOf(model.trace),
    }),
    ({ node, trace }) =>
      Node.match(node, {
        section: () => Option.none(),
        task: ({ id }) =>
          Option.filter(
            Option.map(codeScreenOf(trace, id, Option.none()), () => id),
            () =>
              Array.some(
                trace.tasks,
                (task) => task.id === id && Array.isReadonlyArrayNonEmpty(task.commits),
              ),
          ),
      }),
  );

/** Every command, in the order the menu lists them. Each applies to some of what can be in view. */
const COMMANDS: ReadonlyArray<MenuCommand> = [
  stacksCommand(
    "models",
    (model) => (model.isShowingModels ? "Hide models and reasoning" : "Show models and reasoning"),
    Message.ClickedModelsSwitch(),
  ),
  stacksCommand("titles", () => "Cards: Titles", Message.ClickedDensity({ density: "titles" })),
  stacksCommand("summary", () => "Cards: Summary", Message.ClickedDensity({ density: "summary" })),
  stacksCommand("full", () => "Cards: Full spec", Message.ClickedDensity({ density: "full" })),
  trunkCommand("foldTrunks", "Fold finished trunks", false, Message.ClickedFoldTrunks()),
  trunkCommand("unfoldTrunks", "Unfold finished trunks", true, Message.ClickedUnfoldTrunks()),
  {
    id: "openCode",
    maybeMessageOf: (model) =>
      Option.filter(
        Option.map(codeTaskOf(model), (id) =>
          Message.ClickedOpenCode({ id, maybeSha: Option.none() }),
        ),
        () => onReader(model),
      ),
    titleOf: () => "Open the code view",
  },
  {
    id: "copyLink",
    maybeMessageOf: (model) =>
      Option.map(copyLinksOf(model).maybeWhole, (path) => Message.ClickedCopyLink({ path })),
    titleOf: () => "Copy a link to what is in view",
  },
  pageCommand("searchTasks", "Search tasks…", "tasks"),
  pageCommand("searchPrd", "Search the PRD…", "prd"),
  pageCommand("searchSpec", "Search the spec…", "spec"),
];

/** Whether a command applies to what is in view; one that does not is not listed. */
export const appliesTo = (command: MenuCommand, model: Model): boolean =>
  Option.isSome(command.maybeMessageOf(model));

/** The message that running a command sends; none when it no longer applies. */
export const commandMessageOf = (model: Model, id: CommandId): Option.Option<Message> =>
  Option.flatMap(
    Array.findFirst(COMMANDS, (command) => command.id === id),
    (command) => command.maybeMessageOf(model),
  );

const commandResult = (
  command: MenuCommand,
  model: Model,
  ranges: ReadonlyArray<Range>,
): MenuResult => ({
  action: MenuAction.Run({ command: command.id }),
  kind: "command",
  maybeMatch: Option.none(),
  maybeTask: Option.none(),
  ranges,
  title: command.titleOf(model),
});

/** The commands that apply, as results with no matched ranges. */
const commandsOf = (model: Model): ReadonlyArray<MenuResult> =>
  Array.map(
    Array.filter(COMMANDS, (command) => appliesTo(command, model)),
    (command) => commandResult(command, model, []),
  );

/**
 * The commands whose titles the query finds, best first, ranked by the engine the search uses. The
 * titles are indexed as tasks named after their position, which no trace holds.
 */
const matchingCommandsOf = (model: Model, query: string): ReadonlyArray<Row> => {
  const applicable = Array.filter(COMMANDS, (command) => appliesTo(command, model));
  const entries = Array.map(applicable, (command, position) => ({
    command,
    id: TaskId.make(`c${position}`),
  }));
  const found = search(
    buildIndex(
      Array.map(entries, ({ command, id }) => ({
        fields: [fieldOf("title", command.titleOf(model))],
        node: { id, kind: "task" as const },
      })),
    ),
    query,
  );
  return Array.flatMap(found, (result) =>
    Array.fromOption(
      Option.map(
        Array.findFirst(entries, ({ id }) => id === result.node.id),
        ({ command }): Row => ({
          maybeRank: Option.some(result),
          result: commandResult(command, model, result.field === "title" ? result.ranges : []),
        }),
      ),
    ),
  );
};

// RESULTS

const isPrdSection = Schema.is(PrdSectionId);

/** The kind of result a node is: a PRD section, a spec section or a task. */
export const kindOf = (node: Node): Exclude<MenuKind, "command"> =>
  Node.match(node, {
    section: ({ id }) => (isPrdSection(id) ? ("prd" as const) : ("spec" as const)),
    task: () => "task" as const,
  });

const taskMarkOf = (trace: Trace, node: Node): Option.Option<TaskMark> =>
  Node.match(node, {
    section: () => Option.none(),
    task: ({ id }) =>
      Option.map(
        Array.findFirst(trace.tasks, (task) => task.id === id),
        (task) => ({ id, status: task.status }),
      ),
  });

const nodeResult = (
  trace: Trace,
  node: Node,
  maybeMatch: Option.Option<SearchResult>,
): MenuResult => {
  const isTitle = Option.exists(maybeMatch, (match) => match.field === "title");
  return {
    action: MenuAction.Select({ node }),
    kind: kindOf(node),
    maybeMatch,
    maybeTask: taskMarkOf(trace, node),
    ranges: Option.match(maybeMatch, {
      onNone: () => [],
      onSome: (match) => (isTitle ? match.ranges : []),
    }),
    // A title match's ranges are in the text the search matched, which is the title as it reads.
    title: Option.match(
      Option.filter(maybeMatch, () => isTitle),
      {
        onNone: () => nodeTitleOf(trace, node),
        onSome: (match) => match.text,
      },
    ),
  };
};

/** The query's results over the trace. The last query is kept, so a render and an update share it. */
const foundCache = MutableRef.make<
  Option.Option<{
    readonly query: string;
    readonly results: ReadonlyArray<SearchResult>;
    readonly trace: Trace;
  }>
>(Option.none());

const foundOf = (trace: Trace, query: string): ReadonlyArray<SearchResult> =>
  Option.match(
    Option.filter(
      MutableRef.get(foundCache),
      (cached) => cached.trace === trace && cached.query === query,
    ),
    {
      onNone: () => {
        const results = searchTrace(trace, query);
        MutableRef.set(foundCache, Option.some({ query, results, trace }));
        return results;
      },
      onSome: (cached) => cached.results,
    },
  );

/** Every node of one kind in the trace, in document order, which a page lists before a query. */
const nodesOfKind = (trace: Trace, kind: Exclude<MenuKind, "command">): ReadonlyArray<Node> =>
  kind === "task"
    ? Array.map(trace.tasks, (task): Node => ({ id: task.id, kind: "task" }))
    : Array.map(kind === "prd" ? trace.prd.sections : trace.spec.sections, (section): Node => ({
        id: SectionId.make(section.id),
        kind: "section",
      }));

/** The section the reader is on as far as search and the pin decide: not what a menu previews. */
const currentSectionOf = (model: Model, trace: Trace): Option.Option<PrdSectionId> =>
  currentOf(model.reader, searchedSectionOf(trace, activeNodeOf(model.search)));

/** The tasks of the chain of the current section, in task order. */
const currentTasksOf = (model: Model, trace: Trace): ReadonlyArray<Node> =>
  Option.match(currentSectionOf(model, trace), {
    onNone: () => [],
    onSome: (id) => {
      const { tasks } = chainOf(trace, { id: SectionId.make(id), kind: "section" });
      return Array.map(
        Array.filter(trace.tasks, (task) => HashSet.has(tasks, task.id)),
        (task): Node => ({ id: task.id, kind: "task" }),
      );
    },
  });

const PAGE_KINDS = {
  prd: "prd",
  spec: "spec",
  tasks: "task",
} satisfies Record<Exclude<MenuPage, "root">, Exclude<MenuKind, "command">>;

const isBlank = (query: string): boolean => String.isEmpty(String.trim(query));

/** The query's results of one kind, in the search's order, each ranked by its match. */
const foundRowsOf = (
  trace: Trace,
  query: string,
  kind: Exclude<MenuKind, "command">,
): ReadonlyArray<Row> =>
  Array.map(
    Array.filter(foundOf(trace, query), (result) => kindOf(result.node) === kind),
    (result) => ({
      maybeRank: Option.some(result),
      result: nodeResult(trace, result.node, Option.some(result)),
    }),
  );

const rootRows = (model: Model, menu: Menu): ReadonlyArray<Row> =>
  Option.match(loadedTraceOf(model.trace), {
    onNone: () =>
      isBlank(menu.query)
        ? Array.map(commandsOf(model), unranked)
        : matchingCommandsOf(model, menu.query),
    onSome: (trace) =>
      isBlank(menu.query)
        ? Array.map(
            Array.appendAll(
              commandsOf(model),
              Array.map(currentTasksOf(model, trace), (node) =>
                nodeResult(trace, node, Option.none()),
              ),
            ),
            unranked,
          )
        : Array.appendAll(
            Array.flatMap(["prd", "spec", "task"] as const, (kind) =>
              foundRowsOf(trace, menu.query, kind),
            ),
            matchingCommandsOf(model, menu.query),
          ),
  });

const pageRows = (
  model: Model,
  menu: Menu,
  kind: Exclude<MenuKind, "command">,
): ReadonlyArray<Row> =>
  Option.match(loadedTraceOf(model.trace), {
    onNone: () => [],
    onSome: (trace) =>
      isBlank(menu.query)
        ? Array.map(nodesOfKind(trace, kind), (node) =>
            unranked(nodeResult(trace, node, Option.none())),
          )
        : foundRowsOf(trace, menu.query, kind),
  });

/** The open menu's rows, in the order it lists them; nothing while it is closed. */
const menuRowsOf = (model: Model): ReadonlyArray<Row> =>
  Option.match(model.maybeMenu, {
    onNone: () => [],
    onSome: (menu) =>
      menu.page === "root" ? rootRows(model, menu) : pageRows(model, menu, PAGE_KINDS[menu.page]),
  });

/**
 * What the open menu lists, in the order it shows and Up and Down walk it; nothing while it is
 * closed. With an empty query on the first page it is the commands, then the tasks of the current
 * section. With a query it is the fuzzy search's results grouped PRD, Spec, Tasks, then the
 * commands the query finds. On a page of its own only that kind is listed.
 */
export const menuResultsOf = (model: Model): ReadonlyArray<MenuResult> =>
  Array.map(menuRowsOf(model), (row) => row.result);

/** The active result, when the active index is in the list. */
export const activeResultOf = (model: Model): Option.Option<MenuResult> =>
  Option.flatMap(model.maybeMenu, (menu) => Array.get(menuResultsOf(model), menu.active));

/**
 * The node the open menu previews: the active result's, when it selects one. The chain behind the
 * menu is the search's active result's while the menu is closed, or while it has no node active.
 */
export const previewedNodeOf = (model: Model): Option.Option<Node> =>
  Option.orElse(
    Option.flatMap(activeResultOf(model), (result) =>
      MenuAction.match(result.action, {
        Run: () => Option.none(),
        Select: ({ node }) => Option.some(node),
      }),
    ),
    () => activeNodeOf(model.search),
  );

/** A listed row's place in the list and the match that ranks it. */
interface Placed {
  readonly index: number;
  readonly match: SearchResult;
}

const placedOrder: Order.Order<Placed> = Order.mapInput(
  resultOrder,
  (placed: Placed) => placed.match,
);

const bestOf = (ranked: ReadonlyArray<Placed>): Option.Option<Placed> =>
  Option.orElse(
    // An ID ranked first is exact enough to keep ahead of any title.
    Option.filter(Array.head(ranked), ({ match }) => match.field === "id"),
    () =>
      Option.orElse(
        Array.findFirst(ranked, ({ match }) => match.field === "title"),
        () => Array.head(ranked),
      ),
  );

/**
 * The result a new query makes active, wherever its group lists it, so Enter right after typing
 * runs the best match. Only the rows the page lists are ranked, commands among them: an ID ranked
 * first, else the best match in a title, which is what a person names, else the best match. Rows
 * that rank the same keep the order the menu lists them in. The first result when the query is
 * empty, or nothing the page lists was matched.
 */
export const firstActiveOf = (model: Model): number =>
  Option.getOrElse(
    Option.flatMap(
      Option.filter(model.maybeMenu, (menu) => !isBlank(menu.query)),
      () =>
        Option.map(
          bestOf(
            Array.sort(
              Array.getSomes(
                Array.map(menuRowsOf(model), (row, index) =>
                  Option.map(row.maybeRank, (match): Placed => ({ index, match })),
                ),
              ),
              placedOrder,
            ),
          ),
          ({ index }) => index,
        ),
    ),
    () => 0,
  );

/** The index one result along, wrapping at both ends; the first when there are no results. */
export const wrappedIndex = (active: number, step: -1 | 1, count: number): number =>
  count <= 0 ? 0 : Number.remainder(active + step + count, count);
