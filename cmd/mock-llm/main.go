package main

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// proxyRequest and other types to match internal/service/proxy_client.go
type proxyRequest struct {
	Model       string         `json:"model"`
	Messages    []proxyMessage `json:"messages"`
	ImageConfig *imageConfig   `json:"image_config"`
}

type proxyMessage struct {
	Role    string             `json:"role"`
	Content []proxyContentPart `json:"content"`
}

type proxyContentPart struct {
	Type     string         `json:"type"`
	Text     string         `json:"text,omitempty"`
	ImageURL *proxyImageURL `json:"image_url,omitempty"`
}

type proxyImageURL struct {
	URL string `json:"url"`
}

type imageConfig struct {
	AspectRatio string `json:"aspect_ratio"`
	ImageSize   string `json:"image_size"`
}

type proxyResponse struct {
	Choices []proxyChoice `json:"choices"`
}

type proxyChoice struct {
	Message proxyMessageResponse `json:"message"`
}

type proxyMessageResponse struct {
	Images  []proxyImageObject `json:"images"`
	Content json.RawMessage    `json:"content"`
}

type proxyImageObject struct {
	ImageURL proxyImageURL `json:"image_url"`
}

// OpenAI Images API response (/v1/images/generations, /v1/images/edits).
type openaiImagesResponse struct {
	Data []openaiImagesDatum `json:"data"`
}

type openaiImagesDatum struct {
	URL     string `json:"url,omitempty"`
	B64JSON string `json:"b64_json,omitempty"`
}

var (
	port        = flag.Int("port", 18081, "Mock server port")
	storageRoot = flag.String("storage", "./storage/images", "Image storage root")
	seed        = flag.String("seed", "banana-mock-seed", "Random seed for selection")
)

func setupMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/chat/completions", handleChatCompletions)
	mux.HandleFunc("/images/generations", handleImagesGenerations)
	mux.HandleFunc("/images/edits", handleImagesEdits)
	mux.HandleFunc("/mock-images/", handleMockImages)
	return mux
}

func main() {
	flag.Parse()
	mux := setupMux()
	addr := fmt.Sprintf(":%d", *port)
	log.Printf("Mock LLM server listening on %s", addr)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatal(err)
	}
}

func handleChatCompletions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if handled := applyMockMode(w, r); handled {
		return
	}

	var req proxyRequest
	bodyBytes, _ := io.ReadAll(r.Body)
	if len(bodyBytes) > 0 {
		json.Unmarshal(bodyBytes, &req)
	}

	if r.Header.Get("X-Mock-Mode") == "empty" {
		resp := proxyResponse{
			Choices: []proxyChoice{{
				Message: proxyMessageResponse{
					Images: []proxyImageObject{},
				},
			}},
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(resp)
		return
	}

	imageFile := selectImageDeterministic(req)
	imageURL := buildImageURL(r, imageFile)

	// Dispatch on model: gemini-* uses Content with data-URL; gpt-image-* and others use Images[] array
	var resp proxyResponse
	if strings.HasPrefix(req.Model, "gemini-") || req.Model == "gemini-3-pro-image" {
		// Gemini: embed data URL in Content
		contentJSON, _ := json.Marshal(map[string]string{
			"text": fmt.Sprintf("Generated image: %s", imageURL),
		})
		resp = proxyResponse{
			Choices: []proxyChoice{{
				Message: proxyMessageResponse{
					Content: contentJSON,
				},
			}},
		}
	} else {
		// gpt-image-* and default: use Images[] array
		resp = proxyResponse{
			Choices: []proxyChoice{{
				Message: proxyMessageResponse{
					Images: []proxyImageObject{
						{ImageURL: proxyImageURL{URL: imageURL}},
					},
				},
			}},
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
}

func handleImagesGenerations(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if handled := applyMockMode(w, r); handled {
		return
	}

	var req struct {
		Model  string `json:"model"`
		Prompt string `json:"prompt"`
		Size   string `json:"size"`
	}
	bodyBytes, _ := io.ReadAll(r.Body)
	if len(bodyBytes) > 0 {
		json.Unmarshal(bodyBytes, &req)
	}

	if r.Header.Get("X-Mock-Mode") == "empty" {
		writeImagesResponse(w, openaiImagesResponse{Data: []openaiImagesDatum{}})
		return
	}

	if handled := rejectByPrompt(w, req.Prompt); handled {
		return
	}

	imageFile := selectImageByKey(req.Prompt, req.Size, false)
	imageURL := buildImageURL(r, imageFile)
	writeImagesResponse(w, openaiImagesResponse{
		Data: []openaiImagesDatum{{URL: imageURL}},
	})
}

func handleImagesEdits(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if handled := applyMockMode(w, r); handled {
		return
	}

	if err := r.ParseMultipartForm(32 << 20); err != nil {
		http.Error(w, "invalid multipart body", http.StatusBadRequest)
		return
	}

	prompt := r.FormValue("prompt")
	size := r.FormValue("size")

	if r.Header.Get("X-Mock-Mode") == "empty" {
		writeImagesResponse(w, openaiImagesResponse{Data: []openaiImagesDatum{}})
		return
	}

	if handled := rejectByPrompt(w, prompt); handled {
		return
	}

	imageFile := selectImageByKey(prompt, size, true)
	imageURL := buildImageURL(r, imageFile)
	writeImagesResponse(w, openaiImagesResponse{
		Data: []openaiImagesDatum{{URL: imageURL}},
	})
}

// applyMockMode applies the X-Mock-Mode header's status-code side effects
// (429/500/timeout) and returns true when the caller should stop handling.
func applyMockMode(w http.ResponseWriter, r *http.Request) bool {
	switch r.Header.Get("X-Mock-Mode") {
	case "429":
		http.Error(w, "Too Many Requests", http.StatusTooManyRequests)
		return true
	case "500":
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return true
	case "timeout":
		delayMs, _ := strconv.Atoi(r.Header.Get("X-Mock-Delay-Ms"))
		if delayMs == 0 {
			delayMs = 2000
		}
		time.Sleep(time.Duration(delayMs) * time.Millisecond)
	}
	return false
}

// rejectPromptMarker in a prompt makes the Images endpoints answer like OpenAI's
// moderation rejection. The backend does not forward X-Mock-Mode, so E2E tests
// use the prompt to trigger a real upstream failure.
const rejectPromptMarker = "mock:moderation_blocked"

func rejectByPrompt(w http.ResponseWriter, prompt string) bool {
	if !strings.Contains(prompt, rejectPromptMarker) {
		return false
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusBadRequest)
	json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
		"message": "Your request was rejected by the safety system.",
		"type":    "image_generation_user_error",
		"code":    "moderation_blocked",
	}})
	return true
}

func writeImagesResponse(w http.ResponseWriter, resp openaiImagesResponse) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
}

func buildImageURL(r *http.Request, imageFile string) string {
	baseURL := os.Getenv("MOCK_BASE_URL")
	if baseURL == "" {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		baseURL = fmt.Sprintf("%s://%s", scheme, r.Host)
	}
	return fmt.Sprintf("%s/mock-images/%s", strings.TrimRight(baseURL, "/"), imageFile)
}

func selectImageDeterministic(req proxyRequest) string {
	var prompt string
	var hasSourceImage bool
	for _, m := range req.Messages {
		if m.Role == "user" {
			for _, c := range m.Content {
				if c.Type == "text" {
					prompt += c.Text
				}
				if c.Type == "image_url" {
					hasSourceImage = true
				}
			}
		}
	}

	aspectRatio := ""
	if req.ImageConfig != nil {
		aspectRatio = req.ImageConfig.AspectRatio
	}
	return selectImageByKey(prompt, aspectRatio, hasSourceImage)
}

func selectImageByKey(prompt, variant string, hasSourceImage bool) string {
	files := listImages(*storageRoot)
	if len(files) == 0 {
		return "fallback.png"
	}

	key := fmt.Sprintf("%s|%s|%s|%v", *seed, prompt, variant, hasSourceImage)
	h := sha256.Sum256([]byte(key))
	val := binary.BigEndian.Uint64(h[:8])
	idx := val % uint64(len(files))
	return files[idx]
}

func listImages(root string) []string {
	var images []string
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return nil
	}
	filepath.Walk(absRoot, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return nil
		}
		if !info.IsDir() {
			ext := strings.ToLower(filepath.Ext(path))
			if ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp" {
				rel, err := filepath.Rel(absRoot, path)
				if err == nil {
					images = append(images, rel)
				}
			}
		}
		return nil
	})
	return images
}

func handleMockImages(w http.ResponseWriter, r *http.Request) {
	relPath := strings.TrimPrefix(r.URL.Path, "/mock-images/")
	if relPath == "fallback.png" {
		w.Header().Set("Content-Type", "image/png")
		w.Write(FallbackImage)
		return
	}

	absRoot, err := filepath.Abs(*storageRoot)
	if err != nil {
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	fullPath := filepath.Join(absRoot, filepath.Clean(relPath))
	if !strings.HasPrefix(fullPath, absRoot) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	http.ServeFile(w, r, fullPath)
}
