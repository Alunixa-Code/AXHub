# AXHub

[![AXHub Users](https://axhub-stats.alunixa.art/badge.svg)](https://axhub-stats.alunixa.art/)
[![Windows release](https://github.com/Alunixa-Code/AXHub/actions/workflows/windows-delivery.yml/badge.svg)](https://github.com/Alunixa-Code/AXHub/actions/workflows/windows-delivery.yml)

AXHub 是基于固定版本 Codex Desktop 构建的第三方多服务商桌面工作区，集成 Electron 前端、Rust 后端、CLIProxyAPI 网关与 Windows 凭据助手，无需另装 CLI 喵~

## 安装与连接

从 [GitHub Releases](https://github.com/Alunixa-Code/AXHub/releases/latest) 下载 Windows x64 安装版、便携 EXE 或解压即用 ZIP；各版本附带 SHA256 校验文件喵~

1. 安装版运行 `AXHub-<版本>-Setup-x64.exe`，ZIP 版解压后运行 `AXHub.exe` 喵~
2. 打开原生「设置 → AXHub → 服务商」，填写 Base URL、API Key 与接口协议，可先测试连接喵~
3. 在「模型与内核」添加上游模型 ID、绑定服务商与默认内核，然后打开项目开始对话喵~
4. 模型与思考等级使用原生输入框控件，内核可按会话单独切换；无需登录 ChatGPT，实际请求使用用户自己的服务商或本地接口喵~

Base URL 填 API 根路径，例如 `https://api.example.com/v1`；不要附加 `messages`、`responses` 等具体方法路径喵~

## 主要功能

- 原生协议：OpenAI Responses、Chat Completions、Anthropic Messages、Gemini Native，保留流式文本、推理与工具调用喵~
- 三个执行内核：Codex、独立实现的 Claude-compatible 与 DSH Minimal，支持会话路由、失败后的消息编辑重发与原生历史记录喵~
- 原生思考等级从最低档到 Max、Ultra，高档位按上游协议映射，兼容 Claude Adaptive Thinking 与只接受 low／medium／high 的接口喵~
- 服务商连接测试、模型发现、全局及按内核指令、系统凭据库或本机 AES-GCM 加密、共享会话与独立配置喵~
- 内置 CLIProxyAPI OAuth 账号池，支持账号连接、刷新、启停、权重和路由策略；管理接口与授权回调仅监听本机回环地址喵~
- 原生 `imagegen` 工具支持参考图、尺寸、比例、画质和数量，图片自动保存并在对话中预览、放大、复制与打开喵~
- 原生「外观」页支持全窗口图片／视频背景、全局遮罩、模糊度和独立框体遮罩，隐藏窗口时暂停视频，关闭背景后恢复默认外观喵~
- 独立 AXHub 图标、用户数据目录、实例锁、IPC 与系统托盘，可与官方 Codex 同时运行喵~
- 原生「设置 → AXHub → 关于」提供版本、GitHub、联系作者、赞助二维码与 GitHub 更新下载，并同步八种界面语言喵~

Claude-compatible 为独立兼容实现，未复制非公开 Claude Code 源码，也不代表完整的官方工具目录喵~

## 关于与更新

设置页版本号后的 GitHub 链接通过系统默认浏览器打开仓库喵~

「关于」可检查 GitHub 最新稳定版本、查看更新日志、下载对应平台产物并显示进度，下载后可打开所在目录或主动运行安装程序；官方 OpenAI 自动更新器保持禁用喵~

仓库暂为私有时，无凭据的在线检查会展示友好提示；仓库公开后自动支持在线检测和下载，客户端不会内置 GitHub Token 喵~

## 配置与数据

AXHub 默认共享 `~/.codex` 下的会话、线程数据库、Skills 和 Worktrees，模型配置、凭据、全局指令与桌面偏好使用独立文件，不覆盖官方安装或 `config.toml` 喵~

| 文件或目录 | 用途 |
| --- | --- |
| `axhub.config.toml` | 服务商、模型、背景、生图及会话绑定 |
| `axhub.credentials.bin` | 加密后的服务商凭据 |
| `axhub.credentials.key` | 系统凭据库不可用时的本机加密密钥 |
| `axhub.instructions.md`、`axhub.<kernel>.instructions.md` | 全局及内核指令 |
| `axhub.desktop-state.json` | 独立桌面偏好 |
| `axhub/compactions/` | 本地对话恢复快照，与本地会话一样以可读取形式存储 |
| `axhub-images/` | 默认生成图片保存目录 |

Codex 沿用原生审批与权限；当前 Claude-compatible 和 DSH 本地工具要求会话显式选择 Full Access 与 Never 审批策略，程序不会自动提升权限喵~

网关与媒体服务只监听本机回环地址，不更改系统代理、hosts 或证书喵~

## 用户量统计

[实时统计](https://axhub-stats.alunixa.art/) 展示累计独立安装数、近 24 小时／7 天活跃数，以及版本和平台分布；[SVG 徽章](https://axhub-stats.alunixa.art/badge.svg) 可用于项目页面喵~

应用每次启动后异步上报一次应用专用盐值保护的 SHA-256 安装标识、版本和平台，同一设备重复启动只算一个独立用户；不发送原始硬件标识、用户名、API Key 或对话内容喵~

请求超时为 5 秒，离线或服务不可用时静默结束，不阻塞启动；可为 AXHub 进程设置 `AXHUB_DISABLE_USAGE=1` 关闭上报喵~

服务使用 Python 标准库和 SQLite，通过独立 Cloudflare Tunnel 提供 HTTPS 接口，服务只绑定回环地址，部署文件与接口说明见 [`services/stats/`](services/stats/) 喵~

## 测试与 Windows 构建

```powershell
npm ci
npm test
python -B services/stats/test_server.py
# 仅 Rust 源码改动时需要重新测试与编译后端
cargo +1.95.0 test --locked --manifest-path backend/native/Cargo.toml
npm run build:backend
node scripts/patch-desktop.mjs
node scripts/package-windows-stage.mjs
node scripts/package-windows-portable.mjs --installer-zip
```

只修改桌面前端时，可复用源码指纹匹配的现有后端；Windows Actions 会验证固定构建输入、运行 Rust／Node／Python 回归，并构建安装版、便携 EXE、ZIP 与校验文件后发布 Release 喵~

本地原生设置回归采用无窗口 Chromium 夹具；最终桌面交互由用户打开阶段目录中的 `AXHub.exe` 验收喵~

固定上游版本见 [`upstream.lock.json`](upstream.lock.json)，更多构建说明见 [`packaging/README.md`](packaging/README.md) 喵~

## 联系作者与赞助支持

**添加作者任何联系方式均需说明来意 / Please state your purpose when contacting the author.** 喵~

- Discord：[加入社区](https://discord.gg/Ch3spfD9) 喵~
- QQ：`1093394496`，客户端「关于」页支持一键复制喵~

感谢你支持 AXHub 的持续开发喵~

<table>
  <tr><th>微信赞赏 / WeChat</th><th>支付宝 / Alipay</th></tr>
  <tr>
    <td><img src="desktop/assets/sponsor/wechat.png" alt="微信赞赏码" width="240"></td>
    <td><img src="desktop/assets/sponsor/alipay.jpg" alt="支付宝赞助码" width="240"></td>
  </tr>
</table>
