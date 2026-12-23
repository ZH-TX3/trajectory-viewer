import { describe, expect, it } from 'vitest';

import { nestByParent, rootKeyBySession, sessionKey } from './sessionTree';
import type { SessionMeta } from '../types';

const s = (id: string, parentSessionId?: string | null, providerId = 'opencode'): SessionMeta => ({
  providerId,
  sessionId: id,
  parentSessionId: parentSessionId ?? null,
});

const keys = (list: SessionMeta[]) => list.map(sessionKey);

describe('nestByParent', () => {
  // OpenCode records a subagent run as its own session with `parent_id`; the
  // sidebar must not list those next to the conversation that spawned them.
  it('hides children from the root list and keys them under their parent', () => {
    const tree = nestByParent([s('root'), s('kid1', 'root'), s('kid2', 'root')]);
    expect(keys(tree.roots)).toEqual(['opencode::root']);
    expect(keys(tree.childrenByParent.get('opencode::root') ?? [])).toEqual([
      'opencode::kid1',
      'opencode::kid2',
    ]);
  });

  it('keeps grandchildren reachable through their own parent', () => {
    const tree = nestByParent([s('root'), s('kid', 'root'), s('grandkid', 'kid')]);
    expect(keys(tree.roots)).toEqual(['opencode::root']);
    expect(keys(tree.childrenByParent.get('opencode::kid') ?? [])).toEqual(['opencode::grandkid']);
  });

  // A child whose parent is filtered out (or deleted) must stay visible —
  // hiding it behind a row that is not on screen makes it unreachable.
  it('promotes an orphan to the root list', () => {
    const tree = nestByParent([s('kid', 'missing-parent')]);
    expect(keys(tree.roots)).toEqual(['opencode::kid']);
    expect(tree.childrenByParent.size).toBe(0);
  });

  it('does not nest across providers', () => {
    const tree = nestByParent([
      { providerId: 'claude', sessionId: 'a' },
      { providerId: 'opencode', sessionId: 'b', parentSessionId: 'a' },
    ]);
    expect(keys(tree.roots)).toEqual(['claude::a', 'opencode::b']);
  });

  it('treats a self-parent or a loop as a root rather than hanging', () => {
    const selfTree = nestByParent([s('x', 'x')]);
    expect(keys(selfTree.roots)).toEqual(['opencode::x']);

    const loopTree = nestByParent([s('a', 'b'), s('b', 'a')]);
    expect(keys(loopTree.roots)).toEqual(['opencode::a', 'opencode::b']);
  });

  it('leaves sessions without a parent alone', () => {
    const tree = nestByParent([s('a'), s('b')]);
    expect(keys(tree.roots)).toEqual(['opencode::a', 'opencode::b']);
  });
});

describe('rootKeyBySession', () => {
  it('maps every session to the top-level conversation it belongs to', () => {
    const roots = rootKeyBySession([s('root'), s('kid', 'root'), s('grandkid', 'kid'), s('other')]);
    expect(roots.get('opencode::root')).toBe('opencode::root');
    expect(roots.get('opencode::kid')).toBe('opencode::root');
    expect(roots.get('opencode::grandkid')).toBe('opencode::root');
    expect(roots.get('opencode::other')).toBe('opencode::other');
  });

  it('treats an orphan, a self-parent and a loop as their own root', () => {
    const roots = rootKeyBySession([s('orphan', 'missing'), s('self', 'self'), s('a', 'b'), s('b', 'a')]);
    expect(roots.get('opencode::orphan')).toBe('opencode::orphan');
    expect(roots.get('opencode::self')).toBe('opencode::self');
    expect(roots.get('opencode::a')).toBe('opencode::a');
    expect(roots.get('opencode::b')).toBe('opencode::b');
  });
});
