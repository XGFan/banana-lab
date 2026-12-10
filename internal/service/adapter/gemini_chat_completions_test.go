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
	tc, ok := captured["thinking_config"].(map[string]any)
	if !ok {
		t.Fatalf("thinking_config missing, body=%v", captured)
	}
	if tc["thinking_level"] != "High" {
		t.Fatalf("thinking_level: got %v", tc["thinking_level"])
	}
	if tc["include_thoughts"] != true {
		t.Fatalf("include_thoughts: got %v", tc["include_thoughts"])
	}
	modalities, ok := captured["response_modalities"].([]any)
	if !ok || len(modalities) != 2 {
		t.Fatalf("response_modalities: want [TEXT,IMAGE], got %v", captured["response_modalities"])
	}
	if modalities[0] != "TEXT" || modalities[1] != "IMAGE" {
		t.Fatalf("response_modalities content: %v", modalities)
	}
	if len(imgs) != 1 || imgs[0].URL != "https://example.com/g.png" {
		t.Fatalf("unexpected images: %#v", imgs)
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
