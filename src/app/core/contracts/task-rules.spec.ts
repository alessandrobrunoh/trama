import {
  DEFAULT_WORKSPACE_SETTINGS,
  TASK_RULE_MESSAGES as M,
  resolveWorkspaceSettings,
  taskRuleRefusals,
  taskRules,
} from './domain';

describe('task rules', () => {
  const on = { label: true, estimate: true };

  it('are off by default and skip estimates on the none scale', () => {
    expect(taskRules(DEFAULT_WORKSPACE_SETTINGS)).toEqual({ label: false, estimate: false });
    const settings = resolveWorkspaceSettings({ requireLabel: true, requireEstimate: true });
    expect(taskRules(settings)).toEqual(on);
    expect(taskRules({ ...settings, estimateScale: 'none' })).toEqual({ label: true, estimate: false });
  });

  it('require both on a new task (0 is an estimate)', () => {
    expect(taskRuleRefusals(on, null, {})).toEqual([M.labelRequired, M.estimateRequired]);
    expect(taskRuleRefusals(on, null, { labels: ['lb_1'], estimate: 0 })).toEqual([]);
    expect(taskRuleRefusals({ label: false, estimate: false }, null, {})).toEqual([]);
  });

  it('refuse only removals on an edit', () => {
    const filled = { labels: ['lb_1'], estimate: 3 };
    expect(taskRuleRefusals(on, filled, { labels: [], estimate: null })).toEqual([M.labelKept, M.estimateKept]);
    expect(taskRuleRefusals(on, filled, { labels: ['lb_2'] })).toEqual([]);
    expect(taskRuleRefusals(on, filled, {})).toEqual([]);
    // a task that never had them stays editable
    expect(taskRuleRefusals(on, { labels: [] }, { labels: [], estimate: null })).toEqual([]);
  });
});
