package adapter

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Upstream rejects output_compression when output_format is png with a misleading
// "tool_choice" 400 error; the adapter must drop it for png to keep the request valid.
func TestOpenAIImages_dropsOutputCompressionForPNG(t *testing.T) {
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &captured)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"AAAA"}]}`))
	}))
	defer server.Close()

	a := &OpenAIImagesAdapter{
		ModelID:   "gpt-image-2",
		Transport: &Transport{BaseURL: server.URL},
	}
	_, err := a.Generate(context.Background(), Input{
		Prompt: "a cat",
		Params: map[string]any{
			"output_format":      "png",
			"output_compression": 80,
		},
	})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if _, present := captured["output_compression"]; present {
		t.Fatalf("output_compression must not be sent with png, got body: %#v", captured)
	}
	if captured["output_format"] != "png" {
		t.Fatalf("output_format: want png, got %v", captured["output_format"])
	}
}

// Some upstream proxies cap each call to 1 image; the adapter must loop
// when n>1 so the requested count is honored. This test asserts both the
// loop count and that each upstream call is single-image (n=1).
func TestOpenAIImages_loopsWhenNGreaterThanOne(t *testing.T) {
	var calls int
	var seenNs []float64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var body map[string]any
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		if n, ok := body["n"].(float64); ok {
			seenNs = append(seenNs, n)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"AAAA"}]}`))
	}))
	defer server.Close()

	a := &OpenAIImagesAdapter{
		ModelID:   "gpt-image-2",
		Transport: &Transport{BaseURL: server.URL},
	}
	images, err := a.Generate(context.Background(), Input{
		Prompt: "a cat",
		Params: map[string]any{"n": 4},
	})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if calls != 4 {
		t.Fatalf("upstream call count: want 4, got %d", calls)
	}
	if len(images) != 4 {
		t.Fatalf("returned images: want 4, got %d", len(images))
	}
	for i, n := range seenNs {
		if n != 1 {
			t.Fatalf("call %d sent n=%v, want 1", i+1, n)
		}
	}
}

// For lossy formats output_compression must still be forwarded.
func TestOpenAIImages_keepsOutputCompressionForJPEG(t *testing.T) {
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &captured)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"AAAA"}]}`))
	}))
	defer server.Close()

	a := &OpenAIImagesAdapter{
		ModelID:   "gpt-image-2",
		Transport: &Transport{BaseURL: server.URL},
	}
	_, err := a.Generate(context.Background(), Input{
		Prompt: "a cat",
		Params: map[string]any{
			"output_format":      "jpeg",
			"output_compression": 80,
		},
	})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if got, _ := captured["output_compression"].(float64); got != 80 {
		t.Fatalf("output_compression: want 80, got %v", captured["output_compression"])
	}
}
