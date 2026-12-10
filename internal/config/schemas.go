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

//go:embed schemas/gpt-image-2.5.json
var schemaGPTImage25 []byte

//go:embed schemas/gpt-image-2.6.json
var schemaGPTImage26 []byte

//go:embed schemas/gemini-nano-banana-3.json
var schemaGeminiNanoBanana3 []byte

//go:embed schemas/gemini-nano-banana-2.1.json
var schemaGeminiNanoBanana21 []byte

//go:embed schemas/gemini-3.1-flash-image.json
var schemaGemini31FlashImage []byte

//go:embed schemas/gemini-3.1-flash-lite-image.json
var schemaGemini31FlashLiteImage []byte

// Supported model types. A model in config.yaml resolves to one of these via
// model_type (preferred) or model_id (fallback). Anything else is rejected at
// config-load time.
// The sunburst/flare variants of one GPT Image generation accept the same
// parameters, so each pair shares a schema body.
const (
	ModelTypeGPTImage2              = "gpt-image-2"
	ModelTypeGPTImage25Sunburst     = "gpt-image-2.5-sunburst"
	ModelTypeGPTImage25Flare        = "gpt-image-2.5-flare"
	ModelTypeGPTImage26Sunburst     = "gpt-image-2.6-sunburst"
	ModelTypeGPTImage26Flare        = "gpt-image-2.6-flare"
	ModelTypeGemini3ProImage        = "gemini-3-pro-image"
	ModelTypeGeminiNanoBanana3      = "gemini-nano-banana-3"
	ModelTypeGeminiNanoBanana21     = "gemini-nano-banana-2.1"
	ModelTypeGemini31FlashImage     = "gemini-3.1-flash-image"
	ModelTypeGemini31FlashLiteImage = "gemini-3.1-flash-lite-image"
)

var schemasByType = map[string]json.RawMessage{
	ModelTypeGPTImage2:              json.RawMessage(schemaGPTImage2),
	ModelTypeGPTImage25Sunburst:     json.RawMessage(schemaGPTImage25),
	ModelTypeGPTImage25Flare:        json.RawMessage(schemaGPTImage25),
	ModelTypeGPTImage26Sunburst:     json.RawMessage(schemaGPTImage26),
	ModelTypeGPTImage26Flare:        json.RawMessage(schemaGPTImage26),
	ModelTypeGemini3ProImage:        json.RawMessage(schemaGemini3ProImage),
	ModelTypeGeminiNanoBanana3:      json.RawMessage(schemaGeminiNanoBanana3),
	ModelTypeGeminiNanoBanana21:     json.RawMessage(schemaGeminiNanoBanana21),
	ModelTypeGemini31FlashImage:     json.RawMessage(schemaGemini31FlashImage),
	ModelTypeGemini31FlashLiteImage: json.RawMessage(schemaGemini31FlashLiteImage),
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
