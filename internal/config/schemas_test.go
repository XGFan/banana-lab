package config

import (
	"encoding/json"
	"testing"
)

// newModelTypes are the model types added for the current GPT Image and
// Gemini image generations; each must resolve to an embedded schema.
var newModelTypes = []string{
	ModelTypeGPTImage25Sunburst,
	ModelTypeGPTImage25Flare,
	ModelTypeGPTImage26Sunburst,
	ModelTypeGPTImage26Flare,
	ModelTypeGeminiNanoBanana3,
	ModelTypeGeminiNanoBanana21,
	ModelTypeGemini31FlashImage,
	ModelTypeGemini31FlashLiteImage,
}

func registryFor(ids ...string) *Registry {
	models := make([]Model, 0, len(ids))
	for _, id := range ids {
		models = append(models, Model{ID: id, Label: id, Enabled: true, Adapter: "openai_images"})
	}
	return NewRegistry(models)
}

func TestSchemas_newModelTypesResolve(t *testing.T) {
	models := []Model{{ID: ModelTypeGPTImage2, Label: "default", Enabled: true, Adapter: "openai_images"}}
	for _, id := range newModelTypes {
		models = append(models, Model{ID: id, Label: id, Enabled: true, Adapter: "openai_images"})
	}
	if err := validateModels(models); err != nil {
		t.Fatalf("validateModels rejected new model types: %v", err)
	}

	r := NewRegistry(models)
	for _, id := range newModelTypes {
		body, found, enabled := r.ParamsSchemaJSON(id)
		if !found || !enabled || len(body) == 0 {
			t.Fatalf("%s: expected schema body, got found=%v enabled=%v len=%d", id, found, enabled, len(body))
		}
		var schema map[string]any
		if err := json.Unmarshal(body, &schema); err != nil {
			t.Fatalf("%s: schema is not valid JSON: %v", id, err)
		}
		// Defaults alone must validate: the UI submits them as-is.
		props, _ := schema["properties"].(map[string]any)
		defaults := map[string]any{}
		for key, raw := range props {
			if prop, ok := raw.(map[string]any); ok {
				if def, ok := prop["default"]; ok {
					defaults[key] = def
				}
			}
		}
		if code, fields, err := r.ValidateParams(id, defaults); err != nil || code != "" {
			t.Fatalf("%s: defaults should validate, got code=%q fields=%v err=%v", id, code, fields, err)
		}
	}
}

// The proxy only routes thinking levels low/high for gemini-3-pro-image and
// rounds anything else down, so the default must be a supported level.
func TestSchemas_gemini3ProImageThinkingDefault(t *testing.T) {
	body, ok := SchemaForModelType(ModelTypeGemini3ProImage)
	if !ok {
		t.Fatalf("missing schema")
	}
	var schema struct {
		Properties map[string]struct {
			Default any `json:"default"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(body, &schema); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if got := schema.Properties["thinking_level"].Default; got != "High" {
		t.Fatalf("thinking_level default: want High, got %v", got)
	}
}

func TestSchemas_perModelParams(t *testing.T) {
	cases := []struct {
		name   string
		model  string
		params map[string]any
		valid  bool
	}{
		{"2.5 accepts xhigh quality", ModelTypeGPTImage25Sunburst, map[string]any{"quality": "xhigh"}, true},
		{"2.5 accepts max quality", ModelTypeGPTImage25Flare, map[string]any{"quality": "max"}, true},
		{"2.6 rejects xhigh quality", ModelTypeGPTImage26Sunburst, map[string]any{"quality": "xhigh"}, false},
		{"gpt-image-2 rejects xhigh quality", ModelTypeGPTImage2, map[string]any{"quality": "xhigh"}, false},
		{"2.6 accepts complexity", ModelTypeGPTImage26Flare, map[string]any{"complexity": "low"}, true},
		{"2.5 rejects complexity", ModelTypeGPTImage25Sunburst, map[string]any{"complexity": "low"}, false},
		{"2.6 accepts gif with frames", ModelTypeGPTImage26Sunburst, map[string]any{"output_format": "gif", "frame_count": 12, "frame_duration_ms": 100}, true},
		{"2.6 rejects too many frames", ModelTypeGPTImage26Sunburst, map[string]any{"output_format": "gif", "frame_count": 17}, false},
		{"2.5 rejects gif", ModelTypeGPTImage25Flare, map[string]any{"output_format": "gif"}, false},
		{"transparent png ok", ModelTypeGPTImage26Sunburst, map[string]any{"background": "transparent", "output_format": "png"}, true},
		{"transparent webp ok", ModelTypeGPTImage25Sunburst, map[string]any{"background": "transparent", "output_format": "webp"}, true},
		{"transparent jpeg rejected", ModelTypeGPTImage26Flare, map[string]any{"background": "transparent", "output_format": "jpeg"}, false},
		{"transparent gif rejected", ModelTypeGPTImage26Flare, map[string]any{"background": "transparent", "output_format": "gif"}, false},
		{"safety identifier too long", ModelTypeGPTImage26Flare, map[string]any{"safety_identifier": string(make([]byte, 129))}, false},
		{"nano banana 3 accepts 8K", ModelTypeGeminiNanoBanana3, map[string]any{"image_size": "8K"}, true},
		{"nano banana 2.1 rejects 8K", ModelTypeGeminiNanoBanana21, map[string]any{"image_size": "8K"}, false},
		{"lowercase size rejected", ModelTypeGeminiNanoBanana3, map[string]any{"image_size": "2k"}, false},
		{"nano banana 3 accepts 1:8", ModelTypeGeminiNanoBanana3, map[string]any{"aspect_ratio": "1:8"}, true},
		{"3.1 flash accepts 4:1", ModelTypeGemini31FlashImage, map[string]any{"aspect_ratio": "4:1"}, true},
		{"3 pro rejects 1:8", ModelTypeGemini3ProImage, map[string]any{"aspect_ratio": "1:8"}, false},
		{"3 pro rejects medium thinking", ModelTypeGemini3ProImage, map[string]any{"thinking_level": "Medium"}, false},
		{"nano banana 3 accepts transparent", ModelTypeGeminiNanoBanana3, map[string]any{"background": "transparent"}, true},
		{"nano banana 2.1 rejects background", ModelTypeGeminiNanoBanana21, map[string]any{"background": "opaque"}, false},
		{"3.1 flash rejects medium thinking", ModelTypeGemini31FlashImage, map[string]any{"thinking_level": "medium"}, false},
		{"3.1 flash accepts minimal thinking", ModelTypeGemini31FlashImage, map[string]any{"thinking_level": "minimal"}, true},
		{"grounding on 2.1", ModelTypeGeminiNanoBanana21, map[string]any{"google_search": true}, true},
		{"flash lite rejects grounding", ModelTypeGemini31FlashLiteImage, map[string]any{"google_search": true}, false},
		{"flash lite rejects image size", ModelTypeGemini31FlashLiteImage, map[string]any{"image_size": "1K"}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := registryFor(tc.model)
			code, fields, err := r.ValidateParams(tc.model, tc.params)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if tc.valid && code != "" {
				t.Fatalf("expected valid, got code=%q fields=%v", code, fields)
			}
			if !tc.valid && code != "invalid" {
				t.Fatalf("expected invalid, got code=%q", code)
			}
		})
	}
}
