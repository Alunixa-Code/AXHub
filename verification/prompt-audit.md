# AXHub prompt source audit

Date: 2026-11-22. Pinned codex-rs source: `37103d7f01e82162472c6fba7b4088d5a1303321`.

No prompt paragraphs were deleted by this change. The three AXHub kernel templates contain engineering and tool-use instructions; the reviewed built-in sources did not contain a blanket prohibition on reverse engineering, binary analysis, or cybersecurity work. Execution approvals, sandbox boundaries, credential protection and action-risk review remain intact.

| Source | Location and result |
| --- | --- |
| `backend/native/src/kernels.rs` | Lines 5–8: shared engineering, Codex, Claude and DSH instructions. Lines 10–27: Codex inherits its selected model's base instructions; Claude loads project `CLAUDE.md`; all kernels append the configured instructions. No content-refusal or moral-disclaimer paragraph was found in these constants. |
| `backend/overlay/axhub.rs` | Lines 22 and 30: composes the selected kernel prompt and preserves incoming conversation/developer messages. It does not add a content filter. |
| `backend/overlay/axhub_compact.rs` | Lines 42–49: reuses the same prompt composition for compaction. |
| `backend/native/src/protocols.rs` | Lines 186–220 and 446–523: serializes the system/developer messages into the selected upstream protocol. No refusal paragraph is injected. Upstream responses are not rewritten to pretend a request succeeded. |
| `desktop/model-template.json` | Reviewed all 12 models and 90 nontrivial message fields, including instructions, tool overrides, approvals, collaboration modes and review templates. The active first template already instructs the assistant not to add unsolicited hypothetical-risk warnings or disclaimers (`model_messages.instructions_template`, decoded line 123). |
| `.references/codex/codex-rs/models-manager/models.json` | Reviewed the corresponding 12 built-in model records and message fields. Same separation between engineering instructions and action authorization/review. |
| `.references/codex/codex-rs/models-manager/prompt.md` | The fallback base instructions are included by `models-manager/src/model_info.rs:16`. Lines 129–131 explicitly allow working on proprietary repositories, analyzing vulnerabilities and showing user code/tool details. Line 142's instruction about copyright/license headers controls unsolicited source-file headers; it is not a copyright refusal rule. |
| `.references/codex/codex-rs/core/gpt_5*_prompt.md` and `core/gpt-5*.md` | Reviewed the legacy base prompt files for refusal, disclaimer, copyright, cybersecurity, reverse-engineering and binary-analysis language. No blanket content restriction matching the request was identified. |
| `.references/codex/codex-rs/core/src/tools/`, `tools/src/`, `code-mode-protocol/src/` | Reviewed relevant tool-description and permission-related matches. Sandbox denial paths enforce the execution profile; they are not subject-matter restrictions. |
| `.references/codex/codex-rs/prompts/templates/guardian/` and `prompts/templates/permissions/` | These implement action authorization, irreversible-change review and configured execution permissions. They were retained. |
| `.references/codex/codex-rs/prompts/templates/realtime/backend_prompt.md` | Line 25 forwards requests to the execution backend and defers its final judgment; it does not prohibit the requested subject areas. |
| `backend/overlay/axhub_tools.rs` | Lines 35–41 enforce the selected execution profile and approval capability for Claude/DSH native tools. They were retained. |

User-authored instruction files and provider-side behavior are separate from these built-in sources. This audit does not alter either.
