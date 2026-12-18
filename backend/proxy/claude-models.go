package registry

import (
	"regexp"
	"strconv"
	"strings"
)

var axhubClaudeVersion = regexp.MustCompile(`^claude-(?:[a-z]+-)?([0-9]+)(?:[-.]([0-9]+))?`)

// Resolve capabilities for channel-prefixed and newly named Claude models as
// well as registry entries. A legacy registry/budget must not restore enabled
// thinking after a modern native or translated request selected adaptive.
func LookupModelInfo(modelID string, provider ...string) *ModelInfo {
	info := axhubLookupModelInfo(modelID, provider...)
	if len(provider) > 0 && !strings.EqualFold(provider[0], "claude") {
		return info
	}
	model := strings.ToLower(modelID)
	start := strings.LastIndex(model, "claude-")
	if start < 0 {
		return info
	}
	version := axhubClaudeVersion.FindStringSubmatch(model[start:])
	if len(version) == 0 {
		return info
	}
	major, _ := strconv.Atoi(version[1])
	minor, _ := strconv.Atoi(version[2])
	if major < 5 && !(major == 4 && minor >= 6 && minor < 100) {
		return info
	}
	if info == nil {
		info = &ModelInfo{ID: modelID, Object: "model", Type: "claude", OwnedBy: "anthropic"}
	}
	disable := ""
	if info.Thinking != nil {
		disable = info.Thinking.DisableType
	}
	levels := []string{"low", "medium", "high", "xhigh", "max"}
	if major == 4 && minor == 6 {
		levels = []string{"low", "medium", "high", "max"}
	}
	info.UserDefined = false
	info.Thinking = &ThinkingSupport{
		ZeroAllowed: true, DynamicAllowed: true, DisableType: disable, Levels: levels,
	}
	return info
}
