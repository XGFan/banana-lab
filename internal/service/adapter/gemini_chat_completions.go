package adapter

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// GeminiChatCompletionsAdapter targets the OpenAI-compat chat/completions
// endpoint for Gemini image models. Aspect ratio and size go in the
// OpenRouter-style image_config; options with no OpenAI-style equivalent go in
// a native generationConfig, which the proxy (CLIProxyAPI) copies verbatim into
// the Gemini request. The proxy ignores top-level thinking_config and
// response_modalities, so those are not sent.
type GeminiChatCompletionsAdapter struct {
	ModelID   string
	Transport *Transport
}

type geminiChatRequest struct {
	Model            string                  `json:"model"`
	Messages         []geminiChatMessage     `json:"messages"`
	Modalities       []string                `json:"modalities,omitempty"`
	ImageConfig      *geminiImageConfig      `json:"image_config,omitempty"`
	GenerationConfig *geminiGenerationConfig `json:"generationConfig,omitempty"`
	Tools            []map[string]any        `json:"tools,omitempty"`
}

type geminiChatMessage struct {
	Role    string           `json:"role"`
	Content []geminiChatPart `json:"content"`
}

type geminiChatPart struct {
	Type     string          `json:"type"`
	Text     string          `json:"text,omitempty"`
	ImageURL *geminiImageURL `json:"image_url,omitempty"`
}

type geminiImageURL struct {
	URL string `json:"url"`
}

type geminiImageConfig struct {
	AspectRatio string `json:"aspect_ratio,omitempty"`
	ImageSize   string `json:"image_size,omitempty"`
}

type geminiGenerationConfig struct {
	ImageConfig    *geminiNativeImageConfig    `json:"imageConfig,omitempty"`
	ThinkingConfig *geminiNativeThinkingConfig `json:"thinkingConfig,omitempty"`
}

type geminiNativeImageConfig struct {
	Background string `json:"background,omitempty"`
}

type geminiNativeThinkingConfig struct {
	ThinkingLevel   string `json:"thinkingLevel,omitempty"`
	IncludeThoughts bool   `json:"includeThoughts,omitempty"`
}

type geminiChatResponse struct {
	Choices []geminiChatChoice `json:"choices"`
}

type geminiChatChoice struct {
	Message geminiChatMessageResponse `json:"message"`
}

type geminiChatMessageResponse struct {
	Images  []geminiImageObject `json:"images"`
	Content json.RawMessage     `json:"content"`
}

type geminiImageObject struct {
	ImageURL geminiImageURL `json:"image_url"`
}

// Generate builds the chat/completions payload for Gemini image models.
func (a *GeminiChatCompletionsAdapter) Generate(ctx context.Context, in Input) ([]ProxyImage, error) {
	if a == nil || a.Transport == nil {
		return nil, errors.New("gemini chat adapter missing transport")
	}
	if strings.TrimSpace(a.ModelID) == "" {
		return nil, errors.New("gemini chat adapter missing model id")
	}

	content := []geminiChatPart{{Type: "text", Text: in.Prompt}}
	if in.SourceImageDataURL != nil && strings.TrimSpace(*in.SourceImageDataURL) != "" {
		content = append(content, geminiChatPart{
			Type:     "image_url",
			ImageURL: &geminiImageURL{URL: *in.SourceImageDataURL},
		})
	}

	payload := geminiChatRequest{
		Model:      a.ModelID,
		Messages:   []geminiChatMessage{{Role: "user", Content: content}},
		Modalities: []string{"image", "text"},
	}

	if in.Params != nil {
		imgCfg := &geminiImageConfig{}
		hasImgCfg := false
		if v, ok := stringParam(in.Params, "aspect_ratio"); ok {
			imgCfg.AspectRatio = v
			hasImgCfg = true
		}
		if v, ok := stringParam(in.Params, "image_size"); ok {
			imgCfg.ImageSize = v
			hasImgCfg = true
		}
		if hasImgCfg {
			payload.ImageConfig = imgCfg
		}

		// IMAGE asks for image-only output; anything else keeps text alongside.
		if v, ok := stringParam(in.Params, "response_modalities"); ok && strings.EqualFold(v, "IMAGE") {
			payload.Modalities = []string{"image"}
		}

		genCfg := &geminiGenerationConfig{}
		if v, ok := stringParam(in.Params, "background"); ok {
			genCfg.ImageConfig = &geminiNativeImageConfig{Background: v}
		}
		thinkCfg := geminiNativeThinkingConfig{}
		if v, ok := stringParam(in.Params, "thinking_level"); ok {
			// Gemini expects lowercase levels; the gemini-3-pro-image schema uses "Low"/"High".
			thinkCfg.ThinkingLevel = strings.ToLower(v)
		}
		if v, ok := boolParam(in.Params, "include_thoughts"); ok {
			thinkCfg.IncludeThoughts = v
		}
		if thinkCfg != (geminiNativeThinkingConfig{}) {
			genCfg.ThinkingConfig = &thinkCfg
		}
		if genCfg.ImageConfig != nil || genCfg.ThinkingConfig != nil {
			payload.GenerationConfig = genCfg
		}

		if v, ok := boolParam(in.Params, "google_search"); ok && v {
			payload.Tools = []map[string]any{{"google_search": map[string]any{}}}
		}
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal gemini chat request: %w", err)
	}
	url := BuildEndpointURL(a.Transport.BaseURL, "/chat/completions")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("create gemini chat request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	return a.Transport.Do(req, parseGeminiChatResponse)
}

func parseGeminiChatResponse(data []byte) ([]ProxyImage, error) {
	var resp geminiChatResponse
	if err := json.Unmarshal(data, &resp); err != nil {
		return nil, fmt.Errorf("unmarshal response: %w", err)
	}
	if len(resp.Choices) == 0 {
		return nil, errors.New("proxy response has no choices")
	}

	message := resp.Choices[0].Message
	images := extractImagesFromGeminiMessage(message)
	if len(images) > 0 {
		return images, nil
	}

	dataURLs := extractDataURLsFromGeminiContent(message.Content)
	if len(dataURLs) == 0 {
		return nil, errors.New("proxy response contains no images")
	}

	result := make([]ProxyImage, 0, len(dataURLs))
	for _, url := range dataURLs {
		result = append(result, ProxyImage{URL: url})
	}
	return result, nil
}

func extractImagesFromGeminiMessage(message geminiChatMessageResponse) []ProxyImage {
	if len(message.Images) == 0 {
		return nil
	}
	result := make([]ProxyImage, 0, len(message.Images))
	for _, image := range message.Images {
		if strings.TrimSpace(image.ImageURL.URL) == "" {
			continue
		}
		result = append(result, ProxyImage{URL: image.ImageURL.URL})
	}
	return result
}

func extractDataURLsFromGeminiContent(content json.RawMessage) []string {
	if len(content) == 0 {
		return nil
	}

	var text string
	if err := json.Unmarshal(content, &text); err == nil {
		return findImageURLs(text)
	}

	var parts []geminiChatPart
	if err := json.Unmarshal(content, &parts); err == nil {
		var urls []string
		for _, part := range parts {
			if strings.TrimSpace(part.Text) == "" {
				continue
			}
			urls = append(urls, findImageURLs(part.Text)...)
		}
		return uniqueNonEmpty(urls)
	}

	return findImageURLs(string(content))
}
