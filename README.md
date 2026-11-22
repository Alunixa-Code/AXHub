# AXHub

AXHub 是基于固定版本 Codex Desktop 构建的第三方多服务商桌面工作区，安装包包含 Electron 前端、原生 Rust 后端、CLIProxyAPI 网关与 Windows 凭据助手，无需另装 CLI 或配置环境变量喵~

## 安装与首次连接

1. 本次 Windows x64 交付为 `AXHub-0.1.5-portable-x64.exe`，本机构建输出在 `.artifacts/releases/`，也可以直接运行阶段目录中的 `AXHub.exe` 喵~
2. 启动后点击 AXHub 设置按钮，在「服务商」填写 Base URL、API 密钥及原生协议喵~
3. 在「模型与内核」添加上游模型 ID，绑定服务商与内核，并指定默认模型喵~
4. 打开项目开始对话；不需要登录 ChatGPT，实际模型服务仍需用户自己的服务商账户或可用本地端点喵~

Base URL 是服务商 API 根路径，例如包含 `/v1` 的地址；Gemini 的根路径通常包含 `/v1beta`，不要填写具体的 `messages`、`responses` 或模型动作路径喵~

## 已实现能力

- Rust 进程内原生协议：Responses、Chat Completions、Anthropic Messages、Gemini Native；保留流式文本、推理、工具调用及各协议的签名元数据喵~
- Codex 内核：沿用原生工具与 `apply_patch`；Claude-compatible 内核：独立实现 `Read`、`Write`、`Edit`、`MultiEdit`、`Glob`、`Grep`、`Bash`、`LS`、`NotebookRead`、`NotebookEdit`；DSH Minimal 内核：精简提示词与 `read_file`、`write_file`、`search_replace`、`shell`、`batch` 喵~
- 输入框区域和原生模型下拉菜单均显示真实模型、所属服务商与默认内核；保存设置后实时刷新，支持直接切换模型和内核喵~
- 原生模型选择与 AXHub 路由同步；旧会话的历史服务商名称由 AXHub 当前路由接管，保留原始会话记录喵~
- 全局与按内核指令编辑器、系统凭据库或本机 AES-GCM 加密存储、内置回环网关及动态端口设置喵~
- 服务商连接测试和模型拉取、URL 规范化、DeepSeek 等协议与内核建议、必填校验、删除和未保存修改确认喵~
- 启动时只读导入官方项目列表、项目顺序与会话归类；可继续使用原生项目入口手动添加工作目录喵~
- HTTP 失败显示上游错误消息和完整请求端点；400 等请求错误立即停止重试，429、5xx 和网络故障按原生策略重试喵~
- Responses 手动与自动服务器端压缩；服务商原生加密检查点在同一 Responses 服务商间原样往返，跨协议或服务商切换时从本机恢复检查点重建完整对话喵~
- 新增界面支持简体中文、繁体中文、英语、日语、韩语、西班牙语、法语、德语，可跟随宿主语言或在面板内切换喵~
- 静态、带锚点校验的前端补丁；独立应用标识与用户数据目录；保留其他 Electron Fuse 状态，仅关闭 ASAR 完整性校验；禁用上游更新入口并阻断已识别的遥测端点喵~
- 独立 diff 页面接入宿主原生虚拟滚动，大型视图采用轻量文本高亮、受限预渲染及与代码字体匹配的行高，保留并排/统一布局和原生行选择喵~
- 内置 CLIProxyAPI OAuth 账号池面板，支持 Codex、Claude、Google Antigravity、Kimi、xAI、Devin、Meta 登录，以及账号刷新、启停、删除、加权/轮询策略和八种界面语言喵~
- 一键把内置网关添加为 Responses 模型服务商，API 密钥加密保存在本机；更改回环端口会同步更新该服务商地址喵~
- 网关管理密钥使用系统凭据库或本机 AES-GCM 存储；OAuth 管理调用仅发送到网关 loopback API；Codex/Claude 浏览器回调侦听仅绑定 `127.0.0.1` 喵~

Claude-compatible 是独立兼容实现，不是 Anthropic 官方 Claude Code 发行版，也没有复制其非公开源码或完整工具目录喵~

## 执行权限与数据

Codex 工具继续使用原生权限和审批机制；当前 Claude-compatible 与 DSH 本地工具需要会话显式选择 Full Access 与 Never 审批策略，否则会返回可读错误，不会自动提升权限喵~

Windows 上 `Bash` 与 `shell` 使用原生 PowerShell，macOS/Linux 使用 `/bin/sh` 喵~

Claude-compatible 的 `LS` 只枚举当前工作区且跳过符号链接；`NotebookRead` 与 `NotebookEdit` 限定于 Jupyter v4，读取不包含执行输出，编辑代码会清空过期结果并原子写入；这些是独立实现的本地工具集，并非完整的官方 Claude Code 工具目录喵~

默认共享官方 `~/.codex` 下的会话、线程数据库、Skills 与 Worktrees，但设置及全局指令使用独立文件喵~

- `axhub.config.toml`：AXHub 服务商、模型及会话绑定配置喵~
- `axhub.credentials.bin`：系统凭据库或本机 AES-GCM 加密的 API 密钥喵~
- `axhub.credentials.key`：系统凭据库不可用时的本机加密密钥，请与凭据文件一起保留喵~
- `axhub.instructions.md`：全局指令喵~
- `axhub.<kernel>.instructions.md`：各内核指令喵~
- `axhub.desktop-state.json`：独立宿主桌面偏好喵~
- `axhub/compactions/`：按 opaque checkpoint 摘要命名的完整本机对话恢复快照，以原子文件写入且不包含服务商凭据；启用协议切换恢复后，这些对话快照以与现有本地会话相同的可读取 JSON 形式保存在磁盘上喵~

不会覆盖官方 `config.toml`、用户级 `AGENTS.md` 或官方安装目录；项目自身的指令文件仍可作为项目上下文使用喵~

网关仅监听本机回环地址，使用 AXHub 自动管理的客户端凭据，不修改系统代理、hosts 或系统证书；可在「运行环境」中启动、停止并配置网关喵~

## 验证与构建

构建步骤见 `packaging/README.md`，锁定版本与提交见 `upstream.lock.json` 喵~

本轮 Windows 修复采用人工桌面验收，执行以下命令即可生成阶段目录与便携版，不启动 Electron 或运行大型 Diff 压测喵~

```powershell
npm test
cargo +1.95.0 test --locked --manifest-path backend/native/Cargo.toml
powershell -File scripts/build-backend.ps1
node scripts/patch-desktop.mjs
node scripts/package.mjs --stage-only
npm run package:portable
```

项目主仓库为 `Alunixa-Code/AXHub`，Windows release workflow 会校验后端源码指纹和构建输入哈希，运行 Node/Rust 测试，再从缓存的 Electron 运行时与匹配源码的预编译后端生成 GitHub Release 便携版喵~

```powershell
npm ci
npm test
cargo +1.95.0 test --locked --manifest-path backend/native/Cargo.toml
npm run build:native
npm run prepare:upstream
npm run patch
npm run package -- --stage-only
npm run verify
npm run verify:performance
npm run verify:proxy-management
npm run package -- --use-stage
npm run verify:packaged
```

验证报告分别保存在 `.artifacts/smoke-report.json`、`.artifacts/diff-performance-report.json`、`.artifacts/release-manifest.json` 与 `.artifacts/packaged-verification.json`，版本化发布说明位于 `.artifacts/releases/AXHub-<version>-RELEASE-NOTES.md`，安装测试会实际运行便携版、安装版并卸载临时安装喵~

`verify:proxy-management` 启动本次构建的真实内置网关，在隔离 home 中验证管理认证、账号空状态、OAuth 开始/取消，以及 Codex/Claude 的回调只监听 `127.0.0.1` 并在取消后关闭；测试不打开浏览器、不完成第三方登录或创建账户喵~

大 diff 门禁使用真实 Git diff、原生路由与渲染器验证单文件 24,000 行和 20 文件共 40,000 行，检查真实滚轮、逐文件内容和末行可达性、原生行选择、统一布局及滚动帧间隔，只有同一 ASAR 和后端的证据通过后才允许打包喵~

虚拟化不会取消输入内存边界：单文件最多 200,000 个存储行、32Mi 文本代码单元和 64Ki 单行代码单元，超过上限仍使用原生「在编辑器中打开」入口；没有虚拟化容器的其他预览保留宿主原有限制喵~

当前 Windows 验证覆盖四个本地 HTTP/SSE 服务商夹具、三种内核真实文件编辑、会话切换与恢复、官方后端读回、设置页与语言切换、GPU 状态、网关和子进程清理；不代表真实服务商账户、托管账户权限或所有宿主扩展均已验证喵~

桌面验收还实际通过输入框发送消息、接收原生 Anthropic 流式响应，并核对请求包含共享会话的原始上下文喵~

服务器端压缩使用本地 JSON 服务商夹具验证手动/自动触发、断点读取、重复压缩、密文原样往返、跨协议恢复、重启、无效响应回滚及本机写入失败保护；尚未使用实际付费服务商账户测试喵~

macOS DMG/ZIP 与 Linux AppImage/deb 的目标原生构建入口已提供，但尚未在对应平台完成安装及运行验证；Windows 产物不应当作跨平台验证证据喵~
