use super::*;
use tokio::io::AsyncWriteExt;

pub(super) async fn load(scope: &Path) -> Result<Value, String> {
    let raw = match tokio::fs::read(scope.join("secrets.dpapi")).await {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(_) => return Err("无法读取桌面凭据".into()),
    };
    let record: Value = serde_json::from_slice(&raw).map_err(|_| "桌面凭据格式无效")?;
    if record["schemaVersion"].as_u64() != Some(SECRETS_SCHEMA_VERSION as u64)
        || record["algorithm"].as_str() != Some(SECRETS_ALGORITHM)
    {
        return Err("桌面凭据格式无效".into());
    }
    let ciphertext = base64::engine::general_purpose::STANDARD
        .decode(record["ciphertext"].as_str().ok_or("桌面凭据格式无效")?)
        .map_err(|_| "桌面凭据格式无效")?;
    let plaintext = dpapi_unprotect(&ciphertext).map_err(|_| "桌面凭据解密失败")?;
    let document: Value = serde_json::from_slice(&plaintext).map_err(|_| "桌面凭据格式无效")?;
    validate(&document)?;
    Ok(document)
}

fn validate(document: &Value) -> Result<(), String> {
    let refs = document["refs"].as_object().ok_or("桌面凭据格式无效")?;
    if document["version"].as_u64() != Some(1)
        || refs.iter().any(|(key, value)| {
            let parts: Vec<_> = key.split('/').collect();
            parts.len() != 2
                || parts.iter().any(|part| {
                    part.is_empty()
                        || !part
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                })
                || value.as_str().is_none_or(str::is_empty)
        })
    {
        return Err("桌面凭据格式无效".into());
    }
    Ok(())
}

pub(super) async fn save(scope: &Path, document: &Value, expected: &Value) -> Result<(), String> {
    static WRITE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = WRITE_LOCK.lock().await;
    if !cfg!(windows) {
        return Err("桌面凭据需要 Windows DPAPI".into());
    }
    validate(document)?;
    // 损坏的持久文件不能由一次保存静默覆盖。
    if &load(scope).await? != expected {
        return Err("桌面凭据已变更，请重试".into());
    }
    let payload = serde_json::to_vec(document).map_err(|_| "桌面凭据格式无效")?;
    let record = protect_secrets(&payload).map_err(|_| "桌面凭据加密失败")?;
    let bytes = serde_json::to_vec(&record).map_err(|_| "桌面凭据格式无效")?;
    ConfigStore::new(scope.to_path_buf())
        .write_atomic(&scope.join("secrets.dpapi"), &bytes)
        .await
        .map_err(|_| "桌面凭据保存失败".to_string())
}

pub(super) async fn serve(
    stdout: tokio::process::ChildStdout,
    mut stdin: tokio::process::ChildStdin,
    scope: PathBuf,
) -> Result<u16, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let mut sender = Some(sender);
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            match value["event"].as_str() {
                Some("ready") => {
                    if let Some(port) = value["port"]
                        .as_u64()
                        .filter(|p| *p > 0 && *p <= u16::MAX as u64)
                    {
                        if let Some(sender) = sender.take() {
                            let _ = sender.send(port as u16);
                        }
                    }
                }
                Some("secrets") => {
                    if value["id"].as_u64().is_none() {
                        continue;
                    }
                    let result = match value["operation"].as_str() {
                        Some("load") => load(&scope).await,
                        Some("save") => save(&scope, &value["document"], &value["expected"])
                            .await
                            .map(|_| Value::Bool(true)),
                        _ => Err("未知凭据操作".into()),
                    };
                    let reply = match result {
                        Ok(result) => {
                            json!({"event":"secrets-result", "id":value["id"], "value":result})
                        }
                        Err(_) => {
                            json!({"event":"secrets-result", "id":value["id"], "error":"桌面凭据操作失败"})
                        }
                    };
                    if stdin
                        .write_all(format!("{reply}\n").as_bytes())
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                _ => {}
            }
        }
    });
    tokio::time::timeout(READY_TIMEOUT, receiver)
        .await
        .map_err(|_| "插件宿主启动超时".to_string())?
        .map_err(|_| "插件宿主未返回就绪端口".to_string())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn persistent_password_survives_reload_and_delete() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join(format!(".tmp-secrets-{}", uuid::Uuid::new_v4()));
        let result = async {
            assert!(load(&root).await.unwrap().is_null());
            let first = json!({"version":1,"refs":{"accounts-core/a":"test-password"}});
            save(&root, &first, &Value::Null).await.unwrap();
            assert_eq!(load(&root).await.unwrap(), first);
            assert!(save(&root, &json!({"version":1,"refs":{}}), &Value::Null)
                .await
                .is_err());
            let raw = tokio::fs::read_to_string(root.join("secrets.dpapi"))
                .await
                .unwrap();
            assert!(!raw.contains("test-password"));
            let empty = json!({"version":1,"refs":{}});
            save(&root, &empty, &first).await.unwrap();
            assert_eq!(load(&root).await.unwrap(), empty);
            let null_record = protect_secrets(b"null").unwrap();
            tokio::fs::write(root.join("secrets.dpapi"), null_record.to_string())
                .await
                .unwrap();
            assert!(load(&root).await.is_err());
            assert!(save(&root, &first, &Value::Null).await.is_err());
            assert_eq!(
                tokio::fs::read_to_string(root.join("secrets.dpapi"))
                    .await
                    .unwrap(),
                null_record.to_string()
            );
            tokio::fs::write(root.join("secrets.dpapi"), b"corrupt")
                .await
                .unwrap();
            assert!(save(&root, &first, &empty).await.is_err());
            assert_eq!(
                tokio::fs::read(root.join("secrets.dpapi")).await.unwrap(),
                b"corrupt"
            );
        }
        .await;
        let _ = tokio::fs::remove_dir_all(root).await;
        result
    }
}

#[cfg(all(test, windows))]
#[path = "secrets_e2e.rs"]
mod e2e;
