use crate::markdown::{export_markdown, merge_external_markdown, sha256_hex};
use crate::merge::strip_deleted;
use crate::models::{
    new_short_id, now_utc_iso, parse_utc, AppSettings, TodoItem, TodoStoreData, TrashItem,
    WebDavSyncState,
};
use chrono::{Duration, Utc};
use std::fs;
use std::path::{Path, PathBuf};

const TRASH_RETENTION_DAYS: i64 = 30;

pub struct Storage {
    data_dir: PathBuf,
}

impl Storage {
    pub fn new(data_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&data_dir).map_err(|e| format!("无法创建数据目录: {}", e))?;
        Ok(Self { data_dir })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn todos_json_path(&self) -> PathBuf {
        self.data_dir.join("todos.json")
    }

    pub fn todos_md_path(&self) -> PathBuf {
        self.data_dir.join("todos.md")
    }

    pub fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    pub fn last_synced_path(&self) -> PathBuf {
        self.data_dir.join("last_synced.json")
    }

    pub fn sync_state_path(&self) -> PathBuf {
        self.data_dir.join("sync_state.json")
    }

    pub fn trash_path(&self) -> PathBuf {
        self.data_dir.join("trash.json")
    }

    pub fn load_settings(&self) -> AppSettings {
        let path = self.settings_path();
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(cfg) = serde_json::from_str::<AppSettings>(&raw) {
                return cfg;
            }
        }
        AppSettings::default()
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string_pretty(settings)
            .map_err(|e| format!("序列化设置失败: {}", e))?;
        atomic_write(&self.settings_path(), &json)
    }

    pub fn load_last_synced(&self) -> Option<TodoStoreData> {
        let path = self.last_synced_path();
        let raw = fs::read_to_string(&path).ok()?;
        let mut data = serde_json::from_str::<TodoStoreData>(&raw).ok()?;
        strip_deleted(&mut data);
        Some(data)
    }

    pub fn save_last_synced(&self, store: &TodoStoreData) -> Result<(), String> {
        let json = serde_json::to_string_pretty(store)
            .map_err(|e| format!("序列化同步基准失败: {}", e))?;
        atomic_write(&self.last_synced_path(), &json)
    }

    pub fn load_sync_state(&self) -> Option<WebDavSyncState> {
        let path = self.sync_state_path();
        let raw = fs::read_to_string(&path).ok()?;
        serde_json::from_str::<WebDavSyncState>(&raw).ok()
    }

    pub fn save_sync_state(&self, state: &WebDavSyncState) -> Result<(), String> {
        let json = serde_json::to_string_pretty(state)
            .map_err(|e| format!("序列化同步元数据失败: {}", e))?;
        atomic_write(&self.sync_state_path(), &json)
    }

    pub fn load_trash(&self) -> Vec<TrashItem> {
        let path = self.trash_path();
        let Ok(raw) = fs::read_to_string(&path) else {
            return Vec::new();
        };
        let Ok(mut items) = serde_json::from_str::<Vec<TrashItem>>(&raw) else {
            return Vec::new();
        };
        let cutoff = Utc::now() - Duration::days(TRASH_RETENTION_DAYS);
        let before = items.len();
        items.retain(|t| {
            parse_utc(&t.deleted_at)
                .map(|dt| dt >= cutoff)
                .unwrap_or(false)
        });
        items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
        if items.len() != before {
            let _ = self.save_trash(&items);
        }
        items
    }

    pub fn save_trash(&self, items: &[TrashItem]) -> Result<(), String> {
        let json = serde_json::to_string_pretty(items)
            .map_err(|e| format!("序列化最近删除失败: {}", e))?;
        atomic_write(&self.trash_path(), &json)
    }

    pub fn push_to_trash(&self, deleted_items: Vec<TodoItem>) -> Result<(), String> {
        if deleted_items.is_empty() {
            return Ok(());
        }
        let mut trash = self.load_trash();
        let now = now_utc_iso();
        for mut item in deleted_items {
            item.is_deleted = false;
            trash.retain(|t| t.item.id != item.id);
            trash.insert(
                0,
                TrashItem {
                    item,
                    deleted_at: now.clone(),
                },
            );
        }
        self.save_trash(&trash)
    }

    pub fn take_from_trash(&self, id: &str) -> Result<Option<TodoItem>, String> {
        let mut trash = self.load_trash();
        if let Some(pos) = trash.iter().position(|t| t.item.id == id) {
            let removed = trash.remove(pos);
            self.save_trash(&trash)?;
            return Ok(Some(removed.item));
        }
        Ok(None)
    }

    pub fn delete_from_trash(&self, id: &str) -> Result<Vec<TrashItem>, String> {
        let mut trash = self.load_trash();
        trash.retain(|t| t.item.id != id);
        self.save_trash(&trash)?;
        Ok(trash)
    }

    pub fn clear_trash(&self) -> Result<Vec<TrashItem>, String> {
        self.save_trash(&[])?;
        Ok(Vec::new())
    }

    pub fn load_store(&self) -> Result<TodoStoreData, String> {
        let json_path = self.todos_json_path();
        let md_path = self.todos_md_path();

        let mut store = if json_path.exists() {
            let raw = fs::read_to_string(&json_path)
                .map_err(|e| format!("读取 todos.json 失败: {}", e))?;
            serde_json::from_str::<TodoStoreData>(&raw)
                .map_err(|e| format!("解析 todos.json 失败: {}", e))?
        } else {
            let mut initial = TodoStoreData::default();
            let now = now_utc_iso();
            initial.items.push(TodoItem {
                id: new_short_id(),
                title: "随时记下想做的事，输入 #标签 可自动分类".to_string(),
                note: "桌面端按 Alt+Q 随时呼出/隐藏，可在设置中配置 WebDAV 与手机双向同步。".to_string(),
                is_completed: false,
                is_pinned: false,
                sort_order: 10,
                tags: vec!["提示".to_string()],
                reminder_at: None,
                todo_type: None,
                repeat_rule: None,
                dosage: String::new(),
                daily_times: Vec::new(),
                checkins: std::collections::BTreeMap::new(),
                reminder_fired: false,
                created_at: now.clone(),
                updated_at: now,
                completed_at: None,
                is_deleted: false,
            });
            self.save_store(&mut initial)?;
            return Ok(initial);
        };

        let cleaned = strip_deleted(&mut store);

        // Check if local todos.md was edited externally
        let mut md_changed = false;
        if md_path.exists() {
            if let Ok(md_content) = fs::read_to_string(&md_path) {
                let current_hash = sha256_hex(&md_content);
                let hash_changed = store
                    .last_md_hash
                    .as_deref()
                    .map(|h| h != current_hash)
                    .unwrap_or(false);
                if hash_changed && merge_external_markdown(&mut store, &md_content) {
                    md_changed = true;
                }
            }
        } else {
            md_changed = true;
        }

        if cleaned || md_changed {
            self.save_store(&mut store)?;
        }

        Ok(store)
    }

    pub fn save_store(&self, store: &mut TodoStoreData) -> Result<String, String> {
        strip_deleted(store);
        let md = export_markdown(&store.items, &store.medications);
        let md_hash = sha256_hex(&md);
        store.last_md_hash = Some(md_hash);
        store.last_modified = now_utc_iso();

        let json = serde_json::to_string_pretty(store)
            .map_err(|e| format!("序列化 todos.json 失败: {}", e))?;

        atomic_write(&self.todos_json_path(), &json)?;
        atomic_write(&self.todos_md_path(), &md)?;
        Ok(md)
    }

    pub fn read_markdown_preview(&self, store: &TodoStoreData) -> String {
        export_markdown(&store.items, &store.medications)
    }
}

fn atomic_write(path: &Path, content: &str) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, content.as_bytes())
        .map_err(|e| format!("写入临时文件失败 ({}): {}", tmp.display(), e))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path)
        .or_else(|_| fs::write(path, content.as_bytes()))
        .map_err(|e| format!("保存文件失败 ({}): {}", path.display(), e))
}
