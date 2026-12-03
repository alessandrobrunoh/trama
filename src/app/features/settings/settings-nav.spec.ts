import { guestMayOpenSettings, SETTINGS_GROUPS, SETTINGS_SECTIONS, resolveSettingsSection, settingsGroupsFor, settingsSectionOfUrl } from './settings-nav';

describe('settings nav', () => {
  it('opens Profile when the URL has no section', () => {
    expect(resolveSettingsSection(undefined)).toBe('profile');
    expect(resolveSettingsSection(null)).toBe('profile');
  });

  it('maps old section ids to their new pages', () => {
    expect(resolveSettingsSection('tokens')).toBe('api');
    expect(resolveSettingsSection('statuses')).toBe('workflow');
    expect(resolveSettingsSection('danger')).toBe('workspace');
    expect(resolveSettingsSection('appearance')).toBe('preferences');
    expect(resolveSettingsSection('theme')).toBe('preferences');
  });

  it('lists the workspace sections before the account ones, in the frames order', () => {
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    expect(ids.slice(0, 3)).toEqual(['workspace', 'members', 'roles']);
    expect(ids.indexOf('profile')).toBe(10);
    expect(ids[11]).toBe('my-integrations');
  });

  it('keeps a current id as it is', () => {
    for (const s of SETTINGS_SECTIONS) expect(resolveSettingsSection(s.id)).toBe(s.id);
  });

  it('reads the section out of a settings URL', () => {
    expect(settingsSectionOfUrl('/acme/settings/workflow')).toBe('workflow');
    expect(settingsSectionOfUrl('/acme/settings/tokens?agent=ag_1')).toBe('api');
    expect(settingsSectionOfUrl('/acme/settings')).toBe('profile');
  });

  it('is null away from settings', () => {
    expect(settingsSectionOfUrl('/acme/tasks')).toBeNull();
    expect(settingsSectionOfUrl('/')).toBeNull();
  });

  it('keeps personal integrations in the account group, apart from the workspace ones', () => {
    const account = SETTINGS_GROUPS.find((g) => g.title === 'ACCOUNT')!.sections.map((s) => s.id);
    const workspace = SETTINGS_GROUPS.find((g) => g.title === 'WORKSPACE')!.sections.map((s) => s.id);
    expect(account).toContain('my-integrations');
    expect(workspace).toContain('integrations');
    expect(account).not.toContain('integrations');
    expect(settingsSectionOfUrl('/acme/settings/my-integrations')).toBe('my-integrations');
  });

  it('has no duplicate ids', () => {
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('allows guests to open a hub that only lists their permitted sections', () => {
    expect(guestMayOpenSettings('hub')).toBe(true);
    expect(settingsGroupsFor(true).flatMap((g) => g.sections.map((s) => s.id))).toEqual([
      'profile',
      'my-integrations',
      'preferences',
      'notifications',
      'shortcuts',
    ]);
  });
});
