package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v5"
)

// Registry is a thin lookup wrapper over a slice of Models loaded from config.yaml.
// The first entry is treated as the default model. Compiled JSON Schemas are
// cached lazily per resolved model type (model_type ?? id) so models that
// share a type also share the compiled schema.
type Registry struct {
	Models []Model

	mu       sync.Mutex
	compiled map[string]*jsonschema.Schema
}

// FieldError carries a schema-violation location plus a human-readable message.
type FieldError struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

// NewRegistry wraps the supplied model slice. Callers should have already
// validated the slice via validateModels during config load.
func NewRegistry(models []Model) *Registry {
	return &Registry{Models: models, compiled: make(map[string]*jsonschema.Schema)}
}

// Lookup returns the model with the matching ID. The boolean indicates whether
// the model was found in the registry, regardless of whether it is currently
// enabled — this allows legacy node reads to resolve historical model IDs.
// The error return is reserved for future failure modes and is always nil today.
func (r *Registry) Lookup(id string) (Model, bool, error) {
	if r == nil {
		return Model{}, false, nil
	}
	for _, m := range r.Models {
		if m.ID == id {
			return m, true, nil
		}
	}
	return Model{}, false, nil
}

// EnabledList returns only the models with Enabled=true, preserving registry order.
func (r *Registry) EnabledList() []Model {
	if r == nil {
		return nil
	}
	out := make([]Model, 0, len(r.Models))
	for _, m := range r.Models {
		if m.Enabled {
			out = append(out, m)
		}
	}
	return out
}

// Default returns the first model in the registry. Config validation guarantees
// at least one model exists and that Models[0].Enabled == true.
func (r *Registry) Default() Model {
	if r == nil || len(r.Models) == 0 {
		return Model{}
	}
	return r.Models[0]
}

// ValidateParams compiles (on first use) and validates the given params against
// the JSON Schema owned by the model's type. Error codes:
//   - ""               : params valid
//   - "unknown_model"  : model id not in registry
//   - "model_disabled" : model id known but currently disabled
//   - "invalid"        : schema violation — fieldErrors explains where
func (r *Registry) ValidateParams(id string, params map[string]any) (string, []FieldError, error) {
	if r == nil {
		return "unknown_model", nil, nil
	}
	model, found, _ := r.Lookup(id)
	if !found {
		return "unknown_model", nil, nil
	}
	if !model.Enabled {
		return "model_disabled", nil, nil
	}

	schema, err := r.schemaFor(model)
	if err != nil {
		return "", nil, err
	}

	effective := params
	if effective == nil {
		effective = map[string]any{}
	}

	if err := schema.Validate(effective); err != nil {
		var ve *jsonschema.ValidationError
		if errors.As(err, &ve) {
			return "invalid", flattenValidationError(ve), nil
		}
		return "invalid", []FieldError{{Path: "", Message: err.Error()}}, nil
	}
	return "", nil, nil
}

func (r *Registry) schemaFor(model Model) (*jsonschema.Schema, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.compiled == nil {
		r.compiled = make(map[string]*jsonschema.Schema)
	}

	modelType := ResolveModelType(model)
	if existing, ok := r.compiled[modelType]; ok {
		return existing, nil
	}

	body, ok := SchemaForModelType(modelType)
	if !ok {
		return nil, fmt.Errorf("model %s resolves to unsupported model_type %q", model.ID, modelType)
	}

	compiler := jsonschema.NewCompiler()
	compiler.Draft = jsonschema.Draft7
	resourceURL := fmt.Sprintf("banana://model_types/%s/params_schema.json", modelType)
	if err := compiler.AddResource(resourceURL, bytes.NewReader(body)); err != nil {
		return nil, fmt.Errorf("add schema resource for type %s: %w", modelType, err)
	}
	schema, err := compiler.Compile(resourceURL)
	if err != nil {
		return nil, fmt.Errorf("compile schema for type %s: %w", modelType, err)
	}
	r.compiled[modelType] = schema
	return schema, nil
}

// ParamsSchemaJSON returns the raw (JSON) schema body for the given model id.
// The schema body is sourced from code (not config.yaml), keyed by the model's
// resolved type. The returned bytes are safe for direct HTTP write.
//
// Returns: (body, found, enabled).
//   - found=false: unknown model id
//   - enabled=false: known but disabled
//   - body=nil w/ found=true, enabled=true: model resolves to an unsupported
//     type (this should be rejected at config-load; included for safety).
func (r *Registry) ParamsSchemaJSON(id string) (json.RawMessage, bool, bool) {
	model, found, _ := r.Lookup(id)
	if !found {
		return nil, false, false
	}
	if !model.Enabled {
		return nil, true, false
	}
	body, ok := SchemaForModelType(ResolveModelType(model))
	if !ok {
		return nil, true, true
	}
	return body, true, true
}

// flattenValidationError walks the ValidationError tree and returns the leaf
// causes; callers typically render these back to API clients.
func flattenValidationError(ve *jsonschema.ValidationError) []FieldError {
	var out []FieldError
	var walk func(*jsonschema.ValidationError)
	walk = func(node *jsonschema.ValidationError) {
		if node == nil {
			return
		}
		if len(node.Causes) == 0 {
			path := strings.TrimPrefix(node.InstanceLocation, "/")
			out = append(out, FieldError{Path: path, Message: node.Message})
			return
		}
		for _, c := range node.Causes {
			walk(c)
		}
	}
	walk(ve)
	if len(out) == 0 {
		path := strings.TrimPrefix(ve.InstanceLocation, "/")
		out = append(out, FieldError{Path: path, Message: ve.Message})
	}
	return out
}
