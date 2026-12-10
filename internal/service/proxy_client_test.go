package service

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"banana-lab/internal/service/adapter"
)

// newTestProxyClient wires a ProxyClient + adapter registry for tests.
func newTestProxyClient(baseURL string) *ProxyClient {
	return NewProxyClient(baseURL, "", "", nil, []adapter.Entry{
		{ModelID: "gpt-image-2", Adapter: "openai_images"},
		{ModelID: "gemini-3-pro-image", Adapter: "gemini_chat_completions"},
	})
}

func TestProxyClient_routesGPTImageToImagesGenerations(t *testing.T) {
	var capturedPath, capturedMethod, capturedContentType string
	var capturedBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedPath = r.URL.Path
		capturedMethod = r.Method
		capturedContentType = r.Header.Get("Content-Type")
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &capturedBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"AAAA"}]}`))
	}))
	defer server.Close()

	client := newTestProxyClient(server.URL)
	images, err := client.Generate(context.Background(), "gpt-image-2", "a cat", map[string]any{
		"size":    "1024x1024",
		"quality": "high",
	}, nil)
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}

	if capturedPath != "/images/generations" {
		t.Fatalf("path: want /images/generations, got %s", capturedPath)
	}
	if capturedMethod != http.MethodPost {
		t.Fatalf("method: want POST, got %s", capturedMethod)
	}
	if !strings.HasPrefix(capturedContentType, "application/json") {
		t.Fatalf("content-type: want application/json, got %s", capturedContentType)
	}
	if capturedBody["model"] != "gpt-image-2" {
		t.Fatalf("model: want gpt-image-2, got %v", capturedBody["model"])
	}
	if capturedBody["prompt"] != "a cat" {
		t.Fatalf("prompt: want 'a cat', got %v", capturedBody["prompt"])
	}
	if capturedBody["size"] != "1024x1024" {
		t.Fatalf("size: want 1024x1024, got %v", capturedBody["size"])
	}
	if capturedBody["quality"] != "high" {
		t.Fatalf("quality: want high, got %v", capturedBody["quality"])
	}
	if len(images) != 1 || images[0].URL != "data:image/png;base64,AAAA" {
		t.Fatalf("unexpected images: %#v", images)
	}
}

func TestProxyClient_routesGPTImageEditsWhenSourceProvided(t *testing.T) {
	var capturedPath, capturedMethod string
	formValues := map[string]string{}
	var imageFieldBytes []byte
	var imageFieldFilename string
	var imageFieldContentType string

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedPath = r.URL.Path
		capturedMethod = r.Method

		ctype, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || ctype != "multipart/form-data" {
			http.Error(w, "bad content-type", http.StatusBadRequest)
			return
		}
		mr := multipart.NewReader(r.Body, params["boundary"])
		for {
			part, err := mr.NextPart()
			if err != nil {
				break
			}
			switch part.FormName() {
			case "image":
				imageFieldFilename = part.FileName()
				imageFieldContentType = part.Header.Get("Content-Type")
				imageFieldBytes, _ = io.ReadAll(part)
			default:
				data, _ := io.ReadAll(part)
				formValues[part.FormName()] = string(data)
			}
		}

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"url":"https://example.com/edited.png"}]}`))
	}))
	defer server.Close()

	client := newTestProxyClient(server.URL)
	src := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAAWgmWQ0AAAAASUVORK5CYII="
	images, err := client.Generate(context.Background(), "gpt-image-2", "make it night", map[string]any{
		"size": "1536x1024",
	}, &src)
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}

	if capturedPath != "/images/edits" {
		t.Fatalf("path: want /images/edits, got %s", capturedPath)
	}
	if capturedMethod != http.MethodPost {
		t.Fatalf("method: want POST, got %s", capturedMethod)
	}
	if formValues["model"] != "gpt-image-2" {
		t.Fatalf("model field: want gpt-image-2, got %s", formValues["model"])
	}
	if formValues["prompt"] != "make it night" {
		t.Fatalf("prompt field: want 'make it night', got %s", formValues["prompt"])
	}
	if formValues["size"] != "1536x1024" {
		t.Fatalf("size field: want 1536x1024, got %s", formValues["size"])
	}
	if formValues["n"] != "1" {
		t.Fatalf("n field: want 1, got %s", formValues["n"])
	}
	if !strings.HasPrefix(imageFieldContentType, "image/png") {
		t.Fatalf("image content-type: want image/png, got %s", imageFieldContentType)
	}
	if imageFieldFilename == "" {
		t.Fatalf("image filename missing")
	}
	if len(imageFieldBytes) == 0 {
		t.Fatalf("image bytes empty")
	}
	if len(images) != 1 || images[0].URL != "https://example.com/edited.png" {
		t.Fatalf("unexpected images: %#v", images)
	}
}

func TestProxyClient_geminiUsesChatCompletions(t *testing.T) {
	var capturedPath string
	var capturedBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedPath = r.URL.Path
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &capturedBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"images":[{"image_url":{"url":"https://example.com/g.png"}}]}}]}`))
	}))
	defer server.Close()

	client := newTestProxyClient(server.URL)
	_, err := client.Generate(context.Background(), "gemini-3-pro-image", "a cat", map[string]any{
		"aspect_ratio": "1:1",
		"image_size":   "2K",
	}, nil)
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if capturedPath != "/chat/completions" {
		t.Fatalf("path: want /chat/completions, got %s", capturedPath)
	}
	if capturedBody["model"] != "gemini-3-pro-image" {
		t.Fatalf("model: want gemini-3-pro-image, got %v", capturedBody["model"])
	}
	imgCfg, ok := capturedBody["image_config"].(map[string]any)
	if !ok {
		t.Fatalf("expected image_config object, got: %#v", capturedBody["image_config"])
	}
	if imgCfg["aspect_ratio"] != "1:1" {
		t.Fatalf("image_config.aspect_ratio: got %v", imgCfg["aspect_ratio"])
	}
	if imgCfg["image_size"] != "2K" {
		t.Fatalf("image_config.image_size: got %v", imgCfg["image_size"])
	}
}
