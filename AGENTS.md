# QuickTodo 工程与文档维护规范

在本仓库进行任何开发或重构时，必须遵守以下约定：

## 1. 代码与文档同步更新（强制）
每次修改代码后，凡涉及以下任意变更，**必须在同一次提交/交付中同步更新对应文档**：
- 产品交互、界面布局、卡片/弹窗行为变更 → 更新 `docs/DESIGN.md`（及 `README.md` 特性概览）
- 数据结构（`TodoItem` / `MedicationPlan` / `TodoStoreData`）或 WebDAV 合并逻辑变更 → 更新 `docs/DESIGN.md` 与 `SYNC_PROTOCOL.md`
- 提醒机制、Android 原生权限/闹钟桥接、构建配置变更 → 更新 `docs/DESIGN.md`
- 版本号递增 → **同一批功能迭代与 Bug 修复保持同一个版本号**，不要每修一次小问题就跳号；仅在正式开启新版本时递增，并同步更新文档顶部版本号以及代码中的 5 处版本声明（`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`src-tauri/src/webdav.rs`、`src/main.ts`）

## 2. 不可违背的架构红线
- **普通待办保持极简**：禁止将吃药专用字段（剂量、每日多时段等）重新塞入普通待办输入框或普通待办编辑弹窗。
- **云端 `todos.json` 零垃圾**：禁止向云端引入 `tombstones` 或序列化 `isDeleted`；始终通过本地 `last_synced.json` 做三方合并，回收站 `trash.json` 严格留在本地。
- **不写系统日历**：禁止向 Android `CalendarContract` 写入吃药或待办提醒。
- **Android 成品命名**：拷贝到 `release/` 的 APK 必须包含版本号和时间戳：`QuickTodo-android-v<version>-<yyyyMMdd-HHmm>.apk`。
- **官方构建链**：仅使用 `npm` / `cargo` / `tauri` 官方命令。
