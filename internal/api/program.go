package api

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/XGFan/joy-api/apikit"
	"github.com/danielgtaylor/huma/v2"
	"gorm.io/gorm"

	"banana-lab/internal/config"
	"banana-lab/internal/model"
	"banana-lab/internal/service"
)

type Program struct {
	http.Handler
	svc         *service.GenerateService
	registry    *config.Registry
	base        string
	idempotency *apikit.SQLStore
	workers     sync.WaitGroup
}

func (p *Program) Wait() { p.workers.Wait() }

func NewProgram(svc *service.GenerateService, registry *config.Registry, publicURL string, clients apikit.Keys) (*Program, error) {
	db, err := svc.DB.DB()
	if err != nil {
		return nil, err
	}
	store, err := apikit.NewSQLStore(db, "program_idempotency")
	if err != nil {
		return nil, err
	}
	if err := svc.DB.AutoMigrate(&generation{}); err != nil {
		return nil, err
	}
	// A restart interrupts local workers. Never resubmit a potentially paid request.
	if err := svc.DB.Model(&generation{}).Where("status = ?", apikit.JobRunning).Updates(map[string]any{"status": apikit.JobFailed, "code": "internal", "message": "Generation interrupted by a server restart"}).Error; err != nil {
		return nil, err
	}
	p := &Program{svc: svc, registry: registry, base: strings.TrimRight(publicURL, "/"), idempotency: store}
	api, handler := apikit.NewProgramAPI(apikit.Options{
		Title:       "banana-lab",
		Summary:     "Generate images from text or reference images and browse prompt history.",
		Description: "Ask the owner for a client key and send it as a Bearer token. List models to inspect their parameter schemas, optionally upload a reference image, then submit a generation. Poll the returned poll_url after Retry-After seconds until it succeeds or fails. Download successful images from their URLs. Generations and rerolls consume paid resources. Use an Idempotency-Key when retrying a submission and avoid repeated generation loops.",
		PublicURL:   p.base,
		Keys:        clients,
	})
	p.Handler = handler
	huma.Register(api, huma.Operation{Method: "GET", Path: "/v1/models", OperationID: "listModels", Summary: "List enabled models and their parameter schemas in default order", Errors: []int{500}}, p.models)
	huma.Register(api, huma.Operation{
		Method:       "POST",
		Path:         "/v1/uploads",
		OperationID:  "uploadImage",
		Summary:      "Upload a reference image and return its ID and download URL",
		Description:  "The entire multipart request body, including form headers and boundaries, must not exceed 20 MiB.",
		MaxBodyBytes: 20 << 20,
		Errors:       []int{400, 413, 415, 422, 500},
	}, p.upload)
	huma.Register(api, huma.Operation{Method: "GET", Path: "/v1/prompts", OperationID: "listPrompts", Summary: "List active prompts, newest first", Errors: []int{422, 500}}, p.prompts)
	huma.Register(api, huma.Operation{Method: "GET", Path: "/v1/images", OperationID: "listImages", Summary: "Browse uploaded and generated images, newest first", Errors: []int{422, 500}}, p.images)
	huma.Register(api, huma.Operation{Method: "GET", Path: "/v1/prompts/{id}/tree", OperationID: "getPromptTree", Summary: "Get the tree containing a prompt", Errors: []int{422, 500}}, p.tree)
	huma.Register(api, huma.Operation{Method: "GET", Path: "/v1/nodes/{id}", OperationID: "getNode", Summary: "Get a prompt node with references and active results", Errors: []int{422, 500}}, p.node)
	p.registerGenerations(api)
	return p, nil
}

func programError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) || errors.Is(err, service.ErrNodeNotFound) {
		return apikit.Err(404, "not_found", "Not found")
	}
	var e *apikit.Error
	if errors.As(err, &e) {
		return e
	}
	log.Printf("program API: %v", err)
	return apikit.Err(500, "internal", "Internal server error")
}

func invalid(msg string) error { return apikit.Err(422, "invalid_request", msg) }

type output[T any] struct{ Body T }

type resourceID struct {
	ID string `path:"id"`
}

type modelInfo struct {
	ID           string         `json:"id"`
	Label        string         `json:"label"`
	ParamsSchema map[string]any `json:"params_schema" doc:"JSON Schema for the params object."`
}

func (p *Program) models(_ context.Context, _ *struct{}) (*output[apikit.Page[modelInfo]], error) {
	page := apikit.Page[modelInfo]{Items: []modelInfo{}}
	for _, m := range p.registry.EnabledList() {
		info := modelInfo{ID: m.ID, Label: m.Label}
		raw, _, _ := p.registry.ParamsSchemaJSON(m.ID)
		if err := json.Unmarshal(raw, &info.ParamsSchema); err != nil {
			return nil, programError(err)
		}
		page.Items = append(page.Items, info)
	}
	return &output[apikit.Page[modelInfo]]{page}, nil
}

type imageLink struct {
	ID     string  `json:"id"`
	URL    string  `json:"url" format:"uri"`
	NodeID *string `json:"node_id,omitempty"`
}

func (p *Program) image(i model.Image) imageLink {
	return imageLink{i.ID, p.base + "/assets/" + filepath.ToSlash(i.FilePath), i.NodeID}
}

type uploadForm struct {
	File huma.FormFile `form:"file" required:"true"`
}

type uploadInput struct {
	RawBody huma.MultipartFormFiles[uploadForm]
}

func (p *Program) upload(ctx context.Context, in *uploadInput) (*output[imageLink], error) {
	file := in.RawBody.Data().File
	if !file.IsSet {
		return nil, invalid("An image file is required")
	}
	defer file.Close()
	h := UploadHandler{DB: p.svc.DB.WithContext(ctx), Storage: p.svc.Storage}
	image, err := h.saveImage(file)
	if errors.Is(err, errInvalidImage) {
		return nil, invalid("Invalid image")
	}
	if err != nil {
		return nil, programError(err)
	}
	return &output[imageLink]{p.image(image)}, nil
}

type promptInfo struct {
	ID        string    `json:"id"`
	ParentID  *string   `json:"parent_id,omitempty"`
	Mode      string    `json:"mode"`
	Title     string    `json:"title"`
	Prompt    string    `json:"prompt"`
	CreatedAt time.Time `json:"created_at"`
}

func prompt(n model.Node) promptInfo {
	return promptInfo{n.ID, n.ParentID, n.Mode, n.Title, n.Prompt, n.CreatedAt.UTC()}
}

type cursor struct {
	Created string
	ID      string
}

// Keep SQLite's original timestamp representation for exact keyset comparisons.
func listPage[T, U any](db *gorm.DB, in apikit.PageInput, convert func(T) U) (*output[apikit.Page[U]], error) {
	if in.Cursor != "" {
		var c cursor
		if apikit.DecodeCursor(in.Cursor, &c) != nil || c.Created == "" || c.ID == "" {
			return nil, invalid("Invalid cursor")
		}
		db = db.Where("(created_at,id) < (?,?)", c.Created, c.ID)
	}
	var rows []struct {
		Value    T      `gorm:"embedded"`
		Position cursor `gorm:"embedded;embeddedPrefix:cursor_"`
	}
	if err := db.Select("*, CAST(created_at AS TEXT) AS cursor_created, id AS cursor_id").Order("created_at DESC, id DESC").Limit(in.Limit + 1).Find(&rows).Error; err != nil {
		return nil, programError(err)
	}
	page := apikit.Page[U]{Items: []U{}, HasMore: len(rows) > in.Limit}
	if page.HasMore {
		rows = rows[:in.Limit]
		next := apikit.EncodeCursor(rows[len(rows)-1].Position)
		page.NextCursor = &next
	}
	for _, row := range rows {
		page.Items = append(page.Items, convert(row.Value))
	}
	return &output[apikit.Page[U]]{page}, nil
}

func (p *Program) prompts(ctx context.Context, in *apikit.PageInput) (*output[apikit.Page[promptInfo]], error) {
	return listPage(p.svc.DB.WithContext(ctx).Model(&model.Node{}).Where("deleted_at IS NULL AND archived_at IS NULL"), *in, prompt)
}

func (p *Program) images(ctx context.Context, in *apikit.PageInput) (*output[apikit.Page[imageLink]], error) {
	db := p.svc.DB.WithContext(ctx).Model(&model.Image{}).Where(`node_id IS NULL OR id IN (
 SELECT r.asset_id FROM results r JOIN prompt_nodes n ON n.id=r.node_id
 WHERE r.status=? AND n.deleted_at IS NULL AND n.archived_at IS NULL
 )`, model.ResultStatusActive)
	return listPage(db, *in, p.image)
}

type treeInfo struct {
	RootID string       `json:"root_id"`
	Nodes  []promptInfo `json:"nodes"`
}

func (p *Program) tree(ctx context.Context, in *resourceID) (*output[treeInfo], error) {
	root, nodes, err := promptTree(p.svc.DB.WithContext(ctx).Where("archived_at IS NULL"), in.ID)
	if err != nil {
		return nil, programError(err)
	}
	t := treeInfo{RootID: root}
	for _, n := range nodes {
		t.Nodes = append(t.Nodes, prompt(n))
	}
	return &output[treeInfo]{t}, nil
}

type nodeInfo struct {
	Node            promptInfo   `json:"node"`
	ReferenceImages []imageLink  `json:"reference_images"`
	Results         []resultInfo `json:"results"`
}

type resultInfo struct {
	Image   imageLink      `json:"image"`
	ModelID string         `json:"model_id"`
	Params  map[string]any `json:"params"`
}

func (p *Program) node(ctx context.Context, in *resourceID) (*output[nodeInfo], error) {
	db := p.svc.DB.WithContext(ctx)
	var n model.Node
	if err := db.First(&n, "id=? AND deleted_at IS NULL AND archived_at IS NULL", in.ID).Error; err != nil {
		return nil, programError(err)
	}
	out := nodeInfo{Node: prompt(n), ReferenceImages: []imageLink{}, Results: []resultInfo{}}
	if n.Mode == model.PromptModeImg2Img {
		assets, err := service.NodeReferenceAssets(db, n.ID)
		if err != nil {
			return nil, programError(err)
		}
		for _, a := range assets {
			out.ReferenceImages = append(out.ReferenceImages, p.image(model.Image{ID: a.ID, FilePath: a.FilePath}))
		}
	}
	var rows []struct {
		model.Result
		FilePath string
	}
	if err := db.Model(&model.Result{}).Select("results.*,assets.file_path").Joins("JOIN assets ON assets.id = results.asset_id").Where("results.node_id=? AND results.status=?", n.ID, model.ResultStatusActive).Order("results.created_at DESC").Scan(&rows).Error; err != nil {
		return nil, programError(err)
	}
	for _, r := range rows {
		info := resultInfo{Image: p.image(model.Image{ID: r.AssetID, FilePath: r.FilePath, NodeID: &n.ID}), ModelID: r.ModelID, Params: map[string]any{}}
		if len(r.Params) > 0 {
			if err := json.Unmarshal(r.Params, &info.Params); err != nil {
				return nil, programError(err)
			}
		}
		out.Results = append(out.Results, info)
	}
	return &output[nodeInfo]{out}, nil
}
