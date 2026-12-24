// ── Session Browser ──────────────────────────────────────────────────────
//
// Left sidebar: sessions grouped by project directory hierarchy.
// Right panel: Messages/Trajectory tabs.

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { FC, ReactNode } from 'react';
import { api } from '../api';
import { TrajectoryView } from './TrajectoryView';
import { TrajectoryErrorBoundary } from './TrajectoryErrorBoundary';
import { SidebarSearch } from './SidebarSearch';
import { SubagentCard } from './SubagentCard';
import { MessageOutline, MessageTurnList } from './MessageOutline';
import { MemoryTree, MemoryViewer } from './MemoryPanel';
import type { OpenMemory } from './MemoryPanel';
import type { ProviderCommand, SessionMeta, SessionMessage, TrajectoryData } from '../types';
import { cn } from '../lib/utils';
import { isInjectedContext, isTaskNotification, parseTaskNotification, resumeCommandText } from '../utils/format';
import { deriveOutline } from '../utils/outline';
import { nestByParent, rootKeyBySession } from '../utils/sessionTree';
import { remapWheelToHorizontal } from '../utils/scroll';
import {
  ClaudeMark, CodexMark, DshMark, OpenCodeLogoDarkAware,
} from './icons/BrandIcons';
import {
  MessageSquare, GitBranch, Clock, FileText, Loader2,
  ChevronRight, ChevronDown, Folder, FolderOpen, GripVertical,
  Pencil, Trash2, Copy, Check, RotateCw, Download, SquareTerminal, List,
} from 'lucide-react';

// Custom session titles are persisted locally, keyed by provider::sessionId.
const CUSTOM_TITLES_KEY = 'trajectory-viewer.custom-titles.v1';
function readCustomTitles(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_TITLES_KEY) ?? '{}');
  } catch {
    return {};
  }
}
function writeCustomTitles(titles: Record<string, string>) {
  localStorage.setItem(CUSTOM_TITLES_KEY, JSON.stringify(titles));
}

/** Longer message content (especially tool output) shows collapsed by default. */
const MESSAGE_COLLAPSE_CHARS = 500;

/**
 * A subagent result arrives as a `<task-notification>` XML blob. Shown raw it
 * is 2–3KB of tags and file paths, so it is summarized to what the reader
 * wants: which agent finished, how, and what it reported.
 */
function TaskNotificationCard({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const notification = parseTaskNotification(text);
  if (notification === null) return null;
  const { agentId, status, summary, result, isError } = notification;

  return (
    <div className="rounded border border-border/50 bg-muted/40 px-2 py-1.5">
      <div className="flex items-center gap-2 min-w-0">
        <span className="shrink-0 inline-flex items-center px-1 py-0.5 rounded text-[10px] font-mono bg-cyan-100 dark:bg-cyan-900/30 text-cyan-700 dark:text-cyan-300">
          {agentId ?? 'subagent'}
        </span>
        {status !== null && (
          <span
            className={cn(
              'shrink-0 inline-flex items-center px-1 py-0.5 rounded text-[10px] font-mono',
              isError
                ? 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {status}
          </span>
        )}
        <span className="text-xs text-foreground/80 truncate min-w-0">
          {summary ?? 'Subagent finished'}
        </span>
      </div>

      {result !== null && (
        <>
          <div
            className={cn(
              'mt-1 text-xs text-foreground/70 whitespace-pre-wrap break-words leading-relaxed',
              !expanded && 'line-clamp-3',
            )}
          >
            {result}
          </div>
          {result.length > 160 && (
            <button
              onClick={() => setExpanded((v) => !v)}
              className="mt-1 text-[10px] text-blue-600 dark:text-blue-400 hover:underline transition-colors"
            >
              {expanded ? 'Show less' : `Show result (${result.length.toLocaleString()} chars)`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function MessageContent({ text }: { text: string }) {
  // A task notification is structured payload, not prose — render it as a card
  // instead of dumping its XML. Split into its own component so the hook below
  // is never called conditionally.
  if (isTaskNotification(text)) {
    return <TaskNotificationCard text={text} />;
  }
  return <CollapsibleText text={text} />;
}

function CollapsibleText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  // Collapse when the text is too long OR spills past 3 lines (common for tool
  // file dumps), so a short-but-multi-line block is still previewed compactly.
  const tooLong = text.length > MESSAGE_COLLAPSE_CHARS || text.split('\n').length > 3;
  return (
    <div>
      <div
        className={cn(
          'text-xs text-foreground/80 whitespace-pre-wrap break-words leading-relaxed',
          !expanded && tooLong && 'line-clamp-3',
        )}
      >
        {text}
      </div>
      {tooLong && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 text-[10px] text-blue-600 dark:text-blue-400 hover:underline transition-colors"
        >
          {expanded ? 'Show less' : `Show more (${text.length.toLocaleString()} chars)`}
        </button>
      )}
    </div>
  );
}

// Filter chips: same shape as the settings toggle, rendered from one array.
// Icons are the shared brand marks; each chip tints the active state.
const PROVIDER_CHIPS: Array<{
  id: Exclude<ProviderFilter, 'all'>;
  label: string;
  icon: FC<{ className?: string }>;
  active: string;
}> = [
  { id: 'claude', label: 'Claude', icon: ClaudeMark, active: 'bg-violet-100 dark:bg-violet-900/30 text-violet-700 dark:text-violet-300 shadow-sm' },
  { id: 'codex', label: 'Codex', icon: CodexMark, active: 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 shadow-sm' },
  { id: 'dsh', label: 'DSH', icon: DshMark, active: 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 shadow-sm' },
  { id: 'opencode', label: 'OpenCode', icon: OpenCodeLogoDarkAware, active: 'bg-sky-100 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300 shadow-sm' },
];

interface SessionBrowserProps {
  onOpenFile: () => void;
  enabledProviders: ReadonlySet<string>;
  /** Provider display order (from settings drag-reorder). */
  providerOrder: readonly string[];
}

type Tab = 'messages' | 'trajectory';
type ProviderFilter = 'all' | 'claude' | 'codex' | 'dsh' | 'opencode';

// ── Group entry ──────────────────────────────────────────────────────────

interface GroupedSessions {
  groupName: string;
  providerId: string;
  sessions: SessionMeta[];
  /** Storage directories backing this group (for bulk delete). */
  storageDirs: string[];
}

export function SessionBrowser({ onOpenFile, enabledProviders, providerOrder = ['claude', 'codex', 'dsh', 'opencode'] }: SessionBrowserProps) {
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('messages');
  // The memory document open in the right panel, if any. Takes precedence
  // over the session view so the sidebar reads as a file tree.
  const [openMemory, setOpenMemory] = useState<OpenMemory | null>(null);
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>(() => {
    // Default to the first enabled provider tab so we don't scan/load every
    // tool's sessions on startup; fall back to 'all' only if none is enabled.
    const first = providerOrder.find((id) => enabledProviders.has(id));
    return (first ?? 'all') as ProviderFilter;
  });
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  // Parent session key → its subagent sessions are shown under it.
  const [expandedChildren, setExpandedChildren] = useState<Set<string>>(new Set());
  const [sidebarWidth, setSidebarWidth] = useState(280);
  const [messages, setMessages] = useState<SessionMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [trajectoryData, setTrajectoryData] = useState<TrajectoryData | null>(null);
  const [trajectoryLoading, setTrajectoryLoading] = useState(false);
  /** The session `trajectoryData` belongs to. Loading is driven by the mismatch
   *  with the selection, so clearing the data always triggers a reload. */
  const [trajectoryFor, setTrajectoryFor] = useState<string | null>(null);
  const dragRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);
  const [customTitles, setCustomTitles] = useState<Record<string, string>>(readCustomTitles);
  const [renameFor, setRenameFor] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [pendingDeleteSession, setPendingDeleteSession] = useState<SessionMeta | null>(null);
  const [pendingDeleteGroup, setPendingDeleteGroup] = useState<GroupedSessions | null>(null);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((type: 'ok' | 'error', text: string) => {
    setNotice({ type, text });
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 3200);
  }, []);
  const [copied, setCopied] = useState(false);
  const [resuming, setResuming] = useState(false);
  // The launcher command (`claude`, or a wrapper such as `cc`). Null until
  // loaded; `false` once known to be missing, which disables the button.
  const [resumeCommand, setResumeCommand] = useState<string | null>(null);
  const [resumeAvailable, setResumeAvailable] = useState<boolean | null>(null);
  // The message whose conversation is being forked, so only that row spins.
  const [forkingFrom, setForkingFrom] = useState<string | null>(null);
  // Outline navigation: the turn in view, and a short flash on the one jumped to.
  const [outlineActive, setOutlineActive] = useState<number | null>(null);
  // The header's readable list of turns — the rail's ticks with words on them.
  const [turnListOpen, setTurnListOpen] = useState(false);
  const [flashIndex, setFlashIndex] = useState<number | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const messageRefs = useRef(new Map<number, HTMLDivElement>());
  const scrollFrameRef = useRef<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  // Timestamp of the matched message to focus after opening a cross-session
  // result — the table scrolls to and opens that record, instead of drowning
  // the whole session in highlights.
  const [focusTs, setFocusTs] = useState<number | null>(null);
  // Bumped on every jump, so asking for the turn that is already focused runs
  // again instead of looking like the same request as last time.
  const [focusSeq, setFocusSeq] = useState(0);
  // Cross-session search query; owned here so ESC can clear it and return the
  // sidebar to the normal session list.
  const [searchQuery, setSearchQuery] = useState('');

  // ESC cancels the cross-session search and any seeded in-session highlight,
  // returning the sidebar to the normal session list. TrajectoryView has its
  // own ESC for the timeline/table selection.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSearchQuery('');
        setFocusTs(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ── Sidebar resize handling ────────────────────────────────────────
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging.current) return;
      const newWidth = Math.max(180, Math.min(600, e.clientX));
      setSidebarWidth(newWidth);
    };
    const handleMouseUp = () => {
      if (isDragging.current) {
        isDragging.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  // Which filter the first group was auto-expanded for (and the first session
  // auto-selected). Keyed on the filter so a 30s refresh or a click cannot
  // re-expand a group the user has since collapsed.
  const autoExpandedFor = useRef<string | null>(null);

  // Load sessions on mount
  useEffect(() => {
    api.listSessions()
      .then((list) => {
        setSessions(list);
        // Select the first session within the initially active provider, but
        // only once: a later refresh must not steal back a session the user has
        // since clicked. Shares the guard with the auto-expand effect so the
        // two stay in step.
        if (autoExpandedFor.current !== null) return;
        const filterKey = `${providerFilter}|${[...enabledProviders].sort().join(',')}`;
        autoExpandedFor.current = filterKey;
        // Group the way the list will actually be rendered — filtering first —
        // so the group expanded here and the one the effect expands agree.
        const visible = list.filter(
          (s) => enabledProviders.has(s.providerId)
            && (providerFilter === 'all' || s.providerId === providerFilter),
        );
        const groups = groupByProject(visible, providerFilter, providerOrder);
        if (groups.length > 0) {
          setExpandedGroups((prev) => new Set(prev).add(groups[0].groupName));
          setSelectedKey(`${groups[0].sessions[0].providerId}::${groups[0].sessions[0].sessionId}`);
        }
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  // Filter sessions: first by enabled tools (settings), then by the filter chip.
  const filteredSessions = useMemo(() => {
    const list = sessions.filter((s) => enabledProviders.has(s.providerId));
    if (providerFilter === 'all') return list;
    return list.filter((s) => s.providerId === providerFilter);
  }, [sessions, providerFilter, enabledProviders]);

  // Subagent sessions (OpenCode records each run as a child session) hang
  // under the conversation that spawned them instead of sitting in the list
  // beside it — one conversation used to read as dozens of sibling rows.
  const sessionTree = useMemo(() => nestByParent(filteredSessions), [filteredSessions]);

  // Group by project directory
  const groupedSessions = useMemo(() => {
    return groupByProject(sessionTree.roots, providerFilter, providerOrder);
  }, [sessionTree, providerFilter, providerOrder]);

  // Session key → the directory it belongs to. Search hits carry only text, so
  // this is what lets a result show which project it came from before opening.
  const projectBySessionKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sessions) {
      const dir = s.projectDir ?? s.projectGroup;
      if (dir) map.set(`${s.providerId}::${s.sessionId}`, dir);
    }
    return map;
  }, [sessions]);

  // Search results fold a subagent session's hits into the parent conversation
  // that spawned it, same as the sidebar list does.
  const searchRootByKey = useMemo(() => rootKeyBySession(sessions), [sessions]);

  // Stable identity for the search's provider filter. An inline array literal
  // is a new object on every render, which re-ran SidebarSearch's search effect
  // on every parent render — every keystroke re-armed the debounce and flipped
  // the spinner back on.
  const searchProviders = useMemo<readonly string[]>(
    () => (providerFilter === 'all' ? [] : [providerFilter]),
    [providerFilter],
  );

  const searchTitleByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sessions) {
      map.set(`${s.providerId}::${s.sessionId}`, sessionTitle(s));
    }
    return map;
  }, [sessions, customTitles]);

  // Auto-expand the first group when the filter changes (a different provider
  // shows a different project list), and on first load.
  //
  // Keyed on the filter rather than on `groupedSessions`, because the list is
  // refreshed every 30s and a new array would re-expand a group the user has
  // since collapsed. It also must not depend on `selectedKey`: it used to live
  // in the auto-select effect, where every click re-added group #1.
  useEffect(() => {
    if (groupedSessions.length === 0) return;
    const filterKey = `${providerFilter}|${[...enabledProviders].sort().join(',')}`;
    if (autoExpandedFor.current === filterKey) return;
    autoExpandedFor.current = filterKey;
    const first = groupedSessions[0].groupName;
    setExpandedGroups((prev) => (prev.has(first) ? prev : new Set(prev).add(first)));
  }, [groupedSessions, providerFilter, enabledProviders]);

  // Drop the selection when it falls outside the current filter, rather than
  // silently jumping to the first session — clicking a session and landing on a
  // different one is more confusing than an empty pane.
  useEffect(() => {
    if (groupedSessions.length === 0) {
      setSelectedKey(null);
      return;
    }
    // A cross-session jump sets the filter and the key together; skip the
    // in-between render, where the new key is not yet in the filtered list.
    if (pendingSelectKey.current !== null) {
      if (pendingSelectKey.current === selectedKey) pendingSelectKey.current = null;
      return;
    }
    const exists = filteredSessions.some((s) => `${s.providerId}::${s.sessionId}` === selectedKey);
    if (!exists) {
      setSelectedKey(null);
    }
  }, [groupedSessions, filteredSessions, selectedKey]);

  const selectedSession = useMemo(() => {
    if (!selectedKey) return null;
    return sessions.find((s) => `${s.providerId}::${s.sessionId}` === selectedKey) ?? null;
  }, [sessions, selectedKey]);

  // One outline entry per turn the reader actually typed — the same set that is
  // drawn as a "user" row, so the numbering matches what the eye sees.
  const outlineItems = useMemo(() => deriveOutline(messages), [messages]);

  // A different transcript means a different outline; nothing carries over.
  useEffect(() => {
    setOutlineActive(null);
    setFlashIndex(null);
    messageRefs.current.clear();
  }, [selectedSession?.sourcePath]);

  const scrollToMessage = useCallback((index: number) => {
    const row = messageRefs.current.get(index);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setOutlineActive(index);
    setFlashIndex(index);
    window.setTimeout(() => setFlashIndex(null), 1400);
  }, []);

  // One jump for both tabs: the transcript locates a turn by position, the
  // Trajectory ledger locates a record by time.
  const jumpToTurn = useCallback(
    (index: number) => {
      if (activeTab === 'messages') {
        scrollToMessage(index);
        return;
      }
      const item = outlineItems.find((entry) => entry.index === index);
      if (item?.ts == null) return;
      setFocusTs(item.ts);
      setFocusSeq((seq) => seq + 1);
    },
    [activeTab, outlineItems, scrollToMessage],
  );

  // Which turn is currently in view, for the rail's highlight. Every row's
  // position is read in one animation frame rather than per scroll event, so a
  // long transcript does not thrash layout while scrolling.
  const trackOutline = useCallback(() => {
    // A jump in progress owns the highlight; re-deriving it mid-scroll would
    // snatch the highlight back to the turn above the one just chosen.
    if (flashIndex !== null) return;
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const scroller = messagesScrollRef.current;
      if (!scroller) return;
      const anchor = scroller.getBoundingClientRect().top + 72;
      let current: number | null = null;
      for (const item of outlineItems) {
        const row = messageRefs.current.get(item.index);
        if (!row) continue;
        if (row.getBoundingClientRect().top > anchor) break;
        current = item.index;
      }
      setOutlineActive(current);
    });
  }, [outlineItems, flashIndex]);

  // Probe the selected provider's launcher so the Resume button can disable
  // itself (with a reason) rather than opening a tab that immediately errors.
  // Each provider has its own CLI, so this re-checks when the session changes.
  //
  // The probe resolves every provider at once and shells out for an alias, so
  // it is memoised across session switches — switching between sessions of the
  // same provider used to re-run it every time.
  const resumeProbeRef = useRef<Promise<ProviderCommand[]> | null>(null);
  useEffect(() => {
    const providerId = selectedSession?.providerId;
    if (providerId === undefined) {
      setResumeAvailable(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        resumeProbeRef.current ??= api.resumeCommandStatuses();
        const statuses = await resumeProbeRef.current;
        if (cancelled) return;
        const mine = statuses.find((s) => s.providerId === providerId);
        setResumeCommand(mine?.command ?? null);
        setResumeAvailable(mine === undefined ? null : mine.kind !== 'missing');
      } catch {
        // Older backend without the command — leave the button enabled and
        // let the launch report the real error. A failed probe is not cached.
        resumeProbeRef.current = null;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedSession?.providerId]);

  // Load messages for the selected session
  const loadMessages = useCallback(async () => {
    const sp = selectedSession?.sourcePath;
    if (!sp) return;
    setMessagesLoading(true);
    try {
      const list = await api.getSessionMessages(selectedSession.providerId, sp);
      setMessages(list);
    } catch (err) {
      console.error('load messages failed', err);
    } finally {
      setMessagesLoading(false);
    }
  }, [selectedSession?.providerId, selectedSession?.sourcePath]);

  // Load trajectory for the selected session
  const trajectoryRequestRef = useRef<string | null>(null);
  const loadTrajectory = useCallback(async () => {
    const sp = selectedSession?.sourcePath;
    if (!sp) return;
    trajectoryRequestRef.current = sp;
    setTrajectoryLoading(true);
    try {
      const data = await api.getSessionTrajectory(selectedSession.providerId, sp);
      // A request for a session the user has since left must not land on top of
      // the current one.
      if (trajectoryRequestRef.current !== sp) return;
      setTrajectoryData(data);
      setTrajectoryFor(sp);
    } catch (err) {
      console.error('load trajectory failed', err);
    } finally {
      if (trajectoryRequestRef.current === sp) setTrajectoryLoading(false);
    }
  }, [selectedSession?.providerId, selectedSession?.sourcePath]);

  // Load messages when the selected session changes
  useEffect(() => {
    setMessages([]);
    loadMessages();
  }, [loadMessages]);

  // Load whatever the trajectory tab should be showing.
  //
  // Driven by the session the loaded data belongs to rather than by the tab
  // transition alone: a jump that clears the data (a search result, a session
  // switch) must reload even when neither the tab nor the selection changed,
  // which is exactly the case that used to leave the pane empty until the user
  // toggled tabs.
  useEffect(() => {
    if (activeTab !== 'trajectory') return;
    const sp = selectedSession?.sourcePath;
    if (!sp || trajectoryFor === sp) return;
    loadTrajectory();
  }, [activeTab, trajectoryFor, selectedSession?.sourcePath, loadTrajectory]);

  // Refresh the session list periodically so new / updated sessions surface.
  //
  // A scan costs seconds on a large corpus, so the next poll is scheduled only
  // after the previous one settles: a fixed 30s interval would otherwise start
  // a second scan while the first is still running.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (cancelled) return;
      timer = setTimeout(async () => {
        try {
          setSessions(await api.listSessions());
        } catch (err) {
          console.error(err);
        }
        schedule();
      }, 30000);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  // Watch the selected session file: when its mtime changes, reload the tab.
  const mtimeRef = useRef(0);
  useEffect(() => {
    const sp = selectedSession?.sourcePath;
    mtimeRef.current = 0;
    if (!sp) return;
    const tick = async () => {
      try {
        const m = await api.getSessionMtime(sp);
        if (mtimeRef.current !== 0 && m !== mtimeRef.current) {
          if (activeTab === 'trajectory') loadTrajectory();
          else loadMessages();
        }
        mtimeRef.current = m;
      } catch {
        // file may be gone — ignore
      }
    };
    void tick();
    const timer = setInterval(tick, 5000);
    return () => clearInterval(timer);
  }, [selectedSession?.sourcePath, activeTab, loadMessages, loadTrajectory]);

  // Manual refresh: session list + current tab.
  //
  // A scan takes seconds on a large corpus, so a second click while one is in
  // flight is ignored rather than queued — otherwise repeated clicks pile up
  // scans that all land out of order.
  const refreshingRef = useRef(false);
  const refreshAll = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    try {
      setSessions(await api.listSessions());
    } catch (err) {
      console.error('refresh list failed', err);
    } finally {
      refreshingRef.current = false;
    }
    if (selectedSession?.sourcePath) {
      if (activeTab === 'trajectory') await loadTrajectory();
      else await loadMessages();
    }
  }, [selectedSession?.sourcePath, activeTab, loadMessages, loadTrajectory]);

  const handleSelectSession = useCallback((key: string) => {
    setSelectedKey(key);
    setOpenMemory(null);
    // Keep the current tab (Messages / Trajectory) across session switches.
    setTrajectoryData(null);
    setTrajectoryFor(null);
    setFocusTs(null);
  }, []);

  /**
   * Jump to a cross-session search result.
   *
   * `providerFilter` and the selection must land together. They do, but the
   * filter only takes effect on the next render, and the auto-clear effect
   * below runs against the OLD filtered list in between — so the pending key is
   * recorded and the clear effect skips it for one pass.
   */
  const pendingSelectKey = useRef<string | null>(null);
  const handleOpenSearchResult = useCallback(
    (group: { provider: string; sessionId: string; sessionKey: string }, focusTs: number | null) => {
      pendingSelectKey.current = group.sessionKey;
      setProviderFilter(group.provider as ProviderFilter);
      setExpandedGroups((prev) => {
        const next = new Set(prev);
        // Expand whichever project group contains the target session.
        const target = sessions.find(
          (s) => `${s.providerId}::${s.sessionId}` === group.sessionKey,
        );
        if (target) next.add(groupNameFor(target));
        return next;
      });
      setSelectedKey(group.sessionKey);
      setTrajectoryData(null);
      setTrajectoryFor(null);
      // Land on Trajectory and jump to the exact matched message.
      setActiveTab('trajectory');
      setFocusTs(focusTs);
    },
    [sessions],
  );

  const toggleGroup = useCallback((name: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  const toggleChildren = useCallback((key: string) => {
    setExpandedChildren((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // A child opened from search (or resumed elsewhere) must be visible in the
  // list, so its ancestors expand rather than leaving the selection hidden.
  useEffect(() => {
    if (!selectedKey) return;
    const chain: string[] = [];
    let cur = sessionTree.byKey.get(selectedKey);
    for (let hops = 0; cur?.parentSessionId && hops <= sessionTree.byKey.size; hops += 1) {
      const pk = `${cur.providerId}::${cur.parentSessionId}`;
      if (!sessionTree.byKey.has(pk)) break;
      chain.push(pk);
      cur = sessionTree.byKey.get(pk);
    }
    if (chain.length === 0) return;
    setExpandedChildren((prev) => {
      const next = new Set(prev);
      for (const k of chain) next.add(k);
      return next;
    });
  }, [selectedKey, sessionTree]);

  // One session row; subagent sessions (OpenCode records each run as a child
  // session) hang underneath the session that spawned them.
  const renderSessionRow = (session: SessionMeta, depth: number): ReactNode => {
    const key = `${session.providerId}::${session.sessionId}`;
    const isSelected = key === selectedKey;
    const children = sessionTree.childrenByParent.get(key) ?? [];
    const childrenOpen = expandedChildren.has(key);
    return (
      <div key={key}>
        <div
          onClick={() => handleSelectSession(key)}
          style={depth > 0 ? { paddingLeft: 28 + depth * 14 } : undefined}
          className={`
            relative group flex items-start gap-2 ${depth > 0 ? 'pr-6 py-1.5' : 'pl-7 pr-6 py-2'} cursor-pointer transition-all
            ${isSelected
              ? 'bg-blue-100 dark:bg-blue-900/50 border-l-[3px] border-blue-500 dark:border-blue-400 font-medium text-blue-900 dark:text-blue-100'
              : 'hover:bg-muted/60 border-l-2 border-transparent'
            }
          `}
        >
          {/* Provider icon */}
          <div className={`shrink-0 mt-0.5 ${providerIcon(session.providerId)}`}>
            {providerGlyph(session.providerId)}
          </div>

          <div className="flex-1 min-w-0">
            {renameFor === key ? (
              <input
                value={renameText}
                onChange={(e) => setRenameText(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  else if (e.key === 'Escape') setRenameFor(null);
                }}
                autoFocus
                placeholder="Session title"
                className="w-full text-xs bg-muted/40 rounded px-1 py-0.5 outline-none border border-border/40"
              />
            ) : (
              <div className={`${depth > 0 ? 'text-[11px]' : 'text-xs'} font-medium truncate`}>
                {sessionTitle(session)}
              </div>
            )}
            {session.summary && (
              <div className="text-[10px] text-muted-foreground/60 truncate mt-0.5">
                {session.summary}
              </div>
            )}
            <div className="text-[10px] text-muted-foreground/60 flex items-center gap-1 mt-0.5">
              <Clock className="size-2.5 shrink-0" />
              <span className="truncate">{formatTime(session.lastActiveAt ?? session.createdAt)}</span>
              {children.length > 0 && (
                <button
                  onClick={(e) => { e.stopPropagation(); toggleChildren(key); }}
                  title={`${children.length} sub-session${children.length === 1 ? '' : 's'}`}
                  className="shrink-0 ml-1 inline-flex items-center gap-0.5 px-1 rounded hover:bg-muted/60 hover:text-foreground transition-colors"
                >
                  {childrenOpen
                    ? <ChevronDown className="size-2.5" />
                    : <ChevronRight className="size-2.5" />}
                  {children.length}
                </button>
              )}
            </div>
          </div>

          {/* Row actions (hover) */}
          <div className="absolute right-1 top-1 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-0.5">
            <button
              onClick={(e) => { e.stopPropagation(); startRename(key, session); }}
              title="Rename"
              className="p-1 rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground"
            >
              <Pencil className="size-3" />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setPendingDeleteSession(session);
              }}
              title="Delete this conversation"
              className="p-1 rounded text-red-500 hover:text-red-600 hover:bg-red-500/10 transition-colors"
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        </div>

        {childrenOpen && children.map((child) => renderSessionRow(child, depth + 1))}
      </div>
    );
  };

  const startRename = useCallback((key: string, session: SessionMeta) => {
    setRenameText(sessionTitle(session));
    setRenameFor(key);
  }, [sessionTitle]);

  const commitRename = useCallback(() => {
    if (renameFor === null) return;
    const key = renameFor;
    setCustomTitles((prev) => {
      const next = { ...prev };
      if (renameText.trim()) next[key] = renameText.trim();
      else delete next[key];
      writeCustomTitles(next);
      return next;
    });
    setRenameFor(null);
  }, [renameFor, renameText]);

  const deleteSessionHandler = useCallback(async (session: SessionMeta) => {
    if (!session.sourcePath) return;
    setPendingDeleteSession(null);
    try {
      await api.deleteSession(session.sourcePath);
      const key = `${session.providerId}::${session.sessionId}`;
      setSessions((prev) => prev.filter((s) => `${s.providerId}::${s.sessionId}` !== key));
      setSelectedKey((prev) => (prev === key ? null : prev));
      showNotice('ok', 'Moved to trash — restore any time in Settings → Advanced');
    } catch (err) {
      showNotice('error', `Delete failed: ${String(err)}`);
    }
  }, [showNotice]);

  // Bulk-delete every conversation in a project group's storage dirs.
  const confirmDeleteGroup = useCallback(async () => {
    const group = pendingDeleteGroup;
    if (!group) return;
    setDeletingGroup(true);
    let total = 0;
    for (const dir of group.storageDirs) {
      try {
        total += await api.deleteSessionsInDir(dir);
      } catch (err) {
        showNotice('error', `Delete failed: ${String(err)}`);
      }
    }
    try {
      setSessions(await api.listSessions());
    } catch (err) {
      console.error('refresh after group delete failed', err);
    }
    setDeletingGroup(false);
    setPendingDeleteGroup(null);
    showNotice('ok', total > 0 ? `Moved ${total} session(s) to trash` : 'Nothing to delete');
  }, [pendingDeleteGroup, showNotice]);

  const copyResume = useCallback(async () => {
    if (!selectedSession) return;
    const cmd = resumeCommandText(selectedSession?.resumeCommand, resumeCommand);
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // clipboard unavailable — ignore
    }
  }, [selectedSession, resumeCommand]);

  // Open a terminal that continues the session. The recorded `projectDir` is
  // where it was started, so the resumed CLI lands in the same project.
  const openInTerminal = useCallback(async () => {
    if (!selectedSession) return;
    setResuming(true);
    try {
      const outcome = await api.resumeSessionInTerminal(
        selectedSession.providerId,
        selectedSession.sessionId,
        selectedSession.projectDir ?? null,
      );
      if (outcome.elevated) {
        // Windows will not let an elevated process add a tab to a Terminal
        // window owned by a non-elevated one, so say why instead of leaving the
        // new window looking like the intended behaviour.
        showNotice(
          'error',
          'Opened a new window: Windows Terminal cannot add a tab while Trajectory Viewer runs as administrator. Start it normally to attach to the existing window.',
        );
      } else if (outcome.cwdMissing) {
        showNotice(
          'ok',
          `Opened in ${outcome.workingDir ?? 'home'} — the session's project folder is gone`,
        );
      } else {
        showNotice('ok', `Opened terminal: ${outcome.commandLine}`);
      }
    } catch (err) {
      showNotice('error', String(err));
    } finally {
      setResuming(false);
    }
  }, [selectedSession, showNotice]);

  // "Restore conversation" forks at this message: the backend writes a NEW
  // transcript that ends on it, and the CLI resumes that one. The session being
  // read is never modified, so the branch can be explored freely — and the fork
  // shows up in the sidebar as its own session.
  const restoreFromMessage = useCallback(
    async (messageUuid: string) => {
      const sourcePath = selectedSession?.sourcePath;
      if (!selectedSession || !sourcePath) return;
      setForkingFrom(messageUuid);
      try {
        const fork = await api.forkSessionAt(selectedSession.providerId, sourcePath, messageUuid);
        // The fork is a real transcript now, so the list can show it before the
        // terminal opens.
        await refreshAll();
        const outcome = await api.resumeSessionInTerminal(
          selectedSession.providerId,
          fork.sessionId,
          fork.cwd ?? selectedSession.projectDir ?? null,
        );
        showNotice('ok', `Forked ${fork.messages} message(s) — ${outcome.commandLine}`);
      } catch (err) {
        showNotice('error', String(err));
      } finally {
        setForkingFrom(null);
      }
    },
    [selectedSession, refreshAll, showNotice],
  );

  function sessionTitle(s: SessionMeta) {
    return (
      customTitles[`${s.providerId}::${s.sessionId}`]
      ?? s.title
      ?? s.sessionId.slice(0, 8) + '…'
    );
  }

  /** Export the selected session as Markdown or JSONL via a save dialog. */
  const handleExport = useCallback(
    async (format: 'md' | 'jsonl') => {
      setExportMenuOpen(false);
      const session = selectedSession;
      if (!session?.sourcePath) return;
      const title = sessionTitle(session);
      // Keep the filename filesystem-safe.
      const safeTitle = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60).trim() || session.sessionId;
      try {
        const { save } = await import('@tauri-apps/plugin-dialog');
        const target = await save({
          title: `Export session as ${format.toUpperCase()}`,
          defaultPath: `${safeTitle}.${format}`,
          filters: [
            format === 'md'
              ? { name: 'Markdown', extensions: ['md'] }
              : { name: 'JSON Lines', extensions: ['jsonl'] },
          ],
        });
        if (!target) return;
        setExporting(true);
        const count = await api.exportSession(
          session.providerId,
          session.sourcePath,
          title,
          format,
          target,
        );
        showNotice('ok', `Exported ${count} record(s) to ${target}`);
      } catch (err) {
        showNotice('error', `Export failed: ${String(err)}`);
      } finally {
        setExporting(false);
      }
    },
    [selectedSession, customTitles, showNotice],
  );

  const formatTime = (ts: number | null | undefined) => {
    if (!ts) return '';
    return new Date(ts).toLocaleString();
  };

  const providerIcon = (id: string) => {
    return id === 'claude' ? 'text-violet-600 dark:text-violet-400'
      : id === 'dsh' ? 'text-amber-600 dark:text-amber-400'
      : id === 'opencode' ? 'text-sky-600 dark:text-sky-400'
      : 'text-emerald-600 dark:text-emerald-400';
  };

  const providerGlyph = (id: string, size = 'size-3.5') => {
    if (id === 'claude') return <ClaudeMark className={size} />;
    if (id === 'dsh') return <DshMark className={size} />;
    if (id === 'opencode') return <OpenCodeLogoDarkAware className={size} />;
    return <CodexMark className={size} />;
  };

  // Filter chips follow the settings-defined display order.
  const orderedChips = useMemo(() => {
    const byId = new Map<string, (typeof PROVIDER_CHIPS)[number]>(
      PROVIDER_CHIPS.map((chip) => [chip.id, chip]),
    );
    return providerOrder
      .map((id) => byId.get(id))
      .filter((chip): chip is (typeof PROVIDER_CHIPS)[number] => chip !== undefined);
  }, [providerOrder]);

  const claudeCount = sessions.filter((s) => s.providerId === 'claude').length;
  const codexCount = sessions.filter((s) => s.providerId === 'codex').length;
  const dshCount = sessions.filter((s) => s.providerId === 'dsh').length;
  const opencodeCount = sessions.filter((s) => s.providerId === 'opencode').length;
  const chipIdCount = (id: string) =>
    id === 'claude' ? claudeCount : id === 'codex' ? codexCount : id === 'dsh' ? dshCount : opencodeCount;

  // The provider filter bar scrolls horizontally when it overflows; a vertical
  // wheel is remapped onto it, the way a scrollable tab strip behaves.
  const filterBarRef = useRef<HTMLDivElement>(null);
  const filterWheelPending = useRef(0);
  useEffect(() => {
    const el = filterBarRef.current;
    if (el === null) return;
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const { scrollBy, pending } = remapWheelToHorizontal(
        event,
        filterWheelPending.current,
        el.clientWidth,
      );
      filterWheelPending.current = pending;
      // `null` means "this is a horizontal gesture" — let the browser pan it so
      // macOS momentum survives.
      if (scrollBy === null) return;
      event.preventDefault();
      el.scrollLeft += scrollBy;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div className="flex h-full min-h-0">
      {/* Left sidebar */}
      <aside
        className="border-r border-border/40 bg-muted/20 flex flex-col shrink-0 overflow-hidden"
        style={{ width: sidebarWidth }}
      >
        {/* Provider filter icons — a fixed header strip, not a sticky one: the
            list below is its own scroll container, so nothing ever passes
            underneath and `backdrop-blur` here would have nothing to blur. The
            separation has to come from the surface itself.

            The surface is written as an arbitrary value rather than
            `bg-background`: the palette names in `styles.css` are not part of
            Tailwind's default scale and the config does not extend it, so every
            `bg-muted/20`, `bg-background`, … utility is dropped from the build.
            That is why this strip used to sit flush against the list — both
            ended up transparent. */}
        <div className="relative z-10 border-b border-[hsl(var(--border)/0.4)] bg-[hsl(var(--background))] shadow-sm shrink-0">
          <div
            ref={filterBarRef}
            className="flex items-center gap-1 px-2 py-1.5 overflow-x-auto pr-9"
            // Touch devices pan the strip themselves; without this the browser
            // waits to see whether a horizontal drag is a scroll or a page
            // gesture, which reads as lag on a trackpad.
            style={{ touchAction: 'pan-x' }}
          >
            {orderedChips.filter((chip) => enabledProviders.has(chip.id)).map((chip) => (
              <button
                key={chip.id}
                onClick={() => setProviderFilter(chip.id)}
                className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                  providerFilter === chip.id
                    ? chip.active
                    : 'text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted)/0.4)]'
                }`}
              >
                <chip.icon className="size-3.5" />
                <span>{chip.label}</span>
                <span className="text-[10px] opacity-60">{chipIdCount(chip.id)}</span>
              </button>
            ))}
          </div>
          {/* Floating refresh — a sibling of the scroll container, so it is
              pinned to the visible right edge and never scrolls with the chips.
              It genuinely floats over them, so `backdrop-blur` earns its keep
              here; the near-opaque background keeps a chip from reading
              through it while it passes underneath. */}
          <button
            onClick={refreshAll}
            title="Refresh sessions"
            className="absolute right-1 top-1/2 -translate-y-1/2 p-1.5 rounded-md border border-[hsl(var(--border)/0.6)] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted)/0.6)] bg-[hsl(var(--background)/0.95)] shadow-sm backdrop-blur-md transition-colors"
          >
            <RotateCw className="size-3.5" />
          </button>
        </div>

        {/* Session list — replaced by grouped search results while a query is active */}
        <SidebarSearch
          providers={searchProviders}
          query={searchQuery}
          onQueryChange={setSearchQuery}
          onOpenResult={handleOpenSearchResult}
          projectByKey={projectBySessionKey}
          rootByKey={searchRootByKey}
          titleByKey={searchTitleByKey}
        >
        {/* Grouped session list */}
        <div className="flex-1 overflow-auto">
          {loading ? (
            <div className="flex items-center justify-center h-20 text-xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin mr-2" />Loading sessions…
            </div>
          ) : groupedSessions.length === 0 ? (
            <div className="p-4 text-xs text-muted-foreground text-center">
              <p className="mb-2">No sessions found</p>
              <p className="text-[10px]">Check ~/.claude/projects/ and ~/.codex/sessions/</p>
            </div>
          ) : (
            <div className="py-1">
              {groupedSessions.map((group) => {
                const isExpanded = expandedGroups.has(group.groupName);
                return (
                  <div key={group.groupName}>
                    {/* Group header */}
                    <div
                      onClick={() => toggleGroup(group.groupName)}
                      className="group relative flex items-center gap-1.5 px-2 py-1.5 cursor-pointer hover:bg-muted/40 transition-colors text-[11px] font-medium text-muted-foreground"
                    >
                      {isExpanded ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" />}
                      {isExpanded ? <FolderOpen className="size-3.5 shrink-0" /> : <Folder className="size-3.5 shrink-0" />}
                      <span className="truncate">{group.groupName}</span>
                      <span className="text-[10px] opacity-60 ml-auto">{group.sessions.length}</span>

                      {/* Bulk-delete: remove all conversations in this project dir */}
                      <div className="absolute right-4 top-0 bottom-0 opacity-0 group-hover:opacity-100 transition-opacity flex items-center">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDeleteGroup(group);
                          }}
                          title="Delete all conversations in this project"
                          className="p-1 rounded text-red-500 hover:text-red-600 hover:bg-red-500/10 transition-colors"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    </div>

                    {/* The project's memory/ directory, above its sessions. */}
                    {isExpanded && (() => {
                      // Any session resolves to the same memory dir; the
                      // selected one marks which documents it wrote.
                      const first = group.sessions[0];
                      if (first?.sourcePath == null) return null;
                      return (
                        <MemoryTree
                          sourcePath={first.sourcePath}
                          projectPath={group.groupName}
                          selectedFileName={openMemory?.doc.fileName ?? null}
                          onOpen={setOpenMemory}
                        />
                      );
                    })()}

                    {/* Sessions in group */}
                    {isExpanded && group.sessions.map((session) => renderSessionRow(session, 0))}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        </SidebarSearch>

        {/* Open file button */}
        <div className="p-2 border-t border-border/40">
          <button
            onClick={onOpenFile}
            className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
          >
            <FileText className="size-3.5" />
            Open trajectory file…
          </button>
        </div>
      </aside>

      {/* Drag handle */}
      <div
        ref={dragRef}
        onMouseDown={handleMouseDown}
        className="w-1.5 shrink-0 cursor-col-resize hover:bg-primary/30 active:bg-primary/50 transition-colors relative group"
      >
        <div className="absolute inset-y-0 -left-1 -right-1" />
        <GripVertical className="absolute top-1/2 -translate-y-1/2 -left-[3px] size-3 text-muted-foreground/0 group-hover:text-muted-foreground/50 transition-colors" />
      </div>

      {/* Right panel */}
      <main className="flex-1 flex flex-col min-w-0">
        {/* A memory document takes over the panel while it is open. The key
            identifies the document, not its position in the tree, so switching
            files remounts the viewer and never leaves the previous document's
            edit state behind. */}
        {openMemory !== null ? (
          <MemoryViewer
            key={`${openMemory.projectPath}/${openMemory.doc.fileName}`}
            memory={openMemory}
            fromSessionId={selectedSession?.sessionId ?? null}
            onSaved={(content) =>
              setOpenMemory((prev) =>
                prev === null ? prev : { ...prev, doc: { ...prev.doc, content } },
              )
            }
          />
        ) : !selectedSession ? (
          <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">
            Select a session to view
          </div>
        ) : (
          <>
            {/* Session header */}
            <div className="h-10 border-b border-border/40 flex items-center gap-2 px-3 shrink-0 bg-background/95">
              <div className={`${providerIcon(selectedSession.providerId)}`}>
                {providerGlyph(selectedSession.providerId, 'size-4')}
              </div>
              <span className="text-xs font-medium truncate">{sessionTitle(selectedSession)}</span>

              <div className="flex ml-auto gap-1">
                {/* Turn list: the rail's ticks, readable. Both tabs use it —
                    Messages scrolls to the turn, Trajectory opens the record
                    with that timestamp. */}
                {outlineItems.length > 0 && (
                  <div className="relative">
                    <button
                      onClick={() => setTurnListOpen((open) => !open)}
                      title="All user messages"
                      aria-label="All user messages"
                      aria-expanded={turnListOpen}
                      className="flex items-center px-2 py-1.5 rounded-md text-[11px] text-zinc-500 hover:text-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 transition-colors"
                    >
                      <List className="size-3.5" />
                    </button>
                    {turnListOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-40"
                          onClick={() => setTurnListOpen(false)}
                        />
                        <MessageTurnList
                          items={outlineItems}
                          onSelect={(index) => {
                            jumpToTurn(index);
                            setTurnListOpen(false);
                          }}
                          onClose={() => setTurnListOpen(false)}
                        />
                      </>
                    )}
                  </div>
                )}
                {/* Export menu */}
                <div className="relative">
                  <button
                    onClick={() => setExportMenuOpen((v) => !v)}
                    disabled={exporting}
                    title="Export this session"
                    className="flex items-center gap-1 px-2 py-1.5 rounded-md text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors disabled:opacity-60"
                  >
                    {exporting ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                  </button>
                  {exportMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setExportMenuOpen(false)} />
                      <div className="absolute right-0 top-full mt-1 z-50 w-40 rounded-lg border border-border/40 bg-white dark:bg-gray-900 shadow-lg overflow-hidden">
                        <button
                          onClick={() => handleExport('md')}
                          className="w-full text-left px-3 py-2 text-[11px] hover:bg-muted/40 transition-colors"
                        >
                          Markdown transcript
                        </button>
                        <button
                          onClick={() => handleExport('jsonl')}
                          className="w-full text-left px-3 py-2 text-[11px] hover:bg-muted/40 transition-colors border-t border-border/40"
                        >
                          JSONL events
                        </button>
                      </div>
                    </>
                  )}
                </div>

                <button
                  onClick={() => setActiveTab('messages')}
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] transition-all ${
                    activeTab === 'messages'
                      ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-200 font-medium shadow-sm ring-1 ring-blue-300 dark:ring-blue-700'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
                  }`}
                >
                  <MessageSquare className="size-3.5" />
                  Messages
                </button>
                <button
                  onClick={() => setActiveTab('trajectory')}
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] transition-all ${
                    activeTab === 'trajectory'
                      ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-200 font-medium shadow-sm ring-1 ring-blue-300 dark:ring-blue-700'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
                  }`}
                >
                  <GitBranch className="size-3.5" />
                  Trajectory
                </button>
              </div>
            </div>

            {/* Tab content */}
            {activeTab === 'messages' && (
              <div className="flex-1 flex flex-col min-h-0">
                {/* Resume command header (fixed) */}
                {selectedSession && resumeCommandText(selectedSession.resumeCommand, resumeCommand) && (
                  <div className="flex items-center gap-1.5 px-4 py-1.5 border-b border-border/40 bg-background/95 backdrop-blur-sm shrink-0">
                    <span className="text-[10px] font-mono text-foreground/90 truncate select-all">
                      {resumeCommandText(selectedSession.resumeCommand, resumeCommand)}
                    </span>
                    <button
                      onClick={copyResume}
                      title="Copy resume command"
                      className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors"
                    >
                      {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      onClick={openInTerminal}
                      disabled={resuming || resumeAvailable === false}
                      title={
                        resumeAvailable === false
                          ? `\`${resumeCommand}\` was not found — set it in Settings`
                          : 'Open a terminal that continues this session'
                      }
                      className={cn(
                        'shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition-colors',
                        resumeAvailable === false
                          ? 'text-muted-foreground/50 cursor-not-allowed'
                          : 'text-cyan-700 dark:text-cyan-300 hover:bg-cyan-100 dark:hover:bg-cyan-900/40',
                        resuming && 'opacity-60',
                      )}
                    >
                      {resuming ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <SquareTerminal className="size-3" />
                      )}
                      {resuming ? 'Opening…' : 'Resume'}
                    </button>
                  </div>
                )}
                <div className="relative flex-1 min-h-0">
                <div
                  ref={messagesScrollRef}
                  onScroll={trackOutline}
                  // The rail floats over the transcript's right edge, so the
                  // text is kept clear of it.
                  className="h-full overflow-auto p-4 pr-12 space-y-3"
                >
                {messagesLoading ? (
                  <div className="flex items-center justify-center h-20 text-xs text-muted-foreground">
                    <Loader2 className="size-3 animate-spin mr-2" />Loading messages…
                  </div>
                ) : messages.length === 0 ? (
                  <div className="text-xs text-muted-foreground text-center pt-8">No messages</div>
                ) : (
                  messages.map((msg, i) => {
                    // Injected context arrives as a user-role payload: workspace
                    // reminders and subagent task notifications. Surface both as
                    // "system" like DSH does, so they don't read as user input.
                    const injected = msg.role === 'user' && isInjectedContext(msg.content);
                    // A dispatch row is its own kind, like Trajectory's SUBAGENT.
                    const isDispatch = msg.subagents != null && msg.subagents.length > 0;
                    const role = injected ? 'system' : isDispatch ? 'subagent' : msg.role;
                    const label = isTaskNotification(msg.content) ? 'subagent' : role;
                    // A fork point has to be a real user turn with a record id to
                    // point at. Only Claude transcripts can be copied for now.
                    const restorable =
                      msg.role === 'user' &&
                      !injected &&
                      !!msg.uuid &&
                      selectedSession?.providerId === 'claude';
                    return (
                    <div
                      key={i}
                      ref={(row) => {
                        // The outline scrolls by element, so every row has to be
                        // reachable from its index.
                        if (row) messageRefs.current.set(i, row);
                        else messageRefs.current.delete(i);
                      }}
                      className={cn(
                        'flex gap-3',
                        // The reader's own turns are the spine of the transcript,
                        // so they get a card of their own instead of blending into
                        // the wall of assistant prose.
                        role === 'user'
                          && 'rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] px-2 py-1.5 dark:bg-emerald-400/[0.07]',
                        // Jumped-to rows say so for a moment, so the eye lands on
                        // the right turn in a wall of similar ones.
                        flashIndex === i && 'ring-2 ring-emerald-500/60',
                      )}
                    >
                      <div className={`
                        shrink-0 w-16 text-[10px] font-mono text-right pt-1
                        ${role === 'system' ? 'text-cyan-600 dark:text-cyan-400' : ''}
                        ${role === 'subagent' ? 'text-cyan-600 dark:text-cyan-400' : ''}
                        ${role === 'user' ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : ''}
                        ${role === 'assistant' ? 'text-violet-600 dark:text-violet-400' : ''}
                        ${role === 'tool' ? 'text-amber-600 dark:text-amber-400' : ''}
                      `}>
                        {label}
                      </div>
                      <div className="flex-1 min-w-0">
                        {msg.subagents != null && msg.subagents.length > 0 ? (
                          // A dispatch line carries no prose of its own; the
                          // card replaces the bare `[Tool: Agent]` text.
                          <div className="space-y-1">
                            {msg.subagents.map((run) => (
                              <SubagentCard
                                key={run.agentId}
                                run={run}
                                sourcePath={selectedSession?.sourcePath}
                              />
                            ))}
                          </div>
                        ) : (
                          <MessageContent text={msg.content} />
                        )}
                        {(msg.ts || (restorable)) && (
                          <div className="flex items-center gap-2 mt-1">
                            {msg.ts && (
                              <span className="text-[10px] text-muted-foreground/50">{formatTime(msg.ts)}</span>
                            )}
                            {restorable && (
                              <button
                                onClick={() => msg.uuid && void restoreFromMessage(msg.uuid)}
                                disabled={forkingFrom !== null}
                                title="Fork a new conversation from this message — this session is left untouched"
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-emerald-500/30 text-[10px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                {forkingFrom === msg.uuid ? (
                                  <Loader2 className="size-3 animate-spin" />
                                ) : (
                                  <GitBranch className="size-3" />
                                )}
                                Restore conversation
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    );
                  })
                )}
                </div>
                <MessageOutline
                  items={outlineItems}
                  activeIndex={outlineActive}
                  onSelect={scrollToMessage}
                />
                </div>
              </div>
            )}

            {activeTab === 'trajectory' && (
              <div className="flex-1 min-h-0">
                {trajectoryLoading ? (
                  <div className="flex items-center justify-center h-20 text-xs text-muted-foreground">
                    <Loader2 className="size-3 animate-spin mr-2" />Loading trajectory…
                  </div>
                ) : trajectoryData && trajectoryFor === selectedSession?.sourcePath ? (
                  <TrajectoryErrorBoundary>
                    <TrajectoryView
                      data={trajectoryData}
                      focusTs={focusTs}
                      focusSeq={focusSeq}
                      sourcePath={selectedSession?.sourcePath}
                    />
                  </TrajectoryErrorBoundary>
                ) : (
                  <div className="flex items-center justify-center h-20 text-xs text-muted-foreground">
                    No trajectory data available
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {pendingDeleteGroup && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/30"
            onClick={() => !deletingGroup && setPendingDeleteGroup(null)}
          />
          <div className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none">
            <div className="pointer-events-auto w-80 rounded-xl border border-border/40 bg-white dark:bg-gray-900 p-4 shadow-xl">
              <div className="text-sm font-medium text-red-600 dark:text-red-400">
                Delete all conversations?
              </div>
              <p className="text-xs text-muted-foreground mt-1 break-all">
                Moves {pendingDeleteGroup.sessions.length} session(s) to the trash in{' '}
                <span className="font-mono text-[10px]">
                  {pendingDeleteGroup.storageDirs.join(', ')}
                </span>
              </p>
              <div className="flex justify-end gap-2 mt-4">
                <button
                  onClick={() => setPendingDeleteGroup(null)}
                  disabled={deletingGroup}
                  className="px-3 py-1.5 rounded text-xs border border-border/40 hover:bg-muted/40 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmDeleteGroup}
                  disabled={deletingGroup}
                  className="px-3 py-1.5 rounded text-xs bg-red-600 text-white hover:bg-red-700 transition-colors disabled:opacity-60"
                >
                  {deletingGroup ? 'Deleting…' : 'Delete'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {pendingDeleteSession && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/30"
            onClick={() => setPendingDeleteSession(null)}
          />
          <div className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none">
            <div className="pointer-events-auto w-80 rounded-xl border border-border/40 bg-white dark:bg-gray-900 p-4 shadow-xl">
              <div className="text-sm font-medium text-red-600 dark:text-red-400">
                Delete this conversation?
              </div>
              <p className="text-xs text-muted-foreground mt-1 break-all">
                Moves session{' '}
                <span className="font-mono text-[10px]">{pendingDeleteSession.sessionId}</span>
                {pendingDeleteSession.title ? ` (${pendingDeleteSession.title})` : ''}
              </p>
              <div className="flex justify-end gap-2 mt-4">
                <button
                  onClick={() => setPendingDeleteSession(null)}
                  className="px-3 py-1.5 rounded text-xs border border-border/40 hover:bg-muted/40 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    const session = pendingDeleteSession;
                    setPendingDeleteSession(null);
                    deleteSessionHandler(session);
                  }}
                  className="px-3 py-1.5 rounded text-xs bg-red-600 text-white hover:bg-red-700 transition-colors"
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {notice && (
        <div
          className={`fixed top-12 left-1/2 -translate-x-1/2 z-[60] px-3 py-1.5 rounded-lg text-xs shadow-lg ${
            notice.type === 'ok' ? 'bg-black/85 text-white' : 'bg-red-600/90 text-white'
          }`}
        >
          {notice.text}
        </div>
      )}
    </div>
  );
}

// ── Grouping helper ──────────────────────────────────────────────────────

/** The project group a session belongs to (shared by grouping and jumping). */
function groupNameFor(session: SessionMeta): string {
  return (
    session.projectGroup ??
    session.projectDir ??
    (session.providerId === 'claude'
      ? 'Claude Code'
      : session.providerId === 'dsh'
        ? 'DSH'
        : session.providerId === 'opencode'
          ? 'OpenCode'
          : 'Codex')
  );
}

function groupByProject(
  sessions: SessionMeta[],
  _filter: ProviderFilter,
  order: readonly string[],
): GroupedSessions[] {
  const groups = new Map<string, GroupedSessions>();

  for (const session of sessions) {
    const groupName = session.projectGroup
      ?? session.projectDir
      ?? (session.providerId === 'claude' ? 'Claude Code' : session.providerId === 'dsh' ? 'DSH' : session.providerId === 'opencode' ? 'OpenCode' : 'Codex');

    const existing = groups.get(groupName);
    if (existing) {
      existing.sessions.push(session);
    } else {
      groups.set(groupName, { groupName, providerId: session.providerId, sessions: [session], storageDirs: [] });
    }
  }

  // Sort: providers in the user-defined display order, then each group by latest session.
  const result = Array.from(groups.values());
  result.sort((a, b) => {
    // Sort by provider first
    if (a.providerId !== b.providerId) {
      const ia = order.indexOf(a.providerId);
      const ib = order.indexOf(b.providerId);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    }
    // Within same provider, sort by latest session
    const aLatest = Math.max(...a.sessions.map((s) => s.lastActiveAt ?? s.createdAt ?? 0));
    const bLatest = Math.max(...b.sessions.map((s) => s.lastActiveAt ?? s.createdAt ?? 0));
    return bLatest - aLatest;
  });

  // Sort sessions within each group by last_active_at descending, and collect
  // the backing storage dirs (used by the group's bulk-delete).
  for (const group of result) {
    group.sessions.sort((a, b) => {
      const aTs = a.lastActiveAt ?? a.createdAt ?? 0;
      const bTs = b.lastActiveAt ?? b.createdAt ?? 0;
      return bTs - aTs;
    });
    const dirs = new Set<string>();
    for (const s of group.sessions) {
      // SQLite-backed OpenCode sessions have no directory to sweep.
      if (s.sourcePath && !s.sourcePath.startsWith('sqlite:')) {
        const p = s.sourcePath.replace(/\\/g, '/');
        const idx = p.lastIndexOf('/');
        if (idx > 0) dirs.add(p.slice(0, idx));
      }
    }
    group.storageDirs = [...dirs];
  }

  return result;
}