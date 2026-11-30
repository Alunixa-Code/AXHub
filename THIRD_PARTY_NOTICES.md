# AXHub third-party notices

AXHub contains independently implemented integration code and modified build inputs from OpenAI Codex, plus a copied Codex Desktop runtime and an embedded CLIProxyAPI gateway.

- OpenAI Codex: Apache License 2.0; its original `LICENSE` and `NOTICE` are included in the packaged `resources/licenses/` directory.
- CLIProxyAPI: MIT License; the original copyright and license text are included in `resources/licenses/CLIProxyAPI-LICENSE.txt`.
- Rusty V8 bindings: MIT License; the original license is included in `resources/licenses/rusty-v8-LICENSE.txt`.
- Analyze, Confirm, Develop by zxyyang: MIT License; the pinned original skill, license and source digest are bundled under `desktop/assets/skills/analyze-confirm-develop/`, and the backend embeds the same skill for normal coding conversations only. A conversation with a goal suspends it until that goal is cleared.
- The copied desktop runtime retains its existing `resources/THIRD_PARTY_NOTICES.txt` and other bundled notices.

AXHub changes include native protocol adapters, compatible execution kernels, isolated configuration and credential storage, desktop integration, and deterministic build and verification scripts. AXHub is not an official OpenAI or Anthropic distribution.

Exact upstream source revisions are recorded in `upstream.lock.json`. No non-public Claude Code source is included.
