import { Client, createTestApp, type TestApp } from '../support/app.js';

describe('sidebar preferences', () => {
  let app: TestApp;
  let owner: Client;
  let slug: string;
  const base = () => `/api/w/${slug}`;

  beforeAll(async () => {
    app = await createTestApp();
    owner = (await Client.signup(app.getHttpServer(), 'Sidebar Owner')).client;
    slug = (await owner.post('/api/workspaces', { name: 'Sidebar Co' }).expect(201)).body.slug;
  });
  afterAll(() => app.close());

  it('starts empty and keeps what is saved, field by field', async () => {
    expect((await owner.get(`${base()}/sidebar`).expect(200)).body).toEqual({
      hiddenProjectIds: [],
      hiddenSections: [],
    });

    const project = (await owner.post(`${base()}/projects`, { name: 'Hidden one' }).expect(201)).body;
    const saved = (
      await owner
        .put(`${base()}/sidebar`, { hiddenProjectIds: [project.id, project.id], hiddenSections: ['views'] })
        .expect(200)
    ).body;
    expect(saved).toMatchObject({ hiddenProjectIds: [project.id], hiddenSections: ['views'] });

    // a field left out keeps its list
    await owner.put(`${base()}/sidebar`, { hiddenSections: [] }).expect(200);
    expect((await owner.get(`${base()}/sidebar`).expect(200)).body).toMatchObject({
      hiddenProjectIds: [project.id],
      hiddenSections: [],
    });

    // hiding is only about the sidebar: the project is still listed
    const projects = (await owner.get(`${base()}/projects`).expect(200)).body as { id: string }[];
    expect(projects.map((p) => p.id)).toContain(project.id);
  });

  it('is private to each person', async () => {
    const other = await Client.signup(app.getHttpServer(), 'Sidebar Other');
    await owner.post(`${base()}/members`, { email: other.email, role: 'viewer' }).expect(201);
    expect((await other.client.get(`${base()}/sidebar`).expect(200)).body.hiddenProjectIds).toEqual([]);
    await other.client.put(`${base()}/sidebar`, { hiddenSections: ['agent'] }).expect(200);
    expect((await owner.get(`${base()}/sidebar`).expect(200)).body.hiddenSections).toEqual([]);
  });

  it('refuses bad input', async () => {
    await owner.put(`${base()}/sidebar`, { hiddenSections: ['banana'] }).expect(400);
    await owner.put(`${base()}/sidebar`, { hiddenProjectIds: 'pj_1' }).expect(400);
    await owner.put(`${base()}/sidebar`, { hiddenProjectIds: [1] }).expect(400);
  });
});
