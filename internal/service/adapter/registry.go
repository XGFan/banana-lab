package adapter

import (
	"fmt"
	"strings"
)

// Registry maps a model ID to its adapter. Adapters are instantiated lazily;
// callers use For(modelID).
type Registry struct {
	transport *Transport
	adapters  []Entry
}

// Entry binds a model ID to the adapter kind declared in config.
type Entry struct {
	ModelID string
	Adapter string
}

// NewRegistry builds a Registry over the supplied transport and adapter entries.
func NewRegistry(transport *Transport, entries []Entry) *Registry {
	return &Registry{transport: transport, adapters: entries}
}

// For returns the Adapter for the given model ID. Returns an error when the
// model is unknown or references an unsupported adapter kind.
func (r *Registry) For(modelID string) (Adapter, error) {
	if r == nil {
		return nil, fmt.Errorf("adapter registry is nil")
	}
	trimmed := strings.TrimSpace(modelID)
	if trimmed == "" {
		return nil, fmt.Errorf("model id is empty")
	}
	for _, e := range r.adapters {
		if e.ModelID != trimmed {
			continue
		}
		switch e.Adapter {
		case "openai_images":
			return &OpenAIImagesAdapter{ModelID: trimmed, Transport: r.transport}, nil
		case "gemini_chat_completions":
			return &GeminiChatCompletionsAdapter{ModelID: trimmed, Transport: r.transport}, nil
		default:
			return nil, fmt.Errorf("unsupported adapter kind %q for model %q", e.Adapter, trimmed)
		}
	}
	return nil, fmt.Errorf("no adapter registered for model %q", trimmed)
}
