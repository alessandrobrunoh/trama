// Pure helpers for the issue screens: picker options, view tabs, display options (persisted).
import {
  DEFAULT_ESTIMATE_SCALE,
  ISSUE_KIND_META,
  ISSUE_KINDS,
  ISSUE_STATUSES,
  ISSUE_STATUS_META,
  defaultStatusCatalog,
  resolveStatusEntry,
  statusTypeOf,
  type StatusEntry,
  PRIORITIES,
  PRIORITY_META,
  estimateFraction,
  estimateOptions,
  formatEstimateLong,
  type EstimateScale,
  type Issue,
  type IssueStatus,
  type TramaStore,
  type ViewFilter,
} from '../../core';
import { oneOf, readJson, writeJson } from '../../core/stores/storage';
import type { PickOption } from '../../shared/picker';

export const SOURCE_LABEL: Record<string, string> = {
  manual: 'Manual',
  github: 'GitHub',
  gitlab: 'GitLab',
  linear: 'Linear',
  email: 'Email',
  api: 'API',
  agent: 'Agent',
};

export const isClosedIssue = (i: Pick<Issue, 'status'>, entries?: readonly StatusEntry<IssueStatus>[]): boolean => {
  const type = statusTypeOf(entries ?? defaultStatusCatalog().issue, i.status);
  return type === 'done' || type === 'canceled';
};

export interface IssueFlow {
  /** Not done and not canceled. */
  open: number;
  inProgress: number;
  /** Created in the last 7 days. */
  opened: number;
  /** Finished (done or canceled) in the last 7 days. */
  closed: number;
}

const WEEK_MS = 7 * 86_400_000;

/** Counts for the list status bar: what is open and how many tasks came and went this week. */
export function issueFlow(
  issues: readonly Pick<Issue, 'status' | 'createdAt' | 'completedAt' | 'updatedAt'>[],
  entries?: readonly StatusEntry<IssueStatus>[],
  now = Date.now(),
): IssueFlow {
  const since = now - WEEK_MS;
  const flow: IssueFlow = { open: 0, inProgress: 0, opened: 0, closed: 0 };
  for (const i of issues) {
    const closed = isClosedIssue(i, entries);
    if (!closed) {
      flow.open++;
      if (statusTypeOf(entries ?? defaultStatusCatalog().issue, i.status) === 'in_progress') flow.inProgress++;
    } else if (Date.parse(i.completedAt ?? i.updatedAt) >= since) flow.closed++;
    if (Date.parse(i.createdAt) >= since) flow.opened++;
  }
  return flow;
}

/**
 * Status id for the row Done / Reopen control. Uses the first catalog entry of that type so a
 * renamed workspace status is written, and falls back to the legacy enum when the catalog has none.
 */
export function quietToggleStatus(
  entries: readonly StatusEntry<IssueStatus>[] | null | undefined,
  quiet: boolean,
): string {
  const type: IssueStatus = quiet ? 'todo' : 'done';
  return entries?.find((entry) => entry.type === type)?.id ?? type;
}
/**
 * Status a new subtask starts in: its parent's, unless the parent is finished or in review (then the
 * subtask is open work: the catalog's "todo").
 */
export function subtaskStatus(
  parent: { status: string },
  entries: readonly StatusEntry<IssueStatus>[] | null | undefined,
): string {
  const type = statusTypeOf(entries ?? defaultStatusCatalog().issue, parent.status);
  return type === 'done' || type === 'canceled' || type === 'in_review' || type === 'waiting_input'
    ? quietToggleStatus(entries, true)
    : parent.status;
}

/**
 * Tasks that moving to `status` would start (an in-progress status, from one that is not) while no Delta
 * thread is linked. Setting the status asks for confirmation first when this is not empty.
 */
export function threadlessStarts<T extends { status: string; threadUrl?: string }>(
  issues: readonly T[],
  status: string,
  entries?: readonly StatusEntry<IssueStatus>[] | null,
): T[] {
  const catalog = entries ?? defaultStatusCatalog().issue;
  if (statusTypeOf(catalog, status) !== 'in_progress') return [];
  return issues.filter(
    (i) => i.status !== status && statusTypeOf(catalog, i.status) !== 'in_progress' && !i.threadUrl?.trim(),
  );
}

// ───────────────────────── picker options ─────────────────────────

export const issueStatusOptions = (entries = defaultStatusCatalog().issue): PickOption[] =>
  entries.map((s) => ({
    value: s.id,
    label: s.name,
    kind: 'status' as const,
    statusEntity: 'issue' as const,
  }));

/**
 * Estimate picker options on a scale (`value` = points as a string): glyph + "3 points" ("M · 3 points" on the
 * t-shirt scale). A stored value that is not on the scale stays selectable. "No estimate" is the picker's clear row.
 */
export function issueEstimateOptions(
  current?: number,
  scale: EstimateScale = DEFAULT_ESTIMATE_SCALE,
): PickOption[] {
  const opts: PickOption[] = estimateOptions(scale).map((o) => ({
    value: String(o.value),
    label: formatEstimateLong(o.value, scale),
    kind: 'estimate',
    fraction: estimateFraction(o.value, scale),
    search: `${o.label} ${o.value}`,
    quickKey: /^\d+$/.test(o.label)
      ? o.value < 10
        ? String(o.value)
        : undefined
      : o.label.length === 1
        ? o.label.toLowerCase()
        : undefined,
  }));
  if (current !== undefined && !opts.some((o) => o.value === String(current))) {
    opts.push({
      value: String(current),
      label: formatEstimateLong(current, scale),
      kind: 'estimate',
      fraction: estimateFraction(current, scale),
    });
  }
  return opts;
}

export const issueKindOptions = (): PickOption[] =>
  ISSUE_KINDS.map((k) => ({
    value: k,
    label: ISSUE_KIND_META[k].label,
    kind: 'kind' as const,
  }));

// ───────────────────────── view tabs ─────────────────────────

export type IssueViewTab = 'all' | 'active' | 'backlog' | 'done' | 'draft';

export const ISSUE_TABS: {
  id: IssueViewTab;
  label: string;
  statuses: readonly IssueStatus[] | null;
  hint: string;
}[] = [
  { id: 'all', label: 'All tasks', statuses: null, hint: 'Every task' },
  {
    id: 'active',
    label: 'Active',
    statuses: ['todo', 'in_progress', 'waiting_input', 'in_review'],
    hint: 'Planning, in progress, waiting input and in review',
  },
  { id: 'backlog', label: 'Backlog', statuses: ['backlog'], hint: 'Unscheduled demand' },
  { id: 'done', label: 'Merged', statuses: ['done', 'canceled'], hint: 'Merged and canceled' },
  { id: 'draft', label: 'Drafts', statuses: ['draft'], hint: 'Saved for later' },
];

export const asViewTab = (v: string | null | undefined): IssueViewTab =>
  oneOf(
    v,
    ISSUE_TABS.map((t) => t.id),
    'all',
  );

export function tabStatuses(tab: IssueViewTab): readonly IssueStatus[] | null {
  return ISSUE_TABS.find((t) => t.id === tab)?.statuses ?? null;
}

// ───────────────────────── display options ─────────────────────────

export type IssueLayout = 'list' | 'board' | 'timeline';
export const LAYOUTS: readonly IssueLayout[] = ['list', 'board', 'timeline'];
/** Timeline layout: the width of a day, and what the bands are. */
export type TimelineZoom = 'week' | 'month' | 'quarter';
export type TimelineBands = 'milestone' | 'project';
export type IssueGroup =
  | 'status'
  | 'kind'
  | 'priority'
  | 'assigneeId'
  | 'projectId'
  | 'source'
  | 'none';
/** Any sortable field of a task (see `FIELD_DEFS.issue`). */
export type IssueSort =
  | 'updatedAt'
  | 'createdAt'
  | 'priority'
  | 'status'
  | 'kind'
  | 'assigneeId'
  | 'title';
export type IssueDensity = 'comfortable' | 'compact';
export type IssueProp = 'kind' | 'project' | 'labels' | 'estimate' | 'assignee' | 'date';

export interface IssueDisplay {
  layout: IssueLayout;
  groupBy: IssueGroup;
  sortField: IssueSort;
  sortDir: 'asc' | 'desc';
  showEmptyGroups: boolean;
  density: IssueDensity;
  hidden: IssueProp[];
  /** List layout: show sub-tasks nested under their parent (a collapsible tree). */
  nested: boolean;
  /** Timeline layout: zoom, bands, and whether finished projects stay on the axis. */
  zoom: TimelineZoom;
  timelineGroup: TimelineBands;
  showCompleted: boolean;
}

/** What a saved task view stores of a table: its filters, layout, grouping and ordering. */
export interface BoundQuery {
  filters: readonly ViewFilter[];
  layout: IssueLayout;
  groupBy: IssueGroup;
  sortField: IssueSort;
  sortDir: 'asc' | 'desc';
}

export const GROUPS: readonly IssueGroup[] = [
  'status',
  'kind',
  'priority',
  'assigneeId',
  'projectId',
  'source',
  'none',
];
export const SORTS: readonly IssueSort[] = [
  'updatedAt',
  'createdAt',
  'priority',
  'status',
  'kind',
  'assigneeId',
  'title',
];
export const PROPS: readonly IssueProp[] = ['kind', 'project', 'labels', 'estimate', 'assignee', 'date'];

export const GROUP_LABEL: Record<IssueGroup, string> = {
  status: 'Status',
  kind: 'Type',
  priority: 'Priority',
  assigneeId: 'Assignee',
  projectId: 'Project',
  source: 'Source',
  none: 'No grouping',
};
export const SORT_LABEL: Record<IssueSort, string> = {
  updatedAt: 'Last updated',
  createdAt: 'Created',
  priority: 'Priority',
  status: 'Status',
  kind: 'Type',
  assigneeId: 'Assignee',
  title: 'Title',
};
export const PROP_LABEL: Record<IssueProp, string> = {
  kind: 'Type',
  project: 'Project',
  labels: 'Labels',
  estimate: 'Estimate',
  assignee: 'Assignee',
  date: 'Date',
};

export const DEFAULT_DISPLAY: IssueDisplay = {
  layout: 'list',
  groupBy: 'status',
  sortField: 'priority',
  sortDir: 'asc',
  showEmptyGroups: false,
  density: 'comfortable',
  // v3 rows carry priority · key · title · sub-tasks · thread · source · status · avatar · EST · due;
  // type, project and labels are opt-in from Display.
  hidden: ['kind', 'project', 'labels'],
  nested: true,
  zoom: 'month',
  timelineGroup: 'milestone',
  showCompleted: false,
};

/** The options stored under `key`; whatever is missing comes from `base` (a saved view's own settings, say). */
export function readDisplay(key: string, base: IssueDisplay = DEFAULT_DISPLAY): IssueDisplay {
  const raw = readJson<IssueDisplay>(key) ?? {};
  return {
    layout: oneOf(raw.layout, LAYOUTS, base.layout),
    groupBy: oneOf(raw.groupBy, GROUPS, base.groupBy),
    sortField: oneOf(raw.sortField, SORTS, base.sortField),
    sortDir: oneOf(raw.sortDir, ['asc', 'desc'], base.sortDir),
    showEmptyGroups: typeof raw.showEmptyGroups === 'boolean' ? raw.showEmptyGroups : base.showEmptyGroups,
    density: oneOf(raw.density, ['comfortable', 'compact'], base.density),
    hidden: Array.isArray(raw.hidden)
      ? raw.hidden.filter((p): p is IssueProp => (PROPS as readonly string[]).includes(p))
      : [...base.hidden],
    nested: typeof raw.nested === 'boolean' ? raw.nested : base.nested,
    zoom: oneOf(raw.zoom, ['week', 'month', 'quarter'], base.zoom),
    timelineGroup: oneOf(raw.timelineGroup, ['milestone', 'project'], base.timelineGroup),
    showCompleted: typeof raw.showCompleted === 'boolean' ? raw.showCompleted : base.showCompleted,
  };
}

export function writeDisplay(key: string, value: IssueDisplay): void {
  writeJson(key, value);
}

/** Group keys forced to exist (empty columns / sections) for a grouping. */
export function groupUniverse(store: TramaStore, group: IssueGroup): string[] | undefined {
  switch (group) {
    case 'status':
      return store.settings().statuses.issue.map((entry) => entry.id);
    case 'priority':
      return [...PRIORITIES];
    case 'kind':
      return [...ISSUE_KINDS];
    case 'assigneeId':
      return store.users().map((u) => u.id);
    case 'projectId':
      return store
        .projects()
        .filter((p) => p.status !== 'completed' && p.status !== 'canceled')
        .map((p) => p.id);
    default:
      return undefined;
  }
}

export function groupLabel(store: TramaStore, group: IssueGroup, key: string): string {
  switch (group) {
    case 'status':
      return resolveStatusEntry(store.settings().statuses.issue, key)?.name ?? ISSUE_STATUS_META[key as IssueStatus]?.label ?? key;
    case 'priority':
      return PRIORITY_META[key as keyof typeof PRIORITY_META]?.label ?? key;
    case 'kind':
      return ISSUE_KIND_META[key as keyof typeof ISSUE_KIND_META]?.label ?? key;
    case 'assigneeId':
      return key ? (store.getUser(key)?.name ?? 'Unknown') : 'Unassigned';
    case 'projectId':
      return key ? (store.getProject(key)?.name ?? 'Unknown project') : 'No project';
    case 'source':
      return key ? (SOURCE_LABEL[key] ?? key) : 'No source';
    default:
      return 'Tasks';
  }
}

/** Milestones as filter options; the hint is the project they belong to. */
export function milestoneFilterOptions(store: TramaStore): PickOption[] {
  return store
    .milestones()
    .map((m) => {
      const hint = store.getProject(m.projectId)?.name ?? '';
      return { value: m.id, label: m.name, hint, search: `${hint} ${m.name}` };
    })
    .sort((a, b) => a.hint.localeCompare(b.hint) || a.label.localeCompare(b.label));
}
