# AXHub 0.1.1

2026-11-11 · Windows x64喵~

## 新增与修复

- 接入 Responses JSON `POST /responses/compact`，手动及自动压缩直接使用会话实际路由，而不依赖占位 provider capability 或普通 SSE `CompactionTrigger`喵~
- 保留完整服务商输出窗口及 opaque checkpoint；单项和多项断点均可在同服务商间原样继续喵~
- 使用按密文摘要命名、校验结构与内容摘要并原子写入的本机快照；校验写入成功后才替换会话，无法安全恢复时明确失败喵~
- 跨 Responses 账户/模型及 Chat Completions、Anthropic、Gemini 协议时恢复原始共享历史；覆盖重复文本、嵌套/重复压缩、重启恢复与并发写入喵~
- 严格拒绝重定向、SSE 替代 JSON、空/无效/截断/超限响应与缺少检查点；服务商错误正文不写入错误消息喵~

## 验证

- AXHub 原生 crate 32 项 Rust 测试、9 项 Node 测试通过；真实 app-server 手动/自动 compact、四协议恢复、跨服务商、重启、回滚及存储失败验收通过喵~
- 完整 app-server、Electron 输入框原生流式对话、GPU、DPAPI、共享会话与官方读回验收通过；Windows x64 安装版和便携版均实际启动、安装载荷哈希一致，实际卸载、注册记录、快捷方式及测试目录清理通过喵~

---

# AXHub 0.1.0

2026-11-11 · Windows x64 喵~

## 新增

- 单个安装包内置 Electron 前端、Rust `codex` 后端、CLIProxyAPI 网关及 Windows DPAPI 凭据助手喵~
- 原生 Responses、Chat Completions、Anthropic Messages、Gemini Native 流式适配器，以及 Codex、Claude-compatible、DSH Minimal 三种进程内执行内核喵~
- 服务商与模型管理、按会话的模型和内核切换、全局与按内核指令编辑、八种界面语言喵~
- 独立应用标识、配置与指令文件，同时共享官方会话历史、线程数据库、Skills 和 Worktrees 喵~
- 固定版本静态补丁、构建输入校验、第三方许可文件与 macOS/Linux 目标原生构建入口喵~

## 修复与验证

- 修复已保存的会话绑定与宿主模型状态不一致的问题，验证清除绑定后恢复宿主模型选择喵~
- 修复跨原生协议往返时将其他服务商签名误送为 Responses 密文的问题，保留原生签名与可见上下文喵~
- 修复固定版本的上游更新阻断及账户引导，启动后直接进入本地 API 工作区喵~
- 验证持久化会话在真实桌面侧边栏打开、GUI 切换下一轮模型与内核，以及官方后端读回喵~
- 验证在真实桌面输入框发送消息并显示 Anthropic 原生流式返回，沿用同一份跨内核对话上下文喵~
- 验证密钥加密、篡改拒绝、配置与全局指令隔离、GPU 状态、网关就绪及退出清理喵~
- 实际运行安装版和便携版，校验安装文件哈希，并验证临时安装卸载、注册记录及快捷方式清理喵~

## 验证范围

Windows x64 具有实际安装和运行证据；macOS/Linux 流程尚未在对应平台实测喵~

服务商测试使用本地 HTTP/SSE 夹具，未验证真实账户计费、托管服务权限、服务器端压缩或全部上游扩展功能；Claude-compatible 是独立兼容内核，不是完整的官方 Claude Code 工具集喵~
