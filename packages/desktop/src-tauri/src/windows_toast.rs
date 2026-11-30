use tauri::AppHandle;

#[cfg(windows)]
const APP_ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");

/// 为绿色免安装版在当前用户注册表写入 AppUserModelID，确保 Windows release 构建能正常弹出系统通知。
pub fn register_aumid(app: &AppHandle) {
    #[cfg(windows)]
    {
        let aumid = app.config().identifier.trim();
        if aumid.is_empty() {
            return;
        }
        let display_name = crate::app_display_name(app.config().product_name.as_deref());
        let icon_path = ensure_toast_icon();
        if let Err(error) = write_aumid_registry(aumid, &display_name, icon_path.as_deref()) {
            crate::logging::warn(&format!("注册 Windows 通知标识失败：{error}"));
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

#[cfg(windows)]
fn ensure_toast_icon() -> Option<String> {
    let icon_file = crate::config::data_dir().join("toast-icon.png");
    let needs_write = std::fs::read(&icon_file)
        .map(|existing| existing.as_slice() != APP_ICON_PNG)
        .unwrap_or(true);
    if needs_write {
        let _ = crate::config::ensure_directories();
        if std::fs::write(&icon_file, APP_ICON_PNG).is_err() {
            return None;
        }
    }
    Some(icon_file.to_string_lossy().into_owned())
}

#[cfg(windows)]
fn to_wide_null(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn read_reg_sz(key: windows::Win32::System::Registry::HKEY, name: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegQueryValueExW, REG_SZ, REG_VALUE_TYPE};

    let wide_name = to_wide_null(name);
    let mut value_type = REG_VALUE_TYPE::default();
    let mut byte_len = 0u32;
    let probe = unsafe {
        RegQueryValueExW(
            key,
            PCWSTR(wide_name.as_ptr()),
            None,
            Some(&mut value_type),
            None,
            Some(&mut byte_len),
        )
    };
    if probe.is_err() || value_type != REG_SZ || byte_len == 0 || byte_len % 2 != 0 {
        return None;
    }

    let mut buffer = vec![0u16; (byte_len as usize) / 2];
    let read = unsafe {
        RegQueryValueExW(
            key,
            PCWSTR(wide_name.as_ptr()),
            None,
            Some(&mut value_type),
            Some(buffer.as_mut_ptr() as *mut u8),
            Some(&mut byte_len),
        )
    };
    if read.is_err() || value_type != REG_SZ {
        return None;
    }
    let len = (byte_len as usize) / 2;
    let slice = &buffer[..len.min(buffer.len())];
    let trimmed = slice.strip_suffix(&[0]).unwrap_or(slice);
    String::from_utf16(trimmed).ok()
}

#[cfg(windows)]
fn write_reg_sz(
    key: windows::Win32::System::Registry::HKEY,
    name: &str,
    value: &str,
) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegSetValueExW, REG_SZ};

    let wide_name = to_wide_null(name);
    let wide_value = to_wide_null(value);
    let bytes = unsafe {
        std::slice::from_raw_parts(
            wide_value.as_ptr() as *const u8,
            wide_value.len() * std::mem::size_of::<u16>(),
        )
    };
    let status = unsafe { RegSetValueExW(key, PCWSTR(wide_name.as_ptr()), 0, REG_SZ, Some(bytes)) };
    if status.is_err() {
        return Err(format!("写入注册表值 {name} 失败：{status:?}"));
    }
    Ok(())
}

/// 写入或同步当前用户的 AUMID 注册表项；若现有键值已完全一致则跳过写入并返回 `Ok(false)`。
#[cfg(windows)]
pub(crate) fn write_aumid_registry(
    aumid: &str,
    display_name: &str,
    icon_uri: Option<&str>,
) -> Result<bool, String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE,
        KEY_SET_VALUE, REG_OPTION_NON_VOLATILE,
    };

    let subkey = format!("Software\\Classes\\AppUserModelId\\{aumid}");
    let wide_subkey = to_wide_null(&subkey);

    let mut read_handle = HKEY::default();
    let opened = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(wide_subkey.as_ptr()),
            0,
            KEY_QUERY_VALUE,
            &mut read_handle,
        )
    };
    if opened.is_ok() {
        let name_matches = read_reg_sz(read_handle, "DisplayName").as_deref() == Some(display_name);
        let icon_matches = match icon_uri {
            Some(expected) => read_reg_sz(read_handle, "IconUri").as_deref() == Some(expected),
            None => true,
        };
        unsafe {
            let _ = RegCloseKey(read_handle);
        }
        if name_matches && icon_matches {
            return Ok(false);
        }
    }

    let mut handle = HKEY::default();
    let status = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(wide_subkey.as_ptr()),
            0,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            None,
            &mut handle,
            None,
        )
    };
    if status.is_err() {
        return Err(format!("创建注册表项 {subkey} 失败：{status:?}"));
    }

    let result = (|| {
        write_reg_sz(handle, "DisplayName", display_name)?;
        if let Some(icon) = icon_uri {
            write_reg_sz(handle, "IconUri", icon)?;
        }
        Ok(true)
    })();

    unsafe {
        let _ = RegCloseKey(handle);
    }
    result
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegDeleteTreeW, HKEY_CURRENT_USER};

    #[test]
    fn writes_skips_when_unchanged_and_updates_on_change() {
        let test_aumid = format!("com.trellisboard.test.{}", uuid::Uuid::new_v4());
        assert_eq!(
            write_aumid_registry(&test_aumid, "Weint Spec Board", Some("C:\\temp\\icon.png"))
                .unwrap(),
            true
        );
        assert_eq!(
            write_aumid_registry(&test_aumid, "Weint Spec Board", Some("C:\\temp\\icon.png"))
                .unwrap(),
            false
        );
        assert_eq!(
            write_aumid_registry(&test_aumid, "Renamed Board", Some("C:\\temp\\icon.png")).unwrap(),
            true
        );

        let subkey = format!("Software\\Classes\\AppUserModelId\\{test_aumid}");
        let wide_subkey = to_wide_null(&subkey);
        unsafe {
            let status = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(wide_subkey.as_ptr()));
            assert!(status.is_ok(), "清理测试注册表项失败：{status:?}");
        }
    }
}
