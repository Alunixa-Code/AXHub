# AXHub 0.1.36

- Fix unified settings search crashing when rendering the AXHub section icon; keep compressed translations aligned and brand recovery screens as AXHub.
- Restore messaging and waiting between existing local desktop root conversations, lazily resuming saved targets with their own model, effort and approval settings.
- Preserve agent-tree ownership checks for child/internal agents instead of adopting unrelated sessions.
- Build, fingerprint and package the matching Windows sandbox command runner and setup helper so approved commands can start without a missing executable.
- Isolate AXHub sandbox accounts, credentials, locks and network rules so installed Codex Core ownership cannot block setup or be overwritten.
- Add native RPC, PowerShell, locale integrity and packaged search regressions.

---

# AXHub 0.1.35

- Fix Chat Completions replies splitting into separate messages for every token when relays include empty reasoning siblings.
- Ignore empty text, reasoning and tool-input deltas across the four native protocols, and preserve contiguous Anthropic text across content-block boundaries.
- Keep synthetic message identity stable when relay chunk IDs change, close segments at real reasoning/tool transitions, and retain trailing Chat usage through its terminal marker or a confirmed finish followed by EOF.
- Add Chinese/punctuation stream-coalescing regressions for all four protocols, DeepSeek empty/null sibling variants, truncated streams and native packaged rendering.

---

# AXHub 0.1.34

- Normalize all Anthropic tool schemas into deterministic object roots while retaining branch constraints and nested schemas.
- Admit local turns using the composer's exact model and effort, and route auxiliary tasks through explicit per-task model policies.
- Add native Developer settings for auxiliary models, with current-conversation defaults and independent provider credentials.
- Restore native composer dictation through third-party OpenAI-compatible transcription without ChatGPT authentication.
- Allow blank output-token limits, omitting optional protocol limits and supplying the mandatory Anthropic limit.

---

# AXHub 0.1.33

- Keep explicit context windows and compaction percentages authoritative across session start, resume, live settings and model changes, without the upstream 90% clamp or rounding drift.
- Stop counting previously reported reasoning twice; include Anthropic cache reads and cache creation in the active input-token count.
- Recognize channel-prefixed Claude 4.6 and newer model names and use adaptive thinking without legacy token budgets across native Messages and gateway conversions, preserving the Persistent adaptive setting.
- Retry an explicit adaptive-thinking compatibility rejection once before streaming, retaining the provider endpoint, authentication and conversation history.
- Keep appended developer context in conversation order and use deterministic Anthropic tool/schema serialization with two sliding message cache boundaries, preserving signed and redacted thinking blocks.
- Add native HTTP and compiled app-server regressions for context thresholds, all reasoning tiers, compaction, consecutive cache prefixes and bundled gateway pass-through.
- Trim private user-home paths from the Windows backend's native TLS-library diagnostic constants before packaging.
- Close inherited Windows stderr pipes after packaged desktop acceptance so successful release checks exit cleanly.

---

# AXHub 0.1.32

- Fix the three-platform Ultra visual regression test by keeping reused browser fixtures in standards mode with explicit native rail geometry.
- Verify the animated Ultra sweep with normal motion and the retained static glow with reduced motion, while keeping Persistent's separate orbit unchanged.
- Retain all v0.1.31 model ordering, animated drag-and-drop, Ultra rail, speed cycling and royal-violet styling fixes.

---

# AXHub 0.1.31

- Keep the Settings model order identical to the native composer picker by using ascending catalog priorities and preserving local catalog order in the native model list.
- Add animated FLIP displacement and edge-triggered automatic scrolling to Settings model drag-and-drop, with cleanup on drop, cancellation and unmount.
- Restore the Ultra effort rail's animated luminous sweep while preserving the independent Persistent orbit.
- Keep the Fast / UltraFast control enabled through the native Ultra warning gate and synchronize its visible three-state markers with the selected service tier.
- Preserve speed selections for a new local draft's first request as well as existing conversation turns.
- Deepen UltraFast's royal-violet color and layered aura in both themes.
- Verify model order, drag transforms and scrolling, Ultra and Persistent visuals, and all three speed states in the packaged Windows desktop.

---

# AXHub 0.1.30

- Restore complete Settings card borders, rounded corners and row padding in the split desktop layout.
- Bind the native reasoning slider fill to the live Appearance accent color.
- Restore the unlocked Standard / Fast / UltraFast lightning control in the split effort popover and preserve speed fields on outbound provider requests.
- Give the speed control three theme-aware states: muted grey for Standard, soft pink for Fast and restrained starlight violet for UltraFast.
- Expose nine normal effort stops from Auto through Ultra for every conversation model. Preserve the separate native Persistent infinity control, its starry mode and drag-past-the-end activation, with protocol-specific wire values and generation-aware Gemini thinking levels.
- Restore “Approve on my behalf” in the split permissions menu while retaining the native Guardian review and backend policy, and display AXHub in the permission prompt heading.
- Add a persisted Claude setting, “Replace Persistent with Adaptive Thinking,” with localized controls. Supported Claude models can choose their own thinking depth for Persistent without a forced effort; legacy models retain valid thinking budgets.
- Fix chat preview cards appearing in the top-left corner by preserving zero-size native popover anchors and applying frosted styling to the card surface.
- Cover all ten tiers and both Claude setting states with native unit tests, captured mock-upstream HTTP payloads and browser geometry regressions.
- Replace the split sidebar's visible Codex SVG with an AXHub label that inherits native sizing, weight, alignment and light/dark theme colors.
- Rename global search to AXHub in the lazy JavaScript bundle and compressed locale assets.
- Correct the split host's product name so Help/About and File/Quit display AXHub, and retain Ctrl+Q.
- Render the AXHub app icon, title and © Alunixa in the native About dialog; remove the unused upstream log-out menu entry.
- Verify all five branding changes in packaged resource tests and a real isolated Windows desktop acceptance check.
- Add a default-off Developer setting to override only manual and automatic compaction with Google, Anthropic, Responses or Chat. Preserve provider credentials and base URLs, recover local encrypted checkpoints, and remove incompatible Responses reasoning ciphertext when switching protocols.
- Replace the split native Select's oversized radio indicator with plain native menu items, including the Provider and compaction protocol dropdowns.
- Keep API capability limits: Gemini models that cannot disable thinking use their lowest valid level or budget for None; Claude 4.6 uses high for Extra high.

---

# AXHub 0.1.29

- Restore authenticated custom-provider requests across the desktop utility host and managed loopback gateway, and preserve upgraded credential-vault entries.
- Repair split-desktop branding, Settings navigation and Appearance controls; align menus, tooltips and reasoning controls with AXHub theme behavior.
- Keep every local reasoning tier available while preserving separate Max and Persistent selections.
- Disable upstream desktop update checks, install prompts and update-network requests.

---

# AXHub 0.1.28

- Give the initial native Appearance render the same bounded wait as other browser assertions, pin the fixture locale, and report DOM readiness and fixture request status on failure.
- Reuse fingerprint-verified native backend artifacts from the 0.1.27 build across release refs.
- Fix Windows startup remaining behind the Splash screen when the official app sunset flag is enabled, with fresh and existing configuration startup gates.
- Preserve native typography for model names in the composer and reasoning picker without changing their text.
- Send Adaptive Thinking and exact effort tiers for Claude 5/5.5 and future models, omit thinking for none, and retain token budgets only for known legacy models.

---

# AXHub 0.1.27

- Fix Windows startup remaining behind the Splash screen when the official app sunset flag is enabled; keep AXHub on its independent release lifecycle.
- Preserve native body typography for model names in the composer and reasoning picker without changing their text.
- Require real React workspace DOM, a dismissed Splash screen and clean renderer diagnostics for both fresh and existing configurations during packaged startup verification.
- Send Adaptive Thinking and exact effort tiers for Claude 5/5.5 and future models, omit thinking for none, and retain token budgets only for known legacy models.
- Cover Claude Opus 5.5 requests with unit tests and real app-server wire assertions against a local Messages upstream.

---

# AXHub 0.1.26

- Preserve exact Responses reasoning effort values, including `max` and `persistent`, while translating other protocols to supported tiers.
- Support the Windows 26.1209.21633 split desktop archives with native settings, body portals, language preferences and startup ordering.
- Decode MSIX part names before resolving native modules, including scoped serialport and HID dependencies.
- Repair fresh and cleared model startup verification and close native fixtures without waiting on inherited plugin pipe handles.
- Show separate live step and turn timers with an expandable, redacted list of concurrent tools, MCP calls, skills and media-generation activity.
- Add isolated multi-provider image and video model settings, per-composer generation controls, async polling and inline image/video results.
- Add the built-in `$video gen` tool across all kernels and require an explicit configured model before media tools execute.
- Add persisted model-selector ordering with chat models first by default and media models at the end.

---

# AXHub 0.1.23

- Preserve the selected reasoning level until provider-specific translation and record only the selected level, resolved level, protocol and outbound reasoning fields in the rotating diagnostics.
- Preserve supported upper effort levels for DeepSeek V4 and Claude Opus 4.6, and retain Gemini Flash's distinct minimal level. Fall back to supported wire values where there is no exact equivalent.
- Sanitize incomplete historical function calls and tool results after context recovery for Chat Completions, Anthropic and Gemini, without changing stored conversations.

---

# AXHub 0.1.22

- Make the opt-in analyze-confirm-develop workflow disabled by default, persist its setting in AXHub preferences, and keep it suspended while a chat has a Goal. Store it as a bundled workflow prompt so workspace Skill scanners do not load it automatically.
- Permit Guardian-reviewed AXHub imagegen calls under managed permission profiles; preserve host MCP namespaces and retry explicitly unsupported Chat Completions review schemas in JSON mode.
- Add Unix configuration round-trip, durable cross-platform usage fallback and packaged smoke checks for Linux and macOS.

---

# Unreleased

- Keep Unix configuration writes usable when a same-directory replacement is rejected with `EXDEV`, `EPERM`, or `EBUSY`; report filesystem error codes without including configuration paths or values.
- Recover anonymous usage reporting when hardware identity cannot be read or the legacy fallback is empty. Log HTTP failures without storing the installation hash, and exercise the packaged client's request against a local mock.
- Retain host-provided MCP namespaces when replacing bare tools for an alternate kernel. On gateways that explicitly reject Guardian's Chat Completions JSON Schema format, retry once in JSON-object mode while preserving the existing review policy and decision parser.

---

# AXHub 0.1.21

- Wait for the actual bounded edit RPC response in the Windows browser regression before checking UI and retained history. Includes the unreleased desktop staging, language, Goal workflow and startup diagnostics repairs.

---

# AXHub 0.1.20

- Fix native desktop staging on Windows, macOS and Linux by selecting the actual General settings implementation instead of its re-export chunk. The restored language controls and Windows Winsock diagnostics from the preceding unreleased changes are included.
- Verify and reuse matching native build artifacts for this packaging repair.

---

# AXHub 0.1.19

- Windows: after an app-server access violation, check the Winsock catalog read-only. If Astrill’s `ASProxy64.dll` is registered, show localized repair instructions and the local rotating diagnostic log path. AXHub does not reset Winsock or uninstall providers.
- The affected 0.1.14 machine recovered after Astrill LSP removal and a Winsock reset, as confirmed on site. The new check is diagnostic, not a change to Rust’s networking stack.
- Resolve Simplified and Traditional Chinese locale aliases to their native language packs. The independent English reasoning-label switch remains under General → Language.

---

# AXHub 0.1.18

- Windows startup: record sanitized backend lifecycle, stderr diagnostic categories and native exit codes in a rotating local log (100 MB total); isolate loopback IPC from outbound proxy settings, repair empty catalogs and accept UTF-8 BOM configuration files.
- Third-party sessions use ephemeral authentication and omit the ChatGPT account policy loader; explicit managed configuration servers remain effective. Backend transport errors no longer offer a sign-out recovery loop.
- Restore native UI translations without a remote feature flag. General settings now allow English reasoning labels independently of the interface language.
- Bundle the MIT-licensed analyze-confirm-develop skill for coding conversations. A thread with a goal suppresses the workflow until the goal is cleared. Internal structured reviews and direct image generation are excluded.
- Windows release builds explicitly target baseline x86-64 and static CRT.

---

# AXHub 0.1.17

2026-11-30 · Windows x64 / macOS arm64 / Linux x64

- 对话生图工具允许自由使用正整数 `WIDTHxHEIGHT` 像素尺寸，兼容 `x`、`X` 与 `×`；配置列表仅作为默认预设，生成和参考图编辑统一透传自定义尺寸喵~
- 已启用的生图模型自动加入原生模型列表；选中后将本轮提示词与附图直接提交图片接口，无需配置或调用文本模型，生成结果保存本地并在原生对话中内联显示喵~
- 支持仅配置生图模型的首次启动、模型目录热更新、图片与文本模式切换和八种语言说明；保持独立路由及共享历史共生规则喵~
- Gemini Native 将像素尺寸适配到其合法比例和分辨率档位；修复默认正方形比例覆盖自定义尺寸、流式图片预览破坏宿主消息节点的问题喵~
- 补充自定义尺寸、参考图、三种图片接口、真实 app-server 直接生图与预览生命周期回归，继续由 GitHub 原生 Runner 构建和验证三端安装包喵~
- Windows 构建只从固定基线恢复桌面运行时并验证全部摘要，丢弃旧后端后重新编译当前源码，避免新功能被旧二进制指纹拦截或错误复用喵~

---

# AXHub 0.1.16

2026-11-29 · Native Windows x64 / macOS arm64 / Linux x64

- 统一三端 GitHub 原生 Runner 构建与正式发布，保留固定前端输入和后端源码指纹校验，统一生成 SHA256SUMS 与不含本地路径的发行 manifest 喵~
- macOS 使用独立 Bundle ID、ICNS 与 Template 托盘；Linux 使用独立桌面身份与 PNG；三端独立隔离实例锁、IPC、桌面数据库和用户数据喵~
- Unix 原生重建 Electron 插件、移除 Windows 二进制、保留后端执行权限并实际运行验证；macOS 补丁后执行 Ad-hoc 签名和严格签名校验喵~
- 发布门禁覆盖全新 HOME 的占位模型初始化、无密钥环凭据保存、内嵌网关及真实桌面启动，三端全部验证通过后才发布完整安装包喵~
- 补充三端安装指引、在线更新资产匹配回归与公开发行安全扫描，移除历史验证记录中的个人路径喵~

---

# AXHub 0.1.15

2026-11-29 · Windows x64 热修喵~

- 修复全新安装或删除最后一个模型后，空模型目录导致原生后端无法启动的问题；零模型时导出一条合法引导占位模型，添加真实模型后立即替换且不写入真实路由列表喵~
- 零模型时在发送前保留草稿并展示原生设置引导，支持直接打开「设置 → AXHub」；覆盖全部 8 种界面语言，远程会话不受本机配置拦截喵~
- 新增空目录初始化、占位与真实模型热替换、删除最后一个模型及重启回归；使用已有 Windows 原生后端验证 config/read 和 model/list，不重新编译 Rust 喵~
- Windows 工作流支持 Node-only 热修跳过 Rust 编译测试，仍校验预编译后端源码指纹、运行完整 Node 回归并生成安装版、便携版和 ZIP 喵~
- 保留独立手动跨平台发布流程，并补充官方 Owl 运行时、原生模块与平台阶段验证；macOS/Linux 仍需完成各自启动和打包验收，不作为本次 Windows 热修的已完成交付喵~

---

# AXHub 0.1.14

2026-11-28 · Windows x64 喵~

2026-11-29：新增手动 macOS arm64／Linux x64 GitHub 发布流程，分别重建 Electron 原生模块、Rust 后端与回环网关，验证后补充 DMG／ZIP、AppImage／DEB 和各平台校验清单；Windows 产物保留喵~

- 在原生权限菜单启用本地「替我批准」，保留权限约束及 Guardian 策略，将审查模型与父会话第三方路由绑定，并补齐四协议结构化结果请求；内核终端工具复用原生审批、沙盒与取消生命周期喵~
- 展示原生本地配置面板的实验设置、规则和运行环境区域，个性化入口支持独立的本地全局／按内核指令；官方云账号配置不伪造登录态喵~
- Responses Compact 返回脱敏后的实际 HTTP 错误，400／404／405 自动回退标准摘要压缩；保留成功响应校验、原生压缩恢复和失败回滚喵~
- 修复压缩窗口展开为共享历史后 metadata 数量不匹配造成的落盘失败，保留隔离的运行时原始记录，并验证原版后端能读取压缩会话喵~
- 新增同进程 AGY 内核，提供本地文件、编辑、检索、终端与 imagegen 工具，并接入模型配置、会话切换与指令分区；Gemini 函数 Schema 清理不支持的字段喵~
- 背景增加冷启动重试和宿主重挂载恢复；新增可跳过／超时退出的启动视频、两类视频独立静音和原生 Portal 裁剪缩放预览，构图独立保存且不修改媒体文件喵~
- 新增 9527Code 内置供应商：双节点测速、系统令牌加密保存、New API 账号／令牌／分组／模型管理和按四模型家族自动配置喵~
- 新增本地 mock、原生浏览器与真实 app-server 回归；供应商真实账号权限与上游模型服务仍需使用用户账号验收喵~

---

# AXHub 0.1.13

2026-11-25 · Windows x64 喵~

- 分离 AXHub 运行时路由和共享会话身份：打开及续写原版会话时保留原 Provider，新会话采用官方配置中的默认 Provider，未配置时使用 openai 喵~
- 在 JSONL 发布和 SQLite 元数据更新两处保护共享历史；模型、思考与速度设置保存为 AXHub 私有元数据，原生恢复不再依赖 axhub Provider 喵~
- 会话路由从配置内的 sessions 迁移至独立 axhub.threads.json，保留服务商、模型和内核绑定；跨协议思考签名及本地压缩窗口输出为原版可恢复的历史格式喵~
- 启动时修复旧版污染，并在原生「运行环境」增加手动修复按钮与八种语言提示；修复保留备份和恢复日志，尊重活动写入锁，校正分页历史引用，按会话及不可变 Rollout ID 清理可重建索引喵~
- 原始会话头拥有 Provider 身份，其他会话的引用快照不会覆盖归属；迁移保留未知元数据扩展字段，避免类型转换造成额外丢失喵~
- 共享会话恢复时保留用户显式的思考等级与速度覆盖；明确关闭速度不会再被 AXHub 私有恢复状态错误还原为 `default` 喵~
- 新增原 Provider 保留、隔离路由、旧记录修复、幂等性与原版恢复续写回归；Windows Actions 使用本次源码对应的后端输入构建安装版、便携 EXE 和 ZIP 喵~

验证范围：npm test、cargo test、Rust release 增量编译、原生设置组件夹具及真实 app-server 的本地协议／共享历史回归；不运行大 Diff 压测或循环启动 Electron 喵~

---

# AXHub 0.1.12

2026-11-24 · Windows x64 喵~

- 修复模型保存时推荐协议误报：按当前模型家族及所选服务商的规范化协议判断，服务商名称和网关域名不再干扰 Claude、GPT、DeepSeek、Gemini 的匹配结果，表单明确显示实际协议喵~
- 四套协议保留上游终止原因、错误类型及错误体，并对凭据脱敏；协议与 SSE 事件格式不符时明确报出实际协议和端点，正常 Anthropic 结束事件及拒绝文本不再变成笼统的 incomplete 或消息类型解析错误喵~
- 更新新版 Claude Adaptive Thinking 识别，旧版思考预算为回答预留输出空间；修复 Anthropic／Gemini 系统角色归属、GPT 推理模型 Chat Completions 输出长度字段、Gemini 思考范围和无参数工具调用喵~
- 在原生模型／思考弹窗左上角恢复「关闭 → Fast → UltraFast → 关闭」按钮，复用原生图标、对称布局、主题色、Tooltip 和翻译；所有本地模型均可操作，Ultra 思考档位也保留速度按钮喵~
- 速度选择贯通实际 app-server 请求：关闭时不发送速度字段；Responses／Chat Completions 使用 priority／ultrafast，Anthropic 映射为合法 fast 速度及所需 beta 标头，Gemini 映射为 priority 服务等级；实际加速能力由上游模型和账户决定喵~
- 补充原生表单保存链路、四协议 × 三内核速度请求与开关回归，Windows Actions 使用本次源码对应的全新后端输入，构建安装版、便携 EXE、ZIP 并发布校验文件喵~

验证范围：npm test、cargo test、Rust release 增量编译、原生组件 Chromium 夹具及实际 app-server 的本地 SSE 协议测试；不运行大 Diff 压测或循环启动 Electron 喵~

---

# AXHub 0.1.11

2026-11-24 · Windows x64 喵~

- 修复自定义背景下原生下拉菜单被下一行控件遮挡、底色透明和无法点击的问题；菜单统一通过 body Portal 显示，覆盖服务商、模型与内核、生图、开发者指令及 OAuth 配置，并在深浅主题和框体透明度 0% 时保持清晰喵~
- 保存、连接测试及模型拉取按钮实时响应表单校验，缺少必填项时显示对应提示；补充运行环境端口校验及网关需先停止的说明，新增文案同步八种语言喵~
- 模型新增可编辑的上下文窗口，正整数配置同步保存到 TOML、模型目录与原生上下文用量条，已有会话可读取更新后的窗口大小喵~
- 服务商新增自动压缩默认、自定义 1%–100% 与关闭选项；三个内核按当前模型窗口精确向下取整计算阈值，1,000,000 × 99% 为 990,000 tokens，并支持实时修改喵~
- 显式百分比不再被原生 90% 上限、额外缓冲或旧轮次阈值覆盖；关闭自动压缩后保留手动压缩，修改其他模型或服务商字段时保留已有窗口与百分比喵~
- Windows 发布改用包含本次 Rust 修复的全新不可变构建输入，源码指纹同时覆盖上下文预算补丁模块，继续提供安装版、便携 EXE、ZIP 和 SHA256 校验文件喵~

本地功能验证：npm test 65/65、cargo test 46/46 与 Rust release 增量编译通过；原生组件浏览器夹具验证菜单命中和按钮状态，实际 app-server 验证三个内核的阈值、关闭及窗口热更新，发布流水线将针对本版本阶段包再次执行回归喵~

---

# AXHub 0.1.10

2026-11-23 · Windows x64 喵~

- 新增独立 Python／SQLite 用户量统计服务、Cloudflare Tunnel HTTPS 页面及实时徽章；客户端启动后异步上报脱敏安装标识、版本和平台，重复启动按设备去重，离线不影响启动喵~
- 修复左上角原生矢量字标仍显示 Codex 的问题，替换为 AXHub，并保留执行内核名称喵~
- 原生 AXHub 设置新增「关于」，包含项目与仓库信息、醒目的联系说明、Discord、QQ 复制和微信／支付宝赞助二维码，全部同步八种语言喵~
- 设置页版本号后新增 GitHub 链接；「关于」支持独立 GitHub 更新检查、私库友好提示、更新日志、平台产物下载与进度、打开目录及主动运行安装程序，官方自动更新器保持禁用喵~
- README 同步当前功能、实时统计、下载方式、联系方式和赞助码；Windows Actions 增加 Python 服务回归并继续发布安装版、便携 EXE、ZIP 与 SHA256 校验文件喵~

验证：Node 回归、Python HTTP／SQLite 测试与原生设置浏览器夹具；复用未修改的同源 Rust 后端，Windows Actions 重新运行 Rust／Node／Python 回归后构建并发布喵~

---

# AXHub 0.1.9

2026-11-23 · Windows x64 喵~

- 原生「外观 → 窗口背景」新增独立的控件与输入框遮罩，支持自动适配主题、自选颜色和 0%–100% 不透明度，默认 82%，并同步八种语言喵~
- 框体遮罩独立于全局窗口遮罩，统一覆盖消息输入框、消息编辑框、模型与思考菜单、内核切换器、工具及代码卡片、Diff、Toast、设置卡片与确认弹窗，补充描边与适度毛玻璃喵~
- 修复背景模式错误覆盖原生发送及停止按钮底色的问题，恢复实心主题色、高对比度图标、悬停与键盘焦点态，同时保留禁用状态与原有发送行为喵~
- 框体滑块立即预览并沿用 200ms 防抖和顺序保存，外观保存不访问模型目录；关闭背景后移除所有新增样式变量并恢复原生外观喵~
- 新增默认配置迁移、参数校验、颜色与透明度独立性及真实原生组件浏览器回归，覆盖深浅主题、全透明与全不透明、自定义黑白底色、按钮对比度与关闭恢复喵~

发布验证：本地 npm 回归及语法检查、Windows 阶段包和安装版／便携版打包；GitHub Actions 重新校验同源后端、执行 npm／Rust 回归并发布安装包、便携 EXE、ZIP 和 SHA256 校验文件，桌面验收由用户手动完成喵~

---

# AXHub 0.1.8

2026-11-23 · Windows x64 喵~

- 修复 Windows 保存外观时因文件占锁触发的 `EPERM`、`EBUSY` 和 `EACCES`：原子替换最多重试八次，仍被占锁时尝试直接写入，并清理本次临时文件喵~
- 模型目录内容不变时不再重写，背景与图片生成配置保存不再访问模型目录，避免外观操作影响 `axhub.models.json` 喵~
- 遮罩、透明度和模糊度滑块立即更新内存预览，磁盘保存采用 200ms 防抖和顺序写入，并阻止旧响应覆盖最新预览喵~
- 修复背景图片和视频无法加载：使用仅开放当前配置文件的独立授权回环媒体地址，支持视频 Range、HEAD 和局部读取，并同步放行原生页面及响应头 CSP 喵~
- 补全原生窗口表面变量，背景贯通标题栏、侧栏、聊天区、输入框、Diff 和设置页面；关闭后恢复原有样式，视频失焦暂停并在恢复焦点后继续喵~
- 增加文件占锁、模型目录去重、外观防抖、本地媒体、CSP 与原生外观组件回归，覆盖图片和视频可见性、实时参数及深浅主题恢复喵~

验证：本地阶段包 npm test 54/54；发布流水线重新执行 npm 与 Rust 回归并构建 Windows 安装包、便携 EXE 和 ZIP，提供 SHA256 校验文件；桌面最终交互仍由用户手动验收喵~

---

# AXHub 0.1.7

2026-11-23 · Windows x64 喵~

- 原生 AXHub 设置新增图片生成模型配置，支持加密保存 API Key、OpenAI 兼容接口、Gemini 原生接口、内置网关与连接测试喵~
- 可配置参考图支持、比例、尺寸、画质、生成数量、扩展 JSON 参数及默认保存目录，调用时校验模型支持的参数喵~
- Codex、Claude 与 DSH 内核统一注册 `imagegen` 工具，支持生成与参考图编辑、Base64 或 URL 结果接收，并将图片保存到本地时间戳文件喵~
- 对话内展示生成图片预览，提供放大查看、复制图片和在资源管理器中定位本地文件的操作喵~
- 原生外观设置新增全窗口图片及视频背景，支持遮罩颜色与透明度、背景透明度、模糊度和恢复默认，并覆盖侧栏、标题栏、聊天、Diff 与设置页面喵~
- 视频背景静音循环，窗口隐藏或失焦时暂停，恢复可见和焦点后继续播放；新增设置与交互标签同步八种语言喵~
- Windows GitHub Actions 校验同源后端并构建 NSIS 安装包、便携 EXE 和解压即用 ZIP，随版本提供 SHA256 校验文件喵~

本地回归：npm test 47/47、cargo test 43/43；发布流水线对本版本阶段包再次执行回归，桌面交互与真实图片服务由用户手动验收喵~

---

# AXHub 0.1.6

2026-11-23 · Windows x64 喵~

- 消息编辑统一使用原生回溯接口，兼容旧历史与失败轮次，保留附件及原生权限设置后重新发送喵~
- 思考等级仅由原生输入框控制，补全最低档至 Ultra、多语言标签及协议映射；Chat Completions 高档位兼容为 high，Claude 高档位使用自适应思考喵~
- AXHub 服务商、模型、指令、OAuth 账号和运行设置迁入原生 Settings 栏目，直接使用宿主组件；聊天页仅保留内核切换控件喵~
- 显示第三方 API 模式可用的本地设置、插件、技能、MCP 与功能开关，云端连接器显示说明喵~
- 使用独立 AX 图标、Windows 托盘 GUID、IPC 命名管道、桌面数据库与实例锁，托盘提供显示、隐藏、设置和退出操作喵~
- 根治旧格式会话编辑时 `thread/revert` 返回 `list_turns is not supported yet`：只迁移当前会话，保留原生回溯事务、前文和并发校验，覆盖上一轮 HTTP 400 后修改并重发喵~
- 原生思考滑块完整显示至 Max / Ultra，按钮显示当前模型及档位；修复自定义模型名称回退为“自定义”的问题，优先显示实际选中名称或模型 ID 喵~
- Windows GitHub Actions 基于校验后的同源后端构建 NSIS 安装包、便携 EXE 和解压即用 ZIP，发布前执行阶段包真实编辑重发及滑块回归，并提供 SHA256 校验文件喵~

本地验证：npm test 43/43、cargo test 42/42；编辑重发覆盖 Codex / Claude / DSH、两种历史格式和正常／HTTP 400 共 12 种组合；桌面交互仍由用户手动验收，不运行大型 Diff 压测或循环启动 Electron 喵~

---

# AXHub 0.1.5

2026-11-22 · Windows x64 喵~

- 修复 Administrator 账户凭据库不可用时无法保存密钥或启动网关；自动使用本机 AES-GCM 加密，兼容旧明文与系统加密凭据喵~
- 真实模型目录实时同步原生模型菜单，显示服务商和绑定内核；输入框区域直接切换模型与内核，并同步原生选择状态喵~
- 修复旧会话未知服务商导致恢复、编辑和分叉失败的问题，使用当前 AXHub 路由继续处理请求喵~
- 启动时只读导入官方项目、工作区目录、项目顺序与会话归类，保留 AXHub 自己添加的项目喵~
- HTTP 4xx/5xx 显示上游具体错误，隐藏认证密钥；400 等参数错误停止重试，规范化 Base URL，发送真实上游模型 ID 喵~
- 设置页面改为宿主中性色和标准表单，新增连接测试、模型拉取、多选模型、协议建议、必填校验、删除及未保存修改确认喵~
- 统一界面品牌为 AXHub，保留 Codex 内核名称；桌面静态补丁优先使用本机缓存，缺少缓存时发现最新 Windows Store 安装路径喵~
- 新增仅生成 Windows 便携版的交付入口和 GitHub Actions 发布流程喵~

验证：Node 与必要的 Rust 测试；桌面交互由用户手动验收，本轮未执行大型 Diff 压测或自动 Electron 验收喵~

---

# AXHub 0.1.4

2026-11-11 · Windows x64 喵~

## 新增与修复

- Claude-compatible 内核添加本地工作区 `LS`，支持递归遍历、glob 忽略、常见生成目录排除、符号链接跳过及数量/深度上限喵~
- 添加 Jupyter notebook v4 `NotebookRead`，按 cell ID/index 读取源码，不返回执行输出，最多显示 500 个单元喵~
- 添加 `NotebookEdit`，按 cell ID/index 安全插入、替换、删除单元；代码修改会使旧 execution count/output 失效并清空，保留 cell metadata 和 notebook metadata喵~
- notebook 路径必须规范化后仍处于当前工作区，编辑使用原子写入并拒绝过期并发修改、非法 JSON、重复单元 ID、旧格式及超限内容喵~
- 在内核 schema 和真实 app-server 集成验收中注册三个工具，使用 Anthropic Messages 调用实际文件系统操作并复核 notebook 结果喵~

## 验证

- Rust 本地工具、schema、事务失败回滚、路径越界、LS 过滤和 notebook 插入/编辑/删除门禁通过；4 协议/3 内核验证新增实际 Claude 工具调用喵~
- 保留 CLIProxyAPI OAuth 账号池、loopback 回调、网关模型连接、24k/40k diff、安装载荷及实际安装/卸载验收喵~

---

# AXHub 0.1.3

2026-11-11 · Windows x64 喵~

## 新增与修复

- 在运行环境设置新增 OAuth 账号池页面，接入内置 CLIProxyAPI 版本锁定的 V8 管理接口，管理 Codex、Claude、Google Antigravity、Kimi、xAI、Devin 与 Meta 账号喵~
- 支持在系统浏览器发起及取消 OAuth、查看账号状态与请求计数、刷新、停用/启用和删除凭据喵~
- 实现 round-robin、weighted-round-robin 和 fill-first 路由；加权轮询支持设置每个凭据 1–1,000,000 的权重喵~
- 新增简体/繁体中文、英语、日语、韩语、西班牙语、法语和德语账号池界面翻译喵~
- 可将内置网关一键添加到模型服务商列表，自动填入回环 Base URL 和已加密保存的客户端 API 密钥；更改端口时同步更新 Base URL 喵~
- 将 OAuth 管理 API 密钥写入操作系统凭据库，仅传给内置网关子进程；前端和普通网关配置文件不含密钥喵~
- 新增固定上游版本的构建期补丁，将 Codex/Claude OAuth 回调转发器绑定到 `127.0.0.1`，避免回调端口监听到网络接口喵~
- 添加真实内置网关管理 API、账号池 GUI、错误密钥拒绝及回调开始/取消/监听关闭验收；不触发用户登录或实际账号授权喵~

---

# AXHub 0.1.2

2026-11-11 · Windows x64喵~

## 新增与修复

- `/diff` 页面接入已有 Pierre 原生虚拟滚动，修复超过 15,000 个变更行时直接拒绝显示的问题；保留原生文件内容、行选择、评论与布局切换实现喵~
- 仅在真实虚拟化上下文中扩大预览容量，保留总行数、文本内存和单行长度上限；普通预览不会无条件取消原有限制喵~
- 收紧离屏预渲染，按整个大型视图禁用昂贵逐词和语法高亮，修正宿主代码字体行高与虚拟行度量不一致的问题，并隔离 diff 布局喵~
- 添加真实 Electron 大 diff 性能探针、生命周期与输入限制测试，安装包构建必须匹配同版本、同 ASAR、同后端的性能验收证据喵~
- 支持校验后刷新本机受控阶段目录的前端资源，减少前端调试时重复复制原生运行时喵~

## 验证门禁

- 原始单文件 24,000 行与 20 文件共 40,000 行真实 Git diff，逐文件内容及末行可达、真实滚轮、并排/统一布局和原生行选择喵~
- 四秒全范围滚动压力测试：p95 帧间隔不超过 34ms、最大帧间隔不超过 150ms、峰值行 DOM 不超过 2,000；不使用缩小后的用例替代大型测试喵~
- 沿用四协议、三内核、服务器端压缩与恢复、真实输入框流式对话、DPAPI/GPU、安装载荷哈希及实际卸载清理验收喵~

---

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
