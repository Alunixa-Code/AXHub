package registry_test

import (
	"testing"

	"github.com/MoeForge/moego/ojson"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/registry"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/thinking"
	_ "github.com/router-for-me/CLIProxyAPI/v8/internal/thinking/provider/claude"
	chatclaude "github.com/router-for-me/CLIProxyAPI/v8/internal/translator/claude/openai/chat-completions"
	responsesclaude "github.com/router-for-me/CLIProxyAPI/v8/internal/translator/claude/openai/responses"
)

func TestAXHubClaudeAdaptiveAliasesAndBudgets(t *testing.T) {
	for _, model := range []string{
		"claude-opus-5-5", "claude-sonnet-5", "claude-sonnet-5-5",
		"claude-haiku-5-5", "claude-fable-5-1", "claude-mythos-5-5",
		"claude-opus-4-6", "anthropic/claude-opus-5-5",
		"[channel-4-5]claude-opus-5-5",
	} {
		for _, request := range []string{
			`"thinking":{"type":"enabled","budget_tokens":7000}`,
			`"thinking":{"type":"adaptive"}`,
			`"thinking":{"type":"adaptive"},"output_config":{"effort":"max"}`,
			`"thinking":{"type":"disabled"}`,
		} {
			payload := []byte(`{"model":"` + model + `","max_tokens":8192,"messages":[{"role":"user","content":"fixture"}],` + request + `}`)
			out, err := thinking.ApplyThinking(payload, model, "claude", "claude", "claude")
			if err != nil {
				t.Fatalf("%s: %v", model, err)
			}
			doc := ojson.ParseBytes(out)
			if doc.Get("thinking.type").String() == "enabled" || doc.Get("thinking.budget_tokens").Exists() {
				t.Fatalf("%s: legacy thinking survived: %s", model, out)
			}
			if request != `"thinking":{"type":"disabled"}` && doc.Get("thinking.type").String() != "adaptive" {
				t.Fatalf("%s: adaptive missing: %s", model, out)
			}
		}
	}
	for _, model := range []string{"claude-3-7-sonnet-20250219", "claude-sonnet-4-5", "claude-opus-4-20250514"} {
		if info := registry.LookupModelInfo(model, "claude"); info != nil && info.Thinking != nil && info.Thinking.Min == 0 && info.Thinking.Max == 0 && len(info.Thinking.Levels) > 0 {
			t.Fatalf("%s: legacy capability changed", model)
		}
	}
}

func TestAXHubClaudeRelayThinkingLevels(t *testing.T) {
	for _, model := range []string{"claude-opus-5-5", "[channel-4-5]claude-opus-5-5", "anthropic/claude-fable-5-1"} {
		for _, effort := range []string{"auto", "none", "minimal", "low", "medium", "high", "xhigh", "max"} {
			for _, protocol := range []string{"responses", "chat"} {
				var body []byte
				var err error
				if protocol == "responses" {
					body, err = responsesclaude.ConvertOpenAIResponsesRequestToClaude(model, []byte(`{"model":"`+model+`","input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"fixture"}]}],"reasoning":{"effort":"`+effort+`"}}`), false)
				} else {
					body, err = chatclaude.ConvertOpenAIRequestToClaude(model, []byte(`{"model":"`+model+`","messages":[{"role":"user","content":"fixture"}],"reasoning_effort":"`+effort+`"}`), false)
				}
				if err != nil {
					t.Fatal(err)
				}
				out, err := thinking.ApplyThinking(body, model, "claude", "claude", "claude")
				if err != nil {
					t.Fatalf("%s/%s/%s: %v", model, protocol, effort, err)
				}
				doc := ojson.ParseBytes(out)
				if doc.Get("thinking.type").String() == "enabled" || doc.Get("thinking.budget_tokens").Exists() {
					t.Fatalf("%s/%s/%s: legacy thinking", model, protocol, effort)
				}
				if effort == "none" {
					if doc.Get("output_config.effort").Exists() {
						t.Fatal("None retained effort")
					}
					continue
				}
				if doc.Get("thinking.type").String() != "adaptive" {
					t.Fatalf("%s/%s/%s: adaptive missing", model, protocol, effort)
				}
				if effort == "auto" {
					if doc.Get("output_config.effort").Exists() {
						t.Fatal("Auto retained effort")
					}
				} else {
					expected := effort
					if expected == "minimal" {
						expected = "low"
					}
					if doc.Get("output_config.effort").String() != expected {
						t.Fatalf("%s/%s/%s: wrong effort", model, protocol, effort)
					}
				}
			}
		}
	}
}
