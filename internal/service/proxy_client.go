package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"banana-lab/internal/service/adapter"
)

// ProxyClient is the thin service-layer wrapper that holds the upstream
// transport + adapter registry. It delegates each Generate() call to the
// adapter registered for the requested model.
type ProxyClient struct {
	BaseURL         string
	AuthHeaderName  string
	AuthHeaderValue string
	HTTP            *http.Client

	Adapters *adapter.Registry
}

// ProxyImage aliases adapter.ProxyImage so callers don't need a second import.
type ProxyImage = adapter.ProxyImage

// NewProxyClient constructs a ProxyClient with an attached adapter registry
// built from `entries`.
func NewProxyClient(baseURL, authName, authValue string, httpClient *http.Client, entries []adapter.Entry) *ProxyClient {
	transport := &adapter.Transport{
		BaseURL:         baseURL,
		AuthHeaderName:  authName,
		AuthHeaderValue: authValue,
		HTTP:            httpClient,
	}
	return &ProxyClient{
		BaseURL:         baseURL,
		AuthHeaderName:  authName,
		AuthHeaderValue: authValue,
		HTTP:            httpClient,
		Adapters:        adapter.NewRegistry(transport, entries),
	}
}

// Transport exposes the low-level Transport used by the adapter registry.
// Primarily used by tests that construct a ProxyClient without full config.
func (c *ProxyClient) Transport() *adapter.Transport {
	return &adapter.Transport{
		BaseURL:         c.BaseURL,
		AuthHeaderName:  c.AuthHeaderName,
		AuthHeaderValue: c.AuthHeaderValue,
		HTTP:            c.HTTP,
	}
}

// Generate dispatches to the adapter registered for modelID.
func (c *ProxyClient) Generate(ctx context.Context, modelID, prompt string, params map[string]any, sourceImageDataURL *string) ([]ProxyImage, error) {
	if c == nil {
		return nil, errors.New("proxy client is nil")
	}
	if strings.TrimSpace(c.BaseURL) == "" {
		return nil, errors.New("proxy base URL is empty")
	}
	if strings.TrimSpace(modelID) == "" {
		return nil, errors.New("model ID is empty")
	}
	if c.Adapters == nil {
		return nil, errors.New("adapter registry is not configured")
	}
	a, err := c.Adapters.For(modelID)
	if err != nil {
		return nil, fmt.Errorf("resolve adapter: %w", err)
	}
	return a.Generate(ctx, adapter.Input{
		Prompt:             prompt,
		Params:             params,
		SourceImageDataURL: sourceImageDataURL,
	})
}

