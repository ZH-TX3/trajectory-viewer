// ── Session parent/child nesting ───────────────────────────────────────
//
// OpenCode records a subagent run as a session of its own, with `parent_id`
// pointing at the conversation that spawned it. Left flat, one conversation
// turns into dozens of rows in the sidebar, so the list shows only the roots
// and hangs the children under the session that made them.
//
// Pure list maths: the sidebar owns the expand state.

import type { SessionMeta } from '../types';

export interface SessionTree {
  /** Sessions with no parent in the input, in their original order. */
  roots: SessionMeta[];
  /** `provider::parentSessionId` → the sessions it spawned. */
  childrenByParent: Map<string, SessionMeta[]>;
  /** `provider::sessionId` of every session, for membership checks. */
  byKey: Map<string, SessionMeta>;
}

export const sessionKey = (s: { providerId: string; sessionId: string }): string =>
  `${s.providerId}::${s.sessionId}`;

/**
 * Split `sessions` into roots and children keyed by their parent.
 *
 * A parent that is not in the input (filtered out, or deleted while the child
 * survived) leaves the child a root — hiding it behind something absent would
 * make it unreachable. Self-parenting and loops are treated the same way.
 */
export function nestByParent(sessions: readonly SessionMeta[]): SessionTree {
  const byKey = new Map<string, SessionMeta>();
  for (const s of sessions) byKey.set(sessionKey(s), s);

  const childrenByParent = new Map<string, SessionMeta[]>();
  const roots: SessionMeta[] = [];

  const hasParent = (s: SessionMeta): boolean => {
    if (!s.parentSessionId) return false;
    const parentKey = `${s.providerId}::${s.parentSessionId}`;
    if (!byKey.has(parentKey)) return false;
    // Walk up to the root; a loop (including self-parenting) counts as none.
    let cursor = parentKey;
    for (let hops = 0; hops <= byKey.size; hops += 1) {
      if (cursor === sessionKey(s)) return false;
      const parent = byKey.get(cursor);
      if (!parent?.parentSessionId) return true;
      cursor = `${parent.providerId}::${parent.parentSessionId}`;
      if (!byKey.has(cursor)) return true;
    }
    return false;
  };

  for (const s of sessions) {
    if (!hasParent(s)) {
      roots.push(s);
      continue;
    }
    const parentKey = `${s.providerId}::${s.parentSessionId}`;
    const list = childrenByParent.get(parentKey);
    if (list) list.push(s);
    else childrenByParent.set(parentKey, [s]);
  }

  return { roots, childrenByParent, byKey };
}

/**
 * Every session key → the key of the top-level conversation it belongs to
 * (itself for a root).
 *
 * Search hits carry the id of the session that contains the message, so this
 * is what lets a subagent match be shown under the conversation that spawned
 * it instead of as a separate result group. Reuses `nestByParent`, so cycles
 * and orphans resolve the same way the sidebar list resolves them.
 */
export function rootKeyBySession(sessions: readonly SessionMeta[]): Map<string, string> {
  const tree = nestByParent(sessions);
  const rootOf = new Map<string, string>();
  for (const root of tree.roots) rootOf.set(sessionKey(root), sessionKey(root));

  const attach = (parentKey: string, rootKey: string): void => {
    for (const child of tree.childrenByParent.get(parentKey) ?? []) {
      const key = sessionKey(child);
      rootOf.set(key, rootKey);
      attach(key, rootKey);
    }
  };
  for (const root of tree.roots) attach(sessionKey(root), sessionKey(root));

  // A session that somehow wasn't reached still maps to itself.
  for (const s of sessions) {
    const key = sessionKey(s);
    if (!rootOf.has(key)) rootOf.set(key, key);
  }
  return rootOf;
}
