use super::*;

#[test]
fn appearance_normalises_and_round_trips() {
    let _env = crate::config::test_env_lock();
    let directory = std::env::temp_dir().join(format!(
        "trellis-desktop-appearance-test-{}",
        std::process::id()
    ));
    std::env::set_var("TRELLIS_DESKTOP_HOME", &directory);
    let _ = std::fs::remove_dir_all(&directory);

    assert_eq!(load(), Appearance::default());

    let stored = Appearance {
        theme: "dark".to_string(),
        font_size: "xl".to_string(),
        notify_mode: "unfocused".to_string(),
        show_task_count_badges: false,
    };
    save(&stored).expect("save appearance");
    assert_eq!(load(), stored);
    let payload = std::fs::read_to_string(appearance_path()).unwrap();
    assert!(payload.contains("\"fontSize\": \"xl\""));
    assert!(payload.contains("\"notifyMode\": \"unfocused\""));

    for value in ["null", "1", "\"false\""] {
        std::fs::write(
            appearance_path(),
            format!(r#"{{"theme":"dark","fontSize":"sm","showTaskCountBadges":{value}}}"#),
        )
        .unwrap();
        let loaded = load();
        assert!(loaded.show_task_count_badges);
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.font_size, "sm");
    }

    // 旧版本只写 theme/fontSize 的文件：notifyMode 缺失按“始终提示”处理。
    std::fs::write(appearance_path(), r#"{"theme":"dark","fontSize":"sm"}"#).unwrap();
    assert_eq!(load().notify_mode, "always");
    assert!(load().show_task_count_badges);

    std::fs::write(
        appearance_path(),
        r#"{"theme":"dark","fontSize":"sm","notifyMode":"always "}"#,
    )
    .unwrap();
    assert_eq!(load().notify_mode, "always");

    std::fs::write(
        appearance_path(),
        r#"{"theme":"dark","fontSize":"sm","notifyMode":"bogus"}"#,
    )
    .unwrap();
    assert_eq!(load().notify_mode, "always");

    std::fs::write(appearance_path(), r#"{"theme":"neon","fontSize":"huge"}"#).unwrap();
    assert_eq!(load(), Appearance::default());

    std::fs::write(appearance_path(), "{ not json").unwrap();
    assert_eq!(load(), Appearance::default());

    let _ = std::fs::remove_dir_all(directory);
}
