# QuickTodo 产品与技术设计文档

> **当前版本**：`v1.8.8`
> **维护约定**：本文档为 QuickTodo 的唯一权威设计文档。**后续任何功能增删、交互调整、数据结构变更、提醒策略或构建配置修改，必须同步更新本文档**（以及相关的 `SYNC_PROTOCOL.md` / `README.md`）。

---

## 1. 产品定位与核心原则

QuickTodo 是一款基于 **Tauri 2.0（Rust 后端 + TypeScript/HTML/CSS 共享前端）** 的跨平台「随手记待办 + 每日吃药提醒」工具，一套核心代码同时输出 **Windows 独立可执行程序** 与 **Android 安装包**。

### 核心设计原则
1. **普通待办保持极致纯粹**：随手记输入框和普通待办编辑器绝不掺杂吃药字段（如剂量、一天几次），确保记普通待办零负担。
2. **吃药计划独立成卡、同点合并**：所有药品集中在一张「💊 每日吃药」卡片中管理；同一时间点的多种药自动合为一组，支持**一键全服**与**合并单次提醒**。
3. **云端数据零垃圾**：WebDAV 同步采用「本地基准快照 + 三方合并（Three-Way Merge）」，云端 `todos.json` 只保存当前真实数据，绝不包含 `tombstones` 或已删除残留；回收站严格留在本地。
4. **绝不污染手机系统日历**：所有定时与吃药提醒均在应用内闭环（应用内日历看板 + Android 原生 `AlarmManager` 闹钟），不向系统 `CalendarContract` 写入日程。

---

## 2. 功能与交互设计

### 2.1 普通待办（Quick Capture）
- **输入框体验**：
  - 多行自适应高度 `<textarea>`（上限 `120px`，超出可滚动）。
  - **Windows 桌面端**：`Enter` 直接保存（首行为标题，其余行为内容），`Shift + Enter` 换行。
  - **Android 手机端**：软键盘回车为换行（`enterkeyhint="enter"`），点击右侧 `+` 按钮保存，避免手机误触提交。
  - 支持行内 `#标签` 自动解析；当用户处于某个具体 `#标签` 视图下新建待办时，自动附加该标签，无需重复输入。
  - **单条待办一键增 / 改 / 删标签**：主页待办卡片和详情阅读页中的每个 `#标签` 胶囊右侧均内置轻量化 `×` 按钮，点击即可**仅从该条待办移除该标签**；在详情阅读页中，**单击** `#标签` 按该标签筛选返回清单，**PC 双击 / 手机长按** `#标签` 原地弹出单条改名框（仅修改当前待办的该标签，不影响其他待办）；点击右侧 **`+ 标签`** 展开空白新增框与未选已有标签推荐，详情页内操作不重播入场动画且保持滚动位置不跳动。
  - **全局标签管理（重命名 / 删除）**：保持顶部标签栏极简无多余图标；**桌面端双击**任意 `#标签` 胶囊、**手机端长按**任意 `#标签` 胶囊（约 0.5 秒轻震反馈）即可弹出「管理标签」弹窗，支持：① 一键重命名（批量修改所有关联待办，含已完成项，若目标标签已存在自动去重合并）；② 二次确认删除标签（调用 `delete_tag` 仅从关联待办中移除该标签，**不删除待办本身**，删除后自动回到「全部」视图并触发 WebDAV 跨端同步）。
- **按创建时间排序（正序 / 倒序一键切换并持久化）**：
  - 搜索栏右侧提供紧凑的二态排序切换按钮，在 **`创建 ↓`**（按创建时间倒序，最新在前，默认）与 **`创建 ↑`**（按创建时间正序，最早在前）之间一键切换，自动持久化到本机 `settings.json` 与 `localStorage`，重启应用后自动保持上次选择的排序方向（不污染云端数据）。
- **主页卡片均衡排版（短标题 + 双行正文预览 + 一键复制全文）**：
  - 列表页每张待办卡片保持统一紧凑的视觉节奏：**标题严格单行省略**（`text-overflow: ellipsis`，悬停显示完整标题），**内容摘要最多展示 2 行**（`-webkit-line-clamp: 2`，自动清理 Markdown 标题符号与多余换行），下方为精简的 `#标签` / `🔁 重复` / `⏰ 提醒` 胶囊行，彻底避免长文本待办撑大卡片导致列表参差不齐。
  - 卡片右侧操作区提供 **`[📋 复制全文] [☆ 置顶] [🗑 删除]`**，无需点开详情即可一键复制整条待办的「标题 + 空行 + 内容」（无正文时仅复制标题，不含标签/时间等元数据），复制成功后图标短暂绿闪 `✓` 反馈（兼容 WebView 剪贴板回退）。
- **全屏 GitHub Issues 风格详情阅读与编辑页（点开卡片）**：
  - **默认进入纯净阅读模式（Reading Mode）**：铺满当前视图而非狭小表单弹窗；顶栏提供 `← 返回` 以及 `✓ 完成 / 已完成`、`📋 一键复制全文`、`★ 置顶`、`✎ 编辑`、`🗑 删除` 快捷操作；文档头展示状态徽章、创建/更新时间、完整自动换行标题（支持行内 `` `code` `` 渲染）与可点击标签/提醒胶囊；正文区域采用**安全轻量 Markdown 渲染**（支持 `#`–`####` 标题、```` ``` ```` 代码块、`` `行内代码` ``、无序/有序/任务清单、引用块、链接与加粗，全程支持鼠标/触屏划词复制）。
  - **一键切换宽敞编辑模式（Edit Mode）**：点击右上角 `✎ 编辑` 或空白正文引导区即可就地切换；**标题**使用自动扩高多行输入框（长标题不再横向截断），**内容**（原「备注」更名为「内容」）占据页面主体高度并支持 `Ctrl+Enter` 快捷保存；`# 标签`（支持一键点选已有标签）、`⏰ 提醒与重复`、`★ 置顶` 与 `↑/↓` 排序收纳入底部紧凑折叠属性栏，不挤占正文写作空间；保存后自动切回阅读模式即时预览渲染效果，`Esc` 按层退出（编辑 → 阅读 → 清单）。
- **提醒设置**：
  - 快捷预设（15 分钟后 / 1 小时后 / 今天 18:00 / 明天 09:00）、自定义 `datetime-local` 以及重复周期（不重复 / 每天 / 每 N 天 / 工作日 / 每周 / 每月，选择「每 N 天」时支持自定义 `2–365` 天间隔及 `隔天 / 每3天 / 每4天` 快选）。
  - 勾选带重复规则的普通待办时，不归档完成，而是自动顺延到下一次提醒时间（`every:<N>` 按 `+N 天` 递增至未来）。
- **删除、撤销与本地回收站**：
  - 删除待办后，底部弹出 **5 秒「已删除 · 撤销」提示条**，点击撤销即刻恢复。
  - 底部状态栏提供低调的「最近删除」入口（仅存于本机 `trash.json`，自动保留最近 **30 天**，支持单条恢复、彻底删除与一键清空，绝不同步到云端）。

### 2.2 独立「💊 每日吃药」卡片（v1.5.0 核心架构）
- **入口与显隐规则（与待办输入框职责彻底分离）**：
  - 顶部工具栏在 `📅 日历` 左侧提供独立 **`💊` 按钮**。
  - **0 种药时**：主列表不显示吃药卡片，保持 100% 纯净待办；点击顶部 `💊` 直接弹出「添加药品」窗口。
  - **≥ 1 种药时**：主列表最顶部（置顶待办上方）自动出现 **`💊 每日吃药` 卡片**；全部药品删除后卡片自动隐藏。
  - **今日全服完或全员休药自动折叠**：当天所有应服时段均打卡完成后，卡片自动收起为一行绿色摘要 `💊 每日吃药 · ✓ 今日 X/X 顿已全服`；若当天所有药品均处于休药日（无应服时段），同样自动收起为单行 `💊 每日吃药 · 今日无服药`；点击卡片标题栏随时可展开查看或管理。
- **卡片内双视图**：
  1. **「按时间打卡」（默认视图）**：
     - 仅展示当天实际应服的已启用药品（休药中的药品不展示、不加多余预告行），按 `HH:MM` 时间点自动合并分组（如 `08:30` 同时包含每天吃的 A药 + 隔天吃的 B药）。
     - 每组顶部显示时间、状态（`✓ 已服` / 红色 `已过点` / `待服`）以及右侧主按钮 **`一键全服 (N)`**（单药时显示 `打卡已服`，全服后显示 `✓ 已全服` 且可再点撤销）。
     - 组内下方展示每种药的独立胶囊（`○ A药 · 每次 1 粒` / `✓ B药 · 每次 2 粒`），支持**单点某一种药**单独打卡或撤销。
  2. **「药品清单 (N)」视图**：
     - 按药品列出每种药的药名、每次剂量、一天几次与全部提醒时间、周期（含起始日摘要）、备注及停用状态，点击任意行或「编辑」按钮进入配置弹窗。
- **吃药计划批量管理弹窗（手风琴列表，一次性录入多药）**：
  - 点顶部 `💊` 按钮（常态保持中性图标，仅在打开管理弹窗时高亮）或吃药卡片上的「管理」按钮打开统一的 **「💊 吃药计划管理」** 弹窗，支持在一个弹窗内连续新增、编辑、复制或删除多种药品，最后点 **「全部保存」** 原子落盘（调用 `save_medications_batch`）。
  - **单行结构**：`▸ 药名（用量 · 提醒时间摘要）` + 右侧 **`📋 复制`** 图标 + **`🗑 删除`** 图标。
  - **一键复制全部属性**：点击任意药右侧的 `📋 复制` 图标，立刻在下方克隆出一条完整继承用量、提醒时间、周期、开始日期、备注与启用状态的新药，并自动展开聚焦药名框，只需输入新药名即可。
  - **点击行首展开详细设置**：
    - **药品名称**：自由输入。
    - **每次用量（灵活不写死）**：拆分为 **「数量」**（如 `1` / `0.5` / `半`）+ **「单位」**（完全自由输入，同时提供 `片 / 颗 / 粒 / 袋 / ml / 滴 / 支 / 勺` 常见单位快选标签，点击填入也可手打任意自定义单位）。
    - **提醒时间**：提供 `一天 1 次 (08:30)` / `一天 2 次 (08:30, 20:00)` / `一天 3 次 (08:30, 12:30, 20:00)` 快捷模板；下方每个时间点均为可直接修改的 `<input type="time">` 控件，并支持 `×` 删除和 `+ 添加时间`。
    - **服药周期、开始日期 & 备注**：支持 `每天` / `每 N 天一次`（`2–365` 天，默认 `2` 天即隔天，配 `隔天 / 每3天 / 每4天` 快选） / `工作日` / `每周` / `每月`；选择 `每 N 天一次 / 每周 / 每月` 时展示 **「开始日期（首次服药日）」**（默认今天，配 `今天 / 明天` 快选及未来 3 次服药日期实时预览；固定按开始日期循环不随漏服漂移，若开始日期早于创建日则创建日前不标漏服）；选择 `每天 / 工作日` 时自动隐藏开始日期保持清爽。
    - **启用/停药开关**：停药时可关闭开关保留配置（不提醒、不计入今日进度），需要时一键恢复。
  - 底部提供 **`+ 新增一种药`** 按钮，可连续添加多药而不关闭弹窗。

### 2.3 应用内日历看板 (`📅`)
- **以“查看日程”为核心设计**：月视图同时投射**普通定时待办**与**按时间点合并的吃药分组**（药品生效下界为 `max(创建日, 开始日期)`，绝不向创建日前的历史日期误标漏服）。
- **克制清爽的月历打点**：
  - **默认仅展示普通定时待办圆点**（单次定时待办为蓝色圆点，纯重复待办为琥珀色圆点），避免每天吃药把整张月历铺满圆点造成视觉干扰。
  - 当存在启用药品时，月历顶栏提供轻量 **`💊 标记`** 开关（默认关闭，按需开启）；开启后叠加吃药状态圆点及图例（绿色=当日全服、红色=存在过点/往日未服、青绿色=未来计划服药日或今日尚未到点）。
- **选中日期下方的清晰日程时间轴**：
  - 顶部日期栏紧凑防换行（`+ 当日新建` 单行固定）。
  - **吃药时段卡片**：完整多行展示该时段每一种药的名称、剂量、非每日周期（如 `每 2 天`）、备注及打卡时间，不再单行截断省略；今日及往日支持整顿一键全服或单药独立打卡，未来日期以只读计划态展示防止误打卡；点击卡片**原地展开/收起只读日程详情**（完整时段、周期、起始日期与备注），不自动跳转编辑弹窗，仅在展开区底部提供显式「编辑吃药计划」入口。
  - **普通定时待办卡片**：标题与正文摘要多行清晰展示（不单行截断），点击进入**只读详情阅读页**，返回后仍停留在日历当前选中日期。

### 2.4 顶栏精简与设置中心（分段 Tab）
- **顶部工具栏保持极致精简**：
  - 桌面端：`[💊 吃药管理] [📅 日历] [📌 置顶] [↻ 同步] [🎛 设置] [× 隐藏]`
  - 手机端：`[💊 吃药管理] [📅 日历] [↻ 同步] [🎛 设置]`
  - 浅色/深色主题切换与 `todos.md` Markdown 预览均统一收纳进设置中心，避免顶栏拥挤。
- **Windows 桌面端设置**：`常规与桌面`（主题、**色弱友好模式**、提醒声音选择与试听、全局快捷键录制、窗口置顶、开机静默自启、Markdown 预览、打开本地数据目录、**检查更新**） | `WebDAV 同步`（支持坚果云模板、测试连接、立即同步、**自定义定时检查间隔（支持手动输入分钟数及 `关闭(0) / 15分 / 1小时 / 每天一次(1440)` 快捷填充，后台托盘隐藏自动暂停轮询，并启用 `PROPFIND` 轻量指纹探测、无差异跳过上传与切换云端地址防误删保护）**，以及 **一键导出配置到剪贴板 / 从剪贴板或粘贴导入配置**，方便 PC 与手机秒级迁移凭据）。
- **Android 手机端设置**：`常规`（主题、**色弱友好模式**、提醒声音选择与试听、Markdown 预览、本地最近删除入口、**检查更新**） | `提醒权限`（通知/锁屏通知、锁屏全屏弹窗、后台耗电无限制、10 秒锁屏实测按钮） | `WebDAV 同步`（同样支持一键导出到剪贴板与自动读取剪贴板/粘贴框回退导入）。
- **GitHub Releases 自动检查更新（`settings.autoCheckUpdate`，默认开启）**：
  - 后端 `src-tauri/src/updater.rs` 通过 GitHub API（`fgao343/QuickTodo` `releases/latest`）比对语义化版本号，并自动匹配对应平台安装包资产（Android 匹配 `.apk`，Windows 匹配 `QuickTodo.exe` / `.exe`，缺省回退至 Release 网页）。
  - 启动时每 6 小时最多静默检查一次；发现新版本时顶部展示轻量更新条（支持一键跳转下载、查看 Markdown 更新日志或暂不提醒）。
  - 在 **设置 → 常规** 点击 **「检查更新」** 时：若检测到新版本，自动调用系统浏览器打开对应平台下载链接（Android 直接拉起 APK 下载页 / Windows 拉起 `.exe` 下载）并同时弹出更新详情窗。
- **色弱友好模式（`settings.colorblindMode`，双端本地持久化，兼容浅色/深色主题）**：保留应用原有清爽界面配色不变，重点强化**日历标记区分度**（放大至 7–8px 并采用蓝/黄/橙高对比色 + 5 种不同形状/符号：蓝实心圆 `●`=定时待办、金黄菱形 `◆`=重复待办、蓝对勾 `✓`=当日全服、空心蓝环 `○`=吃药待服、亮橙三角 `▲`=吃药漏服），同时为逾期/未打卡胶囊补充 `⚠` 标识与橙色边框。
- **可选提醒声音（`settings.reminderSound`，双端一致，切换即试听）**：
  - `chime`（清脆风铃，默认）、`bell`（明亮铃铛）、`digital`（电子闹钟）、`soft`（温柔轻提示）、`system`（系统默认提示/闹钟铃声）、`mute`（静音仅弹窗）。
  - 桌面端通过 Web Audio API / 原生 `MessageBeep` 播放；Android 端由 `ReminderAlarmReceiver` 启动前台服务 **`ReminderPlaybackService`**（`foregroundServiceType="mediaPlayback"`，受 `setAlarmClock` 精确闹钟白名单豁免），同步申请瞬态 `AudioFocus`（戴蓝牙/有线耳机也能压低背景音乐清晰播报）并用 `MediaPlayer` 播放缓存 `.wav` 旋律（优先 `USAGE_ALARM`，闹钟音量为 0 时回退 `USAGE_MEDIA`）配合 `VIBRATE` 震动，彻底规避 ColorOS 后台广播进程冻结导致的无声问题；播完后 `STOP_FOREGROUND_DETACH` 保留通知栏卡片并自动释放服务。

---

## 3. 跨端提醒架构

### 3.1 Windows 桌面端
- **窗口与托盘**（`src-tauri/src/desktop.rs`）：主窗口默认 `visible: false`，待前端首屏渲染完成后通过 `notify_frontend_ready` 显示（彻底消除冷启动白屏窗口及 `--minimized` 开机自启白框闪烁）；系统托盘常驻、关闭窗口隐藏到托盘、全局快捷键（默认 `Alt+Q`）智能呼出（若窗口未显示、已最小化或被其他窗口遮挡不在前台，单次按键立即拉到前台并聚焦输入框；仅在窗口已处于前台时再次按下才隐藏到托盘）、`Esc` 逐层关闭弹窗/清空草稿/隐藏窗口、开机自启附带 `--minimized` 参数。
- **后台提醒轮询与音频唤醒**（`src-tauri/src/lib.rs` + `src/main.ts`）：每 10 秒检查一次，提醒到点时：
  - 自动调用 `desktop::alert_reminder_window` 将隐藏在托盘的窗口拉到前台并触发原生 `MessageBeep(0x40)` 系统提示音，同时前端通过 **Web Audio API** 播放清脆双遍三音阶提醒铃声（无外部音频依赖），确保无论是否装 MSI 或是否处于专注模式都有明确声音提示。
  - 普通待办到达 `reminderAt` → 发送系统通知并触发前端 `quicktodo://reminder` 横幅（支持标记完成 / 推迟 10 分钟）。
  - 所有到达同一分钟 `HH:MM` 且当日未打卡的启用药品 → **合并为一条系统通知**（`💊 08:30 该吃药啦（共 N 种）`）并触发 `quicktodo://med-reminder` 横幅，点击「✓ 全部已服 / 一键打卡」一次完成该时段全部药品。
  - **跨端状态自动核销**：无论是本机在卡片/日历中打卡，还是另一端（如手机）打卡后通过 WebDAV 同步拉回最新状态，前端 `reconcileActiveReminderBanners` 会自动剔除已服药品并在该时段全部已服（或待办已完成/推迟/删除）时自动关闭顶部置顶提醒横幅。

### 3.2 Android 手机端（原生闹钟 + 锁屏全屏唤醒）
- **为何不用 `tauri-plugin-notification` 调度**：该插件的 Kotlin 调度解析严格要求 3 位毫秒格式，而 Rust 默认输出 9 位纳秒导致静默失败。因此 `mobile_reminders.rs` 保持空操作，全部闹钟由原生 Kotlin 接管。
- **JS ↔ Kotlin 桥接**（`src/api.ts` → `MainActivity.kt` → `ReminderAlarmHelper.kt`）：
  - WebView 注入 `@JavascriptInterface` 对象 `window.QuickTodoAndroid`（`proguard-rules.pro` 显式 `-keep` 防止 R8 混淆剥离）。
  - 前端 `androidSettings.syncReminders(todos, medications)` 将：
    - 普通定时待办组装为单条闹钟（支持 `every:<N>` 间隔重复）；
    - 已启用药品以原始 `kind = "med_plan"` 计划列表持久化到 Kotlin `SharedPreferences`，由 `ReminderAlarmHelper.kt` 按时间槽 `slot` 动态计算下一次至少有 1 种药命中的日期，并将**当天该时间槽下所有不同周期命中的药品**（如每天 08:30 的 A药 + 隔天 08:30 的 B药）自动合并为**单条精确闹钟**（`notifId = stableId("med_slot#<slot>")`，`todoIdCsv = "idA,idB"`，标题 `💊 08:30 该吃药啦（共 2 种）`）。
  - `ReminderAlarmHelper.kt` 使用 `AlarmManager.setAlarmClock` 精确调度（避免 Doze 延迟），并在 `ReminderAlarmReceiver` 触发时自动调用 `rescheduleMedSlotAfterFire`（或普通待办的 `computeNextRepeatMs`）重新按规则合并续约下一次闹钟；`ReminderBootReceiver` 负责开机/覆盖安装后按持久化规则实时重算并恢复闹钟。
  - 到点时通过 `PowerManager` 短暂亮屏并拉起高优先级通知渠道 `quicktodo_alarm_reminders_v4`（走 `USAGE_ALARM` 闹钟音频通道 + 强震动）的 `setFullScreenIntent` → **`ReminderAlertActivity.kt`**（`showWhenLocked="true"`、`turnScreenOn="true"`）全屏弹窗，使用 `MediaPlayer`（`USAGE_ALARM` + `TYPE_ALARM` 循环响铃 30 秒，点按钮立停）与持续节奏震动，即使手机普通通知调低/静音也能响起。
  - **通知栏与锁屏直接一键打卡**：
    - 吃药提醒通知在 Android 通知栏卡片上直接提供 **`✓ 全部已服`**（单药为 `✓ 已服打卡`）与 **`10 分钟后再提醒`** 快捷操作按钮（由 `ReminderNotificationActionReceiver` 处理），无需打开 App 或解锁进入主界面即可在通知栏一键完成打卡或推迟；点击打卡后立即停止响铃/震动、关闭可能显示的锁屏弹窗并清除该时段通知。
    - 无论是在通知栏还是在锁屏全屏页点击打卡，`recordPendingCheckin` 都会拆分 `todoIdCsv` 将所有对应药品 ID、准确触发日期与打卡时间写入 `SharedPreferences`（并同步标记本地缓存的今日已服时段防止重启误响）；同时由原生后台线程（通知栏广播使用 `goAsync()`）**直接读取本机缓存的 WebDAV 配置并向云端 `todos.json` 写入本次打卡**，即使手机 App 已划掉或处于锁屏休眠状态也能立即同步到云端供 PC 拉取；若 App 进程仍在内存中，也会同步通过 `MainActivity.notifyPendingCheckinsUpdated()` 立即触发前端落盘与双向同步。
  - **完成/打卡后自动清除通知栏提醒**：无论是在手机 App 内点击「一键全服」/ 勾选完成待办，还是在电脑端打卡/完成待办后通过 WebDAV 同步回手机，`ReminderAlarmHelper.syncAllFromJson` 都会结合 `NotificationManager.activeNotifications` 实时对账与本地已触发通知/已推迟闹钟记录（`fired_notifs_json`、`snoozed_alarms_json`，规避一次性到期提醒从 `alarms_json` 移除后漏清及重复推迟叠加 ID），按规范化基础 ID、时段 `EXTRA_SLOT` 与任务 `EXTRA_TODO_ID` 自动清除对应通知栏卡片、取消待响的 10 分钟推迟闹钟、停止 `ReminderPlaybackService` 并关闭匹配的锁屏弹窗（同时保留测试闹钟与无关通知）。
- **ColorOS 等国产系统建议放行权限**：通知与锁屏通知、锁屏全屏弹窗 (`USE_FULL_SCREEN_INTENT`)、耗电管理 → 后台无限制。
- **系统返回手势支持**：`MainActivity.kt` 覆写 `handleBackNavigation = false` 并注册 `OnBackPressedCallback`，将侧滑/按键返回转发给前端 `window.__quicktodoHandleBack()` 按层退出（提醒弹窗 → 吃药管理/标签管理/设置/预览/回收站弹窗 → 详情页内改名/加标签/编辑模式 → 详情阅读页 → 日历视图 → 清空搜索 → 返回「全部」视图），到达主页根视图时通过 `moveTaskToBack(true)` 平滑退居后台，避免误退应用。

---

## 4. 数据模型与文件布局

### 4.1 核心数据结构（`src-tauri/src/models.rs` / `src/types.ts`）
- **`TodoStoreData`**（云端 `todos.json` 根结构）：
  - `schemaVersion: u32`
  - `lastModified: String`（UTC ISO-8601）
  - `lastMdHash: Option<String>`
  - `items: Vec<TodoItem>`（纯普通待办，不序列化 `isDeleted` / 旧吃药字段）
  - `medications: Vec<MedicationPlan>`（独立吃药计划列表，空时省略）
- **`MedicationPlan`**：
  - `id: String`
  - `name: String`
  - `dosage: String`（可选）
  - `note: String`（可选）
  - `dailyTimes: Vec<String>`（升序去重 `"HH:MM"` 列表）
  - `repeatRule: String`（`"daily" | "weekdays" | "weekly" | "monthly" | "every:<N>"`，其中 `N ∈ [2, 365]`；`TodoItem.repeatRule` 同步支持 `"every:<N>"`）
  - `startDate: Option<String>`（可选本地日期 `"YYYY-MM-DD"`，空时不序列化，用作 `every:<N> / weekly / monthly` 锚点；缺省时回退 `createdAt` 本地日期）
  - `enabled: bool`
  - `checkins: BTreeMap<String, BTreeMap<String, String>>`（`YYYY-MM-DD` → `HH:MM` → 实际打卡 `HH:MM`，自动保留最近 90 天）
  - `createdAt / updatedAt: String`
- **旧版自动迁移**：`strip_deleted` 加载旧版 `v1.4.x` `todos.json` 时，会自动将带有 `todoType == "medicine"` / `dosage` / `dailyTimes` 的旧任务无损迁移至 `medications`，用户无需手动重建。

### 4.2 本地与云端文件分工
| 文件 | 位置 | 用途 |
|---|---|---|
| `todos.json` | 本地 + WebDAV 云端 | 本地存完整数据；云端仅存**未完成待办 + 吃药计划**热数据（紧凑 JSON + GZip，零 `tombstones`） |
| `completed.json` | 仅 WebDAV 云端 | **已完成待办**冷归档（紧凑 JSON + GZip；未变更时不下载、不上传） |
| `todos.md` | 仅本地 | 自动导出的可读 Markdown（含 `## 💊 每日吃药` 展示段与待办清单，不上传云端省流量） |
| `last_synced.json` | 仅本地 | 上次同步基准快照（Three-Way Merge `base`） |
| `sync_state.json` | 仅本地 | 上次同步的远程目录与文件指纹缓存（用于低流量变更探测） |
| `trash.json` | 仅本地 | 最近删除回收站（保留 30 天） |
| `settings.json` | 仅本地 | 主题、快捷键、置顶、自启及 WebDAV 凭据 |

> 同步冲突合并细节见 [SYNC_PROTOCOL.md](../SYNC_PROTOCOL.md)。

---

## 5. 工程结构、构建与交付规范

### 5.1 关键源码路径
- **Rust 后端** (`src-tauri/src/`)：`models.rs`（模型与时间工具）、`merge.rs`（三方合并与单元测试）、`storage.rs`（本地读写与回收站）、`markdown.rs`（Markdown 双向导出/解析）、`webdav.rs`（WebDAV 客户端）、`updater.rs`（GitHub Releases 检查更新与版本比对）、`commands.rs`（Tauri Command 接口）、`desktop.rs`（桌面托盘/快捷键/自启/外链打开）、`lib.rs`（初始化与提醒轮询）。
- **Android 原生层** (`src-tauri/gen/android/app/src/main/java/com/quicktodo/app/`)：`MainActivity.kt`、`ReminderAlarmHelper.kt`、`ReminderAlertActivity.kt`。
- **共享前端** (`src/`)：`main.ts`、`api.ts`、`types.ts`、`utils.ts`、`icons.ts`、`styles.css`。

### 5.2 构建环境与关键配置
- 使用官方 `npm` / `cargo` / `tauri` 工具链。
- Android 构建固定要求：
  - `compileSdk = 36`、`targetSdk = 36`、`minSdk = 24`（`src-tauri/gen/android/app/build.gradle.kts`）。
  - `kotlin.incremental=false`（`src-tauri/gen/android/gradle.properties`，规避 Windows 跨盘符 `C:\` / `F:\` 增量编译报错）。
  - `proguard-rules.pro` 保留 `com.quicktodo.app.AndroidSettingsBridge` 所有 `@JavascriptInterface` 方法。

### 5.3 版本号、成品输出与 GitHub Actions 自动打包
- **版本节奏与同步**：同一批需求打磨与 Bug 修复**保持同一个版本号**，不再每修一次就跳号；正式升版时同步更新 5 处：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`src-tauri/src/webdav.rs`（User-Agent）、`src/main.ts`（设置页底部版本号）。
- **本地成品目录**：`release/`
  - Windows：`release/QuickTodo.exe`
  - Android：**必须带版本号与编译时间戳**：`release/QuickTodo-android-v<version>-<yyyyMMdd-HHmm>.apk`
- **GitHub Actions 云端自动打包（`.github/workflows/release.yml`）**：
  - **触发方式**：① 推送 `v*` 标签（如 `git tag v1.8.0 && git push origin v1.8.0`）自动并行编译 Windows（`QuickTodo.exe`）+ macOS Universal DMG（`QuickTodo-macos-v<version>-universal.dmg`，同时兼容 Apple Silicon 与 Intel）+ Android arm64 APK 并发布到 GitHub Releases；② 在 GitHub 网页 `Actions → Build & Release QuickTodo → Run workflow` 手动触发（可选是否同时创建 Release，始终上传 Artifacts 供下载）。
  - **macOS 安装与更新**：未配置 Apple Developer 签名公证时，首次打开需执行 `xattr -cr /Applications/QuickTodo.app` 或在系统设置中放行；`updater.rs` 已适配 macOS 平台优先匹配 Release 中的 universal `.dmg`。
  - **Android 固定签名（强烈推荐配置一次）**：`build.gradle.kts` 支持通过 GitHub Secrets（`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`）使用固定签名证书，确保云端每次编出的 APK 签名一致、可直接覆盖安装不丢本地数据；未配置时自动回退 debug 签名仍可正常出包。
