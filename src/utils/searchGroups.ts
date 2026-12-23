// ── Search result grouping ───────────────────────────────────────────────
//
// A flat hit list is hard to read when one conversation matches many times.
// Collapse hits into one entry per conversation so the result list answers
// "which conversation was this in?" first, with the matches nested under it.

import type { SearchHit, SearchSessionGroup } from '../types';

export interface GroupOptions {
  /** Session key → the top-level conversation it belongs to (subagent
   *  sessions resolve to their parent). Hits keep their own session on them,
   *  so opening a hit still lands in the session the message lives in. */
  rootOf?: (sessionKey: string) => string;
  /** Session key → display title, used for the group heading when the group
   *  is keyed by a parent the hits themselves don't carry a title for. */
  titleOf?: (sessionKey: string) => string | null | undefined;
}

/** Collapse hits into one group per conversation, newest match first. */
export function groupHitsBySession(
  hits: readonly SearchHit[],
  options: GroupOptions = {},
): SearchSessionGroup[] {
  const { rootOf, titleOf } = options;
  const byKey = new Map<string, SearchSessionGroup>();

  for (const hit of hits) {
    const groupKey = rootOf?.(hit.sessionKey) ?? hit.sessionKey;
    const ts = hit.ts ?? null;
    const existing = byKey.get(groupKey);
    if (existing === undefined) {
      // A hit from a child session is grouped under its parent, so the group's
      // identity comes from the parent key and its title from the lookup.
      const ownProvider = groupKey === hit.sessionKey;
      const sep = groupKey.indexOf('::');
      const lookedUpTitle = titleOf?.(groupKey);
      byKey.set(groupKey, {
        sessionKey: groupKey,
        provider: ownProvider || sep < 0 ? hit.provider : groupKey.slice(0, sep),
        sessionId: ownProvider || sep < 0 ? hit.sessionId : groupKey.slice(sep + 2),
        title: lookedUpTitle || (ownProvider ? hit.title : ''),
        latestTs: ts,
        hits: [hit],
      });
      continue;
    }
    existing.hits.push(hit);
    // Track the newest match so groups sort by most recent activity.
    if (ts !== null && (existing.latestTs === null || ts > existing.latestTs)) {
      existing.latestTs = ts;
    }
    // Some providers leave the title blank; adopt a sibling's if we have none
    // — but only a sibling of the same session, never a subagent's title for
    // its parent's heading.
    if (existing.title === '' && hit.sessionKey === groupKey && hit.title !== '') {
      existing.title = hit.title;
    }
  }

  // Within a group, show newest matches first too.
  for (const group of byKey.values()) {
    group.hits.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
  }

  return [...byKey.values()].sort((a, b) => (b.latestTs ?? 0) - (a.latestTs ?? 0));
}
