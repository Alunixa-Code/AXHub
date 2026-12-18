package executor

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
	cliproxyauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
	cliproxyexecutor "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/executor"
	sdktranslator "github.com/router-for-me/CLIProxyAPI/v8/sdk/translator"
	"google.golang.org/protobuf/encoding/protowire"
)

func axhubFixtureNativeSignature() string {
	bytesField := func(dst []byte, number protowire.Number, value []byte) []byte {
		return protowire.AppendBytes(protowire.AppendTag(dst, number, protowire.BytesType), value)
	}
	channel := protowire.AppendVarint(protowire.AppendTag(nil, 1, protowire.VarintType), 16)
	channel = protowire.AppendVarint(protowire.AppendTag(channel, 3, protowire.VarintType), 2)
	channel = bytesField(channel, 5, make([]byte, 64))
	channel = bytesField(channel, 6, []byte("claude-opus-5-5"))
	channel = bytesField(channel, 8, []byte("thinking"))
	container := bytesField(nil, 1, channel)
	for _, field := range []struct {
		number protowire.Number
		length int
	}{{2, 12}, {3, 12}, {4, 48}, {5, 512}} {
		container = bytesField(container, field.number, make([]byte, field.length))
	}
	// An envelope with zero opaque fields, never a captured/replayable signature.
	return base64.StdEncoding.EncodeToString(bytesField(nil, 2, container))
}

func TestAXHubClaudeNativeCacheWire(t *testing.T) {
	var captured []map[string]any
	var betas []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		var body map[string]any
		if err := json.Unmarshal(data, &body); err != nil {
			t.Error(err)
		}
		captured = append(captured, body)
		betas = append(betas, r.Header.Get("Anthropic-Beta"))
		if r.Header.Get("X-Api-Key") != "fixture-gateway-key" &&
			r.Header.Get("Authorization") != "Bearer fixture-gateway-key" {
			t.Error("upstream auth changed")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"fixture","type":"message","role":"assistant","model":"claude-opus-5-5","content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":5,"output_tokens":1}}`)
	}))
	defer server.Close()
	executor := NewClaudeExecutor(&config.Config{})
	auth := &cliproxyauth.Auth{Attributes: map[string]string{
		"api_key": "fixture-gateway-key", "base_url": server.URL, "cloak_mode": "never",
	}}
	first := `{"model":"claude-opus-5-5","max_tokens":8192,"thinking":{"type":"adaptive"},"system":[{"type":"text","text":"Stable policy","cache_control":{"type":"ephemeral"}}],"tools":[{"name":"Read","input_schema":{"type":"object","properties":{"path":{"type":"string"}}}}],"messages":[{"role":"user","content":[{"type":"text","text":"Inspect fixture"}]},{"role":"assistant","content":[{"type":"thinking","thinking":"plan","signature":"ErUBCkYIBRgCKkDq+9zN/vQ7aB1c2dEf=="},{"type":"tool_use","id":"toolu_fixture","name":"Read","input":{"path":"fixture.txt"}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_fixture","content":"fixture","cache_control":{"type":"ephemeral"}}]}]}`
	var next map[string]any
	_ = json.Unmarshal([]byte(first), &next)
	signature := axhubFixtureNativeSignature()
	next["messages"].([]any)[1].(map[string]any)["content"].([]any)[0].(map[string]any)["signature"] = signature
	firstBytes, _ := json.Marshal(next)
	next["messages"] = append(next["messages"].([]any),
		map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "text", "text": "done"}}},
		map[string]any{"role": "user", "content": []any{map[string]any{"type": "text", "text": "Continue", "cache_control": map[string]any{"type": "ephemeral"}}}},
	)
	second, _ := json.Marshal(next)
	for _, payload := range [][]byte{firstBytes, second} {
		_, err := executor.Execute(context.Background(), auth, cliproxyexecutor.Request{
			Model: "claude-opus-5-5", Payload: payload,
		}, cliproxyexecutor.Options{SourceFormat: sdktranslator.FormatClaude})
		if err != nil {
			t.Fatal(err)
		}
	}
	if len(captured) != 2 {
		t.Fatalf("requests=%d", len(captured))
	}
	for _, field := range []string{"tools", "system", "thinking", "output_config"} {
		if !reflect.DeepEqual(captured[0][field], captured[1][field]) {
			t.Fatalf("%s prefix changed", field)
		}
	}
	old := captured[0]["messages"].([]any)
	current := captured[1]["messages"].([]any)
	if !reflect.DeepEqual(old, current[:len(old)]) {
		t.Fatal("gateway rewrote historical message blocks/cache markers")
	}
	assistant := old[1].(map[string]any)["content"].([]any)
	thinkingBlock := assistant[0].(map[string]any)
	if thinkingBlock["thinking"] != "plan" || thinkingBlock["signature"] != signature {
		t.Fatal("gateway removed or rewrote the native thinking signature")
	}
	if assistant[1].(map[string]any)["id"] != "toolu_fixture" {
		t.Fatal("gateway regenerated the tool call ID")
	}
	prefix := current[len(old)-1].(map[string]any)["content"].([]any)
	if prefix[len(prefix)-1].(map[string]any)["cache_control"].(map[string]any)["type"] != "ephemeral" {
		t.Fatal("gateway removed the preceding request boundary")
	}
	var visit func(any) int
	visit = func(value any) int {
		count := 0
		switch item := value.(type) {
		case map[string]any:
			if _, ok := item["cache_control"]; ok {
				count++
				if item["type"] == "thinking" || item["type"] == "redacted_thinking" {
					t.Fatal("gateway put a cache marker on thinking")
				}
			}
			for _, part := range item {
				count += visit(part)
			}
		case []any:
			for _, part := range item {
				count += visit(part)
			}
		}
		return count
	}
	for _, body := range captured {
		if visit(body) > 4 {
			t.Fatal("gateway exceeded the cache breakpoint limit")
		}
	}
	if betas[0] != betas[1] {
		t.Fatal("gateway changed cache-affecting beta headers")
	}
}
