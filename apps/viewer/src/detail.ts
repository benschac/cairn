import { NoteId, SectionId } from "@prddd/contract";
import { Array, Option, Schema } from "effect";

import { Node, SectionNode, TaskNode } from "./trace.ts";

/** A comment thread as a node of the trail (see spec.hosted-launch.comments-in-the-reader), by its root comment. */
export const ThreadNode = Schema.Struct({ id: NoteId, kind: Schema.Literal("thread") });

/** The composer of a new thread on a section, before there is a thread to open. */
export const DraftNode = Schema.Struct({ id: SectionId, kind: Schema.Literal("draft") });

/**
 * What the detail panel's trail holds: a section or a task, and in the hosted reader a comment
 * thread, or the composer that starts one.
 */
export const DetailNode = Schema.Union([SectionNode, TaskNode, ThreadNode, DraftNode]).pipe(
  Schema.toTaggedUnion("kind"),
);
export type DetailNode = typeof DetailNode.Type;

/**
 * The detail panel's trail (see spec.viewer.detail-panel): the nodes opened in it, first to last.
 * An empty trail is a closed panel, and the last node is the one shown.
 */
export type Trail = ReadonlyArray<DetailNode>;

/** The id of the open panel's heading, which names the panel and takes focus when its node changes. */
export const DETAIL_HEADING_ID = "detail-heading";

/** A closed panel. */
export const CLOSED: Trail = [];

const isNode = Schema.is(Node);

/** The section or task a trail node is; none for a thread or a draft. */
export const planNodeOf = (node: DetailNode): Option.Option<Node> =>
  Option.liftPredicate(node, isNode);

/** Whether a trail node is a comment thread or the composer of one: all the hosted reader's panel draws. */
export const isCommentNode = (node: DetailNode): boolean =>
  DetailNode.guards.thread(node) || DetailNode.guards.draft(node);

/** A new trail on one node: what a task row or a chip opens, whatever was open before. */
export const openedOn = (node: DetailNode): Trail => [node];

/** The trail with a node opened from inside the panel added at its end. */
export const extendedBy = (trail: Trail, node: DetailNode): Trail => Array.append(trail, node);

/** The trail cut back to the step at `index`, which stays; a step the trail does not have changes nothing. */
export const cutBackTo = (trail: Trail, index: number): Trail =>
  Option.match(Array.get(trail, index), {
    onNone: () => trail,
    onSome: () => Array.take(trail, index + 1),
  });

const nodeEquivalence = Schema.toEquivalence(DetailNode);

/**
 * The trail ending on a node: added at its end unless the trail already ends on it. A commit a link
 * opens puts its task there this way, so the trail's last task is the code view's.
 */
export const endingOn = (trail: Trail, node: DetailNode): Trail =>
  Option.exists(nodeShownBy(trail), (last) => nodeEquivalence(last, node))
    ? trail
    : extendedBy(trail, node);

/** The trail one step back; the first step goes back to a closed panel. */
export const wentBack = (trail: Trail): Trail => Array.dropRight(trail, 1);

/** The node shown, when the panel is open. */
export const nodeShownBy = (trail: Trail): Option.Option<DetailNode> => Array.last(trail);
