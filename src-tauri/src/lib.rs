mod commands;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop;
mod markdown;
mod merge;
#[cfg(target_os = "android")]
mod mobile_reminders;
mod models;
mod storage;
mod webdav;

use crate::models::{
    now_local_hhmm, parse_utc, today_local_date_key, AppSettings, MedicationPlan, TodoItem,
    TodoStoreData,
};
use crate::storage::Storage;
use chrono::{Datelike, Local, Utc};
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
#[cfg(not(target_os = "android"))]
use tauri_plugin_notification::NotificationExt;

pub struct AppState {
    pub storage: Storage,
    pub store: Mutex<TodoStoreData>,
    pub settings: Mutex<AppSettings>,
    pub sync_lock: tokio::sync::Mutex<()>,
    pub start_minimized: bool,
    pub ready_shown: AtomicBool,
}

fn med_matches_today(med: &MedicationPlan) -> bool {
    let today = Local::now().date_naive();
    match med.repeat_rule.as_str() {
        "weekdays" => !matches!(today.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun),
        "weekly" => parse_utc(&med.created_at)
            .map(|u| u.with_timezone(&Local).weekday() == today.weekday())
            .unwrap_or(true),
        "monthly" => parse_utc(&med.created_at)
            .map(|u| u.with_timezone(&Local).day() == today.day())
            .unwrap_or(true),
        _ => true,
    }
}

fn spawn_reminder_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(10));
        let mut fired_med_slots: HashSet<String> = HashSet::new();

        loop {
            ticker.tick().await;
            let today_key = today_local_date_key();
            let now_hhmm = now_local_hhmm();

            let (due_items, due_meds): (Vec<TodoItem>, Vec<MedicationPlan>) = {
                let Some(state) = app.try_state::<AppState>() else {
                    continue;
                };
                let Ok(mut guard) = state.store.lock() else {
                    continue;
                };
                let now = Utc::now();
                let mut fired: Vec<TodoItem> = Vec::new();
                let mut meds_hit: Vec<MedicationPlan> = Vec::new();

                for item in &mut guard.items {
                    if item.is_deleted || item.is_completed || item.reminder_fired {
                        continue;
                    }
                    if let Some(ref rem_str) = item.reminder_at {
                        if let Some(rem_dt) = parse_utc(rem_str) {
                            if rem_dt <= now {
                                item.reminder_fired = true;
                                fired.push(item.clone());
                            }
                        }
                    }
                }

                // Collect all enabled medications due at `now_hhmm` into ONE merged alert
                for med in &guard.medications {
                    if !med.enabled || !med_matches_today(med) {
                        continue;
                    }
                    if !med.daily_times.iter().any(|s| s == &now_hhmm) {
                        continue;
                    }
                    let already_checked = med
                        .checkins
                        .get(&today_key)
                        .map(|m| m.contains_key(&now_hhmm))
                        .unwrap_or(false);
                    let fire_key = format!("{}|{}|{}", med.id, today_key, now_hhmm);
                    if !already_checked && !fired_med_slots.contains(&fire_key) {
                        fired_med_slots.insert(fire_key);
                        meds_hit.push(med.clone());
                    }
                }

                if !fired.is_empty() {
                    let _ = state.storage.save_store(&mut guard);
                }
                (fired, meds_hit)
            };

            let reminder_sound = app
                .try_state::<AppState>()
                .and_then(|s| s.settings.lock().ok().map(|g| g.reminder_sound.clone()))
                .unwrap_or_else(|| "chime".to_string());
            let _use_sys_beep = reminder_sound == "system";

            for item in due_items {
                #[cfg(not(target_os = "android"))]
                {
                    desktop::alert_reminder_window(&app, _use_sys_beep);
                    let body = if item.note.trim().is_empty() {
                        item.title.clone()
                    } else {
                        format!("{}\n{}", item.title, item.note)
                    };

                    let mut builder = app
                        .notification()
                        .builder()
                        .title("⏰ QuickTodo 提醒")
                        .body(body);
                    if _use_sys_beep {
                        builder = builder.sound("Default");
                    }
                    let _ = builder.show();
                }

                let _ = app.emit("quicktodo://reminder", &item);
            }

            if !due_meds.is_empty() {
                #[cfg(not(target_os = "android"))]
                {
                    desktop::alert_reminder_window(&app, _use_sys_beep);
                    let title = if due_meds.len() > 1 {
                        format!("💊 {} 该吃药啦（共 {} 种）", now_hhmm, due_meds.len())
                    } else {
                        format!("💊 {} 该吃药啦", now_hhmm)
                    };
                    let lines: Vec<String> = due_meds
                        .iter()
                        .map(|m| {
                            let mut line = m.name.clone();
                            if !m.dosage.trim().is_empty() {
                                line.push_str(&format!(" · {}", m.dosage.trim()));
                            }
                            if !m.note.trim().is_empty() {
                                line.push_str(&format!("（{}）", m.note.trim()));
                            }
                            line
                        })
                        .collect();
                    let mut builder = app
                        .notification()
                        .builder()
                        .title(title)
                        .body(lines.join("\n"));
                    if _use_sys_beep {
                        builder = builder.sound("Default");
                    }
                    let _ = builder.show();
                }

                #[derive(Clone, serde::Serialize)]
                #[serde(rename_all = "camelCase")]
                struct MedReminderPayload {
                    meds: Vec<MedicationPlan>,
                    slot: String,
                    date_key: String,
                }
                let _ = app.emit(
                    "quicktodo://med-reminder",
                    MedReminderPayload {
                        meds: due_meds,
                        slot: now_hhmm,
                        date_key: today_key,
                    },
                );
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_notification::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                desktop::show_main_window(app);
            }))
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec!["--minimized"]),
            ));
    }

    builder
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("获取应用数据目录失败: {}", e))?;
            let storage = Storage::new(data_dir)?;
            let settings = storage.load_settings();
            let store = storage.load_store()?;

            #[cfg(target_os = "android")]
            mobile_reminders::reschedule_all(app.handle(), &store.items);

            let start_minimized = std::env::args().any(|a| a == "--minimized");

            app.manage(AppState {
                storage,
                store: Mutex::new(store),
                settings: Mutex::new(settings.clone()),
                sync_lock: tokio::sync::Mutex::new(()),
                start_minimized,
                ready_shown: AtomicBool::new(false),
            });

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let handle = app.handle();
                let _ = desktop::setup_tray(handle);
                desktop::set_always_on_top(handle, settings.always_on_top);
                let _ = desktop::register_shortcut(handle, &settings.global_shortcut);

                if start_minimized {
                    desktop::hide_main_window(handle);
                }

                if let Some(win) = app.get_webview_window("main") {
                    let win_clone = win.clone();
                    win.on_window_event(move |event| {
                        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                            api.prevent_close();
                            let _ = win_clone.hide();
                        }
                    });
                }
            }

            spawn_reminder_watcher(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_platform_info,
            commands::get_todos,
            commands::get_medications,
            commands::add_todo,
            commands::update_todo,
            commands::toggle_todo,
            commands::save_medication,
            commands::save_medications_batch,
            commands::delete_medication,
            commands::toggle_medication_checkin,
            commands::batch_toggle_medication_slot,
            commands::apply_pending_checkins,
            commands::toggle_pin,
            commands::delete_todo,
            commands::clear_completed,
            commands::get_trash,
            commands::restore_trash_item,
            commands::delete_trash_item,
            commands::clear_trash,
            commands::reorder_todos,
            commands::rename_tag,
            commands::delete_tag,
            commands::snooze_reminder,
            commands::get_markdown_preview,
            commands::get_settings,
            commands::save_settings,
            commands::set_always_on_top,
            commands::hide_main_window,
            commands::notify_frontend_ready,
            commands::play_system_beep,
            commands::open_data_dir,
            commands::test_webdav,
            commands::sync_now,
        ])
        .run(tauri::generate_context!())
        .expect("error while running QuickTodo");
}
