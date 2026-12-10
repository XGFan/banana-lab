package adapter

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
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

func captureOpenAIGenerationsBody(t *testing.T, modelID string, params map[string]any) map[string]any {
	t.Helper()
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &captured)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"AAAA"}]}`))
	}))
	defer server.Close()

	a := &OpenAIImagesAdapter{ModelID: modelID, Transport: &Transport{BaseURL: server.URL}}
	if _, err := a.Generate(context.Background(), Input{Prompt: "a cat", Params: params}); err != nil {
		t.Fatalf("Generate: %v", err)
	}
	return captured
}

func TestOpenAIImages_forwardsGIFAndNewParams(t *testing.T) {
	captured := captureOpenAIGenerationsBody(t, "gpt-image-2.6-sunburst", map[string]any{
		"quality":            "high",
		"complexity":         "low",
		"background":         "opaque",
		"output_format":      "gif",
		"output_compression": 100,
		"frame_count":        12,
		"frame_duration_ms":  150,
		"safety_identifier":  "user-123",
	})
	want := map[string]any{
		"model":             "gpt-image-2.6-sunburst",
		"quality":           "high",
		"complexity":        "low",
		"background":        "opaque",
		"output_format":     "gif",
		"frame_count":       float64(12),
		"frame_duration_ms": float64(150),
		"safety_identifier": "user-123",
	}
	for key, value := range want {
		if captured[key] != value {
			t.Fatalf("%s: want %v, got %v (body=%v)", key, value, captured[key], captured)
		}
	}
	if _, present := captured["output_compression"]; present {
		t.Fatalf("output_compression must not be sent with gif, body=%v", captured)
	}
}

func TestOpenAIImages_omitsFrameSettingsUnlessGIF(t *testing.T) {
	captured := captureOpenAIGenerationsBody(t, "gpt-image-2.6-flare", map[string]any{
		"output_format":     "webp",
		"frame_count":       9,
		"frame_duration_ms": 200,
	})
	for _, key := range []string{"frame_count", "frame_duration_ms"} {
		if _, present := captured[key]; present {
			t.Fatalf("%s must not be sent with webp, body=%v", key, captured)
		}
	}
}

func TestOpenAIImages_omitsCompressionWithoutFormat(t *testing.T) {
	captured := captureOpenAIGenerationsBody(t, "gpt-image-2.5-flare", map[string]any{"output_compression": 50})
	if _, present := captured["output_compression"]; present {
		t.Fatalf("output_compression must not be sent when output_format defaults to png, body=%v", captured)
	}
}

func TestOpenAIImages_editsMultipartCarriesNewParams(t *testing.T) {
	var form map[string][]string
	var path string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Errorf("parse multipart: %v", err)
		}
		form = r.MultipartForm.Value
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"AAAA"}]}`))
	}))
	defer server.Close()

	source := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("\x89PNG\r\n\x1a\nfake"))
	a := &OpenAIImagesAdapter{ModelID: "gpt-image-2.6-sunburst", Transport: &Transport{BaseURL: server.URL}}
	_, err := a.Generate(context.Background(), Input{
		Prompt:             "edit it",
		SourceImageDataURL: &source,
		Params: map[string]any{
			"complexity":         "medium",
			"output_format":      "gif",
			"output_compression": 80,
			"frame_count":        4,
			"safety_identifier":  "user-9",
		},
	})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if path != "/images/edits" {
		t.Fatalf("path: want /images/edits, got %s", path)
	}
	want := map[string]string{
		"model":             "gpt-image-2.6-sunburst",
		"complexity":        "medium",
		"output_format":     "gif",
		"safety_identifier": "user-9",
	}
	for key, value := range want {
		if got := form[key]; len(got) != 1 || got[0] != value {
			t.Fatalf("form %s: want %q, got %v", key, value, got)
		}
	}
	for _, key := range []string{"output_compression", "frame_count"} {
		if _, present := form[key]; present {
			t.Fatalf("%s must not be sent on gif edits, form=%v", key, form)
		}
	}
}

func TestOpenAIImages_detectsBase64ImageType(t *testing.T) {
	cases := map[string][]byte{
		"image/png":  []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"),
		"image/jpeg": {0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00},
		"image/webp": []byte("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00"),
		"image/gif":  []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00"),
	}
	for wantMIME, raw := range cases {
		b64 := base64.StdEncoding.EncodeToString(append(raw, make([]byte, 64)...))
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"b64_json":"` + b64 + `"}]}`))
		}))
		a := &OpenAIImagesAdapter{ModelID: "gpt-image-2.5-sunburst", Transport: &Transport{BaseURL: server.URL}}
		imgs, err := a.Generate(context.Background(), Input{Prompt: "x"})
		server.Close()
		if err != nil {
			t.Fatalf("%s: Generate: %v", wantMIME, err)
		}
		if len(imgs) != 1 || !strings.HasPrefix(imgs[0].URL, "data:"+wantMIME+";base64,") {
			t.Fatalf("%s: unexpected data URL prefix: %.40s", wantMIME, imgs[0].URL)
		}
	}
}
