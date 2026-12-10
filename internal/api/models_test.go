package api

import (
	"encoding/json"
	"io"
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"
)

func setupModelsRouter(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	handler := &ModelsHandler{Registry: testRegistry()}
	router := gin.New()
	router.GET("/api/models", handler.List)
	router.GET("/api/models/:id/params_schema", handler.ParamsSchema)
	return router
}

func TestModelsAPI_returnsOnlyEnabled(t *testing.T) {
	router := setupModelsRouter(t)
	rec := performJSONRequest(t, router, http.MethodGet, "/api/models", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Models []map[string]any `json:"models"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Models) != 2 {
		t.Fatalf("expected 2 enabled models, got %d: %#v", len(payload.Models), payload.Models)
	}
	ids := map[string]bool{}
	for _, m := range payload.Models {
		id, _ := m["id"].(string)
		ids[id] = true
	}
	if !ids["gemini-3-pro-image"] || !ids["gpt-image-2"] {
		t.Fatalf("missing expected enabled models: %#v", ids)
	}
	if ids["disabled-model"] {
		t.Fatalf("disabled-model should not be listed: %#v", ids)
	}
}

func TestModelsAPI_responseShape(t *testing.T) {
	router := setupModelsRouter(t)
	rec := performJSONRequest(t, router, http.MethodGet, "/api/models", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d", rec.Code)
	}
	var payload struct {
		Models []map[string]any `json:"models"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	requiredKeys := []string{"id", "label", "adapter", "enabled"}
	for i, m := range payload.Models {
		for _, key := range requiredKeys {
			if _, ok := m[key]; !ok {
				t.Fatalf("entry %d missing %q: %#v", i, key, m)
			}
		}
		// Dropped legacy fields must be absent now.
		for _, legacyKey := range []string{"allowed_sizes", "allowed_aspect_ratios", "default_size"} {
			if _, present := m[legacyKey]; present {
				t.Fatalf("entry %d should no longer carry %q: %#v", i, legacyKey, m)
			}
		}
	}
}

func TestParamsSchemaAPI_enabledReturnsSchema(t *testing.T) {
	router := setupModelsRouter(t)
	rec := performJSONRequest(t, router, http.MethodGet, "/api/models/gpt-image-2/params_schema", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d body=%s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/schema+json" {
		t.Fatalf("expected Content-Type application/schema+json, got %s", ct)
	}
	body, _ := io.ReadAll(rec.Body)
	var schema map[string]any
	if err := json.Unmarshal(body, &schema); err != nil {
		t.Fatalf("schema body must be valid JSON: %v", err)
	}
	if schema["type"] != "object" {
		t.Fatalf("expected schema.type=object, got %#v", schema["type"])
	}
}

func TestParamsSchemaAPI_unknown_model_404(t *testing.T) {
	router := setupModelsRouter(t)
	rec := performJSONRequest(t, router, http.MethodGet, "/api/models/unknown-model/params_schema", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got: %d body=%s", rec.Code, rec.Body.String())
	}
}

func TestParamsSchemaAPI_disabled_model_410(t *testing.T) {
	router := setupModelsRouter(t)
	rec := performJSONRequest(t, router, http.MethodGet, "/api/models/disabled-model/params_schema", nil)
	if rec.Code != http.StatusGone {
		t.Fatalf("expected 410, got: %d body=%s", rec.Code, rec.Body.String())
	}
}
