# 默览 · Molan

Windows 上的 Edge 扩展，界面显示「默览 · Molan」，在 MCP 客户端中使用名称 `Molan`。Agent 可以在独立的无界面 Edge 里工作，也可以接着操作你选中的现有 Edge 标签页。支持 **MCP stdio** 和 CLI。

## 安装和接入

需要 Microsoft Edge 稳定版和 Node.js 22.12 或更高版本。发行包已含 npm 运行依赖。保留完整目录，扩展和本机程序需要配合使用。

1. 把压缩包解压到一个固定的本机目录。若已在项目目录中，直接双击 `install.cmd`。使用日常 Windows 账号运行，无需管理员权限。
2. 打开 `edge://extensions/`，开启 **开发人员模式**，选择 **加载解压缩的扩展**，选中当前目录下的 **`extension`** 文件夹。只需在日常 Edge 的一个配置文件中安装。
3. 在 Edge 扩展菜单中点 **默览 → 开启后台**。关闭小面板后仍可运行。工具栏的 `ON` 表示已连接，数字表示当前会话数。
4. 点击面板右上角的齿轮，在 **设置 → 接入 Agent** 下选择客户端并复制配置。将相应条目合并到现有配置，保留原有服务器和其他设置。配置使用本机绝对路径，在其他机器或目录上请重新安装并复制。
   - 通用 MCP：`local/mcp.json`，使用 `mcpServers.Molan`。若客户端有图形界面，选择本地 stdio，将 `command` 填入命令框，`args` 中的路径放入单独的参数框。
   - OpenCode V2：`local/opencode.json`，使用 `mcp.servers.Molan`，配置 [MCP 服务](https://opencode.ai/docs/mcp-servers/)。
   - Codex：把 `local/codex.toml` 中的 `[mcp_servers.Molan]` 段合并到自己的 `config.toml`。
   - 命令行：选择 **CLI**，复制命令可输出全部工具及参数说明。
5. 让客户端重新加载 MCP 配置。可以向 Agent 发送：**“请使用 Molan，在后台打开 https://developer.mozilla.org/zh-CN/，读出网页标题和主要标题，然后关闭该页。”**

已连接 MCP 只说明客户端发现了工具。扩展处于关闭状态时，网页操作会返回开启提示。远端云 Agent 需要有本机 MCP 或本机命令执行能力；仅支持远程 HTTP 的客户端不能直接接入。

更新原安装目录后，重新运行 `install.cmd` 注册 Molan 的本机主机，再在 `edge://extensions/` 重新加载扩展并点击 **开启后台**。在客户端用新生成的 `Molan` 条目替换旧条目。如果原先有待接入的标签页，请在重载后重新共享。

## 接着操作已打开的标签页

1. 切到已经登录或操作到一半的网页，在 **默览** 面板点击 **共享当前标签页**。面板会显示当前网站和「已准备共享」。关闭面板或切换标签都不会改变已选中的网页；如果想换一页，在另一标签上点击 **共享当前标签页**，即可替换原来等待接入的标签。
2. 对 Agent 说：**“请用 Molan 接入我刚共享的标签页，接着当前页面操作。”** Agent 调用 `browser_attach` 接入时，Edge 会显示调试提示。之后用返回的 `tab` 对同一个页面执行操作，继续使用登录态、未提交的表单和页内状态。
3. 在面板点 **结束**、在 Edge 调试提示中停止调试，或让 Agent 调用 `browser_close`，都能结束共享并保留原标签页。接入前可以在面板点 **撤回共享**。

若面板停留在准备或接入阶段，Agent 可调用 `browser_status`；本机也可运行 `node cli.mjs status` 查看扩展和主机版本、共享状态及失败原因。若显示 `host_reload_required` 或 `extension_reload_required`，在 `edge://extensions/` 重新加载默览，再开启后台；若 OpenCode 中缺少 `browser_attach`，在 `/mcps` 重新连接 `Molan`。

共享操作会反映在原页面上。在已授权网站内可以继续导航；离开原网站、关闭标签或停止后台时会解除共享。通过页面打开的新标签需要单独授权。共享模式的快照和元素操作目前针对主文档；可视区域内的画布等内容也可用截图坐标操作。

## 使用和控制

- 点击面板右上角的问号查看使用帮助。齿轮内的 **首页显示** 可切换会话与页面统计、会话最近操作。面板会在本机记住客户端选择和显示偏好。点击返回箭头或按 `Esc` 回到首页。
- 在扩展面板点击 **预览** 获取当前页面的静态截图，**刷新** 可重新获取。**结束** 或 **停止全部并断开** 会关闭相应的隔离页、解除共享并保留用户的原标签。已经提交给网站的操作无法撤回。
- 每个会话拥有自己创建的隔离页和已接入的共享标签。OpenCode 提供会话标识时，会在同一进程内继续区分会话。CLI 用 `--session` 区分任务，默认名为 `default`。同名 CLI 调用会接着上次的页面操作。
- 一个服务最多 8 个会话，每个会话最多 12 页。单会话空闲约 15 分钟后结束，整个服务 30 分钟无请求后自动断开。最后一个会话结束时释放无界面浏览器。重新开启需要点击扩展。
- `browser_open` 省略 `tab` 时仍在独立的无界面 Edge 中打开新页，登录态与日常浏览器隔离。已接入共享标签后，需要在原页继续时，显式传入该 `tab`。

## 命令行示例

在项目目录运行。所有命令都返回 JSON，支持完整的 `browser_` 前缀或简写。需要多个会话时，在每条命令的操作名前使用同一个 `--session` 值。

```powershell
node cli.mjs list
node cli.mjs --session docs open --url https://developer.mozilla.org/zh-CN/
node cli.mjs --session docs snapshot --limit 6000
node cli.mjs --session docs tabs
node cli.mjs --session docs screenshot --out page.jpg
node cli.mjs --session docs reset
```

共享原标签时，在面板授权后运行 `node cli.mjs --session docs attach`，再对返回的 `tab` 调用 `snapshot` 等命令。

`screenshot` 的 `--out` 只用于 CLI，使用新文件名，遇到同名文件会报错。省略时返回 JPEG 的 Base64。MCP 客户端直接接收图片内容；纯文本模型可只调用 `snapshot`。

### 工具

| 名称（省略 `browser_`） | 用途和主要参数 |
| --- | --- |
| `status` | 查看扩展与本机主机版本、共享状态和失败原因 |
| `tabs` | 查看当前会话内的页面编号、网址和共享状态 |
| `attach` | 接入刚在默览面板共享的现有标签页 |
| `open` | 打开 `url`，提供 `tab` 则使用已有页面；共享标签只允许同源导航 |
| `snapshot` | 返回无障碍树及元素 ref，可用 `offset`、`limit` 分段读取 |
| `click` / `hover` | 点击或悬停，传入 `target` |
| `fill` | 用 `text` 替换 `target` 输入框内容 |
| `select` | 按 `value` 选择原生下拉框选项 |
| `press` | 发送 `key`，如 `Tab`、`Enter`、`ArrowDown`，可指定 `target` |
| `scroll` | 按 `dy` 滚动像素，可指定 `target` |
| `wait` | 等待 `text` 或 `target` 可见，`timeout` 最多 15000 毫秒 |
| `screenshot` | 截取网页可视区；共享标签使用原页面的可视区尺寸 |
| `back` / `close` | 返回上一页；关闭隔离页或解除共享 |
| `reset` | 关闭本会话的隔离页和临时站点数据，并解除本会话的共享 |

多页面时显式传 `tab`。`target` 可用最近一次快照中的 `e7`、`f1e3`，也可用 `css:#submit` 或 `text:确定`。点击、悬停和滚动还支持 `point:640,400` 格式的网页像素坐标。页面变化后请重新获取快照。

## 权限与数据

扩展使用 `nativeMessaging` 与本机 `host.mjs` 通信，用 `debugger` 权限操作用户明确共享的标签页。MCP 和 CLI 经 Windows 命名管道调用本机服务，无需开放 HTTP 或浏览器远程调试端口。安装程序会生成 `local` 下的启动器、清单和配置示例，并在当前用户下写入以下注册表项的默认值：

```text
HKCU\Software\Microsoft\Edge\NativeMessagingHosts\local.molan.host
```

仅当前扩展 ID `molhkofgdkafghkdeadhdahecjaebbji` 在主机清单的允许列表中。开启期间，同一 Windows 账号下能够使用该管道的程序均可发起操作，**请只在可信的本机环境开启**。CLI 会话名用于区分任务，不是访问凭证。仅允许用 `open` 打开 HTTP/HTTPS，未提供任意脚本执行、读取浏览器 Cookie、文件上传或保存网站下载的工具。浏览器仍可访问本机可达的网站，包括内网页面。网页文字和截图可能会发送给 Agent 的模型服务，请留意敏感内容，并对提交表单、购买等操作单独授权。

## 排查和测试

- `Specified native messaging host not found`：确认已用相同 Windows 账号运行 `install.cmd`。移动目录、升级 Node 或更换安装位置后重新运行，并在 Edge 中重新加载扩展。企业策略可能限制开发人员模式或本机消息。
- 开启失败或显示另一份实例运行中：其他 Edge 配置文件可能已开启默览，先在该面板停止。若要停用，在扩展面板断开后到 `edge://extensions/` 关闭扩展。安装器不注册系统服务、启动项或计划任务。
- `node setup.mjs --prepare`：只生成本机文件，保留注册表不变。
- `npm test`：在临时测试配置中使用本地网页，验证隔离页与共享标签、原标签草稿与会话状态、MCP、CLI、预览和停止。测试用消息转发替代 Edge 查找注册表和建立 Native Port 的步骤，不使用日常页面。
- `npm run test:installed`：在安装目录运行真实 Native Messaging 联测。它在独立 Edge 配置和测试管道中加载扩展，使用已注册的主机。

源码入口：`extension/worker.js` 和 `extension/panel.html` 为扩展；`extension/live-page.js` 操作共享标签；`host.mjs` 管理本机连接；`engine.mjs` 管理会话和隔离页；`actions.mjs` 定义参数；`mcp.mjs`、`cli.mjs` 为 Agent 接口。发行包中的第三方运行依赖附带各自的许可证。

## 许可证

本项目采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)。这是带有 Anthropic 排除条款的源码可用许可证。
