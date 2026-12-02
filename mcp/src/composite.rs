//! Composite (task-level) tools of the curated profile. Each one orchestrates several catalog
//! calls (`tools.json`) so an agent expresses an intent ("report progress", "file a task") in one
//! tool call instead of choosing among dozens of CRUD endpoints.
//!
//! They add no authority: every step goes through the same catalog validation, the same permission
//! check and the same upstream API as the plain tools, with the caller's own key. Which catalog
//! tools a composite may call is declared in `curated.json` (`uses`) and enforced at run time.

use std::collections::HashSet;

use serde_json::{Map, Value, json};

use crate::catalog::{Call, Tool};
use crate::protocol::Account;
use crate::upstream::Upstream;
use crate::work;

/// Composite tools implemented here (the others are `local` to the protocol layer).
pub const HANDLERS: &[&str] = &[
    "get_context",
    "find_work",
    "list_projects",
    "track_time",
    "create_task",
    "start_work",
    "report_progress",
    "link_thread",
    "sync_thread",
    "find_decisions",
    "suggest_estimate",
    "attach_artifact",
    "add_comment",
    "triage_tasks",
];

/// What a composite returns: a value to render, and whether any step failed.
pub struct Outcome {
    pub value: Value,
    pub failed: bool,
}

impl Outcome {
    fn ok(value: Value) -> Self {
        Self { value, failed: false }
    }
    fn with(value: Value, failed: bool) -> Self {
        Self { value, failed }
    }
}

type Res = Result<Outcome, String>;

// ───────────────────────────── executing catalog calls ─────────────────────────────

#[derive(Debug)]
pub enum StepError {
    Denied(String),
    Invalid(String),
    Api { status: Option<u16>, message: String },
}

impl StepError {
    fn from_text(text: String) -> Self {
        let status = text
            .strip_prefix("HTTP ")
            .and_then(|r| r.split(':').next())
            .and_then(|n| n.trim().parse().ok());
        StepError::Api { status, message: text }
    }
    pub fn message(&self) -> String {
        match self {
            StepError::Denied(p) => format!("your API key lacks the \"{p}\" permission"),
            StepError::Invalid(m) => format!("invalid arguments: {m}"),
            StepError::Api { message, .. } => message.clone(),
        }
    }
    fn not_found(&self) -> bool {
        matches!(self, StepError::Api { status: Some(404), .. })
    }
}

/// One composite run against one workspace.
pub struct Exec<'a> {
    pub upstream: &'a Upstream,
    pub tools: &'a [Tool],
    pub account: &'a Account,
    /// The catalog tools this composite declared in `curated.json`.
    pub uses: &'a [String],
}

impl Exec<'_> {
    pub fn tool(&self, name: &str) -> Option<&Tool> {
        self.tools.iter().find(|t| t.name == name)
    }

    /// Runs one catalog tool with the caller's key and returns its parsed reply (text replies,
    /// such as markdown briefings, come back as a JSON string).
    pub async fn call(&self, name: &str, args: Value) -> Result<Value, StepError> {
        if !self.uses.iter().any(|u| u == name) {
            return Err(StepError::Invalid(format!("internal error: {name} is not declared in `uses`")));
        }
        let tool = self.tool(name).ok_or_else(|| StepError::Invalid(format!("unknown catalog tool {name}")))?;
        if !self.account.who.permissions.contains(&tool.permission) {
            return Err(StepError::Denied(tool.permission.clone()));
        }
        let call = tool.build_call(&args).map_err(StepError::Invalid)?;
        let out = self.upstream.call(&self.account.key, &self.account.who.slug, &call).await;
        if out.is_error {
            return Err(StepError::from_text(out.text));
        }
        Ok(serde_json::from_str(&out.text).unwrap_or(Value::String(out.text)))
    }

    /// Runs a route that is not in the catalog (the timer) with the caller's key.
    /// The key must hold every permission in `needs`; the API still has the last word (these routes are
    /// closed to `custom` tokens and the timer to keys without a user).
    pub async fn raw(&self, call: &Call, needs: &[&str]) -> Result<Value, StepError> {
        if let Some(p) = needs.iter().find(|p| !self.account.who.permissions.contains(**p)) {
            return Err(StepError::Denied((*p).to_string()));
        }
        let out = self.upstream.call(&self.account.key, &self.account.who.slug, call).await;
        if out.is_error {
            return Err(StepError::from_text(out.text));
        }
        Ok(serde_json::from_str(&out.text).unwrap_or(Value::String(out.text)))
    }

    /// Whether `value` is one of the declared choices of `param` of `tool` (true when it has none).
    fn accepts(&self, tool: &str, param: &str, value: &str) -> bool {
        self.tool(tool)
            .and_then(|t| t.params.iter().find(|p| p.name == param))
            .is_some_and(|p| p.choices.is_empty() || p.choices.iter().any(|c| c == value))
    }

    /// The user behind the key (`assignee: "me"`). Agent tokens have no user.
    fn me(&self) -> Result<String, String> {
        let actor = self.account.who.raw.get("actor");
        match (actor.and_then(|a| a["type"].as_str()), actor.and_then(|a| a["id"].as_str())) {
            (Some("user"), Some(id)) => Ok(id.to_string()),
            _ => Err("assignee 'me' needs a key that acts as a user; pass a user id instead".into()),
        }
    }
}

// ───────────────────────────── argument validation ─────────────────────────────

fn is_unset(v: &Value) -> bool {
    v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty())
}

/// Validates `args` against a composite's JSON schema (the small subset curated.json uses) and drops
/// the null / blank optional values models like to send. Returns the cleaned object.
pub fn normalize(schema: &Value, args: &Value) -> Result<Value, String> {
    let empty = Map::new();
    let obj = match args {
        Value::Null => &empty,
        Value::Object(m) => m,
        _ => return Err("arguments must be an object".into()),
    };
    check_object(schema, obj, "")
}

fn join(path: &str, key: &str) -> String {
    if path.is_empty() { key.to_string() } else { format!("{path}.{key}") }
}

fn check_object(schema: &Value, obj: &Map<String, Value>, path: &str) -> Result<Value, String> {
    let props = schema.get("properties").and_then(Value::as_object);
    let required: Vec<&str> =
        schema.get("required").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let mut out = Map::new();
    for (k, v) in obj {
        let Some(prop) = props.and_then(|p| p.get(k)) else {
            if props.is_some() {
                return Err(format!("unknown argument '{}'", join(path, k)));
            }
            out.insert(k.clone(), v.clone());
            continue;
        };
        if is_unset(v) {
            continue; // reported below when required
        }
        out.insert(k.clone(), check_value(prop, v, &join(path, k))?);
    }
    for r in required {
        if !out.contains_key(r) {
            return Err(format!("missing required argument '{}'", join(path, r)));
        }
    }
    Ok(Value::Object(out))
}

fn check_value(prop: &Value, v: &Value, path: &str) -> Result<Value, String> {
    let ty = prop.get("type").and_then(Value::as_str).unwrap_or("");
    let bad = |expected: &str| Err(format!("argument '{path}' must be {expected}"));
    match ty {
        "string" => {
            let Some(s) = v.as_str() else { return bad("a string") };
            if let Some(choices) = prop.get("enum").and_then(Value::as_array)
                && !choices.iter().any(|c| c.as_str() == Some(s))
            {
                let list: Vec<&str> = choices.iter().filter_map(Value::as_str).collect();
                return bad(&format!("one of {}", list.join("|")));
            }
            Ok(v.clone())
        }
        "number" if v.is_number() => Ok(v.clone()),
        "number" => bad("a number"),
        "integer" if v.is_i64() || v.is_u64() => Ok(v.clone()),
        "integer" => bad("an integer"),
        "boolean" if v.is_boolean() => Ok(v.clone()),
        "boolean" => bad("a boolean"),
        "object" => {
            let Some(m) = v.as_object() else { return bad("an object") };
            if prop.get("properties").is_some() { check_object(prop, m, path) } else { Ok(v.clone()) }
        }
        "array" => {
            let Some(items) = v.as_array() else { return bad("an array") };
            if let Some(max) = prop.get("maxItems").and_then(Value::as_u64)
                && items.len() as u64 > max
            {
                return bad(&format!("an array of at most {max} items"));
            }
            let item_schema = prop.get("items").cloned().unwrap_or(Value::Null);
            let mut out = Vec::with_capacity(items.len());
            for (i, item) in items.iter().enumerate() {
                out.push(check_value(&item_schema, item, &format!("{path}[{i}]"))?);
            }
            Ok(Value::Array(out))
        }
        _ => Ok(v.clone()),
    }
}

// ───────────────────────────── small helpers ─────────────────────────────

fn text<'a>(a: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    a.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}


fn flag(a: &Map<String, Value>, k: &str) -> Option<bool> {
    a.get(k).and_then(Value::as_bool)
}

fn pick(v: &Value, fields: &[&str]) -> Value {
    let mut out = Map::new();
    for f in fields {
        if let Some(x) = v.get(*f)
            && !x.is_null()
        {
            out.insert((*f).to_string(), x.clone());
        }
    }
    Value::Object(out)
}

/// Rows of a list reply (a bare array, or `{ results | items: [...] }`).
fn rows(v: &Value) -> Vec<Value> {
    match v {
        Value::Array(a) => a.clone(),
        Value::Object(o) => ["results", "items"].iter().find_map(|k| o.get(*k).and_then(Value::as_array)).cloned().unwrap_or_default(),
        _ => vec![],
    }
}

fn norm(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn issue_summary(v: &Value) -> Value {
    pick(
        v,
        &[
            "key",
            "id",
            "title",
            "kind",
            "status",
            "priority",
            "assigneeId",
            "projectId",
            "parentId",
            "duplicateOfId",
            "estimate",
            "threadUrl",
        ],
    )
}

fn decision_summary(v: &Value) -> Value {
    pick(v, &["id", "issueKey", "text", "paths", "threadUrl", "createdAt"])
}

// ───────────────────────────── resolving keys and ids ─────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Issue,
    Project,
    Artifact,
}

impl Kind {
    fn parse(s: &str) -> Option<Kind> {
        Some(match s {
            "issue" | "task" => Kind::Issue,
            "project" => Kind::Project,
            "artifact" => Kind::Artifact,
            _ => return None,
        })
    }
    fn subject(self) -> &'static str {
        match self {
            Kind::Issue => "issue",
            Kind::Project => "project",
            Kind::Artifact => "artifact",
        }
    }
    /// What a person calls it (a task's wire type is `issue`).
    fn label(self) -> &'static str {
        match self {
            Kind::Issue => "task",
            Kind::Project => "project",
            Kind::Artifact => "artifact",
        }
    }
    /// The catalog tool that reads one, and the name of its path argument.
    fn getter(self) -> (&'static str, &'static str) {
        match self {
            Kind::Issue => ("get_task", "idOrKey"),
            Kind::Project => ("get_project", "id"),
            Kind::Artifact => ("get_artifact", "id"),
        }
    }
}

fn kind_by_id_prefix(r: &str) -> Option<Kind> {
    match r.split_once('_')?.0 {
        "in" | "iss" => Some(Kind::Issue),
        "pj" | "prj" => Some(Kind::Project),
        "ar" => Some(Kind::Artifact),
        _ => None,
    }
}

/// Which kinds a reference can be, most likely first.
fn candidates(r: &str, hint: Option<Kind>) -> Vec<Kind> {
    if let Some(k) = hint {
        return vec![k];
    }
    if let Some(k) = kind_by_id_prefix(r) {
        return vec![k];
    }
    if let Some((prefix, number)) = r.rsplit_once('-')
        && !prefix.is_empty()
        && prefix
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
        && prefix.chars().all(|c| c.is_ascii_alphanumeric())
        && !number.is_empty()
        && number.chars().all(|c| c.is_ascii_digit())
    {
        return vec![Kind::Issue];
    }
    vec![]
}

struct Entity {
    kind: Kind,
    id: String,
    raw: Option<Value>,
}

impl Entity {
    fn raw(&self) -> &Value {
        self.raw.as_ref().unwrap_or(&Value::Null)
    }
    fn subject(&self) -> Value {
        json!({ "type": self.kind.subject(), "id": self.id })
    }
}

/// Turns a key or id into an entity. Ids need no round trip unless `fetch` (the record is wanted);
/// keys always do, because the API wants ids in bodies.
async fn resolve(ex: &Exec<'_>, r: &str, hint: Option<Kind>, fetch: bool) -> Result<Entity, String> {
    let cands = candidates(r, hint);
    if cands.is_empty() {
        return Err(format!("'{r}' is not an id or a key (expected e.g. AUTH-42, CORA-142, iss_…, in_…)"));
    }
    let by_id = kind_by_id_prefix(r).is_some();
    if by_id && !fetch {
        return Ok(Entity { kind: cands[0], id: r.to_string(), raw: None });
    }
    let mut missing = String::new();
    for kind in &cands {
        let (tool, arg) = kind.getter();
        match ex.call(tool, json!({ arg: r })).await {
            Ok(v) => {
                let id = v["id"].as_str().unwrap_or(r).to_string();
                return Ok(Entity { kind: *kind, id, raw: Some(v) });
            }
            Err(e) if e.not_found() => missing = format!("no {} '{r}' (or it is not visible to this key)", kind.label()),
            Err(e) => return Err(e.message()),
        }
    }
    Err(missing)
}

// ───────────────────────────── dispatch ─────────────────────────────

/// Runs the composite `name`. `None` = not a composite handled here.
pub async fn run(name: &str, args: &Value, ex: &Exec<'_>) -> Option<Res> {
    let empty = Map::new();
    let a = args.as_object().unwrap_or(&empty);
    Some(match name {
        "get_context" => get_context(a, ex).await,
        "find_work" => find_work(a, ex).await,
        "list_projects" => list_projects(a, ex).await,
        "track_time" => track_time(a, ex).await,
        "create_task" => create_task(a, ex).await,
        "start_work" => start_work(a, ex).await,
        "report_progress" => report_progress(a, ex).await,
        "link_thread" => link_thread(a, ex).await,
        "sync_thread" => sync_thread(a, ex).await,
        "find_decisions" => find_decisions(a, ex).await,
        "suggest_estimate" => suggest_estimate(a, ex).await,
        "attach_artifact" => attach_artifact(a, ex).await,
        "add_comment" => add_comment(a, ex).await,
        "triage_tasks" => triage_tasks(a, ex).await,
        _ => return None,
    })
}

// ───────────────────────────── get_context ─────────────────────────────

async fn get_context(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let id = text(a, "id").ok_or("id is required")?;
    let hint = text(a, "type").and_then(Kind::parse);
    let cands = candidates(id, hint);
    if cands.is_empty() {
        return Err(format!("'{id}' is not an id or a key (expected e.g. AUTH-42, CORA-142, iss_…, in_…, ar_…)"));
    }
    let mut missing = String::new();
    for kind in cands {
        let opts = ContextOpts {
            comments: flag(a, "comments").unwrap_or(false),
            subtasks: flag(a, "subtasks").unwrap_or(false),
            depth: a.get("depth").and_then(Value::as_u64).map(|d| d.clamp(1, 100) as usize),
        };
        match context_of(kind, id, opts, ex).await {
            Ok(out) => return Ok(out),
            Err(e) if e.not_found() => missing = format!("no {} '{id}' (or it is not visible to this key)", kind.label()),
            Err(e) => return Err(e.message()),
        }
    }
    Err(missing)
}

/// What `get_context` adds to a task's briefing.
struct ContextOpts {
    comments: bool,
    subtasks: bool,
    depth: Option<usize>,
}

/// The subtasks of `root_id` as a nested list, read from one task listing (the API has no parent
/// filter). Returns the tree and a note when it may be incomplete.
async fn subtask_tree(ex: &Exec<'_>, root_id: &str, project_hint: Option<&str>, depth: Option<usize>) -> Result<(Vec<Value>, Option<String>), StepError> {
    let mut note = None;
    let mut reply = ex.call("list_tasks", json!({ "limit": work::LIST_TASKS_MAX })).await?;
    // A listing larger than the output cap arrives clipped, so it is not JSON any more: retry inside the task's project.
    if reply.is_string()
        && let Some(project) = project_hint
    {
        reply = ex.call("list_tasks", json!({ "limit": work::LIST_TASKS_MAX, "projectId": project })).await?;
        note = Some("the workspace task list is too large to read at once, so only the project of this task was searched; subtasks in other projects are not shown".to_string());
    }
    if reply.is_string() {
        return Err(StepError::Invalid("the task list is too large for one reply; raise MCP_MAX_OUTPUT_BYTES or read it with find_work {parentId}".into()));
    }
    let all = rows(&reply);
    if all.len() >= work::LIST_TASKS_MAX {
        note = Some(format!("only the newest {} tasks were read, so deeper subtasks may be missing", work::LIST_TASKS_MAX));
    }
    Ok((work::subtree(&all, root_id, depth), note))
}

async fn context_of(kind: Kind, id: &str, opts: ContextOpts, ex: &Exec<'_>) -> Result<Outcome, StepError> {
    let ContextOpts { comments, subtasks, depth } = opts;
    match kind {
        Kind::Project => Err(StepError::Invalid("get_context reads tasks and artifacts; read a project with run_tool get_project".into())),
        Kind::Issue => {
            let issue = ex.call("get_task_context", json!({ "idOrKey": id })).await?;
            let mut warnings: Vec<String> = vec![];
            let artifacts = match ex.call("list_task_artifacts", json!({ "idOrKey": id })).await {
                Ok(v) => rows(&v).iter().map(|x| pick(x, &["id", "kind", "title", "state", "ci", "review", "url", "externalId"])).collect::<Vec<_>>(),
                Err(e) => {
                    warnings.push(format!("artifacts: {}", e.message()));
                    vec![]
                }
            };
            let mut out = json!({ "type": "issue", "issue": issue, "artifacts": artifacts });
            // The decisions people and agents recorded on this task: read them before changing its files.
            if ex.uses.iter().any(|u| u == "list_decisions") {
                let task = if out["issue"]["issue"].is_object() { &out["issue"]["issue"] } else { &out["issue"] };
                let task_ref = task["id"].as_str().unwrap_or(id).to_string();
                match ex.call("list_decisions", json!({ "issue": task_ref })).await {
                    Ok(v) => out["decisions"] = Value::Array(rows(&v).iter().map(decision_summary).collect()),
                    // An API without decisions, or a key that cannot read them, is not a failure of the briefing.
                    Err(StepError::Denied(_)) => {}
                    Err(e) if e.not_found() => {}
                    Err(e) => warnings.push(format!("decisions: {}", e.message())),
                }
            }
            if comments {
                let subject_id = out["issue"]["id"].as_str().unwrap_or(id).to_string();
                match ex.call("list_comments", json!({ "subjectType": "issue", "subjectId": subject_id })).await {
                    Ok(v) => {
                        let all = rows(&v);
                        let skip = all.len().saturating_sub(20);
                        out["comments"] = Value::Array(all.into_iter().skip(skip).collect());
                    }
                    Err(e) => warnings.push(format!("comments: {}", e.message())),
                }
            }
            if subtasks {
                let task = if out["issue"]["issue"].is_object() { &out["issue"]["issue"] } else { &out["issue"] };
                let root_id = task["id"].as_str().unwrap_or(id).to_string();
                let project = task["projectId"].as_str().map(str::to_string);
                match subtask_tree(ex, &root_id, project.as_deref(), depth).await {
                    Ok((tree, note)) => {
                        out["subtaskCount"] = json!(work::count_nodes(&tree));
                        out["subtasks"] = Value::Array(tree);
                        if let Some(note) = note {
                            warnings.push(format!("subtasks: {note}"));
                        }
                    }
                    Err(e) => warnings.push(format!("subtasks: {}", e.message())),
                }
            }
            if !warnings.is_empty() {
                out["warnings"] = json!(warnings);
            }
            Ok(Outcome::ok(out))
        }
        Kind::Artifact => {
            let (tool, arg) = kind.getter();
            let v = ex.call(tool, json!({ arg: id })).await?;
            Ok(Outcome::ok(json!({ "type": kind.subject(), "record": v })))
        }
    }
}

// ───────────────────────────── find_work ─────────────────────────────

async fn find_work(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let limit = a.get("limit").and_then(Value::as_u64).unwrap_or(20).clamp(1, 100) as usize;
    let open = flag(a, "open").unwrap_or(true);
    let status = text(a, "status");
    let assignee = match text(a, "assignee") {
        Some("me") => Some(ex.me()?),
        Some(other) => Some(other.to_string()),
        None => None,
    };
    let mut out = Map::new();
    let mut hint = vec![];
    let mut failed = false;

    // A status unsupported by the task endpoint should not produce a misleading empty result.
    let fits = status.is_none_or(|s| ex.accepts("list_tasks", "status", s));
    if fits {
        let mut q = Map::new();
        for (k, v) in [("q", text(a, "q")), ("priority", text(a, "priority")), ("kind", text(a, "kind")), ("projectId", text(a, "projectId")), ("status", status)] {
            if let Some(v) = v {
                q.insert(k.into(), json!(v));
            }
        }
        if let Some(u) = &assignee {
            q.insert("assigneeId".into(), json!(u));
        }
        if open && status.is_none() {
            q.insert("open".into(), json!(true));
        }
        // The API has no parent filter: read the whole page of matches, keep the children of the parent.
        let parent = match text(a, "parentId") {
            Some(p) => Some(resolve(ex, p, Some(Kind::Issue), false).await?.id),
            None => None,
        };
        q.insert("limit".into(), json!(if parent.is_some() { work::LIST_TASKS_MAX } else { limit }));
        match ex.call("list_tasks", Value::Object(q)).await {
            Ok(v) => {
                let mut list = rows(&v);
                if let Some(parent) = &parent {
                    if list.len() >= work::LIST_TASKS_MAX {
                        hint.push("only the newest 500 matching tasks were read; narrow with projectId, q or status to be sure no subtask is missing".to_string());
                    }
                    list = work::children_of(&list, parent);
                }
                out.insert("tasks".into(), Value::Array(list.iter().take(limit).map(issue_summary).collect()));
                if list.len() >= limit {
                    hint.push(format!("tasks capped at {limit}: narrow with q, status or projectId"));
                }
            }
            Err(e) => {
                failed = true;
                out.insert("tasksError".into(), json!(e.message()));
            }
        }
    }
    if !hint.is_empty() {
        out.insert("hint".into(), json!(hint));
    }
    Ok(Outcome::with(Value::Object(out), failed))
}

// ───────────────────────────── list_projects ─────────────────────────────

const PROJECT_FIELDS: &[&str] = &["id", "key", "name", "summary", "status", "priority", "leadId", "repository", "startDate", "targetDate", "labels"];

/// Projects, with the repository match the API does not do. Manual health is deliberately not returned.
async fn list_projects(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let mut q = Map::new();
    for k in ["q", "status", "leadId"] {
        if let Some(v) = text(a, k) {
            q.insert(k.into(), json!(v));
        }
    }
    let listed = ex.call("list_projects", Value::Object(q)).await.map_err(|e| e.message())?;
    let mut list = rows(&listed);
    let wanted = text(a, "repository");
    if let Some(repo) = wanted {
        list = work::filter_by_repository(list, repo);
    }
    let mut out = Map::new();
    out.insert("projects".into(), Value::Array(list.iter().map(|p| pick(p, PROJECT_FIELDS)).collect()));
    if wanted.is_some() {
        out.insert(
            "hint".into(),
            json!(match list.len() {
                0 => "no project has this repository; ask which project to use or create one",
                1 => "one match: this is the project of the checkout",
                _ => "several projects match: ask which one",
            }),
        );
    }
    Ok(Outcome::ok(Value::Object(out)))
}

// ───────────────────────────── track_time ─────────────────────────────

use work::now_ms;

/// A task key or id as the id the timer routes want.
async fn task_id_for_timer(ex: &Exec<'_>, a: &Map<String, Value>) -> Result<Option<String>, String> {
    match text(a, "task") {
        Some(t) => Ok(Some(resolve(ex, t, Some(Kind::Issue), false).await?.id)),
        None => Ok(None),
    }
}

/// The signed-in person's timer: start or stop it on a task, see what runs, list, add or delete entries.
async fn track_time(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let action = text(a, "action").ok_or("action is required")?;
    ex.me().map_err(|_| "the timer belongs to a person: this key does not act as a user".to_string())?;
    let read = ["tasks:read"];
    let write = ["tasks:write"];
    let err = |e: StepError| e.message();
    match action {
        "start" => {
            let issue = task_id_for_timer(ex, a).await?;
            let before = ex.raw(&work::timer_list_call(), &read).await.map(|v| rows(&v)).unwrap_or_default();
            let call = work::timer_start_call(issue.as_deref(), text(a, "projectId"), text(a, "description"))?;
            let entry = ex.raw(&call, &write).await.map_err(err)?;
            let mut out = json!({ "started": true, "entry": work::annotate_entry(&entry, now_ms()) });
            if let Some(prev) = work::running_entry(&before) {
                out["stopped"] = work::annotate_entry(prev, now_ms());
                out["note"] = json!("a timer that was already running was stopped");
            }
            Ok(Outcome::ok(out))
        }
        "stop" => {
            let entry = ex.raw(&work::timer_stop_call(), &write).await.map_err(err)?;
            Ok(Outcome::ok(json!({ "stopped": true, "entry": work::annotate_entry(&entry, now_ms()) })))
        }
        "status" => {
            let all = rows(&ex.raw(&work::timer_list_call(), &read).await.map_err(err)?);
            let Some(running) = work::running_entry(&all) else {
                return Ok(Outcome::ok(json!({ "running": null })));
            };
            let mut out = json!({ "running": work::annotate_entry(running, now_ms()) });
            if let Some(id) = running["issueId"].as_str()
                && let Ok(task) = ex.call("get_task", json!({ "idOrKey": id })).await
            {
                out["task"] = pick(&task, &["key", "id", "title", "status"]);
            }
            Ok(Outcome::ok(out))
        }
        "list" => {
            let issue = task_id_for_timer(ex, a).await?;
            let all = rows(&ex.raw(&work::timer_list_call(), &read).await.map_err(err)?);
            let now = now_ms();
            let entries: Vec<Value> = all.iter().filter(|e| issue.as_deref().is_none_or(|id| e["issueId"].as_str() == Some(id))).map(|e| work::annotate_entry(e, now)).collect();
            Ok(Outcome::ok(json!({
                "entries": entries,
                "totalSeconds": work::total_seconds(&entries),
                "total": work::format_duration(work::total_seconds(&entries)),
                "note": "the API returns your 100 latest entries; a running timer is not counted in the total",
            })))
        }
        "add" => {
            let issue = task_id_for_timer(ex, a).await?;
            let started = text(a, "startedAt").ok_or("startedAt is required to add an entry")?;
            let ended = text(a, "endedAt").ok_or("endedAt is required to add an entry")?;
            let call = work::timer_add_call(issue.as_deref(), text(a, "projectId"), text(a, "description"), started, ended)?;
            let entry = ex.raw(&call, &write).await.map_err(err)?;
            Ok(Outcome::ok(json!({ "added": true, "entry": work::annotate_entry(&entry, now_ms()) })))
        }
        "delete" => {
            let id = text(a, "entryId").ok_or("entryId is required to delete an entry")?;
            ex.raw(&work::timer_delete_call(id)?, &write).await.map_err(err)?;
            Ok(Outcome::ok(json!({ "deleted": id })))
        }
        other => Err(format!("unknown action '{other}': use start, stop, status, list, add or delete")),
    }
}

// ───────────────────────────── create_task ─────────────────────────────

async fn create_task(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let title = text(a, "title").ok_or("title is required")?;
    let force = flag(a, "force").unwrap_or(false);
    let mut similar: Vec<Value> = vec![];

    // Search first: an open task with the very same title is a duplicate, not a new task.
    // The search type token stays `issue`.
    if ex.uses.iter().any(|u| u == "search")
        && let Ok(found) = ex.call("search", json!({ "q": title, "types": "issue", "limit": 10 })).await
    {
        for r in rows(&found) {
            if r["type"] != "issue" {
                continue;
            }
            let status = r["subtitle"].as_str().and_then(|s| s.rsplit(" · ").next()).unwrap_or("");
            let open = !matches!(status, "done" | "canceled");
            if open && norm(r["title"].as_str().unwrap_or("")) == norm(title) && !force {
                return Ok(Outcome::ok(json!({
                    "created": false,
                    "reason": "an open task with this title already exists",
                    "existing": pick(&r, &["key", "id", "title", "subtitle"]),
                    "hint": "Update or comment on it (update_task, add_comment), or pass force:true to create anyway.",
                })));
            }
            if open {
                similar.push(pick(&r, &["key", "id", "title", "subtitle"]));
            }
        }
    }

    let mut body = Map::new();
    for k in [
        "title",
        "body",
        "reporterName",
        "assigneeId",
        "projectId",
        "parentId",
        "priority",
        "status",
        "externalUrl",
        "threadUrl",
        "estimate",
        "kind",
        "source",
        "labels",
    ] {
        if let Some(v) = a.get(k) {
            body.insert(k.into(), v.clone());
        }
    }
    body.entry("source").or_insert(json!("agent"));
    let created = ex.call("create_task", Value::Object(body)).await.map_err(|e| e.message())?;
    let mut out = json!({ "created": true, "task": issue_summary(&created) });

    if !similar.is_empty() {
        similar.truncate(5);
        out["similarOpenTasks"] = json!(similar);
    }
    Ok(Outcome::ok(out))
}

// ───────────────────────────── start_work ─────────────────────────────

async fn start_work(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let key = text(a, "key").ok_or("key is required")?;
    let issue = resolve(ex, key, Some(Kind::Issue), true).await?;
    let status = issue.raw()["status"].as_str().unwrap_or("");
    let ready = !matches!(status, "done" | "canceled");
    let mut actions = Vec::new();
    if ready && status != "in_progress" {
        ex.call("update_task", json!({ "idOrKey": issue.id, "status": "in_progress" })).await.map_err(|e| e.message())?;
        actions.push("task set to in_progress");
    }
    if ready && let Some(plan) = text(a, "plan") {
        ex.call("create_comment", json!({ "subject": issue.subject(), "body": plan })).await.map_err(|e| e.message())?;
        actions.push("plan comment added");
    }
    Ok(Outcome::ok(json!({
        "ready": ready,
        "stopBecause": if ready { Value::Null } else { json!([format!("the task is already {status}")]) },
        "task": issue_summary(issue.raw()),
        "actions": actions,
        "briefing": ex.call("get_task_context", json!({ "idOrKey": issue.id })).await.unwrap_or(Value::Null),
    })))
}

// ───────────────────────────── artifacts ─────────────────────────────

const ARTIFACT_FIELDS: &[&str] = &["kind", "title", "url", "externalId", "provider", "state", "ci", "review", "hasConflicts", "environment", "repository", "description"];

/// Creates the artifact, or updates the one already attached to the task `issue` with the same
/// kind and externalId / url.
async fn upsert_artifact(ex: &Exec<'_>, issue: &str, fields: &Map<String, Value>) -> Result<(&'static str, Value), String> {
    if issue.is_empty() {
        return Err("an artifact needs a task to attach to".into());
    }
    let existing = ex.call("list_task_artifacts", json!({ "idOrKey": issue })).await.map_err(|e| e.message())?;
    let kind = fields.get("kind").and_then(Value::as_str);
    let external = fields.get("externalId").and_then(Value::as_str);
    let url = fields.get("url").and_then(Value::as_str);
    let found = rows(&existing).into_iter().find(|x| {
        x["kind"].as_str() == kind && ((external.is_some() && x["externalId"].as_str() == external) || (url.is_some() && x["url"].as_str() == url))
    });
    if let Some(found) = found {
        let id = found["id"].as_str().unwrap_or("").to_string();
        let mut body = Map::new();
        body.insert("id".into(), json!(id));
        let allowed = ex.tool("update_artifact").map(|t| t.params.iter().map(|p| p.name.as_str()).collect::<HashSet<_>>()).unwrap_or_default();
        for (k, v) in fields {
            if allowed.contains(k.as_str()) {
                body.insert(k.clone(), v.clone());
            }
        }
        let updated = ex.call("update_artifact", Value::Object(body)).await.map_err(|e| e.message())?;
        return Ok(("updated", updated));
    }
    let mut body = Map::new();
    body.insert("issueId".into(), json!(issue));
    for (k, v) in fields {
        body.insert(k.clone(), v.clone());
    }
    let created = ex.call("create_artifact", Value::Object(body)).await.map_err(|e| e.message())?;
    Ok(("created", created))
}

fn artifact_summary(v: &Value) -> Value {
    pick(v, &["id", "kind", "title", "state", "ci", "review", "hasConflicts", "url", "externalId"])
}

async fn attach_artifact(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let issue = match text(a, "issue") {
        Some(i) => resolve(ex, i, Some(Kind::Issue), false).await?.id,
        None => return Err("pass issue (the task)".into()),
    };
    let mut fields = Map::new();
    for k in ARTIFACT_FIELDS {
        if let Some(v) = a.get(*k) {
            fields.insert((*k).into(), v.clone());
        }
    }
    let (action, artifact) = upsert_artifact(ex, &issue, &fields).await?;
    Ok(Outcome::ok(json!({ "action": action, "artifact": artifact_summary(&artifact) })))
}

// ───────────────────────────── report_progress ─────────────────────────────

async fn report_progress(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let has = |k: &str| a.get(k).is_some();
    if !(has("artifact") || has("issueStatus") || has("comment")) {
        return Err("nothing to report: pass artifact, issueStatus and/or comment".into());
    }
    if (has("artifact") || has("issueStatus") || has("comment")) && text(a, "issue").is_none() {
        return Err("artifact, issueStatus and comment need a task (`issue`)".into());
    }

    let issue = match text(a, "issue") {
        Some(i) => Some(resolve(ex, i, Some(Kind::Issue), false).await?),
        None => None,
    };

    let mut applied: Vec<String> = vec![];
    let mut failed: Vec<String> = vec![];

    let mut artifact_out = Value::Null;
    if let Some(Value::Object(art)) = a.get("artifact") {
        let owner = issue.as_ref().map(|i| i.id.clone()).unwrap_or_default();
        match upsert_artifact(ex, &owner, art).await {
            Ok((action, artifact)) => {
                applied.push(format!("artifact {action}"));
                artifact_out = artifact_summary(&artifact);
            }
            Err(e) => failed.push(format!("artifact: {e}")),
        }
    }

    if let (Some(status), Some(i)) = (text(a, "issueStatus"), &issue) {
        match ex.call("update_task", json!({ "idOrKey": i.id, "status": status })).await {
            Ok(_) => applied.push(format!("task status {status}")),
            Err(e) => failed.push(format!("task status: {}", e.message())),
        }
    }

    if let (Some(body), Some(i)) = (text(a, "comment"), &issue) {
        match ex.call("create_comment", json!({ "subject": i.subject(), "body": body })).await {
            Ok(_) => applied.push("comment added".into()),
            Err(e) => failed.push(format!("comment: {}", e.message())),
        }
    }

    let mut out = Map::new();
    out.insert("applied".into(), json!(applied));
    if !failed.is_empty() {
        out.insert("failed".into(), json!(failed));
        out.insert("note".into(), json!("Do not repeat the applied steps; fix and resend only the failed ones."));
    }
    if !artifact_out.is_null() {
        out.insert("artifact".into(), artifact_out);
    }
    Ok(Outcome::with(Value::Object(out), !failed.is_empty()))
}

// ───────────────────────────── thread records ─────────────────────────────

/// The refusal of a link: the task already works with another thread. It is an error result so the
/// agent stops and asks; nothing was changed.
fn already_linked(key: &str, current: Option<&str>, requested: Option<&str>, detail: Option<&str>) -> Outcome {
    let message = match current {
        Some(url) => format!("{key} already linked to {url}"),
        None => detail.map(str::to_string).unwrap_or_else(|| format!("{key} already links another thread")),
    };
    let mut out = json!({
        "linked": false,
        "code": work::THREAD_ALREADY_LINKED,
        "issue": key,
        "message": message,
        "hint": format!("A task has one thread. Ask the person; if they agree, create a subtask of {key} with create_task {{parentId, threadUrl}} and work there. Never replace the link."),
    });
    if let Some(url) = current {
        out["threadUrl"] = json!(url);
    }
    if let Some(url) = requested {
        out["requestedThreadUrl"] = json!(url);
    }
    Outcome::with(out, true)
}

/// Links the thread you work in to a task, unless the task already links a different one.
async fn link_thread(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let reference = text(a, "issue").ok_or("issue is required")?;
    let url = work::check_http_url("threadUrl", text(a, "threadUrl").ok_or("threadUrl is required")?)?;
    let issue = resolve(ex, reference, Some(Kind::Issue), true).await?;
    let key = issue.raw()["key"].as_str().unwrap_or(reference).to_string();
    match issue.raw()["threadUrl"].as_str() {
        Some(current) if current == url => {
            return Ok(Outcome::ok(json!({ "linked": true, "alreadyLinked": true, "issue": key, "threadUrl": url })));
        }
        Some(current) => return Ok(already_linked(&key, Some(current), Some(&url), None)),
        None => {}
    }
    match ex.call("update_task", json!({ "idOrKey": issue.id, "threadUrl": url })).await {
        Ok(_) => Ok(Outcome::ok(json!({ "linked": true, "issue": key, "threadUrl": url }))),
        // Somebody linked a thread between the read and the write.
        Err(StepError::Api { status: Some(409), message }) => {
            let current = ex.call("get_task", json!({ "idOrKey": issue.id })).await.ok().and_then(|t| t["threadUrl"].as_str().map(str::to_string));
            Ok(already_linked(&key, current.as_deref(), Some(&url), Some(&message)))
        }
        Err(e) => Err(e.message()),
    }
}

/// What `sync_thread` returns: the facts of the sync, not the whole record.
fn sync_result(reference: &str, reply: &Value) -> Value {
    let record = &reply["record"];
    let artifact = if reply["artifact"].is_object() { pick(&reply["artifact"], &["id", "kind", "title", "state", "url"]) } else { Value::Null };
    json!({
        "synced": true,
        "issue": reference,
        "linked": reply["linked"].as_bool().unwrap_or(false),
        "decisionsAdded": reply["decisionsAdded"].as_u64().unwrap_or(0),
        "files": record["files"].as_array().map_or(0, Vec::len),
        "syncCount": record["syncCount"],
        "threadUrl": record["threadUrl"],
        "artifact": artifact,
        "timeSuggestion": reply["timeSuggestion"],
        "note": "Time is only suggested: the person accepts it. The status stays theirs; do not change it.",
    })
}

/// Updates the record of the task's thread: summary, decisions, files, PR and active time.
async fn sync_thread(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let reference = text(a, "issue").ok_or("issue is required")?;
    let strings = |v: Option<&Value>| -> Vec<String> { v.and_then(Value::as_array).map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default() };
    let mut parts = work::SyncParts {
        summary: text(a, "summary").map(str::to_string),
        files: strings(a.get("files")),
        pull_request_url: text(a, "pullRequestUrl").map(str::to_string),
        active_minutes: a.get("activeMinutes").and_then(Value::as_i64),
        turns: a.get("turns").and_then(Value::as_i64),
        thread_url: text(a, "threadUrl").map(str::to_string),
        ..work::SyncParts::default()
    };
    for item in a.get("decisions").and_then(Value::as_array).into_iter().flatten() {
        let decision = item.as_object().ok_or("each decision is an object {text, paths?}")?;
        let said = text(decision, "text").ok_or("a decision needs its text")?;
        parts.decisions.push((said.to_string(), strings(decision.get("paths"))));
    }
    let mut body = work::sync_body(&parts)?;
    body["idOrKey"] = json!(reference);
    match ex.call("sync_thread", body).await {
        Ok(reply) => Ok(Outcome::ok(sync_result(reference, &reply))),
        Err(StepError::Api { status: Some(409), message }) => {
            let known = message.contains("already") || message.contains(work::THREAD_ALREADY_LINKED);
            if known { Ok(already_linked(reference, None, parts.thread_url.as_deref(), Some(&message))) } else { Err(message) }
        }
        Err(e) => Err(e.message()),
    }
}

/// Decisions recorded on tasks, newest first: by file path (equal, a directory prefix, or a glob match) or task.
async fn find_decisions(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let mut q = Map::new();
    let path = text(a, "path");
    if let Some(p) = path {
        q.insert("path".into(), json!(p.trim_start_matches("./")));
    }
    if let Some(i) = text(a, "issue") {
        q.insert("issue".into(), json!(i));
    }
    if let Some(n) = a.get("limit").and_then(Value::as_u64) {
        q.insert("limit".into(), json!(n.clamp(1, 200)));
    }
    let reply = ex.call("list_decisions", Value::Object(q)).await.map_err(|e| e.message())?;
    let list: Vec<Value> = rows(&reply).iter().map(decision_summary).collect();
    let mut out = json!({ "count": list.len(), "decisions": list });
    if out["count"] == 0 {
        out["hint"] = json!(if path.is_some() { "no recorded decision covers this path" } else { "no recorded decision" });
    } else {
        out["hint"] = json!("Follow them unless the person says otherwise; if one is wrong, tell the person instead of working around it.");
    }
    Ok(Outcome::ok(out))
}

/// Points suggested from similar finished tasks. A suggestion only: people decide the estimate.
async fn suggest_estimate(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let reference = text(a, "issue").ok_or("issue is required")?;
    let reply = ex.call("suggest_estimate", json!({ "idOrKey": reference })).await.map_err(|e| e.message())?;
    let mut out = if reply.is_object() { reply } else { json!({ "result": reply }) };
    out["hint"] = json!(if out["suggestion"].is_number() {
        "A suggestion only: tell the person. Set it with update_task {idOrKey, estimate} only if they agree."
    } else {
        "Too little history to suggest a size: leave the estimate to the person."
    });
    Ok(Outcome::ok(out))
}

// ───────────────────────────── add_comment ─────────────────────────────

async fn add_comment(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let on = text(a, "on").ok_or("on is required")?;
    let body = text(a, "body").ok_or("body is required")?;
    let hint = text(a, "type").and_then(Kind::parse);
    let target = resolve(ex, on, hint, false).await?;
    let created = ex.call("create_comment", json!({ "subject": target.subject(), "body": body })).await.map_err(|e| e.message())?;
    Ok(Outcome::ok(json!({ "commented": true, "on": target.subject(), "comment": pick(&created, &["id", "createdAt"]) })))
}

// ───────────────────────────── triage_tasks ─────────────────────────────

async fn triage_tasks(a: &Map<String, Value>, ex: &Exec<'_>) -> Res {
    let items = a.get("items").and_then(Value::as_array).ok_or("items is required")?;
    if items.is_empty() || items.len() > 25 {
        return Err("items must hold 1 to 25 tasks".into());
    }
    let mut results = vec![];
    let mut any_failed = false;
    for item in items {
        let Some(item) = item.as_object() else { continue };
        let reference = text(item, "issue").unwrap_or("");
        let mut applied: Vec<String> = vec![];
        let mut error: Option<String> = None;
        let issue = match resolve(ex, reference, Some(Kind::Issue), true).await {
            Ok(i) => i,
            Err(e) => {
                any_failed = true;
                results.push(json!({ "issue": reference, "ok": false, "error": e }));
                continue;
            }
        };
        let mut patch = Map::new();
        patch.insert("idOrKey".into(), json!(issue.id));
        for k in ["priority", "kind", "status", "labels", "assigneeId", "projectId", "estimate", "title"] {
            if let Some(v) = item.get(k) {
                patch.insert(k.into(), v.clone());
            }
        }
        if let Some(original) = text(item, "duplicateOf") {
            patch.insert("duplicateOfId".into(), json!(original));
        }
        if patch.len() > 1 {
            match ex.call("update_task", Value::Object(patch)).await {
                Ok(_) => applied.push("updated".into()),
                Err(e) => error = Some(format!("update: {}", e.message())),
            }
        }
        if error.is_none()
            && let Some(c) = text(item, "comment")
        {
            match ex.call("create_comment", json!({ "subject": issue.subject(), "body": c })).await {
                Ok(_) => applied.push("commented".into()),
                Err(e) => error = Some(format!("comment: {}", e.message())),
            }
        }
        let key = issue.raw()["key"].as_str().unwrap_or(reference).to_string();
        match error {
            None => results.push(json!({ "issue": key, "ok": true, "applied": applied })),
            Some(e) => {
                any_failed = true;
                results.push(json!({ "issue": key, "ok": false, "applied": applied, "error": e }));
            }
        }
    }
    Ok(Outcome::with(json!({ "results": results }), any_failed))
}

#[cfg(test)]
#[path = "composite_tests.rs"]
pub(crate) mod tests;
