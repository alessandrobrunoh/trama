-- Schema of the Trama database as left by the TypeORM migrations up to TimeEntrySource1794700000000.
-- Frozen: this is a pg_dump of that schema (no data) and is never regenerated or edited. Schema
-- changes after it are SeaORM migrations in this crate (see server-rs/README.md).


CREATE FUNCTION public.artifacts_drop_orphan() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
      BEGIN
        IF NEW."issueId" IS NULL AND NEW."legacyWorkstreamKey" IS NULL THEN
          DELETE FROM "comments" WHERE "workspaceId" = OLD."workspaceId" AND "subject"->>'id' = OLD."id";
          DELETE FROM "dependencies" WHERE "workspaceId" = OLD."workspaceId" AND ("fromId" = OLD."id" OR "toId" = OLD."id");
          DELETE FROM "artifacts" WHERE "id" = OLD."id";
        END IF;
        RETURN NULL;
      END;
      $$;

CREATE TABLE public.agents (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    name character varying NOT NULL,
    provider character varying NOT NULL,
    description text,
    "ownerUserId" character varying,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.api_token_usage (
    "tokenId" character varying NOT NULL,
    day date NOT NULL,
    writes integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.api_tokens (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    name character varying NOT NULL,
    prefix character varying NOT NULL,
    "tokenHash" character varying NOT NULL,
    actor jsonb NOT NULL,
    "createdByUserId" character varying,
    "lastUsedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "expiresAt" timestamp with time zone,
    scope character varying DEFAULT 'write'::character varying NOT NULL,
    permissions jsonb,
    limits jsonb DEFAULT '{"writesPerDay": 2000, "writesPerMinute": 60, "requestsPerMinute": 600}'::jsonb NOT NULL
);

CREATE TABLE public.artifact_sources (
    "artifactId" character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    repository character varying,
    "headSha" character varying,
    "headBranch" character varying
);

CREATE TABLE public.artifacts (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    repository character varying,
    kind character varying NOT NULL,
    provider character varying DEFAULT 'other'::character varying NOT NULL,
    title character varying NOT NULL,
    url character varying,
    "externalId" character varying,
    state character varying DEFAULT 'open'::character varying NOT NULL,
    ci character varying,
    review character varying,
    "hasConflicts" boolean,
    environment character varying,
    "authorRef" jsonb,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "issueId" character varying,
    description text,
    "uploadId" character varying,
    "legacyWorkstreamKey" character varying,
    CONSTRAINT "CHK_artifacts_owner" CHECK ((("issueId" IS NOT NULL) OR ("legacyWorkstreamKey" IS NOT NULL)))
);

CREATE TABLE public.attention_state (
    "userId" character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "itemId" character varying NOT NULL,
    state character varying NOT NULL,
    "snoozedUntil" timestamp with time zone,
    since timestamp with time zone NOT NULL
);

CREATE TABLE public.comments (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    subject jsonb NOT NULL,
    author jsonb NOT NULL,
    body text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.dependencies (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "fromType" character varying NOT NULL,
    "fromId" character varying NOT NULL,
    "toType" character varying NOT NULL,
    "toId" character varying NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.domain_events (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    actor jsonb NOT NULL,
    type character varying NOT NULL,
    subject jsonb NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    "legacyWorkstreamKey" character varying
);

CREATE TABLE public.external_identities (
    id character varying NOT NULL,
    "userId" character varying NOT NULL,
    provider character varying NOT NULL,
    host character varying NOT NULL,
    login character varying(100) NOT NULL,
    source character varying DEFAULT 'manual'::character varying NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_external_identities_source" CHECK (((source)::text = ANY ((ARRAY['connection'::character varying, 'manual'::character varying])::text[])))
);

CREATE TABLE public.favorites (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "userId" character varying NOT NULL,
    type character varying NOT NULL,
    "subjectId" character varying NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.import_jobs (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    provider character varying NOT NULL,
    status character varying DEFAULT 'queued'::character varying NOT NULL,
    "sourceLabel" character varying NOT NULL,
    source jsonb NOT NULL,
    options jsonb NOT NULL,
    mapping jsonb NOT NULL,
    credential jsonb NOT NULL,
    progress jsonb NOT NULL,
    errors jsonb DEFAULT '[]'::jsonb NOT NULL,
    cursor jsonb,
    "waitingUntil" timestamp with time zone,
    "cancelRequested" boolean DEFAULT false NOT NULL,
    "lastError" text,
    "heartbeatAt" timestamp with time zone,
    "createdBy" jsonb NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "startedAt" timestamp with time zone,
    "finishedAt" timestamp with time zone
);

CREATE TABLE public.import_links (
    "workspaceId" character varying NOT NULL,
    provider character varying NOT NULL,
    kind character varying NOT NULL,
    "externalId" character varying NOT NULL,
    "tramaId" character varying NOT NULL,
    "jobId" character varying
);

CREATE TABLE public.integration_connections (
    id character varying NOT NULL,
    "workspaceId" character varying,
    provider character varying NOT NULL,
    account character varying NOT NULL,
    "baseUrl" character varying,
    secret text,
    "webhookSecret" text,
    status character varying DEFAULT 'connected'::character varying NOT NULL,
    "lastSyncAt" timestamp with time zone,
    "lastError" text,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "ownerType" character varying DEFAULT 'workspace'::character varying NOT NULL,
    "ownerUserId" character varying,
    label character varying NOT NULL,
    host character varying NOT NULL,
    CONSTRAINT "CHK_integration_connections_owner" CHECK ((((("ownerType")::text = 'workspace'::text) AND ("workspaceId" IS NOT NULL)) OR ((("ownerType")::text = 'user'::text) AND ("ownerUserId" IS NOT NULL))))
);

CREATE TABLE public.invites (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    email character varying NOT NULL,
    role character varying NOT NULL,
    "tokenHash" character varying NOT NULL,
    "invitedByUserId" character varying,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "emailedAt" timestamp with time zone,
    "acceptedAt" timestamp with time zone,
    "revokedAt" timestamp with time zone,
    access jsonb
);

CREATE TABLE public.issues (
    id character varying CONSTRAINT intake_items_id_not_null NOT NULL,
    "workspaceId" character varying CONSTRAINT "intake_items_workspaceId_not_null" NOT NULL,
    key character varying CONSTRAINT intake_items_key_not_null NOT NULL,
    number integer CONSTRAINT intake_items_number_not_null NOT NULL,
    kind character varying CONSTRAINT intake_items_kind_not_null NOT NULL,
    title character varying CONSTRAINT intake_items_title_not_null NOT NULL,
    body text,
    source character varying DEFAULT 'manual'::character varying CONSTRAINT intake_items_source_not_null NOT NULL,
    "reporterName" character varying,
    "reporterId" character varying,
    priority character varying DEFAULT 'none'::character varying CONSTRAINT intake_items_priority_not_null NOT NULL,
    status character varying DEFAULT 'backlog'::character varying CONSTRAINT intake_items_state_not_null NOT NULL,
    "duplicateOfId" character varying,
    "externalUrl" character varying,
    "createdAt" timestamp with time zone DEFAULT now() CONSTRAINT "intake_items_createdAt_not_null" NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() CONSTRAINT "intake_items_updatedAt_not_null" NOT NULL,
    "assigneeId" character varying,
    "milestoneIds" jsonb DEFAULT '[]'::jsonb NOT NULL,
    estimate double precision,
    "startedAt" timestamp with time zone,
    "completedAt" timestamp with time zone,
    aliases jsonb DEFAULT '[]'::jsonb NOT NULL,
    "projectId" character varying,
    labels jsonb DEFAULT '[]'::jsonb NOT NULL,
    "externalRef" jsonb,
    "parentId" character varying,
    "threadUrl" character varying(2048),
    "dueDate" timestamp with time zone
);

CREATE TABLE public.legacy_workstream_history (
    id character varying NOT NULL,
    key character varying NOT NULL,
    title character varying NOT NULL,
    objective text DEFAULT ''::text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    "retiredAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.memberships (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "userId" character varying NOT NULL,
    role character varying NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    access jsonb
);

CREATE TABLE public.migrations (
    id integer NOT NULL,
    "timestamp" bigint NOT NULL,
    name character varying NOT NULL
);

CREATE SEQUENCE public.migrations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.migrations_id_seq OWNED BY public.migrations.id;

CREATE TABLE public.milestones (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    name character varying NOT NULL,
    description text,
    "targetDate" timestamp with time zone,
    "sortOrder" double precision DEFAULT 0 NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "projectId" character varying NOT NULL
);

CREATE TABLE public.notifications (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "userId" character varying NOT NULL,
    kind character varying NOT NULL,
    title character varying NOT NULL,
    body text,
    actor jsonb NOT NULL,
    subject jsonb NOT NULL,
    link character varying NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "readAt" timestamp with time zone
);

CREATE TABLE public.outgoing_webhook_deliveries (
    id character varying NOT NULL,
    "webhookId" character varying NOT NULL,
    event character varying NOT NULL,
    status integer DEFAULT 0 NOT NULL,
    ok boolean DEFAULT false NOT NULL,
    "durationMs" integer DEFAULT 0 NOT NULL,
    error text,
    attempt integer DEFAULT 1 NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.outgoing_webhooks (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    name character varying NOT NULL,
    url character varying NOT NULL,
    secret text NOT NULL,
    events jsonb DEFAULT '[]'::jsonb NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "lastDeliveryAt" timestamp with time zone,
    "lastStatus" integer
);

CREATE TABLE public.project_placements (
    id character varying NOT NULL,
    "userId" character varying NOT NULL,
    "projectId" character varying NOT NULL,
    "workspaceId" character varying,
    "position" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.project_updates (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "projectId" character varying NOT NULL,
    author jsonb NOT NULL,
    body text NOT NULL,
    health character varying,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "editedAt" timestamp with time zone
);

CREATE TABLE public.projects (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    name character varying NOT NULL,
    summary character varying,
    description text,
    color character varying DEFAULT '#6b7280'::character varying NOT NULL,
    status character varying DEFAULT 'backlog'::character varying NOT NULL,
    priority character varying DEFAULT 'none'::character varying NOT NULL,
    "leadId" character varying,
    "startDate" timestamp with time zone,
    "targetDate" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "completedAt" timestamp with time zone,
    icon character varying,
    health character varying,
    labels jsonb DEFAULT '[]'::jsonb NOT NULL,
    key character varying(4) NOT NULL,
    repository character varying(2048)
);

CREATE TABLE public.push_subscriptions (
    id character varying NOT NULL,
    "userId" character varying NOT NULL,
    endpoint text NOT NULL,
    p256dh character varying NOT NULL,
    auth character varying NOT NULL,
    "userAgent" character varying,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.routing_rule_items (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "ruleId" character varying,
    provider character varying NOT NULL,
    host character varying NOT NULL,
    repository character varying(2048) NOT NULL,
    kind character varying NOT NULL,
    "externalId" character varying NOT NULL,
    "issueId" character varying,
    url character varying(2048),
    "externalState" character varying,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.routing_rules (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "projectId" character varying NOT NULL,
    "connectionId" character varying,
    provider character varying NOT NULL,
    host character varying NOT NULL,
    "sourcePath" character varying(2048) NOT NULL,
    filters jsonb DEFAULT '{}'::jsonb NOT NULL,
    "filterKey" character varying(1024) DEFAULT ''::character varying NOT NULL,
    direction character varying DEFAULT 'inbound'::character varying NOT NULL,
    "createdBy" jsonb NOT NULL,
    "migratedFrom" character varying(2048),
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "lastSyncAt" timestamp with time zone,
    "lastError" text,
    CONSTRAINT "CHK_routing_rules_direction" CHECK (((direction)::text = ANY ((ARRAY['inbound'::character varying, 'two_way'::character varying])::text[])))
);

CREATE TABLE public.saved_views (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "ownerId" character varying NOT NULL,
    name character varying NOT NULL,
    entity character varying NOT NULL,
    filters jsonb DEFAULT '[]'::jsonb NOT NULL,
    sort jsonb,
    "groupBy" character varying,
    layout character varying DEFAULT 'list'::character varying NOT NULL,
    shared boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    sharing jsonb DEFAULT '{"grants": [], "visibility": "private"}'::jsonb NOT NULL,
    "publicTokenHash" character varying,
    "publicTokenEnc" text
);

CREATE TABLE public.sessions (
    id character varying NOT NULL,
    "userId" character varying NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "userAgent" character varying,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.task_decisions (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "issueId" character varying NOT NULL,
    text text NOT NULL,
    paths jsonb DEFAULT '[]'::jsonb NOT NULL,
    "threadUrl" character varying(2048),
    "createdBy" jsonb NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.task_thread_records (
    "issueId" character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "threadUrl" character varying(2048),
    summary text,
    files jsonb DEFAULT '[]'::jsonb NOT NULL,
    turns integer,
    "syncCount" integer DEFAULT 0 NOT NULL,
    "lastSyncAt" timestamp with time zone DEFAULT now() NOT NULL,
    "lastSyncBy" jsonb NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.time_entries (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    "userId" character varying NOT NULL,
    "projectId" character varying,
    "issueId" character varying,
    description character varying DEFAULT ''::character varying NOT NULL,
    "startedAt" timestamp with time zone NOT NULL,
    "endedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    source character varying DEFAULT 'manual'::character varying NOT NULL
);

CREATE TABLE public.tracker_credentials (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    provider character varying NOT NULL,
    account character varying NOT NULL,
    "baseUrl" character varying,
    secret text NOT NULL,
    "createdBy" jsonb NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "lastUsedAt" timestamp with time zone
);

CREATE TABLE public.upload_references (
    "workspaceId" character varying NOT NULL,
    "uploadId" character varying NOT NULL,
    "subjectType" character varying NOT NULL,
    "subjectId" character varying NOT NULL,
    "projectId" character varying
);

CREATE TABLE public.uploads (
    id character varying NOT NULL,
    "workspaceId" character varying NOT NULL,
    filename character varying NOT NULL,
    "contentType" character varying NOT NULL,
    "byteSize" integer NOT NULL,
    bytes bytea NOT NULL,
    referenced boolean DEFAULT false NOT NULL,
    "createdBy" jsonb NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_uploads_size" CHECK ((("byteSize" > 0) AND ("byteSize" <= 8388608)))
);

CREATE TABLE public.users (
    id character varying NOT NULL,
    name character varying NOT NULL,
    email character varying NOT NULL,
    "passwordHash" character varying NOT NULL,
    "avatarHue" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "notificationSettings" jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE TABLE public.webhook_deliveries (
    id character varying NOT NULL,
    "connectionId" character varying NOT NULL,
    "receivedAt" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.workspace_counters (
    "workspaceId" character varying NOT NULL,
    name character varying NOT NULL,
    value integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.workspaces (
    id character varying NOT NULL,
    name character varying NOT NULL,
    slug character varying NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    "primaryOwnerId" character varying,
    personal boolean DEFAULT false NOT NULL
);

ALTER TABLE ONLY public.migrations ALTER COLUMN id SET DEFAULT nextval('public.migrations_id_seq'::regclass);

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT "PK_098656ae401f3e1a4586f47fd8e" PRIMARY KEY (id);

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT "PK_25d28bd932097a9e90495ede7b4" PRIMARY KEY (id);

ALTER TABLE ONLY public.saved_views
    ADD CONSTRAINT "PK_30acd4fbe2058d97631ab9bb2b6" PRIMARY KEY (id);

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT "PK_3238ef96f18b355b671619111bc" PRIMARY KEY (id);

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT "PK_5adc2403c5aeea4b98f6deb5024" PRIMARY KEY (id);

ALTER TABLE ONLY public.workspace_counters
    ADD CONSTRAINT "PK_5bc79e5c771e94538eac3d63859" PRIMARY KEY ("workspaceId", name);

ALTER TABLE ONLY public.artifacts
    ADD CONSTRAINT "PK_6516bbed3c129918e05c5012edb" PRIMARY KEY (id);

ALTER TABLE ONLY public.domain_events
    ADD CONSTRAINT "PK_66e0920a32dda3a89b46ee7a981" PRIMARY KEY (id);

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT "PK_8bf68bc960f2b69e818bdb90dcb" PRIMARY KEY (id);

ALTER TABLE ONLY public.migrations
    ADD CONSTRAINT "PK_8c82d7f526340ab734260ea46be" PRIMARY KEY (id);

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT "PK_9c653f28ae19c5884d5baf6a1d9" PRIMARY KEY (id);

ALTER TABLE ONLY public.dependencies
    ADD CONSTRAINT "PK_9f1f03f8207f8df418ae3eca645" PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY (id);

ALTER TABLE ONLY public.api_token_usage
    ADD CONSTRAINT "PK_api_token_usage" PRIMARY KEY ("tokenId", day);

ALTER TABLE ONLY public.artifact_sources
    ADD CONSTRAINT "PK_artifact_sources" PRIMARY KEY ("artifactId");

ALTER TABLE ONLY public.integration_connections
    ADD CONSTRAINT "PK_b1ec518bfa5fa7404045412de2e" PRIMARY KEY (id);

ALTER TABLE ONLY public.attention_state
    ADD CONSTRAINT "PK_b766a6e9c0b303ae4ad3a07560c" PRIMARY KEY ("userId", "workspaceId", "itemId");

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT "PK_c587455266b5fa8dace7194caac" PRIMARY KEY (id);

ALTER TABLE ONLY public.external_identities
    ADD CONSTRAINT "PK_external_identities" PRIMARY KEY (id);

ALTER TABLE ONLY public.favorites
    ADD CONSTRAINT "PK_favorites" PRIMARY KEY (id);

ALTER TABLE ONLY public.import_jobs
    ADD CONSTRAINT "PK_import_jobs" PRIMARY KEY (id);

ALTER TABLE ONLY public.import_links
    ADD CONSTRAINT "PK_import_links" PRIMARY KEY ("workspaceId", provider, kind, "externalId");

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT "PK_invites" PRIMARY KEY (id);

ALTER TABLE ONLY public.milestones
    ADD CONSTRAINT "PK_milestones" PRIMARY KEY (id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT "PK_notifications" PRIMARY KEY (id);

ALTER TABLE ONLY public.outgoing_webhook_deliveries
    ADD CONSTRAINT "PK_outgoing_webhook_deliveries" PRIMARY KEY (id);

ALTER TABLE ONLY public.outgoing_webhooks
    ADD CONSTRAINT "PK_outgoing_webhooks" PRIMARY KEY (id);

ALTER TABLE ONLY public.project_placements
    ADD CONSTRAINT "PK_project_placements" PRIMARY KEY (id);

ALTER TABLE ONLY public.project_updates
    ADD CONSTRAINT "PK_project_updates" PRIMARY KEY (id);

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT "PK_projects" PRIMARY KEY (id);

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT "PK_push_subscriptions" PRIMARY KEY (id);

ALTER TABLE ONLY public.routing_rule_items
    ADD CONSTRAINT "PK_routing_rule_items" PRIMARY KEY (id);

ALTER TABLE ONLY public.routing_rules
    ADD CONSTRAINT "PK_routing_rules" PRIMARY KEY (id);

ALTER TABLE ONLY public.task_decisions
    ADD CONSTRAINT "PK_task_decisions" PRIMARY KEY (id);

ALTER TABLE ONLY public.task_thread_records
    ADD CONSTRAINT "PK_task_thread_records" PRIMARY KEY ("issueId");

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT "PK_time_entries" PRIMARY KEY (id);

ALTER TABLE ONLY public.tracker_credentials
    ADD CONSTRAINT "PK_tracker_credentials" PRIMARY KEY (id);

ALTER TABLE ONLY public.upload_references
    ADD CONSTRAINT "PK_upload_references" PRIMARY KEY ("workspaceId", "uploadId", "subjectType", "subjectId");

ALTER TABLE ONLY public.uploads
    ADD CONSTRAINT "PK_uploads" PRIMARY KEY (id);

ALTER TABLE ONLY public.webhook_deliveries
    ADD CONSTRAINT "PK_webhook_deliveries" PRIMARY KEY (id);

ALTER TABLE ONLY public.legacy_workstream_history
    ADD CONSTRAINT legacy_workstream_history_pkey PRIMARY KEY (id);

CREATE INDEX "IDX_agents_workspace" ON public.agents USING btree ("workspaceId");

CREATE INDEX "IDX_api_tokens_workspace" ON public.api_tokens USING btree ("workspaceId");

CREATE INDEX "IDX_artifact_sources_repo_sha" ON public.artifact_sources USING btree (repository, "headSha");

CREATE INDEX "IDX_artifacts_external" ON public.artifacts USING btree ("workspaceId", repository, "externalId");

CREATE INDEX "IDX_artifacts_issue" ON public.artifacts USING btree ("issueId");

CREATE INDEX "IDX_artifacts_upload" ON public.artifacts USING btree ("uploadId");

CREATE INDEX "IDX_artifacts_workspace" ON public.artifacts USING btree ("workspaceId");

CREATE INDEX "IDX_comments_subject" ON public.comments USING btree (((subject ->> 'id'::text)));

CREATE INDEX "IDX_comments_workspace" ON public.comments USING btree ("workspaceId");

CREATE INDEX "IDX_dependencies_from" ON public.dependencies USING btree ("workspaceId", "fromId");

CREATE INDEX "IDX_dependencies_to" ON public.dependencies USING btree ("workspaceId", "toId");

CREATE INDEX "IDX_events_subject" ON public.domain_events USING btree ("workspaceId", ((subject ->> 'id'::text)), at);

CREATE INDEX "IDX_events_workspace_at" ON public.domain_events USING btree ("workspaceId", at);

CREATE INDEX "IDX_external_identities_user" ON public.external_identities USING btree ("userId");

CREATE INDEX "IDX_import_jobs_active" ON public.import_jobs USING btree (status);

CREATE INDEX "IDX_import_jobs_workspace" ON public.import_jobs USING btree ("workspaceId", "createdAt");

CREATE INDEX "IDX_integrations_owner_user" ON public.integration_connections USING btree ("ownerUserId");

CREATE INDEX "IDX_integrations_workspace" ON public.integration_connections USING btree ("workspaceId");

CREATE INDEX "IDX_invites_email" ON public.invites USING btree (email);

CREATE INDEX "IDX_invites_workspace" ON public.invites USING btree ("workspaceId");

CREATE INDEX "IDX_issues_parent" ON public.issues USING btree ("parentId");

CREATE INDEX "IDX_issues_project" ON public.issues USING btree ("projectId");

CREATE INDEX "IDX_memberships_user" ON public.memberships USING btree ("userId");

CREATE INDEX "IDX_milestones_project" ON public.milestones USING btree ("projectId");

CREATE INDEX "IDX_milestones_workspace" ON public.milestones USING btree ("workspaceId");

CREATE INDEX "IDX_notifications_user" ON public.notifications USING btree ("userId", "workspaceId", "createdAt");

CREATE INDEX "IDX_outgoing_deliveries_webhook_at" ON public.outgoing_webhook_deliveries USING btree ("webhookId", at);

CREATE INDEX "IDX_outgoing_webhooks_workspace" ON public.outgoing_webhooks USING btree ("workspaceId");

CREATE INDEX "IDX_project_placements_workspace" ON public.project_placements USING btree ("workspaceId");

CREATE INDEX "IDX_project_updates_project" ON public.project_updates USING btree ("projectId", "createdAt");

CREATE INDEX "IDX_projects_workspace" ON public.projects USING btree ("workspaceId");

CREATE INDEX "IDX_push_subscriptions_user" ON public.push_subscriptions USING btree ("userId");

CREATE INDEX "IDX_routing_rule_items_issue" ON public.routing_rule_items USING btree ("issueId");

CREATE INDEX "IDX_routing_rule_items_rule" ON public.routing_rule_items USING btree ("ruleId", "createdAt");

CREATE INDEX "IDX_routing_rules_connection" ON public.routing_rules USING btree ("connectionId");

CREATE INDEX "IDX_routing_rules_project" ON public.routing_rules USING btree ("projectId");

CREATE INDEX "IDX_sessions_user" ON public.sessions USING btree ("userId");

CREATE INDEX "IDX_task_decisions_issue" ON public.task_decisions USING btree ("workspaceId", "issueId");

CREATE INDEX "IDX_task_thread_records_workspace" ON public.task_thread_records USING btree ("workspaceId");

CREATE INDEX "IDX_time_entries_source" ON public.time_entries USING btree ("workspaceId", "userId", source);

CREATE INDEX "IDX_time_entries_user" ON public.time_entries USING btree ("workspaceId", "userId", "startedAt");

CREATE INDEX "IDX_tracker_credentials_workspace" ON public.tracker_credentials USING btree ("workspaceId");

CREATE INDEX "IDX_upload_references_subject" ON public.upload_references USING btree ("workspaceId", "subjectType", "subjectId");

CREATE INDEX "IDX_upload_references_upload" ON public.upload_references USING btree ("workspaceId", "uploadId");

CREATE INDEX "IDX_uploads_workspace" ON public.uploads USING btree ("workspaceId", "createdAt");

CREATE INDEX "IDX_views_workspace" ON public.saved_views USING btree ("workspaceId");

CREATE INDEX "IDX_webhook_deliveries_received" ON public.webhook_deliveries USING btree ("receivedAt");

CREATE UNIQUE INDEX "UQ_api_tokens_hash" ON public.api_tokens USING btree ("tokenHash");

CREATE UNIQUE INDEX "UQ_dependencies_edge" ON public.dependencies USING btree ("workspaceId", "fromType", "fromId", "toType", "toId");

CREATE UNIQUE INDEX "UQ_external_identities_login" ON public.external_identities USING btree (lower((provider)::text), lower((host)::text), lower((login)::text));

CREATE UNIQUE INDEX "UQ_favorites_subject" ON public.favorites USING btree ("userId", "workspaceId", type, "subjectId");

CREATE UNIQUE INDEX "UQ_import_jobs_one_active_workspace" ON public.import_jobs USING btree ("workspaceId") WHERE ((status)::text = ANY ((ARRAY['queued'::character varying, 'running'::character varying])::text[]));

CREATE UNIQUE INDEX "UQ_integrations_user_account" ON public.integration_connections USING btree ("ownerUserId", provider, host, account, COALESCE("baseUrl", ''::character varying)) WHERE (("ownerType")::text = 'user'::text);

CREATE UNIQUE INDEX "UQ_integrations_workspace_account" ON public.integration_connections USING btree ("workspaceId", provider, host, account, COALESCE("baseUrl", ''::character varying)) WHERE (("ownerType")::text = 'workspace'::text);

CREATE UNIQUE INDEX "UQ_invites_token" ON public.invites USING btree ("tokenHash");

CREATE UNIQUE INDEX "UQ_issues_external_ref" ON public.issues USING btree ("workspaceId", (("externalRef" ->> 'provider'::text)), (("externalRef" ->> 'id'::text))) WHERE ("externalRef" IS NOT NULL);

CREATE UNIQUE INDEX "UQ_issues_workspace_id" ON public.issues USING btree ("workspaceId", id);

CREATE UNIQUE INDEX "UQ_issues_workspace_key" ON public.issues USING btree ("workspaceId", key);

CREATE UNIQUE INDEX "UQ_memberships_workspace_user" ON public.memberships USING btree ("workspaceId", "userId");

CREATE UNIQUE INDEX "UQ_project_placements_user_project" ON public.project_placements USING btree ("userId", "projectId");

CREATE UNIQUE INDEX "UQ_projects_workspace_key" ON public.projects USING btree ("workspaceId", key);

CREATE UNIQUE INDEX "UQ_push_subscriptions_endpoint" ON public.push_subscriptions USING btree (endpoint);

CREATE UNIQUE INDEX "UQ_routing_rule_items_external" ON public.routing_rule_items USING btree ("workspaceId", provider, host, repository, kind, "externalId");

CREATE UNIQUE INDEX "UQ_routing_rules_source" ON public.routing_rules USING btree ("workspaceId", lower((provider)::text), lower((host)::text), lower(("sourcePath")::text), "filterKey");

CREATE UNIQUE INDEX "UQ_time_entries_running" ON public.time_entries USING btree ("workspaceId", "userId") WHERE ("endedAt" IS NULL);

CREATE UNIQUE INDEX "UQ_users_email" ON public.users USING btree (email);

CREATE UNIQUE INDEX "UQ_views_public_token" ON public.saved_views USING btree ("publicTokenHash");

CREATE UNIQUE INDEX "UQ_workspaces_personal_owner" ON public.workspaces USING btree ("primaryOwnerId") WHERE personal;

CREATE UNIQUE INDEX "UQ_workspaces_slug" ON public.workspaces USING btree (slug);

CREATE TRIGGER "TRG_artifacts_orphan" BEFORE UPDATE ON public.artifacts FOR EACH ROW WHEN (((new."issueId" IS NULL) AND (new."legacyWorkstreamKey" IS NULL))) EXECUTE FUNCTION public.artifacts_drop_orphan();

ALTER TABLE ONLY public.artifacts
    ADD CONSTRAINT "FK_02f6c8c3b32471516031067f0c8" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.attention_state
    ADD CONSTRAINT "FK_04be089d65ce04b39692e331aa6" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT "FK_187d573e43b2c2aa3960df20b78" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.dependencies
    ADD CONSTRAINT "FK_28320b89b083f4aee01e6d4ecb6" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.workspace_counters
    ADD CONSTRAINT "FK_42038b9917abec1989e5d105f19" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.attention_state
    ADD CONSTRAINT "FK_4548f276ced2e4136c20193175d" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT "FK_49108b2777a7ec5c615175dd3ca" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT "FK_57de40bc620f456c7311aa3a1e6" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT "FK_5a480a4394c7b8a74da1cb66a2f" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.domain_events
    ADD CONSTRAINT "FK_78616e6558d701bb98211411567" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.integration_connections
    ADD CONSTRAINT "FK_7a298f1bf6779ccdea2b19ef456" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT "FK_891465b3cee1cfe275594eb1cd7" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT "FK_9e54f4464009dbc27921fd5f166" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.api_token_usage
    ADD CONSTRAINT "FK_api_token_usage_token" FOREIGN KEY ("tokenId") REFERENCES public.api_tokens(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.artifact_sources
    ADD CONSTRAINT "FK_artifact_sources_artifact" FOREIGN KEY ("artifactId") REFERENCES public.artifacts(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.artifacts
    ADD CONSTRAINT "FK_artifacts_issue" FOREIGN KEY ("issueId") REFERENCES public.issues(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT "FK_b1956936c029d54a6b3c6ecede1" FOREIGN KEY ("ownerUserId") REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.saved_views
    ADD CONSTRAINT "FK_b1a4bbe136fd0fd124e5b76fe63" FOREIGN KEY ("ownerId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.saved_views
    ADD CONSTRAINT "FK_c0f0d3f489621a016ee658574e9" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT "FK_e1efb31c1fda7f9c136d2bd5f3c" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.external_identities
    ADD CONSTRAINT "FK_external_identities_user" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.favorites
    ADD CONSTRAINT "FK_favorites_user" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.favorites
    ADD CONSTRAINT "FK_favorites_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_jobs
    ADD CONSTRAINT "FK_import_jobs_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_links
    ADD CONSTRAINT "FK_import_links_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.integration_connections
    ADD CONSTRAINT "FK_integration_connections_owner_user" FOREIGN KEY ("ownerUserId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT "FK_invites_invitedBy" FOREIGN KEY ("invitedByUserId") REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT "FK_invites_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT "FK_issues_assignee" FOREIGN KEY ("assigneeId") REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT "FK_issues_parent_workspace" FOREIGN KEY ("workspaceId", "parentId") REFERENCES public.issues("workspaceId", id) ON DELETE SET NULL ("parentId");

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT "FK_issues_project" FOREIGN KEY ("projectId") REFERENCES public.projects(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.milestones
    ADD CONSTRAINT "FK_milestones_project" FOREIGN KEY ("projectId") REFERENCES public.projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.milestones
    ADD CONSTRAINT "FK_milestones_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT "FK_notifications_user" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT "FK_notifications_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.outgoing_webhook_deliveries
    ADD CONSTRAINT "FK_outgoing_deliveries_webhook" FOREIGN KEY ("webhookId") REFERENCES public.outgoing_webhooks(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.outgoing_webhooks
    ADD CONSTRAINT "FK_outgoing_webhooks_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.project_placements
    ADD CONSTRAINT "FK_project_placements_project" FOREIGN KEY ("projectId") REFERENCES public.projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.project_placements
    ADD CONSTRAINT "FK_project_placements_user" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.project_placements
    ADD CONSTRAINT "FK_project_placements_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.project_updates
    ADD CONSTRAINT "FK_project_updates_project" FOREIGN KEY ("projectId") REFERENCES public.projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.project_updates
    ADD CONSTRAINT "FK_project_updates_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT "FK_projects_lead" FOREIGN KEY ("leadId") REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT "FK_projects_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT "FK_push_subscriptions_user" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.routing_rule_items
    ADD CONSTRAINT "FK_routing_rule_items_issue" FOREIGN KEY ("issueId") REFERENCES public.issues(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.routing_rule_items
    ADD CONSTRAINT "FK_routing_rule_items_rule" FOREIGN KEY ("ruleId") REFERENCES public.routing_rules(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.routing_rule_items
    ADD CONSTRAINT "FK_routing_rule_items_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.routing_rules
    ADD CONSTRAINT "FK_routing_rules_connection" FOREIGN KEY ("connectionId") REFERENCES public.integration_connections(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.routing_rules
    ADD CONSTRAINT "FK_routing_rules_project" FOREIGN KEY ("projectId") REFERENCES public.projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.routing_rules
    ADD CONSTRAINT "FK_routing_rules_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.task_decisions
    ADD CONSTRAINT "FK_task_decisions_issue" FOREIGN KEY ("issueId") REFERENCES public.issues(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.task_decisions
    ADD CONSTRAINT "FK_task_decisions_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.task_thread_records
    ADD CONSTRAINT "FK_task_thread_records_issue" FOREIGN KEY ("issueId") REFERENCES public.issues(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.task_thread_records
    ADD CONSTRAINT "FK_task_thread_records_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT "FK_time_entries_issue" FOREIGN KEY ("issueId") REFERENCES public.issues(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT "FK_time_entries_project" FOREIGN KEY ("projectId") REFERENCES public.projects(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT "FK_time_entries_user" FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT "FK_time_entries_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.tracker_credentials
    ADD CONSTRAINT "FK_tracker_credentials_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.upload_references
    ADD CONSTRAINT "FK_upload_references_upload" FOREIGN KEY ("uploadId") REFERENCES public.uploads(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.upload_references
    ADD CONSTRAINT "FK_upload_references_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.uploads
    ADD CONSTRAINT "FK_uploads_workspace" FOREIGN KEY ("workspaceId") REFERENCES public.workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.webhook_deliveries
    ADD CONSTRAINT "FK_webhook_deliveries_connection" FOREIGN KEY ("connectionId") REFERENCES public.integration_connections(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT "FK_workspaces_primary_owner" FOREIGN KEY ("primaryOwnerId") REFERENCES public.users(id) ON DELETE SET NULL;


-- TypeORM bookkeeping: the final state of the `migrations` table, so a database created here is
-- indistinguishable from one the last NestJS release migrated.
INSERT INTO public.migrations (id, "timestamp", name) VALUES (1, 1791387672836, 'NablaBaseline1791387672836');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (2, 1791500000000, 'IntegrationsWebhooks1791500000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (3, 1791600000000, 'Issues1791600000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (4, 1791700000000, 'DropExecutions1791700000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (5, 1791810000000, 'MilestonesEstimates1791810000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (6, 1791820000000, 'AccessWebhooks1791820000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (7, 1791900000000, 'TokenPermissions1791900000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (8, 1792000000000, 'Invites1792000000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (9, 1792100000000, 'Favorites1792100000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (10, 1792200000000, 'Notifications1792200000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (11, 1792300000000, 'Projects1792300000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (12, 1792400000000, 'WorkstreamProject1792400000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (13, 1792500000000, 'MilestonesToProjects1792500000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (14, 1792600000000, 'IssueProject1792600000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (15, 1792700000000, 'PushSubscriptions1792700000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (16, 1792800000000, 'ProjectUpdates1792800000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (17, 1792800000100, 'ArtifactOwners1792800000100');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (18, 1792900000000, 'WorkspaceLabels1792900000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (19, 1793000000000, 'Customers1793000000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (20, 1793100000500, 'WorkstreamDelivery1793100000500');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (21, 1793200000000, 'ViewSharing1793200000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (22, 1793300000000, 'CustomerNeeds1793300000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (23, 1793400000000, 'CustomerSubscriptions1793400000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (24, 1793500000000, 'WorkstreamKeyCounters1793500000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (25, 1793600000000, 'WorkspacePrimaryOwner1793600000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (26, 1793650000000, 'CustomerIntake1793650000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (27, 1793700000000, 'WorkstreamCompletion1793700000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (28, 1793710000000, 'Importers1793710000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (29, 1793711000000, 'Documents1793711000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (30, 1793720000000, 'MemberAccess1793720000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (31, 1793730000000, 'Uploads1793730000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (32, 1793740000000, 'IssueFirst1793740000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (33, 1793750000000, 'RemoveWorkstreams1793750000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (34, 1793760000000, 'IssueParents1793760000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (35, 1793770000000, 'Releases1793770000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (36, 1793780000000, 'ProjectIssueKeys1793780000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (37, 1793781000000, 'CustomerRequestPageIndex1793781000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (38, 1793790000000, 'UniqueActiveImport1793790000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (39, 1793800000000, 'LunaGest1793800000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (40, 1793810000000, 'LunaGestIssueLinks1793810000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (41, 1793820000000, 'LunaGestSyncBaseline1793820000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (42, 1793830000000, 'TimeEntries1793830000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (43, 1793840000000, 'UploadReferences1793840000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (44, 1793850000000, 'ProjectRepository1793850000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (45, 1793860000000, 'RemoveObsoleteFeatures1793860000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (46, 1793870000000, 'RemoveProjectUpdatesDocumentsContext1793870000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (47, 1793880000000, 'IssueThreadUrl1793880000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (48, 1793890000000, 'IssueDueDate1793890000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (49, 1793900000000, 'RemoveLunaGest1793900000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (50, 1794000000000, 'GuestOrganizerRoles1794000000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (51, 1794100000000, 'PersonalWorkspaces1794100000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (52, 1794200000000, 'ConnectionOwnership1794200000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (53, 1794300000000, 'RoutingRules1794300000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (54, 1794400000000, 'ExternalIdentities1794400000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (55, 1794500000000, 'ProjectUpdates1794500000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (56, 1794600000000, 'ThreadRecords1794600000000');
INSERT INTO public.migrations (id, "timestamp", name) VALUES (57, 1794700000000, 'TimeEntrySource1794700000000');
SELECT pg_catalog.setval('public.migrations_id_seq', 57, true);
