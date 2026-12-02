import { Client, createTestApp, type TestApp } from '../support/app.js';

const LABEL_REQUIRED = 'A task needs at least one label in this workspace';
const LABEL_KEPT = 'A task needs at least one label in this workspace; the last label cannot be removed';
const ESTIMATE_REQUIRED = 'A task needs an estimate in this workspace';
const ESTIMATE_KEPT = 'A task needs an estimate in this workspace; the estimate cannot be cleared';

describe('workspace task rules (requireLabel, requireEstimate)', () => {
  let app: TestApp;
  let c: Client;
  let w: string;
  let feature: string;
  let other: string;

  beforeAll(async () => {
    app = await createTestApp();
    c = (await Client.signup(app.getHttpServer(), 'Rules User')).client;
    const workspace = (await c.post('/api/workspaces', { name: 'Rules Workspace' }).expect(201)).body;
    w = `/api/w/${workspace.slug}`;
    const labelId = async (name: string): Promise<string> =>
      (await c.post(`${w}/labels`, { name, scope: 'issue' }).expect(201)).body.settings.labels.find(
        (l: { name: string }) => l.name === name,
      ).id;
    feature = await labelId('Feature');
    other = await labelId('Improvement');
  });

  afterAll(() => app.close());

  it('is off by default and stores both settings', async () => {
    const before = (await c.get(w).expect(200)).body.settings;
    expect([before.requireLabel, before.requireEstimate]).toEqual([false, false]);
    await c.post(`${w}/tasks`, { kind: 'bug', title: 'Loose' }).expect(201);

    await c.patch(`${w}/settings`, { requireLabel: 'yes' }).expect(400);
    const after = (await c.patch(`${w}/settings`, { requireLabel: true, requireEstimate: true }).expect(200)).body.settings;
    expect([after.requireLabel, after.requireEstimate]).toEqual([true, true]);
  });

  it('refuses a new task without a label or an estimate, with a clear message', async () => {
    const refused = (await c.post(`${w}/tasks`, { kind: 'bug', title: 'Bare' }).expect(400)).body;
    expect(refused.message).toEqual([LABEL_REQUIRED, ESTIMATE_REQUIRED]);
    const noLabel = (await c.post(`${w}/tasks`, { kind: 'bug', title: 'No label', labels: [], estimate: 3 }).expect(400)).body;
    expect(noLabel.message).toEqual([LABEL_REQUIRED]);
    await c.post(`${w}/tasks`, { kind: 'bug', title: 'Zero is an estimate', labels: [feature], estimate: 0 }).expect(201);
  });

  it('refuses an edit that removes the last label or clears the estimate, but keeps old tasks editable', async () => {
    const task = (await c.post(`${w}/tasks`, { kind: 'bug', title: 'Filled', labels: [feature, other], estimate: 2 }).expect(201)).body;
    await c.patch(`${w}/tasks/${task.key}`, { labels: [other] }).expect(200);
    const cleared = (await c.patch(`${w}/tasks/${task.key}`, { labels: [], estimate: null }).expect(400)).body;
    expect(cleared.message).toEqual([LABEL_KEPT, ESTIMATE_KEPT]);
    await c.patch(`${w}/tasks/${task.key}`, { estimate: 5, title: 'Filled again' }).expect(200);

    // created before the rules were on: no label, no estimate, still editable
    const loose = (await c.get(`${w}/tasks?q=Loose`).expect(200)).body[0];
    await c.patch(`${w}/tasks/${loose.key}`, { status: 'todo', labels: [], estimate: null }).expect(200);
  });

  it('refuses a bulk edit that strips the last label of any task', async () => {
    const a = (await c.post(`${w}/tasks`, { kind: 'bug', title: 'A', labels: [feature], estimate: 1 }).expect(201)).body;
    const b = (await c.post(`${w}/tasks`, { kind: 'bug', title: 'B', labels: [feature, other], estimate: 1 }).expect(201)).body;
    const refused = (await c.post(`${w}/tasks/bulk`, { ids: [a.key, b.key], patch: { removeLabels: [feature] } }).expect(400)).body;
    expect(refused.message).toEqual([`${a.key}: ${LABEL_KEPT}`]);
    expect((await c.get(`${w}/tasks/${b.key}`).expect(200)).body.labels).toContain(feature);
    await c.post(`${w}/tasks/bulk`, { ids: [a.key, b.key], patch: { addLabels: [other], removeLabels: [feature] } }).expect(200);
  });

  it('skips the estimate rule on the none scale and turns off again', async () => {
    await c.patch(`${w}/settings`, { estimateScale: 'none' }).expect(200);
    await c.post(`${w}/tasks`, { kind: 'bug', title: 'No scale', labels: [feature] }).expect(201);
    await c.patch(`${w}/settings`, { estimateScale: 'fibonacci', requireLabel: false, requireEstimate: false }).expect(200);
    await c.post(`${w}/tasks`, { kind: 'bug', title: 'Free again' }).expect(201);
  });
});
