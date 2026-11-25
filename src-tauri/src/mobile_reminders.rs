#![cfg(target_os = "android")]

use crate::models::TodoItem;
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

/// Native Android alarms are now scheduled directly via Kotlin `ReminderAlarmHelper`
/// (`AlarmManager.setAlarmClock`) to avoid `tauri-plugin-notification`'s ISO-8601
/// millisecond date parsing bug and OEM Doze throttling.
/// We only cancel any legacy plugin-scheduled alarms on startup.
pub fn reschedule_all(app: &AppHandle, _items: &[TodoItem]) {
    let _ = app.notification().cancel_all();
}

