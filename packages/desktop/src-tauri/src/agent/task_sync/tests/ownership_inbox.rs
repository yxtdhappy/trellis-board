use super::support::*;
use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn mock_inbox_server(
    statuses: Vec<u16>,
) -> (String, Arc<Mutex<Vec<Value>>>, tokio::task::JoinHandle<()>) {
    mock_inbox_server_with_ownership(statuses, None).await
}

async fn mock_inbox_server_with_ownership(
    statuses: Vec<u16>,
    ownership_response: Option<Value>,
) -> (String, Arc<Mutex<Vec<Value>>>, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind inbox server");
    let address = listener.local_addr().expect("inbox address");
    let bodies = Arc::new(Mutex::new(Vec::new()));
    let captured = bodies.clone();
    let statuses = Arc::new(statuses);
    let response_index = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let ownership_response = Arc::new(ownership_response);
    let server = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            let bodies = captured.clone();
            let statuses = statuses.clone();
            let response_index = response_index.clone();
            let ownership_response = ownership_response.clone();
            tokio::spawn(async move {
                let mut request = Vec::new();
                let mut chunk = [0u8; 4096];
                let header_end = loop {
                    if let Some(index) = request.windows(4).position(|window| window == b"\r\n\r\n")
                    {
                        break index;
                    }
                    let read = socket.read(&mut chunk).await.unwrap_or(0);
                    if read == 0 {
                        return;
                    }
                    request.extend_from_slice(&chunk[..read]);
                };
                let header = String::from_utf8_lossy(&request[..header_end]).into_owned();
                let mut request_line = header.lines().next().unwrap_or("").split_whitespace();
                let method = request_line.next().unwrap_or("");
                let path = request_line.next().unwrap_or("");
                let content_length = header
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap_or(0);
                while request.len() < header_end + 4 + content_length {
                    let read = socket.read(&mut chunk).await.unwrap_or(0);
                    if read == 0 {
                        return;
                    }
                    request.extend_from_slice(&chunk[..read]);
                }
                let body_start = header_end + 4;
                let body = serde_json::from_slice::<Value>(
                    &request[body_start..body_start + content_length],
                )
                .unwrap_or(Value::Null);
                bodies.lock().await.push(body);
                if method == "POST" && path.ends_with("/task-ownership") {
                    let payload = ownership_response
                        .as_ref()
                        .as_ref()
                        .cloned()
                        .unwrap_or_else(|| json!({ "projectTaskSpaces": [], "tasks": [] }));
                    let payload = serde_json::to_vec(&payload).expect("ownership response json");
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        payload.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.write_all(&payload).await;
                    return;
                }
                let index = response_index.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let status = statuses
                    .get(index)
                    .copied()
                    .or_else(|| statuses.last().copied())
                    .unwrap_or(200);
                let reason = match status {
                    500 => "Internal Server Error",
                    _ => "OK",
                };
                let payload = if status == 200 {
                    json!({ "ok": true })
                } else {
                    json!({ "code": "TEST_FAILURE" })
                };
                let payload = serde_json::to_vec(&payload).expect("response json");
                let response = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.write_all(&payload).await;
            });
        }
    });
    (format!("http://{address}"), bodies, server)
}

async fn inbox_fixture(
    prefix: &str,
    statuses: Vec<u16>,
) -> (
    PathBuf,
    Arc<ConfigStore>,
    Arc<TaskSync>,
    AgentBinding,
    Arc<Mutex<Vec<Value>>>,
    tokio::task::JoinHandle<()>,
) {
    inbox_fixture_with_ownership(prefix, statuses, None).await
}

async fn inbox_fixture_with_ownership(
    prefix: &str,
    statuses: Vec<u16>,
    ownership_response: Option<Value>,
) -> (
    PathBuf,
    Arc<ConfigStore>,
    Arc<TaskSync>,
    AgentBinding,
    Arc<Mutex<Vec<Value>>>,
    tokio::task::JoinHandle<()>,
) {
    let (root, store, sync, binding, bodies, server, _events) =
        inbox_fixture_capturing_events(prefix, statuses, ownership_response).await;
    (root, store, sync, binding, bodies, server)
}

async fn inbox_fixture_capturing_events(
    prefix: &str,
    statuses: Vec<u16>,
    ownership_response: Option<Value>,
) -> (
    PathBuf,
    Arc<ConfigStore>,
    Arc<TaskSync>,
    AgentBinding,
    Arc<Mutex<Vec<Value>>>,
    tokio::task::JoinHandle<()>,
    Arc<std::sync::Mutex<Vec<Value>>>,
) {
    let (root, store, _sync, binding) = test_task_sync_fixture(prefix).await;
    let repo = Path::new(&binding.repo_path);
    init_git_repo(repo);
    tokio::fs::write(repo.join("README.md"), "fixture\n")
        .await
        .expect("readme");
    run_git(repo, &["add", "README.md"]);
    run_git(repo, &["commit", "--no-verify", "-m", "fixture"]);
    store
        .save_config(test_config(binding.clone()))
        .await
        .expect("config");
    let (server_url, bodies, server) =
        mock_inbox_server_with_ownership(statuses, ownership_response).await;
    let api = Arc::new(ApiClient::new(&server_url, None, None).expect("api"));
    let events = Arc::new(std::sync::Mutex::new(Vec::new()));
    let captured_events = events.clone();
    let sync = Arc::new(TaskSync::new(
        store.clone(),
        api,
        Arc::new(move |event| captured_events.lock().expect("events").push(event)),
    ));
    sync.set_bindings(vec![binding.clone()]).await;
    (root, store, sync, binding, bodies, server, events)
}

async fn write_raw_task_json(repo: &Path, task_dir: &str, content: &str) {
    let directory = repo.join(task_dir);
    tokio::fs::create_dir_all(&directory)
        .await
        .expect("task directory");
    tokio::fs::write(directory.join("task.json"), content)
        .await
        .expect("task json");
}

async fn install_set_branch_script(repo: &Path) {
    let scripts = repo.join(".trellis").join("scripts");
    tokio::fs::create_dir_all(&scripts)
        .await
        .expect("scripts directory");
    tokio::fs::write(
        scripts.join("task.py"),
        r#"import json
import sys
from pathlib import Path

path = Path(sys.argv[2]) / "task.json"
task = json.loads(path.read_text(encoding="utf-8"))
task["branch"] = sys.argv[3]
path.write_text(json.dumps(task, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
"#,
    )
    .await
    .expect("task.py");
}

async fn write_ownership_cursor(
    store: &ConfigStore,
    ownership_pending: Value,
    pending_rejected: Value,
) {
    store
        .write_json(
            &store.paths.task_cursors_file,
            &json!({
                "version": CURSOR_VERSION,
                "taskSpaces": {
                    "space-1": {
                        "ownershipPending": ownership_pending,
                        "pendingRejected": pending_rejected,
                    }
                }
            }),
        )
        .await
        .expect("ownership cursor");
}

fn pending_fingerprint() -> String {
    "a".repeat(64)
}

fn rejection() -> Value {
    json!({
        "batchId": "batch-1",
        "clientSequence": 1,
        "reason": "TASK_OWNERSHIP_REQUIRED",
        "createdAt": "2026-11-18T00:00:00.000Z",
        "blockedAt": "2026-11-18T00:00:01.000Z",
    })
}

#[tokio::test]
async fn in_progress_empty_branch_uses_checked_out_binding_branch() {
    let (root, _store, sync, binding, _bodies, server) = inbox_fixture_with_ownership(
        "ownership-in-progress-fallback",
        vec![200],
        Some(json!({
            "projectTaskSpaces": [
                { "taskSpaceId": "space-1", "branchName": "main" },
                { "taskSpaceId": "space-2", "branchName": "dev" }
            ],
            "tasks": []
        })),
    )
    .await;
    let repo = Path::new(&binding.repo_path);
    let task_dir = ".trellis/tasks/in-progress";
    write_raw_task_json(
        repo,
        task_dir,
        "{\"id\":\"in-progress\",\"branch\":null,\"status\":\"in_progress\"}\n",
    )
    .await;
    install_set_branch_script(repo).await;

    let groups = sync
        .local_groups(&binding, None)
        .await
        .expect("local groups");
    let resolution = sync
        .resolve_task_ownership(&binding, &groups)
        .await
        .expect("current branch fallback");

    assert!(resolution.syncable.contains_key(task_dir));
    let task: Value = serde_json::from_str(
        &tokio::fs::read_to_string(repo.join(task_dir).join("task.json"))
            .await
            .expect("task json"),
    )
    .expect("valid task json");
    assert_eq!(task["branch"], json!("main"));
    assert_eq!(task["status"], json!("in_progress"));

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn planning_empty_branch_remains_pending_ownership() {
    let (root, _store, sync, binding, _bodies, server, events) = inbox_fixture_capturing_events(
        "ownership-planning-no-fallback",
        vec![200],
        Some(json!({
            "projectTaskSpaces": [
                { "taskSpaceId": "space-1", "branchName": "main" },
                { "taskSpaceId": "space-2", "branchName": "dev" }
            ],
            "tasks": []
        })),
    )
    .await;
    let repo = Path::new(&binding.repo_path);
    let task_dir = ".trellis/tasks/planning";
    write_raw_task_json(
        repo,
        task_dir,
        "{\"id\":\"planning\",\"branch\":null,\"status\":\"planning\"}\n",
    )
    .await;

    let groups = sync
        .local_groups(&binding, None)
        .await
        .expect("local groups");
    let resolution = sync
        .resolve_task_ownership(&binding, &groups)
        .await
        .expect("ownership resolution");

    assert_eq!(resolution.reviews.len(), 1);
    assert_eq!(resolution.reviews[0].reason, "TASK_OWNERSHIP_REQUIRED");
    let task: Value = serde_json::from_str(
        &tokio::fs::read_to_string(repo.join(task_dir).join("task.json"))
            .await
            .expect("task json"),
    )
    .expect("valid task json");
    assert!(task["branch"].is_null());
    let cursor = sync.read_cursor(&binding.task_space_id).await;
    assert!(cursor.ownership_pending.contains_key(task_dir));
    let events = events.lock().expect("events");
    assert!(
        !events
            .iter()
            .any(|event| event["type"] == json!("task_ownership_review")),
        "服务端无 claim 的 planning 任务不得弹实时归属确认窗: {events:?}"
    );

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn conflicting_claims_still_emit_ownership_review() {
    let (root, _store, sync, binding, _bodies, server, events) = inbox_fixture_capturing_events(
        "ownership-conflicting-claims",
        vec![200],
        Some(json!({
            "projectTaskSpaces": [
                { "taskSpaceId": "space-1", "branchName": "main" },
                { "taskSpaceId": "space-2", "branchName": "dev" }
            ],
            "tasks": [{
                "taskId": "conflicted",
                "claims": [
                    { "taskSpaceId": "space-1", "branchName": "main", "taskBranch": "main" },
                    { "taskSpaceId": "space-2", "branchName": "dev", "taskBranch": "dev" }
                ]
            }]
        })),
    )
    .await;
    let repo = Path::new(&binding.repo_path);
    let task_dir = ".trellis/tasks/conflicted";
    write_raw_task_json(
        repo,
        task_dir,
        "{\"id\":\"conflicted\",\"branch\":null,\"status\":\"planning\"}\n",
    )
    .await;

    let groups = sync
        .local_groups(&binding, None)
        .await
        .expect("local groups");
    let resolution = sync
        .resolve_task_ownership(&binding, &groups)
        .await
        .expect("ownership resolution");

    assert_eq!(resolution.reviews.len(), 1);
    assert!(!resolution.reviews[0].silent);
    let events = events.lock().expect("events");
    let review_events: Vec<&Value> = events
        .iter()
        .filter(|event| event["type"] == json!("task_ownership_review"))
        .collect();
    assert_eq!(review_events.len(), 1, "冲突 claim 必须弹窗: {events:?}");
    assert_eq!(review_events[0]["items"][0]["taskDir"], json!(task_dir));

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn existing_other_branch_claim_wins_over_current_branch_fallback() {
    let (root, _store, sync, binding, _bodies, server) = inbox_fixture_with_ownership(
        "ownership-claim-before-fallback",
        vec![200],
        Some(json!({
            "projectTaskSpaces": [
                { "taskSpaceId": "space-1", "branchName": "main" },
                { "taskSpaceId": "space-2", "branchName": "dev" }
            ],
            "tasks": [{
                "taskId": "claimed",
                "claims": [{
                    "taskSpaceId": "space-2",
                    "branchName": "dev",
                    "taskBranch": "dev"
                }]
            }]
        })),
    )
    .await;
    let repo = Path::new(&binding.repo_path);
    let task_dir = ".trellis/tasks/claimed";
    write_raw_task_json(
        repo,
        task_dir,
        "{\"id\":\"claimed\",\"branch\":null,\"status\":\"in_progress\"}\n",
    )
    .await;
    install_set_branch_script(repo).await;

    let groups = sync
        .local_groups(&binding, None)
        .await
        .expect("local groups");
    let resolution = sync
        .resolve_task_ownership(&binding, &groups)
        .await
        .expect("claim resolution");

    assert!(!resolution.syncable.contains_key(task_dir));
    assert_eq!(resolution.paused.len(), 1);
    let task: Value = serde_json::from_str(
        &tokio::fs::read_to_string(repo.join(task_dir).join("task.json"))
            .await
            .expect("task json"),
    )
    .expect("valid task json");
    assert_eq!(task["branch"], json!("dev"));

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn current_branch_fallback_requires_real_binding_branch() {
    let (root, _store, sync, mut binding, _bodies, server) = inbox_fixture_with_ownership(
        "ownership-branch-guard-before-fallback",
        vec![200],
        Some(json!({
            "projectTaskSpaces": [
                { "taskSpaceId": "space-1", "branchName": "main" },
                { "taskSpaceId": "space-2", "branchName": "dev" }
            ],
            "tasks": []
        })),
    )
    .await;
    let repo = Path::new(&binding.repo_path);
    let task_dir = ".trellis/tasks/guarded";
    write_raw_task_json(
        repo,
        task_dir,
        "{\"id\":\"guarded\",\"branch\":null,\"status\":\"in_progress\"}\n",
    )
    .await;
    binding.branch_name = "dev".to_string();
    let groups = sync
        .local_groups(&binding, None)
        .await
        .expect("local groups");

    let error = match sync.resolve_task_ownership(&binding, &groups).await {
        Ok(_) => panic!("real branch must match binding before fallback"),
        Err(error) => error,
    };

    assert_eq!(error.code, code::BRANCH_MISMATCH);
    let task: Value = serde_json::from_str(
        &tokio::fs::read_to_string(repo.join(task_dir).join("task.json"))
            .await
            .expect("task json"),
    )
    .expect("valid task json");
    assert!(task["branch"].is_null());

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn assign_ownership_ignores_invalid_utf8_in_sibling_task_dir() {
    let (root, _store, sync, binding, _bodies, server) =
        inbox_fixture("ownership-assign-sibling", vec![200]).await;
    let repo = Path::new(&binding.repo_path);
    write_task_json(repo, ".trellis/tasks/target", "target", "").await;
    tokio::fs::write(repo.join(".trellis/tasks/target/prd.md"), "# target\n")
        .await
        .expect("target prd");
    let sibling = repo.join(".trellis/tasks/sibling");
    tokio::fs::create_dir_all(&sibling).await.expect("sibling");
    tokio::fs::write(sibling.join("prd.md"), [0xff_u8, 0xfe])
        .await
        .expect("invalid sibling prd");

    let full_scan = read_local_task_snapshot_files(repo, None)
        .await
        .expect_err("full scan must fail on sibling");
    assert!(
        full_scan.message.contains(".trellis/tasks/sibling/prd.md"),
        "full scan message should include relative path: {}",
        full_scan.message
    );

    let result = sync
        .set_task_ownership(
            "space-1",
            json!([{ "taskDir": ".trellis/tasks/target", "action": "defer" }]),
        )
        .await
        .expect("targeted ownership ignores sibling");
    assert_eq!(result["deferredCount"], 1);
    assert_eq!(result["appliedCount"], 0);

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn assign_ownership_reports_target_invalid_utf8_path() {
    let (root, _store, sync, binding, _bodies, server) =
        inbox_fixture("ownership-assign-target", vec![200]).await;
    let repo = Path::new(&binding.repo_path);
    write_task_json(repo, ".trellis/tasks/target", "target", "").await;
    tokio::fs::write(repo.join(".trellis/tasks/target/prd.md"), [0xff_u8, 0xfe])
        .await
        .expect("invalid target prd");

    let error = sync
        .set_task_ownership(
            "space-1",
            json!([{ "taskDir": ".trellis/tasks/target", "action": "defer" }]),
        )
        .await
        .expect_err("target invalid utf8 must fail");
    assert_eq!(error.code, code::INVALID_RESPONSE);
    assert!(
        error.message.contains(".trellis/tasks/target/prd.md"),
        "message should include relative path: {}",
        error.message
    );

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn cleanup_deleted_ownership_uses_task_dir_and_clears_both_ledgers() {
    let (root, store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-cleanup", vec![200]).await;
    let repo = Path::new(&binding.repo_path);
    let existing = ".trellis/tasks/existing";
    let missing = ".trellis/tasks/missing";
    write_task_json(repo, existing, "existing", "main").await;
    write_ownership_cursor(
        &store,
        json!({
            existing: {
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            },
            missing: {
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            },
        }),
        json!({ missing: rejection() }),
    )
    .await;

    let removed = sync
        .cleanup_missing_ownership_inbox(&binding, None)
        .await
        .expect("cleanup");
    assert_eq!(removed, vec![missing.to_string()]);
    let sent = bodies.lock().await.clone();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["deletes"], json!([{ "taskDir": missing }]));
    let cursor = sync.read_cursor("space-1").await;
    assert!(!cursor.ownership_pending.contains_key(missing));
    assert!(!cursor.pending_rejected.contains_key(missing));
    assert!(cursor.ownership_pending.contains_key(existing));

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn cleanup_deleted_ownership_preserves_ledgers_on_server_failure() {
    let (root, store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-cleanup-500", vec![500]).await;
    let missing = ".trellis/tasks/missing";
    write_ownership_cursor(
        &store,
        json!({
            missing: {
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            },
        }),
        json!({ missing: rejection() }),
    )
    .await;

    let error = sync
        .cleanup_missing_ownership_inbox(&binding, None)
        .await
        .expect_err("server failure must be visible");
    assert_eq!(error.status, Some(500));
    assert_eq!(bodies.lock().await.len(), 1);
    let cursor = sync.read_cursor("space-1").await;
    assert!(cursor.ownership_pending.contains_key(missing));
    assert!(cursor.pending_rejected.contains_key(missing));

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn cleanup_deleted_ownership_fails_closed_without_tasks_root() {
    let (root, store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-cleanup-root", vec![200]).await;
    let missing = ".trellis/tasks/missing";
    write_ownership_cursor(
        &store,
        json!({
            missing: {
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            },
        }),
        json!({ missing: rejection() }),
    )
    .await;
    tokio::fs::remove_dir_all(Path::new(&binding.repo_path).join(".trellis/tasks"))
        .await
        .expect("remove tasks root");

    let error = sync
        .cleanup_missing_ownership_inbox(&binding, None)
        .await
        .expect_err("missing root must fail closed");
    assert_eq!(error.code, code::MISSING_TRELLIS);
    assert!(bodies.lock().await.is_empty());
    let cursor = sync.read_cursor("space-1").await;
    assert!(cursor.ownership_pending.contains_key(missing));
    assert!(cursor.pending_rejected.contains_key(missing));

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn cleanup_deleted_ownership_clears_ledger_against_old_server() {
    let (root, store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-cleanup-404", vec![404]).await;
    let missing = ".trellis/tasks/missing";
    write_ownership_cursor(
        &store,
        json!({
            missing: {
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            },
        }),
        json!({ missing: rejection() }),
    )
    .await;

    let removed = sync
        .cleanup_missing_ownership_inbox(&binding, None)
        .await
        .expect("old server cleanup");
    assert_eq!(removed, vec![missing.to_string()]);
    assert_eq!(bodies.lock().await.len(), 1);
    let cursor = sync.read_cursor("space-1").await;
    assert!(!cursor.ownership_pending.contains_key(missing));
    assert!(!cursor.pending_rejected.contains_key(missing));

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn ownership_inbox_upsert_reports_assignee_and_omits_unknown_owner() {
    let (root, store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-assignee", vec![200]).await;
    let owned = ".trellis/tasks/owned";
    let unowned = ".trellis/tasks/unowned";
    write_ownership_cursor(
        &store,
        json!({
            owned: {
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            },
            unowned: {
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            },
        }),
        json!({}),
    )
    .await;
    let groups = vec![
        task_group(
            "owned",
            owned,
            &[(
                "task.json",
                "{\"id\":\"owned\",\"branch\":null,\"assignee\":\"yuhaojie\"}\n",
            )],
        ),
        task_group(
            "unowned",
            unowned,
            &[("task.json", "{\"id\":\"unowned\",\"branch\":null}\n")],
        ),
    ];

    sync.sync_ownership_inbox(&binding, &BTreeSet::new(), &groups)
        .await;

    let sent = bodies.lock().await.clone();
    assert_eq!(sent.len(), 1);
    let upserts = sent[0]["upserts"].as_array().expect("upserts");
    assert_eq!(upserts.len(), 2);
    let owned_upsert = upserts
        .iter()
        .find(|item| item["taskDir"].as_str() == Some(owned))
        .expect("owned upsert");
    assert_eq!(owned_upsert["assigneeDevId"], json!("yuhaojie"));
    let unowned_upsert = upserts
        .iter()
        .find(|item| item["taskDir"].as_str() == Some(unowned))
        .expect("unowned upsert");
    assert!(unowned_upsert.get("assigneeDevId").is_none());

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn missing_local_group_never_guesses_ownership_delete() {
    let (root, _store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-no-guess", vec![200]).await;
    let missing = ".trellis/tasks/missing";
    let previous = BTreeSet::from([missing.to_string()]);

    sync.sync_ownership_inbox(&binding, &previous, &[]).await;

    assert!(bodies.lock().await.is_empty());
    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn resolved_ownership_delete_contains_only_task_dir() {
    let (root, store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-resolved", vec![200]).await;
    let task_dir = ".trellis/tasks/resolved";
    let task_json = "{\"id\":\"server-id\",\"branch\":\"main\"}\n";
    write_task_json(Path::new(&binding.repo_path), task_dir, "server-id", "main").await;
    write_ownership_cursor(
        &store,
        json!({
            task_dir: {
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            },
        }),
        json!({}),
    )
    .await;
    let previous = BTreeSet::from([task_dir.to_string()]);
    let groups = vec![task_group(
        "server-id",
        task_dir,
        &[("task.json", task_json)],
    )];
    store
        .write_json(
            &store.paths.task_cursors_file,
            &json!({
                "version": CURSOR_VERSION,
                "taskSpaces": { "space-1": {} }
            }),
        )
        .await
        .expect("resolved cursor");

    sync.sync_ownership_inbox(&binding, &previous, &groups)
        .await;

    let sent = bodies.lock().await.clone();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["deletes"], json!([{ "taskDir": task_dir }]));
    assert!(sent[0]["deletes"][0].get("taskId").is_none());

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn cleanup_deleted_ownership_batches_before_clearing_ledgers() {
    let (root, store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-cleanup-batch", vec![200, 200]).await;
    let mut ownership = serde_json::Map::new();
    for index in 0..=OWNERSHIP_INBOX_MAX_CHANGES {
        ownership.insert(
            format!(".trellis/tasks/missing-{index}"),
            json!({
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            }),
        );
    }
    write_ownership_cursor(&store, Value::Object(ownership), json!({})).await;

    let removed = sync
        .cleanup_missing_ownership_inbox(&binding, None)
        .await
        .expect("batched cleanup");
    assert_eq!(removed.len(), OWNERSHIP_INBOX_MAX_CHANGES + 1);
    let sent = bodies.lock().await.clone();
    assert_eq!(sent.len(), 2);
    assert_eq!(
        sent[0]["deletes"].as_array().map(Vec::len),
        Some(OWNERSHIP_INBOX_MAX_CHANGES)
    );
    assert_eq!(sent[1]["deletes"].as_array().map(Vec::len), Some(1));
    assert!(sync
        .read_cursor("space-1")
        .await
        .ownership_pending
        .is_empty());

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn cleanup_deleted_ownership_keeps_all_ledgers_after_partial_batch_failure() {
    let (root, store, sync, binding, bodies, server) =
        inbox_fixture("ownership-inbox-cleanup-partial", vec![200, 500]).await;
    let mut ownership = serde_json::Map::new();
    for index in 0..=OWNERSHIP_INBOX_MAX_CHANGES {
        ownership.insert(
            format!(".trellis/tasks/missing-{index}"),
            json!({
                "fingerprint": pending_fingerprint(),
                "reason": "TASK_OWNERSHIP_REQUIRED",
            }),
        );
    }
    write_ownership_cursor(&store, Value::Object(ownership), json!({})).await;

    let error = sync
        .cleanup_missing_ownership_inbox(&binding, None)
        .await
        .expect_err("partial batch failure must be visible");
    assert_eq!(error.status, Some(500));
    assert_eq!(bodies.lock().await.len(), 2);
    assert_eq!(
        sync.read_cursor("space-1").await.ownership_pending.len(),
        OWNERSHIP_INBOX_MAX_CHANGES + 1
    );

    server.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}

#[tokio::test]
async fn reopen_conflicts_restores_title_with_fallbacks() {
    let (root, store, _sync, binding) = test_task_sync_fixture("reopen-conflict-title").await;
    let task_dir = ".trellis/tasks/11-25-title";
    let task_json = "{\"id\":\"task-title\",\"title\":\"本地还原标题\",\"branch\":\"main\"}\n";

    // 1. 服务端有 taskTitle 时优先使用服务端标题
    let (url_1, _, _, server_1) = mock_api_server(json!({
        "revision": 1,
        "conflicts": [{
            "id": "c-1",
            "taskId": "task-title",
            "taskTitle": "服务端冲突标题",
            "taskDir": task_dir,
            "files": []
        }],
        "files": [{
            "path": format!("{task_dir}/task.json"),
            "content": task_json,
            "sha256": snapshot_sha256(task_json),
        }]
    }))
    .await;
    let events_1 = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink_1_events = events_1.clone();
    let sync_1 = TaskSync::new(
        store.clone(),
        Arc::new(ApiClient::new(&url_1, None, None).expect("api")),
        Arc::new(move |value| sink_1_events.lock().expect("events").push(value)),
    );
    sync_1.set_bindings(vec![binding.clone()]).await;
    let event_1 = sync_1
        .reopen_conflicts("space-1")
        .await
        .expect("reopen 1")
        .expect("event 1");
    assert_eq!(event_1["conflict"]["taskTitle"], json!("服务端冲突标题"));
    server_1.abort();

    // 2. 旧服务端未返回 taskTitle 时，从目录文件的 task.json 提取 title
    let (url_2, _, _, server_2) = mock_api_server(json!({
        "revision": 1,
        "conflicts": [{
            "id": "c-2",
            "taskId": "task-title",
            "taskDir": task_dir,
            "files": []
        }],
        "files": [{
            "path": format!("{task_dir}/task.json"),
            "content": task_json,
            "sha256": snapshot_sha256(task_json),
        }]
    }))
    .await;
    let events_2 = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink_2_events = events_2.clone();
    let sync_2 = TaskSync::new(
        store.clone(),
        Arc::new(ApiClient::new(&url_2, None, None).expect("api")),
        Arc::new(move |value| sink_2_events.lock().expect("events").push(value)),
    );
    sync_2.set_bindings(vec![binding.clone()]).await;
    let event_2 = sync_2
        .reopen_conflicts("space-1")
        .await
        .expect("reopen 2")
        .expect("event 2");
    assert_eq!(event_2["conflict"]["taskTitle"], json!("本地还原标题"));
    server_2.abort();

    // 3. task.json 无 title 时依次回退 taskId 与 taskDir
    let no_title_json = "{\"id\":\"task-title\",\"branch\":\"main\"}\n";
    let (url_3, _, _, server_3) = mock_api_server(json!({
        "revision": 1,
        "conflicts": [{
            "id": "c-3",
            "taskId": "task-fallback-id",
            "taskDir": task_dir,
            "files": []
        }],
        "files": [{
            "path": format!("{task_dir}/task.json"),
            "content": no_title_json,
            "sha256": snapshot_sha256(no_title_json),
        }]
    }))
    .await;
    let events_3 = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink_3_events = events_3.clone();
    let sync_3 = TaskSync::new(
        store,
        Arc::new(ApiClient::new(&url_3, None, None).expect("api")),
        Arc::new(move |value| sink_3_events.lock().expect("events").push(value)),
    );
    sync_3.set_bindings(vec![binding]).await;
    let event_3 = sync_3
        .reopen_conflicts("space-1")
        .await
        .expect("reopen 3")
        .expect("event 3");
    assert_eq!(event_3["conflict"]["taskTitle"], json!("task-fallback-id"));
    let _ = (events_1, events_2, events_3);
    server_3.abort();
    let _ = tokio::fs::remove_dir_all(root).await;
}
