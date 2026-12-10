// Package adapter defines per-model request builders and response parsers.
// Each Adapter owns the request shape + response parse for one upstream API
// family; the shared Transport handles HTTP execution + auth + body limits.
package adapter

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Input is the adapter-neutral shape of a single generation request.
type Input struct {
	Prompt             string
	Params             map[string]any
	SourceImageDataURL *string
}

// ProxyImage is the only output type adapters emit — a URL (HTTP or data:)
// that the caller resolves into bytes.
type ProxyImage struct {
	URL string
}

// Adapter wraps per-model request building and response parsing. Concrete
// adapters are constructed from config.Model and share a Transport.
type Adapter interface {
	Generate(ctx context.Context, in Input) ([]ProxyImage, error)
}

// Transport owns the low-level HTTP knobs (base URL, auth header, client).
// Adapters delegate request execution to Transport.Do so read limits + auth
// are applied consistently.
type Transport struct {
	BaseURL         string
	AuthHeaderName  string
	AuthHeaderValue string
	HTTP            *http.Client
}

// Do executes the given request and parses the response body using the supplied
// parser. The response body is size-limited to 256MiB (an 8K image inlined as
// base64 can exceed 100MiB).
func (t *Transport) Do(req *http.Request, parse func([]byte) ([]ProxyImage, error)) ([]ProxyImage, error) {
	if t == nil {
		return nil, errors.New("transport is nil")
	}
	if strings.TrimSpace(t.BaseURL) == "" {
		return nil, errors.New("proxy base URL is empty")
	}

	t.applyAuth(req)

	client := t.HTTP
	if client == nil {
		client = &http.Client{Timeout: 60 * time.Second}
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("proxy request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := readBodyLimited(resp, 256*1024*1024)
	if err != nil {
		return nil, fmt.Errorf("read proxy response: %w", err)
	}

	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("proxy response status %d (Content-Type: %s): %s",
			resp.StatusCode, resp.Header.Get("Content-Type"), truncateBody(string(body), 2048))
	}

	images, err := parse(body)
	if err != nil {
		return nil, fmt.Errorf("parse proxy response status %d (Content-Type: %s): %w, body: %s",
			resp.StatusCode, resp.Header.Get("Content-Type"), err, truncateBody(string(body), 2048))
	}
	return images, nil
}

func (t *Transport) applyAuth(req *http.Request) {
	if strings.TrimSpace(t.AuthHeaderName) != "" {
		req.Header.Set(t.AuthHeaderName, t.AuthHeaderValue)
	}
}

// BuildEndpointURL tolerates legacy configs that pin the base to a full chat
// path and returns `base + suffix`.
func BuildEndpointURL(baseURL, suffix string) string {
	trimmed := strings.TrimSuffix(strings.TrimSpace(baseURL), "/chat/completions")
	trimmed = strings.TrimRight(trimmed, "/")
	if !strings.HasPrefix(suffix, "/") {
		suffix = "/" + suffix
	}
	return trimmed + suffix
}

func readBodyLimited(resp *http.Response, limit int) ([]byte, error) {
	if limit <= 0 {
		limit = 32 * 1024
	}
	lr := io.LimitReader(resp.Body, int64(limit)+1)
	data, err := io.ReadAll(lr)
	if err != nil {
		return nil, err
	}
	if len(data) > limit {
		return data[:limit], fmt.Errorf("proxy response exceeds limit of %d bytes", limit)
	}
	return data, nil
}

func truncateBody(body string, max int) string {
	if max <= 0 {
		return ""
	}
	if len(body) <= max {
		return body
	}
	return body[:max] + "..."
}

// findDataURLs extracts inline `data:image/*;base64,...` payloads from free
// text. Shared by adapters that parse chat-completion text responses.
var dataURLPattern = regexp.MustCompile(`data:image/[a-zA-Z0-9.+-]+;base64,[a-zA-Z0-9+/=]+`)

// httpImagePattern matches bare http(s) URLs pointing at image files. Some
// OpenAI-compat proxies (including the one we test against) return gemini
// outputs as `content: "Generated image: https://example.com/foo.png"` with
// no images[] array, so adapters need to extract these URLs from free text.
var httpImagePattern = regexp.MustCompile(`https?://[^\s"'<>]+?\.(?:png|jpe?g|webp|gif|bmp|avif|heic|heif)(?:\?[^\s"'<>]*)?`)

func findDataURLs(text string) []string {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	matches := dataURLPattern.FindAllString(text, -1)
	return uniqueNonEmpty(matches)
}

// findImageURLs returns both data: URLs and bare http(s) image URLs found in
// `text`, with data URLs taking precedence when duplicates exist.
func findImageURLs(text string) []string {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	var out []string
	out = append(out, dataURLPattern.FindAllString(text, -1)...)
	out = append(out, httpImagePattern.FindAllString(text, -1)...)
	return uniqueNonEmpty(out)
}

func uniqueNonEmpty(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, exists := seen[trimmed]; exists {
			continue
		}
		seen[trimmed] = struct{}{}
		result = append(result, trimmed)
	}
	return result
}

// --- data URL decode ---

// DecodeDataURL decodes a `data:<mime>;base64,<payload>` URL into its MIME type
// and raw bytes.
func DecodeDataURL(dataURL string) (string, []byte, error) {
	trimmed := strings.TrimSpace(dataURL)
	if !strings.HasPrefix(strings.ToLower(trimmed), "data:") {
		return "", nil, fmt.Errorf("not a data url")
	}
	rest := trimmed[len("data:"):]
	comma := strings.Index(rest, ",")
	if comma < 0 {
		return "", nil, fmt.Errorf("data url missing comma")
	}
	meta := rest[:comma]
	payload := rest[comma+1:]
	if !strings.Contains(meta, "base64") {
		return "", nil, fmt.Errorf("only base64 data urls supported")
	}
	mime := strings.Split(meta, ";")[0]
	data, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		data, err = base64.URLEncoding.DecodeString(payload)
		if err != nil {
			return "", nil, fmt.Errorf("decode data url: %w", err)
		}
	}
	return mime, data, nil
}
