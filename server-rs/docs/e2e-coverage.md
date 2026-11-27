# Coverage of the NestJS e2e suites that cannot run black-box

The black-box suite in `e2e/` talks to a running API over HTTP. Six NestJS e2e suites could not
join it, because they replace providers inside the in-process app (`HttpClient`,
`webpush.sendNotification`) or need two app instances. Their behavior is verified by the Rust
tests listed here, case by case (`it(...)` of the suite, same inputs, same observable outcome:
status, JSON, rows, outbound request, event).

"already covered" means a Rust test written with the port asserted the same thing. "ported"
means the case was missing or weaker and now has its own test. Where both are listed, the crate
test drives the routes with events recorded directly and the whole-stack test drives the real
routes of the other modules.

The whole-stack tests are in `server-rs/tests/` (package `trama-api`). They assemble the
application the way `trama_api::run` does (every router behind the guard, the notification,
outgoing webhook and two-way listeners, the Postgres live relay) over a throwaway database, with
the outside world faked: one `HttpClient` standing in for GitHub and the webhook receivers
(`tests/common/mod.rs`, `Remote`), one fake Web Push transport (`FakePush`). People sign up
through `POST /api/auth/signup`, and git providers deliver signed webhooks to the real
`/api/webhooks/github/{id}` route. A group of cases that share a workspace setup in the NestJS
suite is one test function here, with one comment per case (`// <case name>`) and one fresh
workspace per case, as in the suite.

The five `*-migration.e2e-spec.ts` suites test the frozen TypeORM data migrations and are not
ported.

Run: `cd server-rs && TEST_DATABASE_URL=postgres://delta:delta@127.0.0.1:5435/trama_core_test cargo test -p trama-api -p trama-integrations -p trama-external-identities -p trama-outgoing-webhooks -p trama-routing -p trama-webhooks -p trama-notifications -p trama-events -- --test-threads=3`

## connection-ownership.e2e-spec.ts

Crate tests: `crates/integrations/tests/connections.rs`. Whole stack: `tests/connection_ownership.rs`.

| Case | Rust test | Status |
| --- | --- | --- |
| lets a person add several personal accounts per provider, with labels | `connections.rs::lets_a_person_add_several_personal_accounts_per_provider_with_labels` | already covered |
| never returns a token or secret after creation | `connections.rs::never_returns_a_token_or_secret_after_creation` | already covered |
| keeps a personal connection invisible and untouchable for everyone else, admins included | `connections.rs::keeps_a_personal_connection_invisible_and_untouchable_for_everyone_else_admins_included` (own list, get, patch, revoke, delete, remote repositories, workspace list and routes); the snapshot part: `tests/connection_ownership.rs::the_snapshot_and_the_workspace_list_never_carry_a_personal_connection` | already covered + ported (snapshot) |
| rejects anonymous callers and validates input | `connections.rs::rejects_anonymous_callers_and_validates_input` | already covered |
| renames, revokes (status flips, token wiped), reconnects and deletes | `connections.rs::renames_revokes_reconnects_and_deletes` | already covered |
| keeps workspace connections under the integrations permission, several per provider, separate from personal ones | `connections.rs::keeps_workspace_connections_under_the_integrations_permission_separate_from_personal_ones`; revoked shown in the snapshot: `tests/connection_ownership.rs::a_revoked_workspace_connection_shows_in_the_snapshot` | already covered + ported (snapshot) |
| usableFor: own personal connections, plus the workspace ones with permission, workspace suggested | `connections.rs::usable_for_gives_own_personal_connections_plus_the_workspace_ones_with_permission` | already covered |

## external-identities.e2e-spec.ts

Crate tests: `crates/external-identities/tests/external_identities.rs`. Whole stack: `tests/external_identities.rs`.

| Case | Rust test | Status |
| --- | --- | --- |
| endpoints: adds, lists and removes the logins of the current person only | `adds_lists_and_removes_the_logins_of_the_current_person_only` | already covered |
| endpoints: answers 409 for a login another person already has, however it is spelled | `answers_409_for_a_login_another_person_already_has_however_it_is_spelled` | already covered |
| endpoints: validates the input and needs a signed-in person | `validates_the_input_and_needs_a_signed_in_person` | already covered |
| resolver: resolves every login of one person to that person | `resolves_every_login_of_one_person_to_that_person` | already covered |
| resolver: fills a connection login in once, marks it as coming from a connection, and never steals | `ensure_from_connection_adds_the_login_once_as_a_connection_identity`, `ensure_from_connection_promotes_a_hand_typed_identity_of_the_same_person`, `ensure_from_connection_never_steals_nor_fails`; a personal connection records its login: `crates/integrations/tests/connections.rs::a_personal_github_connection_records_its_login_as_an_identity` | already covered |
| resolver: only resolves members of the workspace | `member_lookups_only_hold_accounts_of_the_workspace` | already covered |
| inbound review requests: tell the person behind the requested login, whichever of their logins it is (not the assignee, not the sender; artifact credited to a verified sender, to "system" for a hand-typed one) | `tests/external_identities.rs::review_requests_tell_the_person_behind_the_requested_login_whichever_of_their_logins_it_is`; the linker alone: `crates/integrations/tests/linker.rs::asks_the_people_the_provider_named_and_credits_a_verified_sender`, `does_not_credit_a_sender_whose_login_was_only_typed_in` | ported (exposed a divergence, see below) |

## outgoing-webhooks.e2e-spec.ts

Crate tests: `crates/outgoing-webhooks/tests/outgoing_webhooks.rs`. Whole stack: `tests/outgoing_webhooks.rs`.

| Case | Rust test | Status |
| --- | --- | --- |
| creates a webhook, shows the secret once and never lists it | `creates_a_webhook_shows_the_secret_once_and_never_lists_it` | already covered |
| is admin-only by default and validates the URL and events | `is_admin_only_by_default_and_validates_the_url_and_events` | already covered |
| delivers matching events with a verifiable HMAC signature; other events are not sent | `delivers_matching_events_with_a_verifiable_signature_and_skips_the_others`; with a task created through the real route: `tests/outgoing_webhooks.rs::a_task_created_through_the_api_is_delivered_signed_and_other_events_are_not_sent` | already covered + ported (real route) |
| wildcard * receives everything; disabled webhooks receive nothing; re-enabling resumes | `star_receives_everything_disabled_receives_nothing_and_reenabling_resumes`; with projects created and deleted through the real routes: `tests/outgoing_webhooks.rs::star_receives_the_projects_events_disabled_receives_nothing_and_reenabling_resumes` | already covered + ported (real route) |
| retries once on 5xx / network errors / timeouts, never on 4xx, and records every attempt | `retries_once_on_5xx_network_errors_and_timeouts_never_on_4xx_and_records_every_attempt`; `tests/outgoing_webhooks.rs::a_task_event_retries_once_on_5xx_network_errors_and_timeouts_never_on_4xx` | already covered + ported (real route) |
| POST /:id/test sends a signed ping (even when disabled) and returns the delivery | `test_sends_a_signed_ping_even_when_disabled_and_returns_the_delivery` | already covered |
| rotating the secret invalidates the old one; PATCH and DELETE work; cross-workspace access is 404 | `rotating_the_secret_invalidates_the_old_one`, `patches_deletes_and_keeps_other_workspaces_out`; signing a real task event with the new secret: `tests/outgoing_webhooks.rs::a_task_created_after_rotating_the_secret_is_signed_with_the_new_one` | already covered + ported (real route) |
| keeps only the latest deliveries per webhook | `returns_the_newest_deliveries_and_prunes_the_log` | already covered |

## routing-rules.e2e-spec.ts

Before this work the crate tests covered the rule routes (`crates/routing/tests/rules_http.rs`,
one large test), the issue and pull request placement as service calls, and the two-way writes
(`crates/routing/tests/outbound.rs`), but not the webhook-to-task path, the permissions matrix,
the overlap rules or the health reasons. All 21 cases are now ported whole-stack, in
`tests/routing_rules.rs`; each is a `// <case name>` section of the test named in the table.

| Case | Rust test | Status |
| --- | --- | --- |
| rules: adds a source, lists it with its connection and health, edits and removes it | `routing_rules.rs::rules` | ported (partly `rules_http.rs::postgres_routes_scope_rules_and_enforce_crud_permissions`) |
| rules: rejects a source that is not valid for the connection | `routing_rules.rs::rules` | ported |
| rules: one source, one project: duplicates and overlaps are a 409 | `routing_rules.rs::rules` | ported |
| rules: editing filters cannot create an overlap | `routing_rules.rs::rules` | ported |
| permissions: lets anyone who sees the project read its sources, and only people who can create tasks change them | `routing_rules.rs::permissions` | ported (exposed a divergence, see below) |
| permissions: hides a project from someone whose access does not include it | `routing_rules.rs::permissions` | ported (same divergence) |
| permissions: does not let another workspace touch a rule | `routing_rules.rs::permissions` | ported |
| sources: suggests repositories and says where they already go | `routing_rules.rs::suggestions_and_connection_options` | ported |
| sources: lists the connections a person may pick, with the workspace one suggested | `routing_rules.rs::suggestions_and_connection_options` (and `rules_http.rs`) | ported |
| inbound: places an issue no task explains in the rule's project, once, and follows its state | `routing_rules.rs::inbound_routing`; service level: `rules_http.rs` | ported (exposed a divergence in the overview stats) |
| inbound: leaves alone what no rule takes: another repository, a closed issue it never saw, a label it does not match | `routing_rules.rs::inbound_routing` | ported (exposed a divergence in the ignore reason) |
| inbound: prefers the repository rule to a group rule that also contains it | `routing_rules.rs::inbound_routing` | ported |
| inbound: places a pull request that names no task, and keeps the one that does with its task | `routing_rules.rs::inbound_routing` | ported |
| inbound: routes the events of a personal connection through its rules | `routing_rules.rs::inbound_routing` | ported |
| inbound: does not route events that arrive through another connection than the rule's | `routing_rules.rs::inbound_routing` | ported |
| two-way: closes and reopens the external issue when the task is closed and reopened in Trama | `routing_rules.rs::two_way_sync`; `outbound.rs::closes_and_reopens_the_external_issue_and_records_a_healthy_rule` | ported + already covered (service level) |
| two-way: closes as not planned when the task is canceled | `routing_rules.rs::two_way_sync`; `outbound.rs::closes_as_not_planned_when_the_task_is_canceled` | ported + already covered (service level) |
| two-way: does nothing for an inbound rule, and never echoes what the host itself closed | `routing_rules.rs::two_way_sync`; `outbound.rs::an_inbound_only_rule_is_never_written_back`, `what_the_host_itself_closed_never_echoes_back` | ported + already covered (service level) |
| two-way: shows a failed write on the rule, and clears it on the next one that works | `routing_rules.rs::two_way_sync`; `outbound.rs::a_provider_error_is_recorded_on_the_rule_and_cleared_by_the_next_good_write` | ported + already covered (service level) |
| two-way: refuses two-way where the host cannot close issues | `routing_rules.rs::two_way_sync`; `outbound.rs::bitbucket_cannot_close_issues_and_says_so_on_the_rule` | ported + already covered |
| health: reports a rule whose connection was revoked or removed, and recovers when switched | `routing_rules.rs::health` | ported |

## push.e2e-spec.ts

Crate tests: `crates/notifications/tests/push.rs`. Whole stack: `tests/push.rs`.

| Case | Rust test | Status |
| --- | --- | --- |
| exposes the public key, registers a device idempotently and forgets it | `exposes_the_public_key_registers_a_device_idempotently_and_forgets_it`; `tests/push.rs::exposes_the_public_key_registers_a_device_idempotently_and_forgets_it` | already covered + ported (same routes through the full app) |
| sends a system notification to the assignee's devices when push is on | `sends_a_system_notification_to_the_assignees_devices_when_push_is_on` (also tag, TTL, timeout, both devices); `tests/push.rs::sends_a_system_notification_to_the_assignees_devices_when_push_is_on` (task assigned through `POST /tasks`) | already covered + ported (real route) |
| respects the per-kind push switch and drops dead subscriptions | `respects_the_per_kind_push_switch_and_drops_dead_subscriptions`, `keeps_a_subscription_when_the_push_service_fails_for_another_reason`; `tests/push.rs::respects_the_per_kind_push_switch_and_drops_dead_subscriptions` | already covered + ported (real route) |

## live-relay.e2e-spec.ts

Crate tests: `crates/events/tests/relay.rs`. Whole stack: `tests/live_relay.rs` (two `trama_api` instances on one database).

| Case | Rust test | Status |
| --- | --- | --- |
| reach the streams of another instance through Postgres | `relay.rs::live_events_reach_the_streams_of_another_instance_through_postgres`; `tests/live_relay.rs::live_events_of_a_task_created_on_one_instance_reach_the_streams_of_another` | already covered + ported (task created through the real route) |
| still reach this instance's own streams exactly once | `relay.rs::live_events_still_reach_this_instances_own_streams_exactly_once`; `tests/live_relay.rs::live_events_of_a_task_still_reach_its_own_instance_exactly_once` | already covered + ported (real route) |

## Rust divergences the ported cases exposed, now fixed

- GitHub `pull_request` webhooks never filled the reviewer logins of the candidate, so a review
  request always fell back to the task's assignee instead of the person the review was asked
  from (`crates/webhooks/src/router.rs`; `review_requested` takes `requested_reviewer`, other
  actions the current `requested_reviewers`, as `events.ts` does).
- A project's routing overview counted only issues in `stats.tasksArrived`; NestJS counts every
  item a rule placed this week, pull requests included (`crates/routing/src/router.rs`).
- Ignored issue events answered `nothing to change` for every reason; NestJS says why (`no
  routing rule takes this issue`, `it was closed before a rule took it`, `the task was
  deleted`, `not a git connection`) (`crates/routing/src/inbound.rs`, `crates/webhooks/src/router.rs`).
- Someone narrowed to some projects could not add routing sources even where their role has the
  `issues:create` grant, and got 403 instead of 404 for a hidden project: the writer check also
  required the grant to be absent from the role (`crates/routing/src/router.rs`). The effective
  access of a narrowed person already holds their role's grants, so `canWrite` is true for a
  `member` narrowed to one project; `crates/routing/tests/rules_http.rs` expected 403 for that
  person and now expects the 404 NestJS gives (they have no usable connection of their own).

## Not covered by any spec case

- Inbound routing in `crates/routing/src/inbound.rs` resolves the rule first and then looks up
  the item it already placed; NestJS looks the item up first (through the connection's rules)
  and follows it even when the rule's filters no longer match. A closed event for a task placed
  earlier is therefore ignored by Rust if the rule's labels were edited since. No `it(...)` of
  the six suites exercises this, so it was left as is.
