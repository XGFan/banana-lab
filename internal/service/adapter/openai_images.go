package adapter

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strconv"
	"strings"
)

// OpenAIImagesAdapter targets the OpenAI Images API. It routes to
// /v1/images/generations (JSON) or /v1/images/edits (multipart) based on
// whether the input carries a source image.
type OpenAIImagesAdapter struct {
	ModelID   string
	Transport *Transport
}

type openaiImagesRequest struct {
	Model             string `json:"model"`
	Prompt            string `json:"prompt"`
	N                 int    `json:"n,omitempty"`
	Size              string `json:"size,omitempty"`
	Quality           string `json:"quality,omitempty"`
	Complexity        string `json:"complexity,omitempty"`
	Background        string `json:"background,omitempty"`
	Moderation        string `json:"moderation,omitempty"`
	OutputFormat      string `json:"output_format,omitempty"`
	OutputCompression *int   `json:"output_compression,omitempty"`
	FrameCount        *int   `json:"frame_count,omitempty"`
	FrameDurationMs   *int   `json:"frame_duration_ms,omitempty"`
	User              string `json:"user,omitempty"`
	SafetyIdentifier  string `json:"safety_identifier,omitempty"`
}

type openaiImagesResponse struct {
	Data []openaiImagesDatum `json:"data"`
}

type openaiImagesDatum struct {
	URL     string `json:"url,omitempty"`
	B64JSON string `json:"b64_json,omitempty"`
}

// Generate builds the Images API payload from in.Params and dispatches to the
// correct endpoint based on in.SourceImageDataURL.
func (a *OpenAIImagesAdapter) Generate(ctx context.Context, in Input) ([]ProxyImage, error) {
	if a == nil || a.Transport == nil {
		return nil, errors.New("openai images adapter missing transport")
	}
	if strings.TrimSpace(a.ModelID) == "" {
		return nil, errors.New("openai images adapter missing model id")
	}

	payload := openaiImagesRequest{
		Model:  a.ModelID,
		Prompt: in.Prompt,
		N:      1,
	}

	if in.Params != nil {
		if v, ok := stringParam(in.Params, "size"); ok {
			payload.Size = v
		}
		if v, ok := stringParam(in.Params, "quality"); ok {
			payload.Quality = v
		}
		if v, ok := stringParam(in.Params, "complexity"); ok {
			payload.Complexity = v
		}
		if v, ok := stringParam(in.Params, "background"); ok {
			payload.Background = v
		}
		if v, ok := stringParam(in.Params, "moderation"); ok {
			payload.Moderation = v
		}
		if v, ok := stringParam(in.Params, "output_format"); ok {
			payload.OutputFormat = v
		}
		if v, ok := intParam(in.Params, "output_compression"); ok {
			copyV := v
			payload.OutputCompression = &copyV
		}
		// output_compression only applies to jpeg and webp; upstream rejects it
		// otherwise (for png with a misleading "tool_choice" error).
		if format := strings.ToLower(payload.OutputFormat); format != "jpeg" && format != "webp" {
			payload.OutputCompression = nil
		}
		// Frame settings only apply to animated GIF output.
		if strings.EqualFold(payload.OutputFormat, "gif") {
			if v, ok := intParam(in.Params, "frame_count"); ok {
				payload.FrameCount = &v
			}
			if v, ok := intParam(in.Params, "frame_duration_ms"); ok {
				payload.FrameDurationMs = &v
			}
		}
		if v, ok := intParam(in.Params, "n"); ok {
			payload.N = v
		}
		if v, ok := stringParam(in.Params, "user"); ok {
			payload.User = v
		}
		if v, ok := stringParam(in.Params, "safety_identifier"); ok {
			payload.SafetyIdentifier = v
		}
	}

	hasSource := in.SourceImageDataURL != nil && strings.TrimSpace(*in.SourceImageDataURL) != ""

	// Some upstream proxies cap each call to 1 image regardless of `n`. Loop
	// on our side so the requested count is honored. Sequential to keep
	// upstream rate-limit friendly.
	n := payload.N
	if n <= 1 {
		if hasSource {
			return a.edits(ctx, payload, *in.SourceImageDataURL)
		}
		return a.generations(ctx, payload)
	}

	payload.N = 1
	var all []ProxyImage
	for i := 0; i < n; i++ {
		var (
			imgs []ProxyImage
			err  error
		)
		if hasSource {
			imgs, err = a.edits(ctx, payload, *in.SourceImageDataURL)
		} else {
			imgs, err = a.generations(ctx, payload)
		}
		if err != nil {
			return nil, fmt.Errorf("openai images call %d/%d: %w", i+1, n, err)
		}
		all = append(all, imgs...)
	}
	return all, nil
}

func (a *OpenAIImagesAdapter) generations(ctx context.Context, payload openaiImagesRequest) ([]ProxyImage, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal openai images request: %w", err)
	}
	url := BuildEndpointURL(a.Transport.BaseURL, "/images/generations")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("create openai images request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	return a.Transport.Do(req, parseOpenAIImagesResponse)
}

func (a *OpenAIImagesAdapter) edits(ctx context.Context, payload openaiImagesRequest, sourceImageDataURL string) ([]ProxyImage, error) {
	mime, data, err := DecodeDataURL(sourceImageDataURL)
	if err != nil {
		return nil, fmt.Errorf("decode source image: %w", err)
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)

	header := make(textproto.MIMEHeader)
	filename := "image" + extFromMime(mime)
	if filename == "image" {
		filename = "image.png"
	}
	header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="image"; filename="%s"`, filename))
	if mime != "" {
		header.Set("Content-Type", mime)
	}
	part, err := writer.CreatePart(header)
	if err != nil {
		return nil, fmt.Errorf("create image part: %w", err)
	}
	if _, err := part.Write(data); err != nil {
		return nil, fmt.Errorf("write image part: %w", err)
	}

	if err := writer.WriteField("model", payload.Model); err != nil {
		return nil, fmt.Errorf("write model field: %w", err)
	}
	if err := writer.WriteField("prompt", payload.Prompt); err != nil {
		return nil, fmt.Errorf("write prompt field: %w", err)
	}
	n := payload.N
	if n <= 0 {
		n = 1
	}
	if err := writer.WriteField("n", strconv.Itoa(n)); err != nil {
		return nil, fmt.Errorf("write n field: %w", err)
	}
	// frame_count / frame_duration_ms are left out: the proxy (CLIProxyAPI)
	// re-encodes edit forms as JSON and would pass them on as strings, so GIF
	// edits use the upstream defaults (9 frames, 200 ms).
	optionalFields := []struct{ name, value string }{
		{"size", payload.Size},
		{"quality", payload.Quality},
		{"complexity", payload.Complexity},
		{"background", payload.Background},
		{"moderation", payload.Moderation},
		{"output_format", payload.OutputFormat},
		{"output_compression", optionalInt(payload.OutputCompression)},
		{"user", payload.User},
		{"safety_identifier", payload.SafetyIdentifier},
	}
	for _, field := range optionalFields {
		if field.value == "" {
			continue
		}
		if err := writer.WriteField(field.name, field.value); err != nil {
			return nil, fmt.Errorf("write %s field: %w", field.name, err)
		}
	}
	if err := writer.Close(); err != nil {
		return nil, fmt.Errorf("close multipart writer: %w", err)
	}

	url := BuildEndpointURL(a.Transport.BaseURL, "/images/edits")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, &body)
	if err != nil {
		return nil, fmt.Errorf("create openai edits request: %w", err)
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	return a.Transport.Do(req, parseOpenAIImagesResponse)
}

func parseOpenAIImagesResponse(data []byte) ([]ProxyImage, error) {
	var resp openaiImagesResponse
	if err := json.Unmarshal(data, &resp); err != nil {
		return nil, fmt.Errorf("unmarshal response: %w", err)
	}
	if len(resp.Data) == 0 {
		return nil, errors.New("openai images response has no data")
	}
	result := make([]ProxyImage, 0, len(resp.Data))
	for _, datum := range resp.Data {
		if url := strings.TrimSpace(datum.URL); url != "" {
			result = append(result, ProxyImage{URL: url})
			continue
		}
		if b64 := strings.TrimSpace(datum.B64JSON); b64 != "" {
			result = append(result, ProxyImage{URL: "data:" + sniffBase64ImageMIME(b64) + ";base64," + b64})
		}
	}
	if len(result) == 0 {
		return nil, errors.New("openai images response contains no images")
	}
	return result, nil
}

// sniffBase64ImageMIME reads the image type from the leading bytes of base64
// data: b64_json carries no MIME, and GPT Image returns png, jpeg, webp or gif
// depending on output_format. Falls back to image/png.
func sniffBase64ImageMIME(b64 string) string {
	prefix := b64
	if len(prefix) > 64 {
		prefix = prefix[:64]
	}
	head, err := base64.StdEncoding.DecodeString(prefix)
	if err != nil {
		return "image/png"
	}
	if mime := http.DetectContentType(head); strings.HasPrefix(mime, "image/") {
		return mime
	}
	return "image/png"
}

func optionalInt(v *int) string {
	if v == nil {
		return ""
	}
	return strconv.Itoa(*v)
}

// extFromMime is adapter-internal and mirrors the service helper so the
// adapter package has no service dependency.
func extFromMime(mime string) string {
	trimmed := strings.ToLower(strings.TrimSpace(mime))
	switch trimmed {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/bmp":
		return ".bmp"
	default:
		return ""
	}
}

// --- param coercion helpers ---

func stringParam(params map[string]any, key string) (string, bool) {
	raw, ok := params[key]
	if !ok {
		return "", false
	}
	s, ok := raw.(string)
	if !ok {
		return "", false
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return "", false
	}
	return s, true
}

func boolParam(params map[string]any, key string) (bool, bool) {
	raw, ok := params[key]
	if !ok {
		return false, false
	}
	b, ok := raw.(bool)
	if !ok {
		return false, false
	}
	return b, true
}

func intParam(params map[string]any, key string) (int, bool) {
	raw, ok := params[key]
	if !ok {
		return 0, false
	}
	switch v := raw.(type) {
	case int:
		return v, true
	case int32:
		return int(v), true
	case int64:
		return int(v), true
	case float32:
		return int(v), true
	case float64:
		return int(v), true
	case json.Number:
		n, err := v.Int64()
		if err != nil {
			return 0, false
		}
		return int(n), true
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			return 0, false
		}
		return n, true
	default:
		return 0, false
	}
}
