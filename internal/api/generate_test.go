package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"banana-lab/internal/config"
	"banana-lab/internal/model"
	"banana-lab/internal/service"
	"banana-lab/internal/service/adapter"
	"banana-lab/internal/storage"
)

const gptImage2Schema = `{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "size": {"type": "string", "enum": ["auto", "1024x1024", "1536x1024", "1024x1536"]},
    "quality": {"type": "string", "enum": ["auto", "low", "medium", "high"]},
    "background": {"type": "string", "enum": ["auto", "opaque"]},
    "output_format": {"type": "string", "enum": ["png", "jpeg", "webp"]},
    "n": {"type": "integer", "minimum": 1, "maximum": 4}
  }
}`

const geminiProSchema = `{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "aspect_ratio": {"type": "string", "enum": ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"]},
    "image_size": {"type": "string", "enum": ["1K", "2K", "4K"]},
    "thinking_level": {"type": "string", "enum": ["Low", "Medium", "High"]},
    "include_thoughts": {"type": "boolean"},
    "response_modalities": {"type": "string", "enum": ["IMAGE", "TEXT_AND_IMAGE"]}
  }
}`

const disabledModelSchema = `{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "size": {"type": "string", "enum": ["1024x1024"]}
  }
}`

// testRegistry builds the registry used by every GenerateHandler test.
// Schemas resolve from code via id (gpt-image-2 / gemini-3-pro-image are
// supported types). The disabled model carries an explicit model_type so it
// resolves to a known schema even though it's disabled.
func testRegistry() *config.Registry {
	return config.NewRegistry([]config.Model{
		{
			ID:      "gemini-3-pro-image",
			Label:   "Gemini",
			Enabled: true,
			Adapter: "gemini_chat_completions",
		},
		{
			ID:      "gpt-image-2",
			Label:   "GPT Image 2",
			Enabled: true,
			Adapter: "openai_images",
		},
		{
			ID:        "disabled-model",
			Label:     "Disabled",
			Enabled:   false,
			Adapter:   "openai_images",
			ModelType: config.ModelTypeGPTImage2,
		},
	})
}

// proxyRequestRecorder captures request bodies + paths hit on the upstream
// mock so tests can assert dispatch.
type proxyRequestRecorder struct {
	mu     sync.Mutex
	paths  []string
	bodies [][]byte
	// failBody, when set, makes the upstream answer 400 with this body.
	failBody string
}

func (r *proxyRequestRecorder) record(path string, body []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.paths = append(r.paths, path)
	r.bodies = append(r.bodies, append([]byte(nil), body...))
}

func (r *proxyRequestRecorder) lastJSONBody() map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.bodies) == 0 {
		return nil
	}
	var out map[string]any
	_ = json.Unmarshal(r.bodies[len(r.bodies)-1], &out)
	return out
}

func (r *proxyRequestRecorder) lastPath() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.paths) == 0 {
		return ""
	}
	return r.paths[len(r.paths)-1]
}

func setupGenerateRouter(t *testing.T) (*gin.Engine, *gorm.DB, string) {
	router, db, storageRoot, _ := setupGenerateRouterWithRecorder(t)
	return router, db, storageRoot
}

func setupGenerateRouterWithRecorder(t *testing.T) (*gin.Engine, *gorm.DB, string, *proxyRequestRecorder) {
	t.Helper()

	gin.SetMode(gin.TestMode)

	dbPath := filepath.Join(t.TempDir(), "generate.db")
	db, err := model.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := model.Migrate(db); err != nil {
		t.Fatalf("migrate db: %v", err)
	}

	recorder := &proxyRequestRecorder{}

	const onePixelPNGB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAAWgmWQ0AAAAASUVORK5CYII="
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		recorder.record(r.URL.Path, body)
		r.Body = io.NopCloser(bytes.NewReader(body))
		w.Header().Set("Content-Type", "application/json")
		if recorder.failBody != "" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, recorder.failBody)
			return
		}

		switch r.URL.Path {
		case "/images/generations", "/images/edits":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"b64_json": onePixelPNGB64},
				},
			})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{
						"message": map[string]any{
							"images": []map[string]any{
								{
									"image_url": map[string]any{
										"url": "data:image/png;base64," + onePixelPNGB64,
									},
								},
							},
						},
					},
				},
			})
		}
	}))
	t.Cleanup(server.Close)

	storageRoot := t.TempDir()
	adapterEntries := []adapter.Entry{
		{ModelID: "gemini-3-pro-image", Adapter: "gemini_chat_completions"},
		{ModelID: "gpt-image-2", Adapter: "openai_images"},
		{ModelID: "disabled-model", Adapter: "openai_images"},
	}
	proxy := service.NewProxyClient(server.URL, "", "", nil, adapterEntries)
	handler := &GenerateHandler{
		Service: &service.GenerateService{
			DB:      db,
			Storage: storage.Storage{Root: storageRoot},
			Proxy:   proxy,
			Limiter: service.NewConcurrencyLimiter(1),
		},
		Registry: testRegistry(),
	}

	router := gin.New()
	router.POST("/api/generate", handler.Handle)
	router.POST("/api/prompts/:id/reroll", handler.Reroll)
	return router, db, storageRoot, recorder
}

func TestGenerateReferenceImages(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)

	t.Run("valid request", func(t *testing.T) {
		recorder := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
			"mode":                model.PromptModeTxt2Img,
			"prompt":              "hello",
			"model":               "gemini-3-pro-image",
			"params":              map[string]any{},
			"reference_image_ids": []string{},
		})

		if recorder.Code != http.StatusOK {
			t.Fatalf("unexpected status: %d body=%s", recorder.Code, recorder.Body.String())
		}

		var payload map[string]any
		if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		if payload["node"] == nil {
			t.Fatalf("expected node in response")
		}
		if payload["images"] == nil {
			t.Fatalf("expected images in response")
		}
		if payload["results"] == nil {
			t.Fatalf("expected results in response")
		}
	})

	t.Run("rejects legacy source_image_id", func(t *testing.T) {
		recorder := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
			"mode":            model.PromptModeTxt2Img,
			"prompt":          "hello",
			"model":           "gemini-3-pro-image",
			"source_image_id": "legacy-1",
		})

		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("unexpected status: %d", recorder.Code)
		}
	})

	t.Run("rejects too many reference images", func(t *testing.T) {
		recorder := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
			"mode":                model.PromptModeTxt2Img,
			"prompt":              "hello",
			"model":               "gemini-3-pro-image",
			"reference_image_ids": []string{"1", "2", "3", "4", "5", "6"},
		})

		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("unexpected status: %d", recorder.Code)
		}
	})
}

func TestGenerateImg2ImgReferenceDecouple(t *testing.T) {
	router, db, storageRoot := setupGenerateRouter(t)

	sourceRelPath := filepath.Join("images", "txt-source-session", "txt-node", "source.png")
	sourceAbsPath := filepath.Join(storageRoot, sourceRelPath)
	if err := os.MkdirAll(filepath.Dir(sourceAbsPath), 0o755); err != nil {
		t.Fatalf("mkdir source dir: %v", err)
	}
	sourceBytes := []byte("source-image-bytes")
	if err := os.WriteFile(sourceAbsPath, sourceBytes, 0o644); err != nil {
		t.Fatalf("write source file: %v", err)
	}
	sourceAsset := model.Asset{
		ID:       "asset-txt-source",
		Domain:   model.AssetDomainTxt2Img,
		Origin:   model.AssetOriginGenerated,
		FilePath: sourceRelPath,
	}
	if err := db.Create(&sourceAsset).Error; err != nil {
		t.Fatalf("create source asset: %v", err)
	}

	recorder := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":                model.PromptModeImg2Img,
		"prompt":              "hello",
		"model":               "gemini-3-pro-image",
		"reference_image_ids": []string{sourceAsset.ID},
	})
	if recorder.Code != http.StatusOK {
		t.Fatalf("unexpected status: %d, body=%s", recorder.Code, recorder.Body.String())
	}

	var payload struct {
		Node    model.Node      `json:"node"`
		Results []model.Result `json:"results"`
	}
	if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Results) != 1 {
		t.Fatalf("expected one result, got %d", len(payload.Results))
	}
	refIDs := payload.Results[0].ReferenceImageIDs
	if len(refIDs) != 1 {
		t.Fatalf("unexpected reference ids: %#v", refIDs)
	}
	if refIDs[0] == sourceAsset.ID {
		t.Fatalf("reference id should be decoupled, got source id: %s", sourceAsset.ID)
	}

	var copiedAsset model.Asset
	if err := db.First(&copiedAsset, "id = ?", refIDs[0]).Error; err != nil {
		t.Fatalf("load copied asset: %v", err)
	}
	if copiedAsset.Domain != model.AssetDomainImg2Img {
		t.Fatalf("unexpected copied asset domain: %s", copiedAsset.Domain)
	}
	if copiedAsset.Origin != sourceAsset.Origin {
		t.Fatalf("unexpected copied asset origin: %s", copiedAsset.Origin)
	}
	if !strings.Contains(copiedAsset.FilePath, filepath.Join("images", model.PromptModeImg2Img, "inputs", payload.Node.ID)) {
		t.Fatalf("unexpected copied asset path: %s", copiedAsset.FilePath)
	}

	copiedAbsPath := filepath.Join(storageRoot, copiedAsset.FilePath)
	copiedBytes, err := os.ReadFile(copiedAbsPath)
	if err != nil {
		t.Fatalf("read copied asset file: %v", err)
	}
	if string(copiedBytes) != string(sourceBytes) {
		t.Fatalf("copied bytes mismatch")
	}

	var result model.Result
	if err := db.Where("node_id = ?", payload.Node.ID).First(&result).Error; err != nil {
		t.Fatalf("load generation result: %v", err)
	}
	if result.SourceAssetID == nil || *result.SourceAssetID != sourceAsset.ID {
		t.Fatalf("unexpected source_asset_id: %#v", result.SourceAssetID)
	}
	if result.SourceDomain == nil || *result.SourceDomain != sourceAsset.Domain {
		t.Fatalf("unexpected source_domain: %#v", result.SourceDomain)
	}
}

func TestGenerateImg2ImgReferenceCopyFailureNoHalfState(t *testing.T) {
	router, db, _ := setupGenerateRouter(t)

	brokenAsset := model.Asset{
		ID:       "asset-broken-source",
		Domain:   model.AssetDomainTxt2Img,
		Origin:   model.AssetOriginGenerated,
		FilePath: filepath.Join("images", "missing", "no-file.png"),
	}
	if err := db.Create(&brokenAsset).Error; err != nil {
		t.Fatalf("create broken source asset: %v", err)
	}

	var nodeCountBefore int64
	var resultCountBefore int64
	var assetCountBefore int64
	if err := db.Model(&model.Node{}).Count(&nodeCountBefore).Error; err != nil {
		t.Fatalf("count nodes before: %v", err)
	}
	if err := db.Model(&model.Result{}).Count(&resultCountBefore).Error; err != nil {
		t.Fatalf("count results before: %v", err)
	}
	if err := db.Model(&model.Asset{}).Count(&assetCountBefore).Error; err != nil {
		t.Fatalf("count assets before: %v", err)
	}

	recorder := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":                model.PromptModeImg2Img,
		"prompt":              "hello",
		"model":               "gemini-3-pro-image",
		"reference_image_ids": []string{brokenAsset.ID},
	})
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("unexpected status: %d, body=%s", recorder.Code, recorder.Body.String())
	}

	var nodeCountAfter int64
	var resultCountAfter int64
	var assetCountAfter int64
	if err := db.Model(&model.Node{}).Count(&nodeCountAfter).Error; err != nil {
		t.Fatalf("count nodes after: %v", err)
	}
	if err := db.Model(&model.Result{}).Count(&resultCountAfter).Error; err != nil {
		t.Fatalf("count results after: %v", err)
	}
	if err := db.Model(&model.Asset{}).Count(&assetCountAfter).Error; err != nil {
		t.Fatalf("count assets after: %v", err)
	}

	if nodeCountAfter != nodeCountBefore {
		t.Fatalf("node count changed after failed copy: before=%d after=%d", nodeCountBefore, nodeCountAfter)
	}
	if resultCountAfter != resultCountBefore {
		t.Fatalf("result count changed after failed copy: before=%d after=%d", resultCountBefore, resultCountAfter)
	}
	if assetCountAfter != assetCountBefore {
		t.Fatalf("asset count changed after failed copy: before=%d after=%d", assetCountBefore, assetCountAfter)
	}
}

func TestRerollContract(t *testing.T) {
	router, db, _ := setupGenerateRouter(t)

	createRec := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":   model.PromptModeTxt2Img,
		"prompt": "hello-reroll",
		"model":  "gemini-3-pro-image",
		"params": map[string]any{"aspect_ratio": "1:1", "image_size": "1K"},
	})
	if createRec.Code != http.StatusOK {
		t.Fatalf("create node failed: %d body=%s", createRec.Code, createRec.Body.String())
	}
	var createPayload struct {
		Node model.Node `json:"node"`
	}
	if err := json.NewDecoder(createRec.Body).Decode(&createPayload); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if createPayload.Node.ID == "" {
		t.Fatalf("expected generated node id")
	}

	var nodeCountBefore int64
	var resultCountBefore int64
	if err := db.Model(&model.Node{}).Count(&nodeCountBefore).Error; err != nil {
		t.Fatalf("count nodes before reroll: %v", err)
	}
	if err := db.Model(&model.Result{}).Where("node_id = ?", createPayload.Node.ID).Count(&resultCountBefore).Error; err != nil {
		t.Fatalf("count results before reroll: %v", err)
	}

	rerollRec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+createPayload.Node.ID+"/reroll", map[string]any{
		"params": map[string]any{"aspect_ratio": "16:9", "image_size": "2K"},
	})
	if rerollRec.Code != http.StatusOK {
		t.Fatalf("reroll failed: %d body=%s", rerollRec.Code, rerollRec.Body.String())
	}

	var nodeCountAfter int64
	var resultCountAfter int64
	if err := db.Model(&model.Node{}).Count(&nodeCountAfter).Error; err != nil {
		t.Fatalf("count nodes after reroll: %v", err)
	}
	if err := db.Model(&model.Result{}).Where("node_id = ?", createPayload.Node.ID).Count(&resultCountAfter).Error; err != nil {
		t.Fatalf("count results after reroll: %v", err)
	}
	if nodeCountAfter != nodeCountBefore {
		t.Fatalf("reroll should not create new node: before=%d after=%d", nodeCountBefore, nodeCountAfter)
	}
	if resultCountAfter != resultCountBefore+1 {
		t.Fatalf("reroll should append result: before=%d after=%d", resultCountBefore, resultCountAfter)
	}

	// Latest result should carry the overridden params.
	var latest model.Result
	if err := db.Where("node_id = ?", createPayload.Node.ID).Order("created_at desc").First(&latest).Error; err != nil {
		t.Fatalf("load latest result: %v", err)
	}
	var latestParams map[string]any
	if err := json.Unmarshal(latest.Params, &latestParams); err != nil {
		t.Fatalf("decode latest params: %v", err)
	}
	if latestParams["image_size"] != "2K" || latestParams["aspect_ratio"] != "16:9" {
		t.Fatalf("expected reroll params to override: %#v", latestParams)
	}

	// Extra keys outside {model, params} should be rejected.
	invalidRec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+createPayload.Node.ID+"/reroll", map[string]any{"prompt": "override", "model": "gpt-image-2"})
	if invalidRec.Code != http.StatusBadRequest {
		t.Fatalf("expected reroll override rejected, got: %d", invalidRec.Code)
	}

	// Invalid param value rejected.
	invalidSizeRec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+createPayload.Node.ID+"/reroll", map[string]any{
		"params": map[string]any{"image_size": "8K"},
	})
	if invalidSizeRec.Code != http.StatusBadRequest {
		t.Fatalf("expected reroll invalid image_size rejected, got: %d body=%s", invalidSizeRec.Code, invalidSizeRec.Body.String())
	}

	notFoundRec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/not-exist/reroll", map[string]any{})
	if notFoundRec.Code != http.StatusNotFound {
		t.Fatalf("expected reroll not found, got: %d", notFoundRec.Code)
	}
	var notFoundPayload map[string]any
	if err := json.NewDecoder(notFoundRec.Body).Decode(&notFoundPayload); err != nil {
		t.Fatalf("decode reroll not found: %v", err)
	}
	if notFoundPayload["error"] != "not_found" || notFoundPayload["message"] != "node not found" {
		t.Fatalf("unexpected reroll not found payload: %#v", notFoundPayload)
	}
}

func validPromptCollectionState() model.PromptCollectionState {
	return model.PromptCollectionState{
		"groupOrder": []any{"g1"},
		"groups": map[string]any{
			"g1": map[string]any{
				"id":        "g1",
				"name":      "主体",
				"promptIds": []any{"p1"},
				"collapsed": false,
			},
		},
		"prompts": map[string]any{
			"p1": map[string]any{
				"id":        "p1",
				"content":   "subject",
				"createdAt": "2026-02-09T00:00:00Z",
				"updatedAt": "2026-02-09T00:00:01Z",
			},
		},
		"unknown_meta": map[string]any{"x": 1.0},
	}
}

func numericTimestampPromptCollectionState() model.PromptCollectionState {
	state := validPromptCollectionState()
	prompts := state["prompts"].(map[string]any)
	p1 := prompts["p1"].(map[string]any)
	p1["createdAt"] = 1730000000.0
	p1["updatedAt"] = 1730000001.0
	return state
}

func TestGeneratePersistsAndReturnsFragments(t *testing.T) {
	router, db, _ := setupGenerateRouter(t)
	router.GET("/api/nodes/:id", (&NodesHandler{DB: db}).Get)

	fragments := validPromptCollectionState()
	createRec := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":      model.PromptModeTxt2Img,
		"prompt":    "plain prompt",
		"model":     "gemini-3-pro-image",
		"fragments": fragments,
	})
	if createRec.Code != http.StatusOK {
		t.Fatalf("create with fragments failed: %d body=%s", createRec.Code, createRec.Body.String())
	}

	var createPayload struct {
		Node model.Node `json:"node"`
	}
	if err := json.NewDecoder(createRec.Body).Decode(&createPayload); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if createPayload.Node.Prompt != "plain prompt" {
		t.Fatalf("unexpected plain prompt: %q", createPayload.Node.Prompt)
	}
	if !reflect.DeepEqual(createPayload.Node.Fragments, fragments) {
		t.Fatalf("response fragments mismatch: got=%#v want=%#v", createPayload.Node.Fragments, fragments)
	}

	var persisted model.Node
	if err := db.First(&persisted, "id = ?", createPayload.Node.ID).Error; err != nil {
		t.Fatalf("load persisted node: %v", err)
	}
	if !reflect.DeepEqual(persisted.Fragments, fragments) {
		t.Fatalf("persisted fragments mismatch: got=%#v want=%#v", persisted.Fragments, fragments)
	}

	getRec := performJSONRequest(t, router, http.MethodGet, "/api/nodes/"+createPayload.Node.ID, nil)
	if getRec.Code != http.StatusOK {
		t.Fatalf("get node failed: %d body=%s", getRec.Code, getRec.Body.String())
	}
	var getPayload struct {
		Node model.Node `json:"node"`
	}
	if err := json.NewDecoder(getRec.Body).Decode(&getPayload); err != nil {
		t.Fatalf("decode get response: %v", err)
	}
	if !reflect.DeepEqual(getPayload.Node.Fragments, fragments) {
		t.Fatalf("get node fragments mismatch: got=%#v want=%#v", getPayload.Node.Fragments, fragments)
	}
}

func TestGenerateRejectsInvalidFragments(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)

	validState := validPromptCollectionState()

	invalidCases := []map[string]any{
		{
			"mode":      model.PromptModeTxt2Img,
			"prompt":    "hello",
			"model":     "gemini-3-pro-image",
			"fragments": []any{123},
		},
		{
			"mode":   model.PromptModeTxt2Img,
			"prompt": "hello",
			"model":  "gemini-3-pro-image",
			"fragments": map[string]any{
				"groups":  validState["groups"],
				"prompts": validState["prompts"],
			},
		},
		{
			"mode":   model.PromptModeTxt2Img,
			"prompt": "hello",
			"model":  "gemini-3-pro-image",
			"fragments": map[string]any{
				"groupOrder": []any{"missing-group"},
				"groups":     validState["groups"],
				"prompts":    validState["prompts"],
			},
		},
		{
			"mode":   model.PromptModeTxt2Img,
			"prompt": "hello",
			"model":  "gemini-3-pro-image",
			"fragments": map[string]any{
				"groupOrder": []any{"g1"},
				"groups": map[string]any{
					"g1": map[string]any{
						"id":        "g1",
						"name":      "主体",
						"promptIds": []any{"missing-prompt"},
						"collapsed": false,
					},
				},
				"prompts": validState["prompts"],
			},
		},
	}

	for i, body := range invalidCases {
		t.Run(string(rune('a'+i)), func(t *testing.T) {
			recorder := performJSONRequest(t, router, http.MethodPost, "/api/generate", body)
			if recorder.Code != http.StatusBadRequest {
				t.Fatalf("expected invalid fragments rejected, got=%d body=%s", recorder.Code, recorder.Body.String())
			}
		})
	}

	validRec := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":      model.PromptModeTxt2Img,
		"prompt":    "hello",
		"model":     "gemini-3-pro-image",
		"fragments": validState,
	})
	if validRec.Code != http.StatusOK {
		t.Fatalf("expected valid fragments accepted, got=%d body=%s", validRec.Code, validRec.Body.String())
	}

	numericRec := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":      model.PromptModeTxt2Img,
		"prompt":    "hello-numeric-ts",
		"model":     "gemini-3-pro-image",
		"fragments": numericTimestampPromptCollectionState(),
	})
	if numericRec.Code != http.StatusOK {
		t.Fatalf("expected numeric timestamp fragments accepted, got=%d body=%s", numericRec.Code, numericRec.Body.String())
	}

	emptyTimestampState := validPromptCollectionState()
	emptyPrompts := emptyTimestampState["prompts"].(map[string]any)
	emptyPrompt := emptyPrompts["p1"].(map[string]any)
	emptyPrompt["createdAt"] = "   "

	emptyTimestampRec := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":      model.PromptModeTxt2Img,
		"prompt":    "hello-empty-ts",
		"model":     "gemini-3-pro-image",
		"fragments": emptyTimestampState,
	})
	if emptyTimestampRec.Code != http.StatusBadRequest {
		t.Fatalf("expected empty string timestamp rejected, got=%d body=%s", emptyTimestampRec.Code, emptyTimestampRec.Body.String())
	}
}

func TestGenerateRerollKeepsFragments(t *testing.T) {
	router, db, _ := setupGenerateRouter(t)

	createRec := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":      model.PromptModeTxt2Img,
		"prompt":    "hello-reroll",
		"model":     "gemini-3-pro-image",
		"fragments": validPromptCollectionState(),
	})
	if createRec.Code != http.StatusOK {
		t.Fatalf("create node failed: %d body=%s", createRec.Code, createRec.Body.String())
	}
	var createPayload struct {
		Node model.Node `json:"node"`
	}
	if err := json.NewDecoder(createRec.Body).Decode(&createPayload); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rerollRec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+createPayload.Node.ID+"/reroll", map[string]any{})
	if rerollRec.Code != http.StatusOK {
		t.Fatalf("reroll failed: %d body=%s", rerollRec.Code, rerollRec.Body.String())
	}
	var rerollPayload struct {
		Node model.Node `json:"node"`
	}
	if err := json.NewDecoder(rerollRec.Body).Decode(&rerollPayload); err != nil {
		t.Fatalf("decode reroll response: %v", err)
	}
	if !reflect.DeepEqual(rerollPayload.Node.Fragments, createPayload.Node.Fragments) {
		t.Fatalf("reroll fragments mismatch: got=%#v want=%#v", rerollPayload.Node.Fragments, createPayload.Node.Fragments)
	}

	var persisted model.Node
	if err := db.First(&persisted, "id = ?", createPayload.Node.ID).Error; err != nil {
		t.Fatalf("load reroll node: %v", err)
	}
	if !reflect.DeepEqual(persisted.Fragments, createPayload.Node.Fragments) {
		t.Fatalf("persisted reroll fragments mismatch: got=%#v want=%#v", persisted.Fragments, createPayload.Node.Fragments)
	}
}

// --- registry-driven validation + reroll model overrides ---

func baseGenerateBody() map[string]any {
	return map[string]any{
		"mode":   model.PromptModeTxt2Img,
		"prompt": "hello",
	}
}

func TestGenerate_missingModel_400invalid(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)

	rec := performJSONRequest(t, router, http.MethodPost, "/api/generate", baseGenerateBody())
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 missing model, got: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload["error"] != "invalid" {
		t.Fatalf("expected error=invalid, got: %#v", payload["error"])
	}
}

func TestGenerate_unknownModel_400invalid(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)
	body := baseGenerateBody()
	body["model"] = "never-heard-of"
	rec := performJSONRequest(t, router, http.MethodPost, "/api/generate", body)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 unknown model, got: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	_ = json.NewDecoder(rec.Body).Decode(&payload)
	if payload["error"] != "unknown_model" {
		t.Fatalf("expected error=unknown_model, got: %#v", payload["error"])
	}
}

func TestGenerate_disabledModel_400modelDisabled(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)
	body := baseGenerateBody()
	body["model"] = "disabled-model"
	rec := performJSONRequest(t, router, http.MethodPost, "/api/generate", body)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 disabled model, got: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	_ = json.NewDecoder(rec.Body).Decode(&payload)
	if payload["error"] != "model_disabled" {
		t.Fatalf("expected error=model_disabled, got: %#v", payload["error"])
	}
}

func TestGenerate_paramsOutOfEnum_400invalid_withFields(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)
	body := baseGenerateBody()
	body["model"] = "gpt-image-2"
	body["params"] = map[string]any{"size": "never-valid"}
	rec := performJSONRequest(t, router, http.MethodPost, "/api/generate", body)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 size invalid, got: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload["error"] != "invalid" {
		t.Fatalf("expected error=invalid, got: %#v", payload["error"])
	}
	if _, ok := payload["fields"]; !ok {
		t.Fatalf("expected fields array in error body: %#v", payload)
	}
}

func TestGenerate_validGPTImageRequest_dispatchesImagesGenerations(t *testing.T) {
	router, db, _, recorder := setupGenerateRouterWithRecorder(t)

	body := baseGenerateBody()
	body["model"] = "gpt-image-2"
	body["params"] = map[string]any{"size": "1024x1024", "quality": "high"}
	rec := performJSONRequest(t, router, http.MethodPost, "/api/generate", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d body=%s", rec.Code, rec.Body.String())
	}

	var payload struct {
		Node    model.Node      `json:"node"`
		Results []model.Result  `json:"results"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Results) == 0 {
		t.Fatalf("expected at least one result")
	}
	if payload.Results[0].ModelID != "gpt-image-2" {
		t.Fatalf("expected result.model_id=gpt-image-2, got %q", payload.Results[0].ModelID)
	}

	var persisted model.Result
	if err := db.Where("node_id = ?", payload.Node.ID).First(&persisted).Error; err != nil {
		t.Fatalf("load persisted result: %v", err)
	}
	if persisted.ModelID != "gpt-image-2" {
		t.Fatalf("expected persisted result.model_id=gpt-image-2, got %q", persisted.ModelID)
	}
	if recorder.lastPath() != "/images/generations" {
		t.Fatalf("expected proxy hit /images/generations, got %q", recorder.lastPath())
	}
	proxyBody := recorder.lastJSONBody()
	if proxyBody == nil {
		t.Fatalf("expected JSON body recorded for images/generations")
	}
	if proxyBody["model"] != "gpt-image-2" {
		t.Fatalf("expected proxy body.model=gpt-image-2, got: %#v", proxyBody["model"])
	}
	if proxyBody["size"] != "1024x1024" || proxyBody["quality"] != "high" {
		t.Fatalf("expected size/quality propagated, got: %#v", proxyBody)
	}
}

func TestGenerate_validGeminiRequest_dispatchesChatCompletions(t *testing.T) {
	router, _, _, recorder := setupGenerateRouterWithRecorder(t)

	body := baseGenerateBody()
	body["model"] = "gemini-3-pro-image"
	body["params"] = map[string]any{"aspect_ratio": "16:9", "image_size": "2K"}
	rec := performJSONRequest(t, router, http.MethodPost, "/api/generate", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d body=%s", rec.Code, rec.Body.String())
	}

	if recorder.lastPath() != "/chat/completions" {
		t.Fatalf("expected proxy hit /chat/completions, got %q", recorder.lastPath())
	}
	proxyBody := recorder.lastJSONBody()
	if proxyBody == nil {
		t.Fatalf("expected JSON body recorded for chat/completions")
	}
	if proxyBody["model"] != "gemini-3-pro-image" {
		t.Fatalf("expected proxy body.model=gemini-3-pro-image, got: %#v", proxyBody["model"])
	}
	imgCfg, ok := proxyBody["image_config"].(map[string]any)
	if !ok {
		t.Fatalf("expected proxy body.image_config object, got: %#v", proxyBody["image_config"])
	}
	if imgCfg["aspect_ratio"] != "16:9" || imgCfg["image_size"] != "2K" {
		t.Fatalf("expected image_config populated, got: %#v", imgCfg)
	}
}

func seedNodeForReroll(t *testing.T, router *gin.Engine, modelID string, params map[string]any) string {
	t.Helper()
	body := baseGenerateBody()
	body["model"] = modelID
	body["prompt"] = "seed-" + modelID
	body["params"] = params
	rec := performJSONRequest(t, router, http.MethodPost, "/api/generate", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("seed node failed: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Node model.Node `json:"node"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode seed response: %v", err)
	}
	return payload.Node.ID
}

func TestReroll_withoutOverrides_usesLatestResultModelAndParams(t *testing.T) {
	router, _, _, recorder := setupGenerateRouterWithRecorder(t)

	nodeID := seedNodeForReroll(t, router, "gpt-image-2", map[string]any{"size": "1024x1024"})

	rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+nodeID+"/reroll", map[string]any{})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d body=%s", rec.Code, rec.Body.String())
	}
	if recorder.lastPath() != "/images/generations" {
		t.Fatalf("expected reroll to hit /images/generations, got %q", recorder.lastPath())
	}
	proxyBody := recorder.lastJSONBody()
	if proxyBody == nil {
		t.Fatalf("expected proxy request recorded")
	}
	if proxyBody["model"] != "gpt-image-2" {
		t.Fatalf("expected proxy body.model=gpt-image-2, got: %#v", proxyBody["model"])
	}
	if proxyBody["size"] != "1024x1024" {
		t.Fatalf("expected size reused from latest result, got: %#v", proxyBody["size"])
	}
}

func TestUpstreamFailure_502withUpstreamMessage(t *testing.T) {
	router, _, _, recorder := setupGenerateRouterWithRecorder(t)
	nodeID := seedNodeForReroll(t, router, "gpt-image-2", map[string]any{"size": "1024x1024"})
	recorder.failBody = `{"error":{"code":"moderation_blocked"}}`

	generateBody := baseGenerateBody()
	generateBody["model"] = "gpt-image-2"
	generateBody["params"] = map[string]any{"size": "1024x1024"}
	for path, body := range map[string]map[string]any{
		"/api/generate":                      generateBody,
		"/api/prompts/" + nodeID + "/reroll": {},
	} {
		rec := performJSONRequest(t, router, http.MethodPost, path, body)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("%s: expected 502, got: %d body=%s", path, rec.Code, rec.Body.String())
		}
		var payload struct {
			Error   string     `json:"error"`
			Message string     `json:"message"`
			Node    model.Node `json:"node"`
		}
		if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
			t.Fatalf("%s: decode response: %v", path, err)
		}
		if payload.Error != "upstream" || !strings.Contains(payload.Message, recorder.failBody) || payload.Node.ID == "" {
			t.Fatalf("%s: unexpected payload: %#v", path, payload)
		}
	}
}

// An img2img node keeps its own copies of the reference images, so they survive a first
// generation that failed upstream, and every reroll uses them whatever the model.
func TestImg2ImgNodeKeepsReferenceImages(t *testing.T) {
	router, db, storageRoot, recorder := setupGenerateRouterWithRecorder(t)
	router.GET("/api/nodes/:id", (&NodesHandler{DB: db}).Get)

	contents := []string{"first-reference", "second-reference"}
	sourceIDs := make([]string, 0, len(contents))
	for _, content := range contents {
		relPath := filepath.Join("uploads", content+".png")
		if err := os.MkdirAll(filepath.Join(storageRoot, "uploads"), 0o755); err != nil {
			t.Fatalf("mkdir uploads: %v", err)
		}
		if err := os.WriteFile(filepath.Join(storageRoot, relPath), []byte(content), 0o644); err != nil {
			t.Fatalf("write reference: %v", err)
		}
		source := model.Image{ID: content, Origin: model.AssetOriginUploaded, FilePath: relPath}
		if err := db.Create(&source).Error; err != nil {
			t.Fatalf("create reference: %v", err)
		}
		sourceIDs = append(sourceIDs, source.ID)
	}

	recorder.failBody = `{"error":{"code":"moderation_blocked"}}`
	failed := performJSONRequest(t, router, http.MethodPost, "/api/generate", map[string]any{
		"mode":                model.PromptModeImg2Img,
		"prompt":              "hello",
		"model":               "gpt-image-2",
		"reference_image_ids": sourceIDs,
	})
	if failed.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got: %d body=%s", failed.Code, failed.Body.String())
	}
	var failedPayload struct {
		Node model.Node `json:"node"`
	}
	if err := json.NewDecoder(failed.Body).Decode(&failedPayload); err != nil {
		t.Fatalf("decode failed response: %v", err)
	}
	recorder.failBody = ""
	nodeID := failedPayload.Node.ID

	nodeRec := performJSONRequest(t, router, http.MethodGet, "/api/nodes/"+nodeID, nil)
	var nodePayload struct {
		ReferenceImages []model.Asset `json:"reference_images"`
	}
	if err := json.NewDecoder(nodeRec.Body).Decode(&nodePayload); err != nil {
		t.Fatalf("decode node response: %v", err)
	}
	if len(nodePayload.ReferenceImages) != len(contents) {
		t.Fatalf("expected %d reference images, got: %#v", len(contents), nodePayload.ReferenceImages)
	}
	for i, content := range contents {
		data, err := os.ReadFile(filepath.Join(storageRoot, nodePayload.ReferenceImages[i].FilePath))
		if err != nil || string(data) != content {
			t.Fatalf("reference %d: got %q, err=%v", i, data, err)
		}
	}

	firstReference := base64.StdEncoding.EncodeToString([]byte(contents[0]))
	for _, step := range []struct{ model, path, sent string }{
		{"gpt-image-2", "/images/edits", contents[0]},
		{"gemini-3-pro-image", "/chat/completions", firstReference},
	} {
		rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+nodeID+"/reroll", map[string]any{"model": step.model})
		if rec.Code != http.StatusOK {
			t.Fatalf("%s reroll failed: %d body=%s", step.model, rec.Code, rec.Body.String())
		}
		if recorder.lastPath() != step.path || !bytes.Contains(recorder.bodies[len(recorder.bodies)-1], []byte(step.sent)) {
			t.Fatalf("%s reroll did not send the reference image (path %s)", step.model, recorder.lastPath())
		}
	}
}

func TestReroll_omitsDeletedResults(t *testing.T) {
	router, db, _ := setupGenerateRouter(t)
	nodeID := seedNodeForReroll(t, router, "gpt-image-2", map[string]any{"size": "1024x1024"})
	var deleted model.Result
	if err := db.Where("node_id = ?", nodeID).First(&deleted).Error; err != nil {
		t.Fatalf("load seeded result: %v", err)
	}
	if err := db.Model(&deleted).Update("status", model.ResultStatusDeleted).Error; err != nil {
		t.Fatalf("delete seeded result: %v", err)
	}

	rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+nodeID+"/reroll", map[string]any{"model": "gpt-image-2"})
	if rec.Code != http.StatusOK {
		t.Fatalf("reroll failed: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Results []model.Result `json:"results"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode reroll response: %v", err)
	}
	if len(payload.Results) != 1 || payload.Results[0].ID == deleted.ID {
		t.Fatalf("expected only the new result, got: %#v", payload.Results)
	}
}

func TestReroll_withModelOverride_switchesModel(t *testing.T) {
	router, db, _, recorder := setupGenerateRouterWithRecorder(t)

	nodeID := seedNodeForReroll(t, router, "gemini-3-pro-image", map[string]any{"aspect_ratio": "1:1"})

	rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+nodeID+"/reroll", map[string]any{
		"model":  "gpt-image-2",
		"params": map[string]any{"size": "1024x1024"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d body=%s", rec.Code, rec.Body.String())
	}
	if recorder.lastPath() != "/images/generations" {
		t.Fatalf("expected reroll override to hit /images/generations, got %q", recorder.lastPath())
	}
	proxyBody := recorder.lastJSONBody()
	if proxyBody == nil {
		t.Fatalf("expected proxy request recorded")
	}
	if proxyBody["model"] != "gpt-image-2" {
		t.Fatalf("expected proxy body.model=gpt-image-2 after override, got: %#v", proxyBody["model"])
	}

	var latest model.Result
	if err := db.Where("node_id = ?", nodeID).Order("created_at desc").First(&latest).Error; err != nil {
		t.Fatalf("load latest result: %v", err)
	}
	if latest.ModelID != "gpt-image-2" {
		t.Fatalf("expected latest result model=gpt-image-2, got %q", latest.ModelID)
	}
}

func TestReroll_withUnknownModel_400unknown(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)
	nodeID := seedNodeForReroll(t, router, "gpt-image-2", map[string]any{"size": "1024x1024"})

	rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+nodeID+"/reroll", map[string]any{
		"model": "never-heard-of",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got: %d", rec.Code)
	}
	var payload map[string]any
	_ = json.NewDecoder(rec.Body).Decode(&payload)
	if payload["error"] != "unknown_model" {
		t.Fatalf("expected error=unknown_model, got: %#v", payload["error"])
	}
}

func TestReroll_withDisabledModel_400modelDisabled(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)
	nodeID := seedNodeForReroll(t, router, "gpt-image-2", map[string]any{"size": "1024x1024"})

	rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+nodeID+"/reroll", map[string]any{
		"model": "disabled-model",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got: %d", rec.Code)
	}
	var payload map[string]any
	_ = json.NewDecoder(rec.Body).Decode(&payload)
	if payload["error"] != "model_disabled" {
		t.Fatalf("expected error=model_disabled, got: %#v", payload["error"])
	}
}

// When a node was persisted (Phase 1) but the upstream call failed (no Result
// exists) and the client reroll request omits the model, the handler must
// return a clear "model_required" error rather than the misleading
// "unknown_model" produced by validating an empty model id.
func TestReroll_nodeWithoutResult_noModelOverride_400modelRequired(t *testing.T) {
	router, db, _ := setupGenerateRouter(t)

	orphan := model.PromptNode{
		ID:         "orphan-node-1",
		Mode:       model.PromptModeTxt2Img,
		Prompt:     "orphan",
		Title:      "orphan",
		LastUsedAt: mustParseRFC3339(t, "2026-04-28T00:00:00Z"),
	}
	if err := db.Create(&orphan).Error; err != nil {
		t.Fatalf("create orphan node: %v", err)
	}

	rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+orphan.ID+"/reroll", map[string]any{})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	_ = json.NewDecoder(rec.Body).Decode(&payload)
	if payload["error"] != "model_required" {
		t.Fatalf("expected error=model_required, got: %#v", payload["error"])
	}
}

// Same orphan-node scenario, but the client supplies a model + params — the
// reroll should succeed and create the first Result for the node.
func TestReroll_nodeWithoutResult_withModelOverride_succeeds(t *testing.T) {
	router, db, _, recorder := setupGenerateRouterWithRecorder(t)

	orphan := model.PromptNode{
		ID:         "orphan-node-2",
		Mode:       model.PromptModeTxt2Img,
		Prompt:     "orphan-with-model",
		Title:      "orphan-with-model",
		LastUsedAt: mustParseRFC3339(t, "2026-04-28T00:00:00Z"),
	}
	if err := db.Create(&orphan).Error; err != nil {
		t.Fatalf("create orphan node: %v", err)
	}

	rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+orphan.ID+"/reroll", map[string]any{
		"model":  "gpt-image-2",
		"params": map[string]any{"size": "1024x1024"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d body=%s", rec.Code, rec.Body.String())
	}
	if recorder.lastPath() != "/images/generations" {
		t.Fatalf("expected reroll to hit /images/generations, got %q", recorder.lastPath())
	}
	var latest model.Result
	if err := db.Where("node_id = ?", orphan.ID).Order("created_at desc").First(&latest).Error; err != nil {
		t.Fatalf("expected reroll to create a result for orphan node: %v", err)
	}
	if latest.ModelID != "gpt-image-2" {
		t.Fatalf("expected latest result model=gpt-image-2, got %q", latest.ModelID)
	}
}

func TestReroll_withBadParams_400invalid(t *testing.T) {
	router, _, _ := setupGenerateRouter(t)
	nodeID := seedNodeForReroll(t, router, "gpt-image-2", map[string]any{"size": "1024x1024"})

	rec := performJSONRequest(t, router, http.MethodPost, "/api/prompts/"+nodeID+"/reroll", map[string]any{
		"model":  "gpt-image-2",
		"params": map[string]any{"size": "8K"},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got: %d", rec.Code)
	}
	var payload map[string]any
	_ = json.NewDecoder(rec.Body).Decode(&payload)
	if payload["error"] != "invalid" {
		t.Fatalf("expected error=invalid, got: %#v", payload["error"])
	}
}

func TestNodesAPI_nodeIsSlim(t *testing.T) {
	// A legacy-disabled model id persisted on a Result must still be readable.
	router, db, _ := setupGenerateRouter(t)
	router.GET("/api/nodes/:id", (&NodesHandler{DB: db}).Get)

	legacyNode := model.PromptNode{
		ID:         "legacy-node-1",
		Mode:       model.PromptModeTxt2Img,
		Prompt:     "legacy",
		Title:      "legacy",
		LastUsedAt: mustParseRFC3339(t, "2026-02-08T00:00:00Z"),
	}
	if err := db.Create(&legacyNode).Error; err != nil {
		t.Fatalf("create legacy node: %v", err)
	}
	legacyAsset := model.Asset{ID: "asset-legacy", Domain: model.AssetDomainTxt2Img, FilePath: "images/x/legacy.png", Origin: model.AssetOriginGenerated}
	if err := db.Create(&legacyAsset).Error; err != nil {
		t.Fatalf("create legacy asset: %v", err)
	}
	legacyResult := model.Result{ID: "result-legacy", NodeID: legacyNode.ID, AssetID: legacyAsset.ID, ModelID: "disabled-model", Params: []byte(`{}`)}
	if err := db.Create(&legacyResult).Error; err != nil {
		t.Fatalf("create legacy result: %v", err)
	}

	rec := performJSONRequest(t, router, http.MethodGet, "/api/nodes/"+legacyNode.ID, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got: %d body=%s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Node    map[string]any   `json:"node"`
		Results []map[string]any `json:"results"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if _, present := payload.Node["model_id"]; present {
		t.Fatalf("slim node must not carry model_id: %#v", payload.Node)
	}
	if len(payload.Results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(payload.Results))
	}
	if payload.Results[0]["model_id"] != "disabled-model" {
		t.Fatalf("expected result.model_id=disabled-model, got: %#v", payload.Results[0]["model_id"])
	}
}
