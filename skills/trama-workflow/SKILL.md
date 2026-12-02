---
name: trama-workflow
description: Use the task-first Trama workflow when starting, continuing, or finishing work on one or more tasks. Read the task, link the thread, set in progress, sync the record after each turn, attach the PR.
---

# The Trama work cycle

This skill dispatches work to `trama` for concepts and the 7-step flow, `trama-triage-tasks` for filing, `trama-start-work` for starting, and `trama-report-progress` for the record. Use `trama-cli` when MCP is unavailable.

## 1. Identify the workspace and find the task

Read `.trama` at the repository root first. If its repository matches the checkout, use the saved workspace and project ID to scope routine lookups; if the file is missing or incomplete, follow `trama-project-context`. Call `whoami` as needed. If several workspaces are connected, use `list_accounts` to select one for writes. Prefer `find_work` with the saved `projectId` over global `search`. Reuse a matching task rather than creating a duplicate.

## 2. Read the task

Read every task the work touches: `trama show <ID> --json` or `get_context` with `subtasks: true`, plus its decisions (`find_decisions {issue}`). If the user names several tasks, work across them directly; subtasks keep independent statuses.

When the user describes work but names no task, search first. If nothing matches, create one through `trama-triage-tasks`.

## 3. Link and start

Check the task's `threadUrl` and link the current Delta thread when it is empty; `/trama <ID>` must
not leave a task without a thread link. Use `DELTA_THREAD_URL` or get the ID from
`DELTA_CURRENT_THREAD_ID` / `delta thread tree`. If a URL is needed and organization sharing is
authorized, run `delta thread share --visibility organization <THREAD_ID>` and use its returned URL.
Sharing exposes the thread and files to that organization; never share without authorization, and
always use organization visibility when sharing. Do not guess the URL or base. With MCP, link using
the full URL. If sharing fails because the repository belongs to another organization, stop and ask
the user to resolve the mismatch—do not bypass the check. **Do not proceed until the task is linked
to the current Delta thread:** no status change, timer start, or implementation before a successful
link. One task has at most one thread: if it is linked to another, ask the user, then create a
subtask with `trama sub <ID> "<title>" --link`.
Then `trama status <ID> in-progress` (MCP `start_work`). Status labels vary by workspace, so use the
returned value, not an assumed `backlog` or `draft` label. Immediately after starting, check timer
status and start a timer for this task if none is running. Do not switch a timer from another task
without asking. Respect each task's state; keep going on independent tasks when one is blocked.

## 4. Work and sync

Before touching a file, `trama decisions --path <file>`. After each turn that edits files, `trama sync <ID> --summary "…" --files-from-git` (MCP `sync_thread`). When you open a PR, `trama sync <ID> --pr <url>`. Active time goes along as a suggestion (`--minutes`) for the person to accept.

## 5. Hand over

Do not set `in_review` or `done`: the person reviews the PR and moves the task. A confirmed land/merge event means the change has been merged, but does not advance the task status; explain the distinction if it still shows `backlog` or `in_progress`. If a person's judgment is needed, say so in your reply and in a comment on the task; Attention surfaces reviews and failing CI on its own. Report remaining blockers and what was actually verified. Keep full transcripts in execution tools, not Trama.
