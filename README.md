# QuickTodo (`v1.8.7`)

现代跨平台「随手记待办 + 每日吃药提醒」工具，基于 **Tauri 2.0（Rust + TypeScript/HTML）** 构建：一套核心业务逻辑与一套界面代码，同时支持 **Windows 桌面端** 与 **Android 手机端**，通过 **WebDAV** 实现安全的多端双向同步。

## 文档索引

- **[docs/DESIGN.md](./docs/DESIGN.md)**：完整产品交互、跨端提醒架构、数据模型与工程规范（权威设计文档）
- **[SYNC_PROTOCOL.md](./SYNC_PROTOCOL.md)**：WebDAV 三方合并（Three-Way Merge）同步协议规范
- **[AGENTS.md](./AGENTS.md)**：开发协作与「代码-文档同步更新」规范

## 核心特性

- **Windows 桌面无感随手记**
  - 常驻右下角系统托盘，点击关闭按钮自动隐藏到托盘
  - 全局快捷键（默认 `Alt + Q`，可在设置里自定义）随时呼出并自动聚焦输入框
  - 回车立即保存（`Shift+Enter` 换行写正文内容），支持 `#工作 #想法` 自动提取标签；卡片与详情页标签带 `×` 可一键单条移除，PC 双击 / 手机长按标签栏可全局重命名或删除标签，`Esc` 逐层返回并隐藏回托盘
  - 主页支持按创建时间 **`创建 ↓`（最新在前）/ `创建 ↑`（最早在前）** 一键切换排序并持久记住上次选择；卡片统一为「单行标题 + 双行正文预览」并支持直接一键复制全文；点击卡片进入全屏 **GitHub 风格 Markdown 详情阅读与编辑页**（支持标题/代码块/列表/行内代码渲染、一键复制全文、折叠式底部属性栏）
  - 一键窗口置顶（Pin），支持开机静默自启动到托盘
- **独立「💊 每日吃药」卡片**
  - 与普通待办职责分离：无药时自动隐藏不占空间；点击顶部 `💊` 图标添加药品后自动置顶显示
  - **同时间点跨周期自动合并**：同一时间点的多种药（即使混合「每天」与「隔天 / 每 N 天」不同周期）在桌面端与 Android 均自动合为一组与单次闹钟，支持「一键全服」批量打卡，也支持单点某一种药独立打卡/撤销
  - 支持「按时间打卡 / 药品清单」双视图、每日全服完或全员休药自动折叠、统一的「吃药计划管理」批量录入弹窗（手风琴展开、一键复制全部属性只改药名、数量+自由自定义单位、一天 1/2/3 次及任意时间点编辑、支持「每 N 天一次」及自定义开始日期与未来服药日预览、停药开关保留配置）
- **跨端强提醒与应用内日历看板 (`📅`)**
  - 普通待办与吃药计划均支持「每 N 天」周期重复；同一时间点多种药在桌面端与手机端均自动合并为单条提醒，支持一键全部打卡
  - **Android 原生闹钟唤醒与通知栏直接打卡**：基于 `AlarmManager.setAlarmClock` + 锁屏全屏弹窗 (`ReminderAlertActivity`) + 通知栏快捷按钮，息屏到点亮屏响铃提醒，支持在**手机通知栏或锁屏页直接一键吃药打卡 / 推迟 10 分钟**并自动同步回应用与 WebDAV
  - 应用内月历看板默认仅标注定时待办圆点保持清爽（顶部提供「💊 标记」开关按需叠加吃药状态圆点）；下方日程多行完整展示所有药品与待办内容，点击以只读查看详情为主而非直接跳转编辑
  - **色弱友好模式**：可在设置 → 常规一键开启（保留原有界面配色，兼容浅色/深色主题），将日历标记升级为蓝/黄/橙高对比色与 5 种独立形状符号（蓝圆 `●` 待办 / 黄菱 `◆` 重复 / 蓝勾 `✓` 已全服 / 空心环 `○` 待服 / 橙三角 `▲` 未服），逾期胶囊附加 `⚠` 标识
  - **GitHub Releases 自动检查更新**：支持启动静默检查（每 6 小时最多一次）与设置页手动点击「检查更新」，发现新版时自动跳转对应平台安装包下载链接（Android 直达 APK 下载 / Windows 直达 `.exe` 下载）并展示更新说明
- **删除保护 + WebDAV 三方合并同步**
  - 删除待办底部弹出 5 秒「撤销」条，并自动进入仅存于本地的 30 天「最近删除」
  - 本地 `last_synced.json` 基准三方合并，云端 `todos.json` 零 `tombstones`；同时导出可读 `todos.md` 支持外部编辑双向合并
  - 兼容坚果云、Nextcloud、Alist、NAS 等标准 WebDAV 服务

## 坚果云 WebDAV 配置示例

1. 登录坚果云网页版 → 右上角账号 → **账户信息 → 安全选项 → 第三方应用管理** → 添加应用，生成**应用密码**。
2. 在 QuickTodo 的 **设置 → WebDAV 同步** 中：
   - 勾选启用同步，点击“填入坚果云模板”（`https://dav.jianguoyun.com/dav/`）
   - 同步目录名填写如 `QuickTodo` 或 `todo`，填写登录邮箱与**应用密码**
3. 点击 **测试连接** → **保存设置** 或 **立即双向同步**；需要配置另一台设备（如手机）时，直接点 **导出到剪贴板**，在另一台设备点 **导入配置** 即可一键填入全部参数。

## 常用开发与构建命令

```powershell
# 安装前端依赖
npm install

# 运行 Rust 同步/Markdown 单元测试
cd src-tauri && cargo test --lib

# 前端类型检查与构建
npm run build

# Windows 桌面端开发调试
npm run tauri:dev

# 编译 Windows 独立 Release 可执行文件
npx tauri build --no-bundle

# 编译 Android arm64 APK（需配置 ANDROID_HOME / NDK_HOME / JAVA_HOME）
npx tauri android build --apk --target aarch64
```

## 成品输出位置

- **Windows 独立版**：`release/QuickTodo.exe`
- **Android 安装包**：`release/QuickTodo-android-v<版本号>-<yyyyMMdd-HHmm>.apk`

## GitHub Actions 云端自动打包

仓库已内置 [`.github/workflows/release.yml`](./.github/workflows/release.yml)，支持云端并行编译 Windows（`QuickTodo.exe`）、macOS（`QuickTodo-macos-v<版本号>-universal.dmg`，通用架构，同时兼容 Apple Silicon 与 Intel Mac）与 Android arm64 APK：

- **打 Tag 自动发版**：执行 `git tag v1.8.0 && git push origin v1.8.0`，构建完成后自动创建 GitHub Release 并挂载三端安装包。
- **手动触发打包**：进入 GitHub 仓库 → **Actions** → **Build & Release QuickTodo** → **Run workflow**（可按需勾选是否同时发布到 Releases，构建产物均会保存在 Artifacts 中供下载）。
- **macOS 首次打开提示**：由于未配置 Apple Developer 签名与公证，下载 `.dmg` 拖入「应用程序」后若系统提示无法验证开发者，可在终端执行一次 `xattr -cr /Applications/QuickTodo.app` 或在「系统设置 → 隐私与安全性」点击「仍要打开」。
- **保持 Android 签名一致（可选，推荐）**：在仓库 **Settings → Secrets and variables → Actions** 添加 4 个 Secret（`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`），即可每次覆盖安装不丢数据（可直接把本机 `%USERPROFILE%\.android\debug.keystore` 转 Base64 上传，密码 `android`，别名 `androiddebugkey`）。
