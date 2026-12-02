# Plan: CLI and MCP parity with granular API key permissions (TRMA-107)

**Mode:** Full (security boundary, cross-component: server-rs, mcp, cli, Angular)
**Status:** Proposed. Not started in Trama; no thread linked yet.
**Branch:** proposed `feat/trma-107-key-permissions` from `origin/main`

## Goal and non-goals

People should be able to do almost everything they do in the UI through the CLI and MCP. A key should
get only the permissions its job needs, and the person's role and workspace still apply.

**Non-goals**

- Opening session-only account routes to tokens. These stay UI-only and get documented: creating a
  workspace, transferring workspace or project ownership, accepting invites, `/me/connections`,
  notification settings and push, and AI routes.
- Combining grants across keys, or switching keys automatically.
- Reworking the role/capability model itself.

## Acceptance criteria

- [ ] With two keys for the same workspace, MCP tool calls run under exactly one named key. Writes never
      run under a key that wasn't chosen, and permission errors name the workspace, the key name and
      prefix, and the missing permission. Errors never include a secret.
- [ ] `list_capabilities` and permission checks before a call use the selected key only, never a
      combination of keys.
- [ ] People with the right access can view and change an existing key's permissions in
      Settings → API. They see the effective permissions (what the key is granted, limited by the
      acting role). Delete permissions are marked as destructive.
- [ ] Nobody can create or edit a key with permissions beyond their own authority: not through a
      key, not through a role, and not through a write-scoped token. Existing keys are never widened
      without an explicit edit.
- [ ] Custom keys can use the resources that today refuse them by omission: time entries,
      favorites, notifications, invites and roles.
- [ ] Every UI action that isn't session-only has an MCP catalog tool and a CLI command. The
      session-only exceptions are documented.
- [ ] Regression tests cover: two keys in one workspace with different permissions, task delete with
      and without `tasks:delete` (single and bulk), and attempts to escalate privileges.

## Current state and evidence

**Verified**

- **MCP key-selection bug.** `select` returns the *first* key whose slug matches
  (`mcp/src/protocol.rs:638-667`). The "None of the connected API keys…" check at
  `protocol.rs:332-340` only looks at the selected key, but its wording claims every key was checked.
  `tools/list` shows a tool if any key has its permission (`protocol.rs:158-162`), and
  `list_capabilities` combines the permissions of every selected key (`protocol.rs:294-297`).
  `list_accounts` shows only slug, name and profile (`protocol.rs:717-724`), so two keys for the same
  workspace look identical. `resolve_keys` accepts both (`mcp/src/main.rs:356-380`).
- **How the reported setup loads its keys.** The user's client sends one key as
  `Authorization: Bearer` and the other in `X-Trama-Api-Keys`. `bearer_keys`
  (`mcp/src/main.rs:196-220`) combines them, Bearer key first, so both are loaded. The setup is
  valid.
  - **Confirmed by the user: the two keys were for different workspaces**, not the same one as the
    task says. So the reported mismatch is a misleading error, not wrong key selection.
    `delete_task` in the workspace whose key lacked `tasks:delete` printed "None of the connected
    API keys has…", although the other workspace's key had it. Calling it with no `workspace`
    matches both keys and fails with "needs exactly one workspace".
  - **Picking the first key** when two keys share a workspace is a separate bug that hasn't been
    triggered yet. Slice 1 fixes it too.
  - **Whoami overstates permissions (seen 2026-12-02).** The keys now connected (`trm_X94u…` for
    luna-srl, `trm_y4Fa…` for alessandro-brunoh) are agent tokens with `write` scope. Agents act
    with the member role, yet `whoami` lists every permission for them, including
    `workspace:delete`, `members:delete` and `tokens:write`. The MCP server's checks before a call
    trust this list, so a call can pass them and still get a 403 from the API. Slice 2's
    `effective` field fixes this.
- **Per-permission tokens.** `custom` tokens are enforced on every request by
  `enforce_custom_permission` (`server-rs/crates/auth/src/guard.rs:262-283`). Role and capability
  checks still apply after that.
- **Existing creation guards** in `create_api_token`
  (`server-rs/crates/workspaces/src/service.rs:1104-1180`), from TRMA-69 and TRMA-84:
  - a custom token can only create custom tokens with a subset of its own permissions
  - a write token can only create read or write tokens
  - admin scope requires admin power
  - agent tokens can't be admin
- **Gaps in token management.**
  - Tokens can only be listed, created or deleted; there is no edit route
    (`server-rs/crates/workspaces/src/members.rs:78-80`).
  - Creating a custom token from a session doesn't check the requested permissions against the
    user's role.
  - No mapping exists from role capability to API permission. `roles.rs` defines `api_permissions()`
    and presets only.
- **Introspection.** `GET /api/auth/token` reports *every* permission for write and admin tokens,
  ignoring the role (`server-rs/crates/auth/src/router.rs:193-203`).
- **Settings UI.** It already has a permission matrix for creating custom tokens
  (`src/app/features/settings/sections/api-section.ts:100-102`, `permission-matrix.ts`). It has no
  edit mode and no effective-permissions view.
- **Route permission mapping.** `required_permission` refuses custom tokens on any route whose
  resource isn't in the catalog (`server-rs/crates/auth/src/permissions.rs:76-96`).
- **Single source for tools.** The CLI builds its commands from the same `mcp/src/tools.json` as the
  MCP server (`cli/src/main.rs:8`, `cli/src/cmdtree.rs`). Task delete and bulk delete already exist
  as `delete_task` and `bulk_delete_tasks`.
- **Test helpers.** `who_in(slug, perms)` in the `protocol.rs` tests; e2e spec
  `e2e/specs/token-permissions.e2e-spec.ts`.

**From the subagent audit, verify while working on slice 5:** the full list of UI actions that have
no catalog tool. It is summarized in slice 5.

**Assumed**

- The CLI's `--profile` already picks exactly one key. `--workspace` may have the same
  first-match behavior as the MCP server, so check it in slice 1.

## Alternatives and decision

| Question | Options | Recommendation |
| --- | --- | --- |
| How a caller names a key when one workspace has several | (a) a `key` argument with the token id or prefix; (b) `workspace: "slug#prefix"`; (c) refuse duplicate keys at connect time | **(a)**. It is explicit and backward compatible: with one key per workspace nothing changes. Ambiguous calls get an error instead of the first key. (c) would block a real use case: a read key plus a separate delete key. |
| `tools/list` with several keys | combine all keys (current) / show only tools every key can use | **Keep combining**, since listing doesn't run anything. Calls and `list_capabilities` resolve to one key. |
| Effective permissions | compute role ∩ grant on the server / show only what was granted | **Compute on the server** with a new mapping `role_api_permissions(capabilities)`. Introspection then returns both `granted` and `effective`. |
| Editing keys | `PATCH` the permissions / revoke and recreate | **`PATCH`**, limited to custom tokens; read, write and admin keep their presets. Converting a preset to custom is an explicit choice in the UI. |

## Proposed design

```mermaid
sequenceDiagram
  participant A as Agent
  participant M as trama-mcp
  participant API as server-rs
  A->>M: delete_task {workspace:"acme", key:"trm_cd34", idOrKey}
  M->>M: resolve one account (slug + key) or error "ambiguous: trm_ab12 (no tasks:delete), trm_cd34"
  M->>M: selected key has tasks:delete? else error naming key + permission
  M->>API: DELETE /w/acme/tasks/:id (selected key only)
  API->>API: guard: custom permission, then role capability
  API-->>M: 204 / 403 "This API token lacks tasks:delete"
```

### Implementation preview (sketches, not final code)

`mcp/src/protocol.rs`: resolve exactly one account.

```rust
pub struct Account { pub key: String, pub profile: String, pub who: Whoami }
impl Account {
    /// Token id and the 8-character prefix that Settings shows, from /auth/token's `token`.
    fn token_id(&self) -> &str { self.who.raw["token"]["id"].as_str().unwrap_or("") }
    fn prefix(&self) -> &str { self.who.raw["token"]["prefix"].as_str().unwrap_or("") }
}

fn select<'a>(accounts: &'a [Account], workspace: Option<&str>, key: Option<&str>)
    -> Result<Vec<&'a Account>, String> {
    // for each wanted slug: candidates = accounts with that slug (or profile),
    // narrowed by `key` (token id or prefix). Several left -> Err listing name, prefix and
    // whether each has the permission. Never pick the first one.
}
```

`server-rs/crates/workspaces/src/service.rs`: one bound used both when creating and when editing.

```rust
/// Most a caller may grant: their role's API permissions, narrowed by the calling token when there is one.
fn grant_ceiling(ctx: &WorkspaceContext, auth: &AuthInfo) -> HashSet<ApiPermission> {
    let mut ceiling = role_api_permissions(&ctx.capabilities); // new, in contracts
    if let Some(t) = auth.token.as_ref() { ceiling.retain(|p| t.has_permission(&p.to_string())); }
    ceiling
}
// create_api_token + update_token_permissions: requested ⊆ grant_ceiling, else 403 naming the extra permissions.
```

Route: `PATCH /w/{slug}/tokens/{id}` with `{ permissions }`. Gate it like `create_token`
(`TOKENS.require_user().can(ManageTokens)`). The caller must have created the token, or be able to
administer the workspace.

## Delivery checkpoints

Each slice ends with a review stop. One branch, several commits.

1. **Choose one MCP key unambiguously** (fixes the reported bug)
   - **Scope:** `mcp/src/protocol.rs` (`select`, `call_tool`, `call_across`, `call_composite`,
     `list_capabilities`, `account_info`, `accounts_text`, listing schema for `key`),
     `mcp/README.md`. Check the CLI's `--workspace` for the same first-match behavior.
   - **Verify:** unit tests with two `who_in("acme", …)` accounts that differ in `tasks:delete`:
     - an ambiguous call errors and lists both keys
     - `key` set to the key without delete gives an error naming that key and the permission
     - `key` set to the key with delete reaches the upstream
     - with keys for two different workspaces, the error names the workspace and key that were
       checked, and says that another connected key has the permission but belongs to a different
       workspace
     - with a Bearer key and an `X-Trama-Api-Keys` key in the same workspace, the Bearer key is no
       longer picked silently
     - reads across workspaces still merge
     - one key per workspace behaves exactly as before
   - Then `cargo test`, `cargo fmt` and `cargo clippy` in `mcp/`.
   - **Safe to ship on its own:** yes.
2. **Bound what can be granted, on the server**
   - **Scope:** `role_api_permissions` in `server-rs/crates/contracts/src/roles.rs`, `grant_ceiling`,
     the checks in `create_api_token`, and `granted`/`effective` in `/api/auth/token` (keep
     `permissions` = granted so current MCP clients keep working).
   - **Verify (tests first):**
     - a member can't create a custom token with `workspace:delete` or `tokens:write` beyond their role
     - the TRMA-69 and TRMA-84 tests stay green
     - `effective` leaves out `tasks:delete` when the role lacks `DeleteIssues`
   - **Risk:** the mapping between capabilities and permissions has to be accurate. Review it
     table by table.
3. **Edit a key's permissions (API)**
   - **Scope:** `PATCH /w/{slug}/tokens/{id}`, its service function and an OpenAPI entry; regenerate
     the contracts with the tooling in `scripts/`; a catalog tool `update_token_permissions`.
   - **Verify:**
     - narrowing works; widening within the ceiling works
     - widening beyond the ceiling returns 403
     - a custom token can't widen its own grant
     - a token can't edit a token it didn't create unless the caller can administer the workspace
     - editing a read, write or admin token returns 400
     - an e2e case in `token-permissions.e2e-spec.ts`
4. **Settings → API: view and edit permissions**
   - **Precondition:** a Trama.pen frame for the edit and effective-permissions state, since the UI
     has to match Pen exactly. Check `docs/designs/Trama.pen` first; if there's no frame, design one
     and get it approved before touching UI code.
   - **Scope:** `api-section.ts`, `permission-matrix.ts` (edit mode, read-only effective column,
     destructive marking on `*:delete` and admin-level grants, a confirmation step before granting
     destructive permissions), `api-client.ts`.
   - **Verify:** Angular unit tests plus a manual run against the local API. Screenshots for the PR.
5. **Close CLI/MCP gaps and add permission entries for the missing resources**
   - **Scope:**
     - add catalog resources for time-entries, favorites, notifications, invites and roles
       (contracts plus TS mirror)
     - add `tools.json` entries for: settings and statuses; invites; project share and updates;
       unlinking an external reference; comment paging; view invites; integrations, routing rules
       and outgoing-webhook writes; import credentials
     - add CLI `OVERRIDES` for `bulk_update_tasks` and `bulk_delete_tasks`
     - list the session-only exceptions in `server-rs/docs/api.md` and `mcp/README.md`
   - **Verify:**
     - catalog validation tests (`catalog.rs`, `profile.rs`)
     - `permissions.rs` route-mapping tests for each new resource
     - e2e checks that a custom token with and without each new permission behaves as expected
   - **Note:** this slice can be split per resource group if it gets large.

## Test and validation strategy

- Write each authorization rule's regression test first (RED), then the change.
- Mandatory gates:
  - `cargo fmt --all --check`, `cargo clippy … -D warnings` and `cargo test --workspace` in
    `server-rs/`, plus the same in `mcp/` and `cli/`
  - `npm test` for UI slices
  - `cd e2e && npm run e2e` for slices 2, 3 and 5
- Escalation test matrix, covering both creating and editing a key:

  | Caller | Requested | Expected |
  | --- | --- | --- |
  | member session | `workspace:delete` | 403 |
  | admin session | `workspace:delete` | ok |
  | write token | custom | 403 (TRMA-69) |
  | custom token `[tasks:*]` | `tasks:delete` + `members:write` | 403 |
  | custom token editing itself | wider | 403 |

## Rollout and compatibility

- No migration: permissions already live in `api_tokens.permissions`.
- Existing keys keep their grants. The stricter check at creation time applies only to new keys or
  edits.
- `/auth/token` adds fields and doesn't change existing ones. Older MCP builds keep working.
- The MCP `key` argument is optional. Calls only fail when a slug is ambiguous, which today silently
  uses the wrong key anyway.

## Risks and open decisions

1. **Mapping role capabilities to API permissions (slice 2).** No mapping exists today, and some
   capabilities have no permission counterpart (for example `ManageAgents`). Decide whether
   `effective` should be exact or conservative, meaning a permission is included only when its
   capability is clearly granted.
2. **Who may edit a key.** Proposed: the person who created it, or anyone who can administer the
   workspace. Confirm.
3. **Pen frame for slice 4.** Possibly missing, which would block the UI slice until it's designed.
4. **Audit trail for permission edits.** No existing token audit log was checked. Decide whether
   edits should emit an event.
5. **Slice 5 inventory.** Based on the subagent audit; recheck it against `api-client.ts` before
   writing tool entries.
6. **Trama gate.** TRMA-107 must be linked to a shared thread before work starts.
