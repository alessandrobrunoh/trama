// Pure rules of the sidebar preferences (what one person hides from their sidebar in one
// workspace). No Angular, so they can be unit-tested.
import { SIDEBAR_SECTIONS, type ID, type SidebarSection } from '../contracts/domain';

/** Labels of the hideable sidebar sections, in sidebar order. */
export const SIDEBAR_SECTION_LABELS: Readonly<Record<SidebarSection, string>> = {
  overview: 'Home',
  inbox: 'Inbox',
  timer: 'Time',
  assistant: 'Ask',
  tasks: 'Tasks',
  projects: 'Projects',
  views: 'Views',
  shared: 'Shared with me',
  agent: 'Connect your agent',
};

/** `list` with `item` added (at the end) or removed; the same array when nothing changes. */
export function withMember<T>(list: readonly T[], item: T, member: boolean): readonly T[] {
  const has = list.includes(item);
  if (member) return has ? list : [...list, item];
  return has ? list.filter((x) => x !== item) : list;
}

/** Whether `value` names a hideable sidebar section. */
export function isSidebarSection(value: string): value is SidebarSection {
  return (SIDEBAR_SECTIONS as readonly string[]).includes(value);
}

/** Rows whose project is not hidden, in their order. */
export function visibleRows<T extends { project: { id: ID } }>(
  rows: readonly T[],
  hidden: ReadonlySet<ID>,
): T[] {
  return rows.filter((r) => !hidden.has(r.project.id));
}
