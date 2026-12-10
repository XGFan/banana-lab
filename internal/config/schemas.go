package config

import (
	_ "embed"
	"encoding/json"
	"sort"
	"strings"
)

// Built-in JSON Schemas keyed by model type. Schemas live in code (not
// config.yaml) so the supported set is reviewable and version-controlled
// alongside the code that consumes them.

//go:embed schemas/gpt-image-2.json
var schemaGPTImage2 []byte

//go:embed schemas/gemini-3-pro-image.json
var schemaGemini3ProImage []byte

// Supported model types. A model in config.yaml resolves to one of these via
// model_type (preferred) or model_id (fallback). Anything else is rejected at
// config-load time.
const (
	ModelTypeGPTImage2       = "gpt-image-2"
	ModelTypeGemini3ProImage = "gemini-3-pro-image"
)

var schemasByType = map[string]json.RawMessage{
	ModelTypeGPTImage2:       json.RawMessage(schemaGPTImage2),
	ModelTypeGemini3ProImage: json.RawMessage(schemaGemini3ProImage),
}

// SupportedModelTypes returns the recognized model_type values in stable order.
func SupportedModelTypes() []string {
	out := make([]string, 0, len(schemasByType))
	for k := range schemasByType {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// ResolveModelType returns the effective model type for a Model:
// model_type takes precedence; otherwise model_id is used as the fallback.
func ResolveModelType(m Model) string {
	if t := strings.TrimSpace(m.ModelType); t != "" {
		return t
	}
	return strings.TrimSpace(m.ID)
}

// SchemaForModelType returns the embedded JSON schema body for a given type.
// The returned bytes are a defensive copy.
func SchemaForModelType(modelType string) (json.RawMessage, bool) {
	body, ok := schemasByType[strings.TrimSpace(modelType)]
	if !ok {
		return nil, false
	}
	out := make(json.RawMessage, len(body))
	copy(out, body)
	return out, true
}
