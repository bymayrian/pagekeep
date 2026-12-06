# 留页 · PageKeep

**中文** | [English](#english)

**留页（PageKeep）** 是给设计师与产品人做的网页灵感收藏夹（macOS Chrome 扩展）。看到惊艳的网页排版、配色与交互动效时，可以随手按需截图、联动 OBS 录下高帧率交互动效、保存离线快照，或收集前端公开资源。所有内容保存在本机收藏库，之后可随时按标题、备注或标签检索回看。

## 第一次使用

需要 macOS、Google Chrome 120 或更新版本，以及 Node.js 22 或更新版本。录屏另需 OBS Studio，内置的 obs-websocket 版本须为 5.3.0 或更新版本。留页无需构建，日常使用无需安装 npm 依赖或配置 API Key。[OBS 录制目录接口文档](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md#setrecorddirectory)

可以从 GitHub 下载源码并解压，也可以用 Git 克隆。

```sh
git clone https://github.com/bymayrian/pagekeep.git
cd pagekeep
```

### 1. 启动本地助手

在项目目录运行 `npm start`，也可以双击 **`启动留页.command`**。保持终端窗口开着，助手会在 Chrome 打开本地收藏页。

文件默认存到项目目录下的 **`收藏库/`**。需要指定其他位置时，在启动前设置 `PAGEKEEP_DATA_DIR` 为目标目录的绝对路径。

### 2. 加载 Chrome 扩展

1. 在 Chrome 地址栏输入 `chrome://extensions`。
2. 打开右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本目录的 **`extension` 文件夹**。
4. 在 Chrome 工具栏的扩展菜单中，把「留页 · 网站收藏」固定。

这是本地开发版，尚未发布到 Chrome 应用商店。移动源码目录后需要重新加载扩展。

### 3. 配对收藏库

1. 在本地收藏页点击「连接插件」，复制配对码。
2. 打开留页插件 →「设置」。
3. 粘贴配对码，点击「连接并保存」。

完成这一步就可以截图、保存网页和收集前端资源。

### 4. 配对 OBS（录屏时需要）

1. 打开 OBS →「工具」→「WebSocket 服务器设置」。
2. 启用 WebSocket 服务器，保留密码验证，复制服务器密码。
3. 在留页设置里填入端口（默认 `4455`）和密码，点击「保存并检查 OBS」。
4. 在 OBS 中选择要录制的 Chrome 窗口和音频。

设置页的「备份并应用预设」会把输出改为与当前画布一致的分辨率、60fps、高质量和混合 MP4，并切到简单输出模式。应用前会备份当前设置，也可以恢复。**应用或恢复后，退出并重新打开 OBS 再录制**，让编码器和封装格式生效。录制前可在 OBS 预览中检查来源分辨率和裁切。

## 平时怎么用

| 想保存什么 | 操作 | 保存结果 |
| --- | --- | --- |
| 当前画面 | 点击「截图 → 当前画面」 | 原始采集像素的 PNG |
| 长页面 | 点击「截图 → 整页」，保持标签页在前台 | 拼接 PNG；完成后恢复滚动位置 |
| 一小块设计 | 点击「截图 → 选区域」，在网页上拖动 | 局部 PNG；Esc 取消 |
| 交互与动效 | 点击「录屏」，检查 OBS 预览并勾选确认，再开始 | 你操作网站，完成后点击「停止并保存」 |
| 离线网页 | 点击「网页存档」 | MHTML；从收藏详情用 Chrome 打开检查 |
| 前端实现参考 | 点击「前端资源」，允许读取列出的资源域名 | DOM、样式、脚本、图片等文件及资源清单 |

同一页面的多次采集归入同一条收藏；不同页面分别保留。可以在采集时填写备注与标签，也可以在收藏详情里补充。标题、网址、备注和标签都能搜索。

OBS 录制前需要查看实际输出预览。插件使用 OBS 当前场景，不自动切换捕获来源。点击开始后可以关闭插件面板；红色 `REC` 标记表示本次会话仍在录制。录像直接写到收藏目录，结束后恢复原录制目录。用户自行启动的其他录制不会被插件主动接管。

## 保存边界

- **整页截图**以开始截图时已加载的高度为准。建议先浏览一遍，触发懒加载。虚拟列表、内部滚动区域、横向布局及随滚动变化的特效，适合分段截图或录屏。固定栏只保留一次，截图期间会暂停 CSS 动画，并在结束后恢复。单图上限为 6400 万像素、单边 32760 像素；超过上限会提示分段保存。
- **网页存档**保留已加载页面，不承诺完整离线交互。在线接口、流媒体、WebGL、登录状态和未来浏览器兼容性，都可能影响回看。重要动效建议同时录屏。
- **前端资源**用于阅读和研究，保存的是公开发布的前端文件；不包含后端源码，不重写依赖路径，不承诺独立运行。最多尝试 120 个资源、每个 15MB、累计约 100MB、最长 150 秒。失败或跳过的 URL 与原因会写入 `资源清单.json`。下载请求不携带网站 Cookie，部分鉴权资源可能失败。
- **录像验证**会检查文件存在且非空。收藏页播放成功后显示浏览器实际解码的尺寸和时长；帧率标注来自 OBS 录制设置。MKV 或部分编码可能需要用系统播放器打开，建议使用 MP4 / H.264。

## 文件、隐私与恢复

素材和每条收藏的 `收藏信息.json` 都是普通本地文件，直接备份整个「收藏库」即可。卸载扩展时文件会保留。在收藏详情里删除收藏会一并删除对应的本地文件。

助手仅监听 `127.0.0.1:38477`，通过配对码验证扩展。下载的 HTML、脚本和 SVG 不在收藏页的可信来源下执行。项目没有云同步、统计上报或外部 AI 服务。

配对码和 OBS 连接配置保存在 `.local/config.json`（仅当前用户可读写）；录制会话和画质备份也在 `.local`。不要公开分享 `.local` 或带登录内容的收藏文件。

如果助手中途退出，OBS 可能继续录制。重新启动助手后，点击插件里的「停止并保存」可尝试恢复会话。如果已在 OBS 手动停止，打开录屏面板会尝试整理现有文件。原视频始终保留在对应收藏目录。

## 开发与验证

```sh
npm run check
npm test
```

- `extension/`：无需构建的 Chrome Manifest V3 扩展。
- `companion/`：Node.js 本地助手、OBS WebSocket 适配器和收藏页。
- `tests/core.test.mjs`：文件保存、访问边界、视频 Range 请求和 OBS 会话恢复等检查。
- `tests/obs-wire.test.mjs`：OBS WebSocket 密码握手、并行请求配对、事件与断线处理。
- `tests/obs-launch.test.mjs`：OBS 延迟启动、连接重试与鉴权错误。

可选的 Chrome 集成验证需要已安装 Playwright 和 Google Chrome。先关闭本地助手，运行 `node scripts/ui-fixture.mjs` 启动独立测试站点，再从项目目录的另一个终端设置 `PAGEKEEP_PLAYWRIGHT` 为本地 Playwright 包的 `index.mjs` 绝对路径，运行 `node scripts/browser-qa.mjs`。测试使用临时浏览器资料夹，截图和结果保存在 `output/playwright/`。

OBS 接口行为已对照 [官方录制接口实现](https://github.com/obsproject/obs-websocket/blob/master/src/requesthandler/RequestHandler_Record.cpp) 和 [官方配置接口实现](https://github.com/obsproject/obs-websocket/blob/master/src/requesthandler/RequestHandler_Config.cpp) 核查：录制请求需要等待实际状态，写入编码设置后需要重新初始化 OBS 输出。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。

---

<a id="english"></a>

## English

**PageKeep (留页)** is a local-first Chrome extension for designers and product builders on macOS to save inspiring web designs before they change or go offline.

Whenever you come across great typography, layout, or motion design, PageKeep lets you capture it directly into a searchable local library—with tags, notes, and zero cloud dependencies:

- **Screenshots**: Viewport PNG, stitched full-page PNG (pausing CSS animations & deduplicating sticky headers), or region selection.
- **Motion Recording**: Paired with **OBS Studio** (`obs-websocket` 5.3+) for 60fps MP4 interaction & motion capture straight into your collection folder.
- **Offline Web Snapshots**: Single-file MHTML archives for offline inspection.
- **Frontend Assets**: Collect publicly served DOM, stylesheets, scripts, and images (`manifest.json` log included) for design & implementation study.

### Quick Start (macOS)

Requires **macOS**, **Google Chrome 120+**, **Node.js 22+**, and optionally **OBS Studio** (for screen recording). No build step or `npm install` needed for daily use.

1. Clone the repository and start the local companion server:
   ```sh
   git clone https://github.com/bymayrian/pagekeep.git
   cd pagekeep
   npm start
   ```
   *(Or double-click `启动留页.command` in Finder.)*
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `extension/` folder.
3. Click **Connect Extension (连接插件)** in the local library page, copy the pairing code, and paste it into the PageKeep extension settings.
4. *(Optional)* Enable the OBS WebSocket server (`Tools → WebSocket Server Settings`) and enter your port (`4455`) and password in PageKeep settings to enable motion recording.

### License

Released under the [MIT License](LICENSE).
