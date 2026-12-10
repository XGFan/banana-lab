package config

import (
	"testing"
)

// Model schemas now live in code (see schemas.go) and resolve via type
// (model_type ?? id). Tests use the real supported ids so the embedded
// schemas apply.

func sampleRegistry() *Registry {
	return NewRegistry([]Model{
		{
			ID:      "gpt-image-2",
			Label:   "GPT Image 2",
			Enabled: true,
			Adapter: "openai_images",
		},
		{
			ID:      "gemini-3-pro-image",
			Label:   "Gemini 3 Pro Image",
			Enabled: false,
			Adapter: "gemini_chat_completions",
		},
	})
}

// enabledFirstRegistry mirrors sampleRegistry but places gpt-image-2 first so
// Default() resolves to an enabled model.
func enabledFirstRegistry() *Registry {
	return NewRegistry([]Model{
		{
			ID:      "gpt-image-2",
			Label:   "GPT Image 2",
			Enabled: true,
			Adapter: "openai_images",
		},
	})
}

func TestRegistry_Lookup_found_enabled(t *testing.T) {
	r := sampleRegistry()
	m, ok, err := r.Lookup("gpt-image-2")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !ok {
		t.Fatalf("expected ok=true for enabled model")
	}
	if m.ID != "gpt-image-2" {
		t.Fatalf("unexpected model id: %s", m.ID)
	}
	if !m.Enabled {
		t.Fatalf("expected Enabled=true")
	}
}

func TestRegistry_Lookup_found_disabled(t *testing.T) {
	r := sampleRegistry()
	m, ok, err := r.Lookup("gemini-3-pro-image")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !ok {
		t.Fatalf("expected ok=true for disabled-but-registered model")
	}
	if m.ID != "gemini-3-pro-image" {
		t.Fatalf("unexpected model id: %s", m.ID)
	}
	if m.Enabled {
		t.Fatalf("expected Enabled=false")
	}
}

func TestRegistry_Lookup_missing(t *testing.T) {
	r := sampleRegistry()
	m, ok, err := r.Lookup("does-not-exist")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if ok {
		t.Fatalf("expected ok=false for unknown model")
	}
	if m.ID != "" {
		t.Fatalf("expected zero Model, got id=%s", m.ID)
	}
}

func TestRegistry_EnabledList(t *testing.T) {
	r := sampleRegistry()
	list := r.EnabledList()
	if len(list) != 1 {
		t.Fatalf("expected 1 enabled model, got %d", len(list))
	}
	if list[0].ID != "gpt-image-2" {
		t.Fatalf("expected gpt-image-2, got %s", list[0].ID)
	}
}

func TestRegistry_Default(t *testing.T) {
	r := enabledFirstRegistry()
	d := r.Default()
	if d.ID != "gpt-image-2" {
		t.Fatalf("expected default to be first registry entry, got %s", d.ID)
	}
}

func TestRegistry_ValidateParams_happy(t *testing.T) {
	r := sampleRegistry()
	code, fields, err := r.ValidateParams("gpt-image-2", map[string]any{"size": "1024x1024", "quality": "high"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if code != "" {
		t.Fatalf("expected code=\"\" got %q fields=%v", code, fields)
	}
}

func TestRegistry_ValidateParams_emptyParamsAllowed(t *testing.T) {
	r := sampleRegistry()
	code, _, err := r.ValidateParams("gpt-image-2", nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if code != "" {
		t.Fatalf("expected empty params to be accepted, got code=%q", code)
	}
}

func TestRegistry_ValidateParams_unknown_model(t *testing.T) {
	r := sampleRegistry()
	code, _, err := r.ValidateParams("unknown-model", nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if code != "unknown_model" {
		t.Fatalf("expected code=unknown_model, got %q", code)
	}
}

func TestRegistry_ValidateParams_disabled_model(t *testing.T) {
	r := sampleRegistry()
	code, _, err := r.ValidateParams("gemini-3-pro-image", nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if code != "model_disabled" {
		t.Fatalf("expected code=model_disabled, got %q", code)
	}
}

func TestRegistry_ValidateParams_bad_enum(t *testing.T) {
	r := sampleRegistry()
	code, fields, err := r.ValidateParams("gpt-image-2", map[string]any{"size": "9999x9999"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if code != "invalid" {
		t.Fatalf("expected code=invalid, got %q", code)
	}
	if len(fields) == 0 {
		t.Fatalf("expected field errors, got none")
	}
}

func TestRegistry_ValidateParams_unknownField_rejected(t *testing.T) {
	r := sampleRegistry()
	code, _, err := r.ValidateParams("gpt-image-2", map[string]any{"banana": "yellow"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if code != "invalid" {
		t.Fatalf("expected code=invalid, got %q", code)
	}
}

func TestRegistry_ParamsSchemaJSON(t *testing.T) {
	r := sampleRegistry()
	body, found, enabled := r.ParamsSchemaJSON("gpt-image-2")
	if !found || !enabled {
		t.Fatalf("expected found+enabled, got found=%v enabled=%v", found, enabled)
	}
	if len(body) == 0 {
		t.Fatalf("expected non-empty body")
	}

	body, found, enabled = r.ParamsSchemaJSON("gemini-3-pro-image")
	if !found {
		t.Fatalf("expected found=true for disabled model")
	}
	if enabled {
		t.Fatalf("expected enabled=false for disabled model")
	}
	if len(body) != 0 {
		t.Fatalf("expected empty body for disabled model")
	}

	_, found, _ = r.ParamsSchemaJSON("does-not-exist")
	if found {
		t.Fatalf("expected found=false for unknown model")
	}
}
