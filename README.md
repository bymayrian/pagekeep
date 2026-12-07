# 留页 · PageKeep

**中文** | [English](#english)

**留页（PageKeep）** 是给设计师与产品人做的本地优先网页灵感收藏夹（Chrome Manifest V3 扩展）。看到惊艳的网页排版、配色与交互动效时，可以随手按需拍下高清截图、自适应拼接超长整页、**免安装直接录制浏览器滚动与跨标签页交互**、保存离线快照，或收集前端公开资源。所有内容保存在本机收藏画廊，随时按标题、备注或标签检索回看。

## 第一次使用（装上即用 · 零配置）

### 1. 加载 Chrome 扩展（完成这步即可直接使用！）

1. 下载或克隆本仓库：
   ```sh
   git clone https://github.com/bymayrian/PageKeep.git
   cd PageKeep
   ```
2. 在 Chrome 地址栏输入 `chrome://extensions`，打开右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本仓库里的 **`extension` 文件夹**。
4. 在 Chrome 工具栏把「留页 · 网站收藏」固定。

**现在就可以在任意网页点击「截图」「录屏」「网页存档」或「前端资源」了！** 插件内置了本机浏览器直存库（IndexedDB）与无框瀑布流灵感画廊，**无需打开终端、无需启动后台或填写配对码**，点击「打开收藏库 ↗」即可浏览或下载原文件。

---

### 2. 可选进阶：同步到本机普通文件夹 & 开机后台静默运行

如果你希望采集的文件直接以普通文件夹形式实时写进本机磁盘（默认保存在项目目录下的 **`收藏库/`**，也可通过环境变量 `PAGEKEEP_DATA_DIR` 指定路径）：

1. 双击本目录里的 **`启动留页.command`**（会自动转入后台静默运行并在浏览器打开本地收藏页，随后可直接关闭终端窗口；需要 Node.js 22+）。
2. 在收藏页右上角点击「连接插件」复制配对码 → 打开插件「设置」粘贴并保存；可顺手开启「开机静默自启」。

### 3. 网页交互录屏（内置免安装录屏 + 外部视频拖入 + 可选 OBS 联动）

- **内置免安装录屏（默认推荐）**：点击插件「录屏 → 录制整个浏览器操作（含新开页面）」，无需安装 OBS 或任何外部软件，完整记录鼠标轨迹、上下滚动与新打开的标签页，录完点击「停止共享」即自动归档并在收藏库内联播放。也支持一键静默只录当前单页。
- **拖入外部录屏 / 图片**：若习惯使用 CleanShot X、Screen Studio 或系统录屏（`⇧⌘5`），点开收藏详情页直接将 MP4 / MOV / WebM 或图片拖入窗口即可归档。
- **OBS Studio 专业联动（可选）**：需要麦克风解说或超长高码率录制时，可在 OBS 开启「工具 → WebSocket 服务器设置」（obs-websocket 5.3+），并在插件设置页填入端口（默认 `4455`）与密码连接；设置页支持一键备份并写入原画布尺寸 60fps MP4 高清预设。

## 平时怎么用

| 想保存什么 | 操作 | 保存结果 |
| --- | --- | --- |
| 当前画面 | 点击「截图 → 当前画面」 | 原始视网膜清晰度 PNG |
| 超长网页 | 点击「截图 → 整页」 | 自动滚动去重固定栏，自适应合成超长高清长图并恢复原滚动位置 |
| 局部细节 | 点击「截图 → 选区域」，在网页上拖动框选 | 局部高清 PNG（按 `Esc` 取消） |
| 交互与动效 | 点击「录屏」，选择浏览器窗口录屏（或单页/OBS） | 60fps 动态交互视频，收藏库直接内联回放 |
| 离线网页 | 点击「网页存档」 | 单文件 MHTML 离线快照，原站改版或下线后仍可在 Chrome 打开 |
| 前端实现参考 | 点击「前端资源」，授权读取资源域名 | 公开 DOM、样式、脚本、图片素材及 `资源清单.json` |

同一页面的多次采集会自动归入同一条收藏，支持单独删除某一份截图/录像，或整条删除收藏。

## 保存边界与隐私安全

- **整页截图**：以开始采集时已加载的高度为准（建议先滚一遍触发懒加载），自动识别页面内部滚动容器并保留全屏背景层；单屏 3D 虚拟滚轮网站会自动保存当前高清视口并提示使用录屏。
- **网页存档与前端资源**：网页存档保留已加载页面；前端资源仅收集公开发布的前端文件（最多 120 个资源、单文件 15MB、累计 100MB），不包含服务端源码，不携带 Cookie。
- **纯本地隐私**：本地助手仅监听 `127.0.0.1:38477` 并校验配对码；下载的 HTML/JS/SVG 绝不在可信源下内联执行。无云同步、无统计暗桩、无外部服务器依赖。配对码与配置保存在 `.local/`（已被 `.gitignore` 忽略，请勿公开分享）。

## 问题反馈与联系作者

- **插件内一键提工单**：遇到报错时，小窗与录屏页会自动弹出「一键提工单 ↗」，自动附带已脱敏的报错信息、触发功能、目标网站域名与浏览器环境跳转至 [GitHub Issues](https://github.com/bymayrian/PageKeep/issues/new)；日常也可通过小窗底栏「反馈」、设置页或收藏画廊右上角「问题反馈」随时提交。
- **联系作者**：[github.com/bymayrian/PageKeep](https://github.com/bymayrian/PageKeep) · [mayrian.top](https://mayrian.top)

## 开发与验证

```sh
npm run check
npm test
```

## 许可证

本项目采用 [MIT 许可证](LICENSE)。

---

<a id="english"></a>

## English

**PageKeep (留页)** is a local-first Chrome extension (Manifest V3) for designers and product builders to capture and organize inspiring web designs, layouts, and interactive motion before websites change or go offline.

### Highlights

- **Zero-Setup Out of the Box**: Load the unpacked `extension/` folder in `chrome://extensions` and capture right away—built-in IndexedDB vault and frameless Masonry inspiration gallery work standalone with zero terminal setup.
- **Crisp Retina Screenshots**: Viewport PNG, region selection, and adaptive ultra-long full-page stitching (handles SPA scroll containers, preserves 100vh fixed backdrops, deduplicates sticky navbars, and restores scroll position).
- **Built-in Zero-Install Screen Recording**: Record full browser window interactions (cursor path, smooth scrolling, and newly opened tabs) or single-tab motion at up to 60fps with instant inline playback—plus drag-and-drop external video import and optional **OBS Studio** (`obs-websocket` 5.3+) integration.
- **Offline Snapshots & Frontend Assets**: Single-file MHTML archives and publicly served DOM/CSS/JS/image asset bundles with manifest logs.
- **Optional Local Folder Sync**: Double-click `启动留页.command` (or run `npm start` with Node.js 22+) on macOS to store every item as plain files in Finder with optional background login autostart.
- **1-Click Privacy-Safe Issue Reporting**: Inline diagnostic & pre-filled [GitHub Issue](https://github.com/bymayrian/PageKeep/issues/new) generator with automatic token and path redaction.

### Quick Start

1. Clone the repository:
   ```sh
   git clone https://github.com/bymayrian/PageKeep.git
   cd PageKeep
   ```
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `extension/` directory.
3. *(Optional)* For plain Finder folder storage or OBS Studio control on macOS, double-click `启动留页.command` and pair once in extension settings.

### Feedback & Contact

- Issues & Feature Requests: [github.com/bymayrian/PageKeep/issues](https://github.com/bymayrian/PageKeep/issues)
- Author: [Mayrian (mayrian.top)](https://mayrian.top)

### License

Released under the [MIT License](LICENSE).
