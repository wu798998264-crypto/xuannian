# 玄念 9.4.0 开发和验收指南

本轮以 9.3.12 的数据格式、窗口操作和对外接口为兼容基线。先看 `src/main.js` 了解启动和退出，再根据下表进入对应模块。主窗口、快捷面板和便签依然是三个独立的 Electron 窗口。视频解析页保留原布局。

## 代码从哪里改

| 需求 | 主要代码 | 必查测试 |
| --- | --- | --- |
| 启动、退出、升级保护 | `src/main.js`、`src/main/migration.js`、`src/upgrade-checkpoint.js` | `upgrade-checkpoint.js`、`windows-upgrade.js`、`migration-journals.cjs`、`clipboard-startup-electron.js` |
| 资料、分类、收藏、回收记录 | `src/main/store.js`、`src/main/sync.js`、`src/collection-commands.js`、`src/note-changes.js` | `profile-state.cjs`、`failure-recovery.cjs`、`performance-interactions-electron.cjs` |
| 附件、迁移、备份包 | `src/main/attachments.js`、`src/main/asset-migration.js`、`src/favorites-*.js` | `asset-migration.cjs`、`favorites-package.js`、`favorites-transfer-electron.js` |
| 剪贴板采集、粘贴 | `src/main/clipboard*.js`、`src/main/paste-target.js`、`src/native/` | `clipboard-events.cjs`、`capture-lifecycle.cjs`、`platform-io.cjs` |
| 快捷键、快捷面板、便签 | `src/main/shortcuts.js`、`src/main/preferences.js`、`src/main/quick-panel.js`、`src/main/sticky-*.js` | `quick-latency-electron.js`、`window-owners.cjs`、`mac-hotkeys-electron.cjs` |
| 全盘搜索、缩略图 | `src/file-search.js`、`src/main/thumbnails.js`、`src/native/XuanNianFileSearchHelper.cs`、`src/ui/index/file-*.js` | `search-recovery.cjs`、`search-surface-electron.js`、`file-window-electron.cjs` |
| 媒体、解析、任务、发布文件 | `src/main/media-*.js`、`src/main/embedded-browser.js`、`src/yunx-*`、`src/media-*.js`、`integration/` | `video-task-electron.cjs`、`media-stream-electron.cjs`、`media-navigation-electron.js`、`media-progress-electron.js` |
| 自动更新 | `src/main/updates.js`、`src/release-*`、`scripts/build.js` | `update-resume.cjs`、`build-launcher.cjs`、`scripts/verify-windows.cjs` |

表中的测试默认位于 `tests/`。页面脚本分别在 `src/ui/index`、`src/ui/quick`、`src/ui/sticky`，跨窗口的内容处理、查找和指针手势在 `src/ui/shared`。各 HTML 中的脚本按照浏览器实际顺序加载。构建时由 `scripts/prepare-renderers.cjs` 按页面声明的顺序生成三个独立脚本，每个窗口只加载自己的脚本。开发时仍按原文件逐个加载。新增文件后需检查页面引用和构建文件清单。

## 一次编辑如何传播

1. 页面经 `src/preload.js` 的显式接口发送操作、目标 ID 和变化字段。预加载脚本只传递数据给回调，监听函数返回可调用的解除订阅方法。
2. 主进程在最新内存状态上应用修改。相同内容需要维持对象身份，修改一行时要替换该行对象。文本索引和增量同步依赖这一约定。
3. 普通资料和剪贴板日志分别排队写入。写入程序先完成临时文件、同步和备份，再替换目标。保留旧版读写接口用于兼容。新增交互应优先使用按 ID 的操作，避免把页面持有的整份旧数组写回。
4. 主窗口隐藏或最小化时合并通知。窗口就绪并可见后，按记录、收藏、便签各自的版本发送变更。分类、关联条目和剪贴板备份在同一次通知中更新。缺少增量时重读完整快照。更新资料不重绘未提交的设置表单。
5. 快捷面板有独立的版本和初始快照。冷启动时已打开的窗口可以先拿到首批完整记录，随后再取得其余数据。只展示首屏不能触发全量保存。重复唤出复用窗口，跨窗口拖动需要校验事件来源。便签草稿的异常恢复依赖仍在运行的主进程。
6. 退出和自动安装更新前等待写入完成。超时或写入失败时保留进程并提示用户。操作系统断电、强杀进程和磁盘损坏仍需要独立备份。

## 兼容和失败处理

- 个人资料保存在系统账号下的固定目录及用户指定位置。启动时校验 JSON、比较版本、恢复有效的备份或更新的剪贴板日志。目录不可用时给出错误。历史损坏原件另存。安装版由安装器保护升级资料，便携版和 Mac 还会在首次启动新版本时检查并备份托管附件。失败只清理本次创建的暂存目录。
- 用户主动导出的是收藏、分类及关联附件。内容包和升级保护用途不同。导出 ZIP 时流式写入并校验内容与附件。导入兼容缺少新版摘要的旧备份，并检查成员路径、重复路径、校验值及大小。旧 TAR 保留兼容读取。导入完成前再读当前资料，避免覆盖同时发生的修改。
- Windows 优先使用系统复制事件，定时轮询兜底。文件搜索优先使用 Everything。出现超时时可以返回 Windows 已索引目录的文件名匹配，界面标明覆盖范围，支持主动重试。主索引恢复时重查最新关键词。索引服务或目录未就绪时，空结果不能当作文件不存在的证据。
- 媒体库按本应用记录识别已下载文件。进度更新只更新需要变化的行，按任务 ID 对应文件。下载先写临时文件，完成检查后再发布，遇到同名文件保留原件。试听、菜单和内嵌验证需要核对请求与原条目。外部服务需要的真人验证由用户在软件内完成。
- 更新清单按平台和处理器架构选包。校验版本、字节数及摘要。Windows 安装版与便携版的更新流程不同。未受信任签名的 Mac 版本需要用户打开 DMG。模拟服务测试无法证明网络服务、系统签名和正式发布链路可用。

## 可复现检查

在独立工作树中安装锁定依赖。测试窗口使用独立目录和合成资料。Windows 构建还需要 .NET Framework 编译器、随仓库提供的搜索组件和本机媒体运行资源。旧版对照目录需要其对应依赖。只对可信的本地代码运行脚本。

```powershell
npm.cmd ci
node scripts/prepare-media-resources.cjs
npm.cmd run test:architecture
npm.cmd test
npm.cmd run test:all
```

`test:all` 串行运行核心和桌面回归。按系统标注跳过的项目应在目标系统补跑。请勿与压缩构建、另一个桌面测试或性能对照同时执行。单个桌面进程即使返回 0，也必须在输出中找到该项目的成功标志。

```powershell
$env:XUANNIAN_BUILD_OUTPUT = [IO.Path]::GetFullPath((Join-Path (Get-Location) '../windows'))
npm.cmd run dist:all
node scripts/verify-windows.cjs
$env:XUANNIAN_TEST_BUNDLE = Join-Path $env:XUANNIAN_BUILD_OUTPUT 'win-unpacked/resources/app.asar'
npm.cmd run test:bundle
```

构建脚本禁用自动发布。校验脚本从源码重新生成三个窗口脚本，逐字节核对随包应用文件、原生助手和媒体资源，并按应用的更新逻辑校验两个 EXE。包内套件使用开发版 Electron 加载指定 ASAR，覆盖窗口和 IPC。仍需在目标系统分别检查真实安装、签名、系统权限和正式升级。

```powershell
$base = '../../dist-9.3.12/source'
node scripts/source-size.cjs $base .
node scripts/source-size.cjs --project $base .
node scripts/measure-archive.cjs $base 5
node scripts/measure-paired.cjs $base $env:XUANNIAN_TEST_BUNDLE 3
node scripts/measure-paired.cjs $base $env:XUANNIAN_TEST_BUNDLE 5 daily
```

代码统计统一按 LF 归一化，默认包含根目录 JS 和 HTML 以及 `src`、`integration` 的源代码。第二种口径另含测试、构建脚本和 NSIS 安装脚本。两种均不含图片、第三方依赖、编译产物及生成目录。比较时不要把模块移动、删除弃用入口或压缩尺寸当作实际运行提速。

性能对照每轮交换顺序。归档脚本核对每条正文及附件内容。桌面脚本按相同脚本和数据运行两个版本，报告各轮中位数的中位数及各轮 P95 的中位数。批量摊销的计算时间与用户从输入到看到页面的耗时分开。每项测量的样本数和原始轮次保存在 JSON 中。

`daily` 另起进程测试主窗口就绪，分隔唤出快捷面板，在 Windows 上再测短文和长文资料库。剪贴板用合成通知触发采集，计时到首张卡片已可见，最后核对落盘日志与主窗口的 500 个记录编号。该项不计入系统把复制事件通知给玄念前的时间。
