use super::*;

async fn launch(root: &Path) -> (tokio::process::Child, u16) {
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let mut command = Command::new("node");
    command
        .arg(repo.join("packages/desktop/plugin-host/host.mjs"))
        .arg("--data-dir")
        .arg(root)
        .arg("--app-dir")
        .arg(&repo)
        .arg("--plugins-dir")
        .arg(root.join("plugins"))
        .args([
            "--host-version",
            "0.5.28",
            "--token",
            "isolated-e2e",
            "--secret",
            "isolated-panel",
            "--port",
            "0",
        ])
        .env("TRELLIS_DESKTOP_SECRETS_PIPE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .creation_flags(0x0800_0000);
    let mut child = command.spawn().unwrap();
    let port = serve(
        child.stdout.take().unwrap(),
        child.stdin.take().unwrap(),
        root.to_path_buf(),
    )
    .await
    .unwrap();
    (child, port)
}

async fn api(port: u16, method: reqwest::Method, route: &str, body: Value) -> Value {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(20))
        .build()
        .unwrap();
    let response = client
        .request(
            method,
            format!("http://127.0.0.1:{port}/s/isolated-panel/accounts-core{route}"),
        )
        .json(&body)
        .send()
        .await
        .unwrap();
    assert!(
        response.status().is_success(),
        "HTTP {} for {}",
        response.status(),
        route
    );
    response.json().await.unwrap()
}

async fn stop_host(child: &mut tokio::process::Child) {
    crate::agent::process::kill_process_tree(child.id()).await;
    let _ = child.wait().await;
}

#[tokio::test]
async fn real_host_password_restart_e2e() {
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let scope = repo.join(format!(".tmp-secrets-e2e-{}", uuid::Uuid::new_v4()));
    tokio::fs::create_dir_all(scope.join("plugins"))
        .await
        .unwrap();
    let config = json!({"version":1,"plugins":[{"id":"accounts-core","module":repo.join("plugins/accounts-core/index.js"),"enabled":true,"sort":10}]});
    tokio::fs::write(scope.join("plugins/plugins.json"), config.to_string())
        .await
        .unwrap();
    let (mut child, port) = launch(&scope).await;
    api(
        port,
        reqwest::Method::POST,
        "/accounts",
        json!({"id":"acc-e2e","username":"isolated-test"}),
    )
    .await;
    let password = "enc:v1:literal-test-password";
    assert_eq!(
        api(
            port,
            reqwest::Method::POST,
            "/accounts/password",
            json!({"id":"acc-e2e","password":password})
        )
        .await["ok"],
        true
    );
    let log = tokio::fs::read_to_string(scope.join("plugins/logs/accounts-core.log"))
        .await
        .unwrap();
    assert!(log.contains("账号密码已更新"));
    assert!(!log.contains(password));
    let stored = load(&scope).await.unwrap();
    assert_eq!(stored["refs"]["accounts-core/account-acc-e2e"], password);
    assert!(!tokio::fs::read_to_string(scope.join("secrets.dpapi"))
        .await
        .unwrap()
        .contains(password));
    let password = "updated-test-password";
    assert_eq!(
        api(
            port,
            reqwest::Method::POST,
            "/accounts/password",
            json!({"id":"acc-e2e","password":password})
        )
        .await["ok"],
        true
    );
    stop_host(&mut child).await;
    let (mut child, port) = launch(&scope).await;
    let accounts = api(port, reqwest::Method::GET, "/accounts", Value::Null).await;
    assert_eq!(accounts["accounts"][0]["hasPassword"], true);
    assert_eq!(
        load(&scope).await.unwrap()["refs"]["accounts-core/account-acc-e2e"],
        password
    );
    assert_eq!(
        api(
            port,
            reqwest::Method::DELETE,
            "/accounts/password",
            json!({"id":"acc-e2e"})
        )
        .await["ok"],
        true
    );
    stop_host(&mut child).await;
    let (mut child, port) = launch(&scope).await;
    assert_eq!(
        api(port, reqwest::Method::GET, "/accounts", Value::Null).await["accounts"][0]
            ["hasPassword"],
        false
    );
    assert!(!scope.join("secrets.json").exists());
    stop_host(&mut child).await;
    tokio::fs::remove_dir_all(&scope).await.unwrap();
    println!("E2E PASS: HTTP save + log + DPAPI -> restart -> read -> delete -> restart -> absent");
}
