package adapter

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// newGeminiTestAdapter wires a GeminiChatCompletionsAdapter against a local
// httptest server.
func newGeminiTestAdapter(baseURL string) *GeminiChatCompletionsAdapter {
	return &GeminiChatCompletionsAdapter{
		ModelID: "gemini-3-pro-image",
		Transport: &Transport{
			BaseURL: baseURL,
		},
	}
}

func TestGemini_sendsImageConfigAndThinkingConfig(t *testing.T) {
	var capturedPath string
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedPath = r.URL.Path
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &captured)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"images":[{"image_url":{"url":"https://example.com/g.png"}}]}}]}`))
	}))
	defer server.Close()

	a := newGeminiTestAdapter(server.URL)
	imgs, err := a.Generate(context.Background(), Input{
		Prompt: "a cat",
		Params: map[string]any{
			"aspect_ratio":        "16:9",
			"image_size":          "2K",
			"thinking_level":      "High",
			"include_thoughts":    true,
			"response_modalities": "TEXT_AND_IMAGE",
		},
	})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if capturedPath != "/chat/completions" {
		t.Fatalf("path: want /chat/completions, got %s", capturedPath)
	}
	if captured["model"] != "gemini-3-pro-image" {
		t.Fatalf("model: want gemini-3-pro-image, got %v", captured["model"])
	}
	ic, ok := captured["image_config"].(map[string]any)
	if !ok {
		t.Fatalf("image_config missing, body=%v", captured)
	}
	if ic["aspect_ratio"] != "16:9" {
		t.Fatalf("aspect_ratio: want 16:9, got %v", ic["aspect_ratio"])
	}
	if ic["image_size"] != "2K" {
		t.Fatalf("image_size: want 2K, got %v", ic["image_size"])
	}
	gen, ok := captured["generationConfig"].(map[string]any)
	if !ok {
		t.Fatalf("generationConfig missing, body=%v", captured)
	}
	tc, ok := gen["thinkingConfig"].(map[string]any)
	if !ok {
		t.Fatalf("generationConfig.thinkingConfig missing, body=%v", captured)
	}
	if tc["thinkingLevel"] != "high" {
		t.Fatalf("thinkingLevel: want lowercase high, got %v", tc["thinkingLevel"])
	}
	if tc["includeThoughts"] != true {
		t.Fatalf("includeThoughts: got %v", tc["includeThoughts"])
	}
	modalities, ok := captured["modalities"].([]any)
	if !ok || len(modalities) != 2 || modalities[0] != "image" || modalities[1] != "text" {
		t.Fatalf("modalities: want [image text], got %v", captured["modalities"])
	}
	// The proxy ignores these top-level fields; they must not be sent.
	for _, key := range []string{"thinking_config", "response_modalities", "tools"} {
		if _, present := captured[key]; present {
			t.Fatalf("%s must not be sent, body=%v", key, captured)
		}
	}
	if len(imgs) != 1 || imgs[0].URL != "https://example.com/g.png" {
		t.Fatalf("unexpected images: %#v", imgs)
	}
}

func captureGeminiBody(t *testing.T, params map[string]any) map[string]any {
	t.Helper()
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &captured)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"images":[{"image_url":{"url":"https://example.com/g.png"}}]}}]}`))
	}))
	defer server.Close()

	a := &GeminiChatCompletionsAdapter{ModelID: "gemini-nano-banana-3", Transport: &Transport{BaseURL: server.URL}}
	if _, err := a.Generate(context.Background(), Input{Prompt: "a cat", Params: params}); err != nil {
		t.Fatalf("Generate: %v", err)
	}
	return captured
}

func TestGemini_sendsNanoBanana3Options(t *testing.T) {
	captured := captureGeminiBody(t, map[string]any{
		"aspect_ratio":   "1:8",
		"image_size":     "8K",
		"thinking_level": "minimal",
		"background":     "transparent",
		"google_search":  true,
	})
	ic, _ := captured["image_config"].(map[string]any)
	if ic["aspect_ratio"] != "1:8" || ic["image_size"] != "8K" {
		t.Fatalf("image_config: got %v", captured["image_config"])
	}
	gen, _ := captured["generationConfig"].(map[string]any)
	native, _ := gen["imageConfig"].(map[string]any)
	if native["background"] != "transparent" {
		t.Fatalf("generationConfig.imageConfig.background: got %v", gen["imageConfig"])
	}
	tc, _ := gen["thinkingConfig"].(map[string]any)
	if tc["thinkingLevel"] != "minimal" {
		t.Fatalf("thinkingLevel: got %v", gen["thinkingConfig"])
	}
	if _, present := tc["includeThoughts"]; present {
		t.Fatalf("includeThoughts must be omitted unless enabled, got %v", tc)
	}
	tools, _ := captured["tools"].([]any)
	if len(tools) != 1 {
		t.Fatalf("tools: want one google_search tool, got %v", captured["tools"])
	}
	if tool, _ := tools[0].(map[string]any); tool["google_search"] == nil {
		t.Fatalf("tools[0]: want google_search, got %v", tools[0])
	}
}

func TestGemini_imageOnlyModalitiesAndNoOptionalBlocks(t *testing.T) {
	captured := captureGeminiBody(t, map[string]any{
		"response_modalities": "IMAGE",
		"google_search":       false,
	})
	modalities, _ := captured["modalities"].([]any)
	if len(modalities) != 1 || modalities[0] != "image" {
		t.Fatalf("modalities: want [image], got %v", captured["modalities"])
	}
	for _, key := range []string{"generationConfig", "tools", "image_config"} {
		if _, present := captured[key]; present {
			t.Fatalf("%s must be omitted when unset, body=%v", key, captured)
		}
	}
}

func TestGemini_parsesImagesArray(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"images":[{"image_url":{"url":"https://example.com/a.png"}}]}}]}`))
	}))
	defer server.Close()

	a := newGeminiTestAdapter(server.URL)
	imgs, err := a.Generate(context.Background(), Input{Prompt: "x"})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if len(imgs) != 1 || imgs[0].URL != "https://example.com/a.png" {
		t.Fatalf("unexpected images: %#v", imgs)
	}
}

func TestGemini_parsesHTTPURLInContentTextObject(t *testing.T) {
	// Mock-llm & some OpenAI-compat proxies return gemini responses as
	// `content: {"text": "Generated image: http://..."}` with no images[]
	// array. The adapter must extract the http(s) URL from the text.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"images":null,"content":{"text":"Generated image: http://127.0.0.1:18081/mock-images/foo.png"}}}]}`))
	}))
	defer server.Close()

	a := newGeminiTestAdapter(server.URL)
	imgs, err := a.Generate(context.Background(), Input{Prompt: "x"})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if len(imgs) != 1 || imgs[0].URL != "http://127.0.0.1:18081/mock-images/foo.png" {
		t.Fatalf("unexpected images: %#v", imgs)
	}
}

func TestGemini_parsesHTTPURLInContentString(t *testing.T) {
	// Some proxies return content as a plain string: "content": "http://..."
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"here: https://example.com/b.jpg"}}]}`))
	}))
	defer server.Close()

	a := newGeminiTestAdapter(server.URL)
	imgs, err := a.Generate(context.Background(), Input{Prompt: "x"})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if len(imgs) != 1 || imgs[0].URL != "https://example.com/b.jpg" {
		t.Fatalf("unexpected images: %#v", imgs)
	}
}

func TestGemini_parsesDataURLInContentText(t *testing.T) {
	// Data URLs still need to be extracted when present.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":{"text":"Result: data:image/png;base64,AAAA"}}}]}`))
	}))
	defer server.Close()

	a := newGeminiTestAdapter(server.URL)
	imgs, err := a.Generate(context.Background(), Input{Prompt: "x"})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if len(imgs) != 1 || !strings.HasPrefix(imgs[0].URL, "data:image/png;base64,AAAA") {
		t.Fatalf("unexpected images: %#v", imgs)
	}
}

func TestGemini_sendsSourceImageInMessages(t *testing.T) {
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &captured)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"images":[{"image_url":{"url":"https://example.com/x.png"}}]}}]}`))
	}))
	defer server.Close()

	src := "data:image/png;base64,AAAA"
	a := newGeminiTestAdapter(server.URL)
	_, err := a.Generate(context.Background(), Input{Prompt: "edit", SourceImageDataURL: &src})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	msgs, ok := captured["messages"].([]any)
	if !ok || len(msgs) != 1 {
		t.Fatalf("messages shape: %v", captured["messages"])
	}
	msg := msgs[0].(map[string]any)
	parts := msg["content"].([]any)
	if len(parts) != 2 {
		t.Fatalf("expected 2 content parts, got %d", len(parts))
	}
	imgPart := parts[1].(map[string]any)
	if imgPart["type"] != "image_url" {
		t.Fatalf("part[1] type: %v", imgPart["type"])
	}
	imgURL := imgPart["image_url"].(map[string]any)
	if imgURL["url"] != src {
		t.Fatalf("url: %v", imgURL["url"])
	}
}
