#![cfg(not(any(target_os = "android", target_os = "ios")))]

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[cfg(target_os = "windows")]
fn bring_hwnd_to_front(win: &tauri::WebviewWindow) {
    if let Ok(hwnd) = win.hwnd() {
        extern "system" {
            fn BringWindowToTop(hwnd: *mut std::ffi::c_void) -> i32;
            fn SetForegroundWindow(hwnd: *mut std::ffi::c_void) -> i32;
        }
        unsafe {
            BringWindowToTop(hwnd.0 as *mut std::ffi::c_void);
            SetForegroundWindow(hwnd.0 as *mut std::ffi::c_void);
        }
    }
}

fn is_window_foreground(win: &tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    {
        if let Ok(hwnd) = win.hwnd() {
            extern "system" {
                fn GetForegroundWindow() -> *mut std::ffi::c_void;
            }
            let fg = unsafe { GetForegroundWindow() };
            return !fg.is_null() && fg == (hwnd.0 as *mut std::ffi::c_void);
        }
    }
    win.is_focused().unwrap_or(false)
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        #[cfg(target_os = "windows")]
        bring_hwnd_to_front(&win);
        let _ = win.set_focus();
        let _ = app.emit("quicktodo://focus-input", ());
    }
}

pub fn play_system_beep() {
    #[cfg(target_os = "windows")]
    {
        extern "system" {
            fn MessageBeep(u_type: u32) -> i32;
        }
        unsafe {
            MessageBeep(0x0000_0040);
        }
    }
}

pub fn alert_reminder_window(app: &AppHandle, play_beep: bool) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        #[cfg(target_os = "windows")]
        bring_hwnd_to_front(&win);
        let _ = win.set_focus();
    }
    if play_beep {
        play_system_beep();
    }
}

pub fn hide_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let is_visible = win.is_visible().unwrap_or(false);
        let is_minimized = win.is_minimized().unwrap_or(false);
        if is_visible && !is_minimized {
            let _ = win.hide();
        } else {
            show_main_window(app);
        }
    }
}

pub fn toggle_main_window_from_shortcut(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let is_visible = win.is_visible().unwrap_or(false);
        let is_minimized = win.is_minimized().unwrap_or(false);
        let is_foreground = is_window_foreground(&win);
        if is_visible && !is_minimized && is_foreground {
            let _ = win.hide();
        } else {
            show_main_window(app);
        }
    }
}

pub fn set_always_on_top(app: &AppHandle, enabled: bool) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(enabled);
    }
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let show_item = MenuItem::with_id(app, "show_hide", "显示 / 隐藏窗口", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let sync_item = MenuItem::with_id(app, "sync_now", "立即 WebDAV 同步", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let open_dir_item = MenuItem::with_id(app, "open_dir", "打开本地数据目录", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let sep = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit_item = MenuItem::with_id(app, "quit", "退出 QuickTodo", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(app, &[&show_item, &sync_item, &open_dir_item, &sep, &quit_item])
        .map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("QuickTodo - 随手记待办 (Alt+Q)")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show_hide" => toggle_main_window(app),
            "sync_now" => {
                let _ = app.emit("quicktodo://trigger-sync", ());
            }
            "open_dir" => {
                if let Some(state) = app.try_state::<crate::AppState>() {
                    let _ = open_folder(state.storage.data_dir());
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn register_shortcut(app: &AppHandle, shortcut_str: &str) -> Result<(), String> {
    let trimmed = shortcut_str.trim();
    let _ = app.global_shortcut().unregister_all();

    if trimmed.is_empty() {
        return Ok(());
    }

    let shortcut: Shortcut = trimmed
        .parse()
        .map_err(|e| format!("快捷键格式无效 ({}): {:?}", trimmed, e))?;

    app.global_shortcut()
        .on_shortcut(shortcut, move |app_handle, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_main_window_from_shortcut(app_handle);
            }
        })
        .map_err(|e| format!("注册全局快捷键 {} 失败（可能已被其他程序占用）: {}", trimmed, e))?;

    Ok(())
}

pub fn apply_autostart(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch
            .enable()
            .map_err(|e| format!("开启开机自启失败: {}", e))?;
    } else if autolaunch.is_enabled().unwrap_or(false) {
        autolaunch
            .disable()
            .map_err(|e| format!("关闭开机自启失败: {}", e))?;
    }
    Ok(())
}

pub fn open_folder(path: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(path)
            .spawn()
            .map_err(|e| format!("无法打开文件夹: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("无法打开文件夹: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("无法打开文件夹: {}", e))?;
    }
    Ok(())
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("仅支持打开 http/https 链接".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("无法打开浏览器链接: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("无法打开浏览器链接: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("无法打开浏览器链接: {}", e))?;
    }
    Ok(())
}
