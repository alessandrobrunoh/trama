import { PROJECT_DOC_TITLE_TAKEN } from '../../contracts/domain.js';
import { Client, createTestApp, type TestApp } from '../support/app.js';

interface DocJson {
  id: string;
  projectId: string;
  title: string;
  excerpt: string;
  words: number;
  revision: number;
  body?: string;
  sourceUrl?: string;
  sourceLabel?: string;
  sourceTurns?: number;
  createdBy: { type: string; id: string };
  updatedBy: { type: string; id: string };
}

interface RevisionJson {
  revision: number;
  title: string;
  body: string;
  note?: string;
  sourceTurns?: number;
}

const tokenOf = (url: string): string => url.split('/invite/')[1];

describe('project docs', () => {
  let app: TestApp;
  let server: ReturnType<TestApp['getHttpServer']>;
  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
  });
  afterAll(() => app.close());

  async function setup() {
    const owner = await Client.signup(server, 'Olivia Owner');
    const ws = (await owner.client.post('/api/workspaces', { name: 'Docs Co' }).expect(201)).body;
    const w = `/api/w/${ws.slug as string}`;
    const web = (await owner.client.post(`${w}/projects`, { name: 'Web app', key: 'WEB' }).expect(201)).body;
    return { owner: owner.client, ownerId: owner.user.id, w, web };
  }

  it('creates, lists and reads a doc; titles are unique ignoring case', async () => {
    const { owner, ownerId, w, web } = await setup();
    const url = `${w}/projects/${web.id}/docs`;
    expect((await owner.get(url).expect(200)).body).toEqual([]);

    const body = '## Decision\n\nA record is frozen once its thread closes.\n\n## Why\n\n- History stays true.';
    const created = (
      await owner
        .post(url, {
          title: '  Records model ',
          body,
          sourceUrl: 'https://delta.example/t/th_1',
          sourceLabel: 'Immutable records',
          sourceTurns: 36,
        })
        .expect(201)
    ).body as DocJson;
    expect(created.id).toMatch(/^pd_/);
    expect(created).toMatchObject({
      projectId: web.id,
      title: 'Records model',
      body,
      revision: 1,
      excerpt: 'A record is frozen once its thread closes.',
      sourceTurns: 36,
      createdBy: { type: 'user', id: ownerId },
    });

    const listed = (await owner.get(url).expect(200)).body as DocJson[];
    expect(listed.map((d) => d.id)).toEqual([created.id]);
    expect(listed[0].body).toBeUndefined();
    // the project tag works in place of the id
    expect((await owner.get(`${w}/projects/WEB/docs/${created.id}`).expect(200)).body).toMatchObject({ body });

    const taken = await owner.post(url, { title: 'RECORDS MODEL', body: 'Other' }).expect(409);
    expect(taken.body).toMatchObject({ code: PROJECT_DOC_TITLE_TAKEN, docId: created.id });
    await owner.post(url, { title: 'Bad source', body: 'x', sourceUrl: 'ftp://nope' }).expect(400);
    // without a link there is no source to describe
    const bare = (await owner.post(url, { title: 'Notes', body: 'x', sourceTurns: 3 }).expect(201)).body as DocJson;
    expect(bare.sourceTurns).toBeUndefined();
  });

  it('push creates a doc, then revises it; source-only edits keep the revision', async () => {
    const { owner, w, web } = await setup();
    const push = `${w}/projects/WEB/docs/push`;

    const thread = 'https://delta.example/t/th_9';
    const first = (
      await owner.post(push, { title: 'Release checklist', body: 'Tag, then ship.', sourceUrl: thread, sourceTurns: 4 }).expect(200)
    ).body as { doc: DocJson; created: boolean; revised: boolean };
    expect(first).toMatchObject({ created: true, revised: true, doc: { revision: 1, sourceUrl: thread, sourceTurns: 4 } });

    const same = (await owner.post(push, { title: 'release checklist', body: 'Tag, then ship.', sourceTurns: 9 }).expect(200))
      .body as { doc: DocJson; created: boolean; revised: boolean };
    expect(same).toMatchObject({ created: false, revised: false, doc: { revision: 1, sourceTurns: 9, title: 'Release checklist' } });

    const second = (await owner.post(push, { title: 'Release checklist', body: 'Migrate, tag, then ship.', note: 'Migrations first' }).expect(200))
      .body as { doc: DocJson; revised: boolean };
    // source fields left out of a push are kept
    expect(second).toMatchObject({ revised: true, doc: { revision: 2, sourceUrl: thread, sourceTurns: 9 } });

    const docUrl = `${w}/projects/${web.id}/docs/${first.doc.id}`;
    await owner.patch(docUrl, { sourceLabel: 'Cut v1.1' }).expect(200);
    const revisions = (await owner.get(`${docUrl}/revisions`).expect(200)).body as RevisionJson[];
    expect(revisions.map((r) => [r.revision, r.note ?? null])).toEqual([
      [2, 'Migrations first'],
      [1, null],
    ]);
    expect((await owner.get(docUrl).expect(200)).body).toMatchObject({ revision: 2, sourceLabel: 'Cut v1.1' });

    const events = (await owner.get(`${w}/events?type=project.doc_published`).expect(200)).body as {
      subject: { type: string; id: string };
      data: { docId: string; revision: number; created: boolean };
    }[];
    expect(events.map((e) => [e.subject.id, e.data.revision, e.data.created]).sort()).toEqual([
      [web.id, 1, true],
      [web.id, 2, false],
    ]);

    await owner.delete(docUrl).expect(204);
    await owner.get(docUrl).expect(404);
    expect((await owner.get(`${w}/projects/${web.id}/docs`).expect(200)).body).toEqual([]);
  });

  it('guests read the docs of their project but cannot write', async () => {
    const { owner, w, web } = await setup();
    const url = `${w}/projects/${web.id}/docs`;
    const doc = (await owner.post(url, { title: 'Design notes', body: 'Square corners.' }).expect(201)).body as DocJson;

    const guest = await Client.signup(server, 'Gina Guest');
    const invite = (await owner.post(`${w}/projects/${web.id}/invites`, { email: guest.email }).expect(201)).body;
    await guest.client.post(`/api/invites/${tokenOf(invite.link.url)}/accept`).expect(200);

    expect(((await guest.client.get(url).expect(200)).body as DocJson[]).map((d) => d.id)).toEqual([doc.id]);
    await guest.client.get(`${url}/${doc.id}`).expect(200);
    await guest.client.post(url, { title: 'Mine', body: 'x' }).expect(403);
    await guest.client.patch(`${url}/${doc.id}`, { body: 'Round corners.' }).expect(403);
    await guest.client.delete(`${url}/${doc.id}`).expect(403);
  });
});
