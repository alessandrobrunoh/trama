import { SIDEBAR_SECTIONS } from '../contracts/domain';
import { SIDEBAR_SECTION_LABELS, isSidebarSection, visibleRows, withMember } from './sidebar-prefs.model';

describe('sidebar preferences', () => {
  it('adds and removes members without duplicates', () => {
    const list = ['pj_1'];
    expect(withMember(list, 'pj_2', true)).toEqual(['pj_1', 'pj_2']);
    expect(withMember(list, 'pj_1', true)).toBe(list);
    expect(withMember(list, 'pj_1', false)).toEqual([]);
    expect(withMember(list, 'pj_9', false)).toBe(list);
  });

  it('leaves hidden projects out of the rows and keeps the order', () => {
    const rows = [{ project: { id: 'a' } }, { project: { id: 'b' } }, { project: { id: 'c' } }];
    expect(visibleRows(rows, new Set(['b'])).map((r) => r.project.id)).toEqual(['a', 'c']);
    expect(visibleRows(rows, new Set())).toHaveLength(3);
  });

  it('knows every section the API accepts', () => {
    expect(Object.keys(SIDEBAR_SECTION_LABELS)).toEqual([...SIDEBAR_SECTIONS]);
    expect(isSidebarSection('views')).toBe(true);
    expect(isSidebarSection('stats')).toBe(false);
  });
});
