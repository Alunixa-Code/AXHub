# Auxiliary model routing

Every local composer turn is admitted with its configured model ID and reasoning
effort before `turn/start`. The store validates that ID, updates the thread binding
and retains the admitted turn settings. The native adapter resolves the provider,
protocol, URL and credentials from that binding; it does not select by list index.
Unknown model selections fail before a provider request.

Developer settings contain independent policies for:

| Policy | Call sites |
| --- | --- |
| Context compaction | Manual/automatic compact endpoint and summarizer fallback |
| Conversation titles | Native desktop metadata service and feature title threads |
| Code review | Review delegates through the common model client |
| Guardian | Synchronous reviewers, v2 classifiers and v3 housekeeper transport |
| Subagents | Child sessions, including resumed/forked child sessions |
| Memory extraction | Stage-one streaming and legacy memory summarize API |
| Memory consolidation | Consolidation sessions with their originating thread binding |
| Voice transcription | Composer dictation and inline audio transcription |
| Predictions/completion | Feature requests tagged prediction or completion |
| Other auxiliary requests | Other feature threads, named subagent tasks and desktop descriptions |

OFF preserves each feature's existing activation conditions and uses its
originating conversation's model. ON resolves the configured model's complete
provider route. Deleted or invalid override targets fail without falling back.
Policies and model IDs are stored in `[axhub.developer.auxiliary_models]`;
credentials remain in the vault. Parent routes are resolved transitively, and
task scopes are isolated between concurrent requests.

Guardian policies, approval decisions, output schemas and feature activation
conditions remain owned by the host. Model routing does not grant approval.

Desktop metadata requests use a private stdin worker so they use the same four
protocol adapters without forwarding to the account-authenticated title service.
Dictation reuses the native composer button, recording controls and editor
callbacks; audio is submitted only to the selected provider's
`/audio/transcriptions` using multipart form data. Audio and transcripts are not
written to diagnostic logs or temporary files.

Explicit compaction protocol overrides remain separate from compaction model
overrides: the model policy selects a full provider route, then the protocol
override (if enabled) applies to compaction only.

Non-LLM operations such as catalog refresh, embeddings/search performed by an
external configured service, local indexing, gateway health checks and tool
execution are not rerouted as auxiliary generation requests. Remote/cloud chats
retain the upstream path; these policies apply to local AXHub conversations.
