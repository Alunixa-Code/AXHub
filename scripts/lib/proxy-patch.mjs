export const callbackSource = 'internal/api/handlers/management/auth_files_oauth_callback.go';
export const modelRegistrySource = 'internal/registry/model_registry.go';
const listener = 'addr := fmt.Sprintf("0.0.0.0:%d", port)';

export function patchCallbackBind(source) {
  if (source.split(listener).length !== 2) throw new Error('Pinned CLIProxyAPI OAuth callback bind anchor changed');
  return source.replace(listener, 'addr := fmt.Sprintf("127.0.0.1:%d", port)');
}

export function patchClaudeModelLookup(source) {
  const anchor = 'func LookupModelInfo(modelID string, provider ...string) *ModelInfo {';
  if (source.split(anchor).length !== 2) throw new Error('Pinned Claude model lookup anchor changed');
  return source.replace(anchor, anchor.replace('LookupModelInfo', 'axhubLookupModelInfo'));
}
