package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"maps"
	"net/http"
	"strings"
	"time"

	"github.com/XGFan/joy-api/apikit"
	"github.com/danielgtaylor/huma/v2"
	"gorm.io/gorm"

	"banana-lab/internal/model"
	"banana-lab/internal/service"
)

type generation struct {
	ID        string           `json:"id" gorm:"primaryKey"`
	Caller    string           `json:"-"`
	Status    apikit.JobStatus `json:"status"`
	NodeID    string           `json:"node_id,omitempty"`
	Images    []imageLink      `json:"images,omitempty" gorm:"serializer:json"`
	Code      string           `json:"error,omitempty"`
	Message   string           `json:"message,omitempty"`
	CreatedAt time.Time        `json:"created_at" gorm:"index"`
}

type createInput struct {
	Key  string `header:"Idempotency-Key" doc:"Reuse for retries of the same submission within 24 hours."`
	Body struct {
		Mode              string         `json:"mode" enum:"txt2img,img2img"`
		Prompt            string         `json:"prompt" minLength:"1"`
		Model             string         `json:"model" minLength:"1"`
		Params            map[string]any `json:"params,omitempty" doc:"Parameters matching the selected model schema."`
		ParentNodeID      *string        `json:"parent_node_id,omitempty"`
		ReferenceImageIDs []string       `json:"reference_image_ids,omitempty" maxItems:"5" doc:"Image IDs from uploads or the library, required for img2img. The first image is sent to the model."`
	}
}

type rerollInput struct {
	ID   string `path:"id"`
	Key  string `header:"Idempotency-Key" doc:"Reuse for retries of the same submission within 24 hours."`
	Body struct {
		Model  *string        `json:"model,omitempty" minLength:"1" doc:"Defaults to the latest active result's model."`
		Params map[string]any `json:"params,omitempty" doc:"Overrides for this model's most recent parameters."`
	}
}

func (p *Program) registerGenerations(api huma.API) {
	paid := func(path, id, summary string) huma.Operation {
		return huma.Operation{Method: "POST", Path: path, OperationID: id, Summary: summary, DefaultStatus: 202, Extensions: map[string]any{"x-cost": true}, Errors: []int{400, 409, 413, 415, 422, 429, 500, 503}}
	}
	huma.Register(api, paid("/v1/generations", "createGeneration", "Generate images from a new prompt"), p.createGeneration)
	huma.Register(api, paid("/v1/prompts/{id}/rerolls", "createReroll", "Generate new images for an existing prompt"), p.createReroll)
	huma.Register(api, huma.Operation{Method: "GET", Path: "/v1/generations/{id}", OperationID: "getGeneration", Summary: "Poll a generation or reroll for images or failure details", Errors: []int{422, 500}}, p.getGeneration)
}

type generateFunc func(*service.GenerationSlot) (service.GenerateResponse, error)

func (p *Program) validateParams(id string, params map[string]any) error {
	code, fields, err := p.registry.ValidateParams(id, params)
	if err != nil {
		return programError(err)
	}
	if len(fields) > 0 {
		return invalid("Invalid model parameter " + fields[0].Path + ": " + fields[0].Message)
	}
	if code != "" {
		return invalid("Unknown or disabled model")
	}
	return nil
}

func (p *Program) createGeneration(ctx context.Context, in *createInput) (*apikit.Accepted, error) {
	b := in.Body
	return p.submit(ctx, in.Key, "/v1/generations", b, func(db *gorm.DB) (generateFunc, error) {
		req := service.GenerateRequest{
			Mode:              b.Mode,
			Prompt:            strings.TrimSpace(b.Prompt),
			Model:             strings.TrimSpace(b.Model),
			Params:            b.Params,
			ParentNodeID:      b.ParentNodeID,
			ReferenceImageIDs: b.ReferenceImageIDs,
		}
		if req.Prompt == "" {
			return nil, invalid("Prompt is required")
		}
		if req.Mode == model.PromptModeImg2Img && len(req.ReferenceImageIDs) == 0 {
			return nil, invalid("Reference image is required for img2img")
		}
		if req.Params == nil {
			req.Params = map[string]any{}
		}
		if err := p.validateParams(req.Model, req.Params); err != nil {
			return nil, err
		}
		if req.ParentNodeID != nil {
			var parent model.Node
			if err := db.First(&parent, "id=? AND deleted_at IS NULL AND archived_at IS NULL", *req.ParentNodeID).Error; err != nil {
				return nil, programError(err)
			}
			if parent.Mode != req.Mode {
				return nil, invalid("Parent mode must match")
			}
		}
		for _, id := range req.ReferenceImageIDs {
			var exists bool
			if err := db.Raw("SELECT EXISTS(SELECT 1 FROM images WHERE id=? UNION ALL SELECT 1 FROM assets WHERE id=?)", id, id).Scan(&exists).Error; err != nil {
				return nil, programError(err)
			}
			if !exists {
				return nil, invalid("Unknown reference image")
			}
		}
		return func(slot *service.GenerationSlot) (service.GenerateResponse, error) {
			return slot.Generate(context.Background(), req)
		}, nil
	})
}

func (p *Program) createReroll(ctx context.Context, in *rerollInput) (*apikit.Accepted, error) {
	return p.submit(ctx, in.Key, "/v1/prompts/"+in.ID+"/rerolls", in.Body, func(db *gorm.DB) (generateFunc, error) {
		id, ok, err := latestResultModelForNode(db.Where("archived_at IS NULL").Session(&gorm.Session{}), in.ID)
		if err != nil {
			return nil, programError(err)
		}
		if !ok {
			return nil, apikit.Err(404, "not_found", "Prompt not found")
		}
		if in.Body.Model != nil {
			id = strings.TrimSpace(*in.Body.Model)
		}
		if id == "" {
			return nil, invalid("Model is required")
		}
		params, err := latestParamsForNodeAndModel(db, in.ID, id)
		if err != nil {
			return nil, programError(err)
		}
		if params == nil {
			params = map[string]any{}
		}
		maps.Copy(params, in.Body.Params)
		if err := p.validateParams(id, params); err != nil {
			return nil, err
		}
		req := service.RerollRequest{Model: &id, Params: params}
		return func(slot *service.GenerationSlot) (service.GenerateResponse, error) {
			return slot.Reroll(context.Background(), in.ID, req)
		}, nil
	})
}

var errBusy = huma.ErrorWithHeaders(apikit.Err(429, "rate_limited", "Generation capacity is busy"), http.Header{"Retry-After": {"2"}})

// submit records the job and its idempotency response in one transaction;
// prepare must query through the db it is given (the pool has one connection).
func (p *Program) submit(ctx context.Context, key, path string, body any, prepare func(db *gorm.DB) (generateFunc, error)) (*apikit.Accepted, error) {
	caller := apikit.CallerFrom(ctx)
	raw, err := json.Marshal([]any{path, body})
	if err != nil {
		return nil, programError(err)
	}
	var slot *service.GenerationSlot
	var run generateFunc
	var job generation
	_, value, err := apikit.DoTx(ctx, p.idempotency, caller, key, raw, func(tx *sql.Tx) (int, any, error) {
		db := p.svc.DB.WithContext(ctx)
		db.Statement.ConnPool = tx
		run, err = prepare(db)
		if err != nil {
			return 0, nil, err
		}
		id, err := newImageID()
		if err != nil {
			return 0, nil, err
		}
		slot, err = p.svc.Reserve()
		if errors.Is(err, service.ErrBusy) {
			// A rejection, not a failure: the key stays free for a retry.
			return 0, nil, errBusy
		}
		if err != nil {
			return 0, nil, err
		}
		job = generation{ID: "gen_" + id, Caller: caller, Status: apikit.JobRunning, CreatedAt: time.Now().UTC()}
		if err := db.Create(&job).Error; err != nil {
			return 0, nil, err
		}
		return 202, apikit.NewAccepted(job.ID, job.Status, "/v1/generations/"+job.ID, 2), nil
	})
	accepted, committed := value.(*apikit.Accepted)
	if (err != nil || !committed) && slot != nil {
		// This call committed no job, so no worker will use the slot.
		slot.Release()
	}
	if err != nil {
		if errors.Is(err, errBusy) {
			return nil, err
		}
		return nil, programError(err)
	}
	if replay, ok := value.(json.RawMessage); ok {
		var out apikit.Accepted
		if err := json.Unmarshal(replay, &out); err != nil {
			return nil, programError(err)
		}
		return &out, nil
	}
	// Only start paid work once the job and its idempotency response are committed.
	p.workers.Go(func() {
		defer slot.Release()
		p.execute(job, slot, run)
	})
	return accepted, nil
}

func (p *Program) execute(job generation, slot *service.GenerationSlot, run generateFunc) {
	job.Status = apikit.JobFailed
	job.Code, job.Message = "internal", "Generation failed"
	defer func() {
		if recover() != nil {
			log.Printf("generation %s panicked", job.ID)
		}
		if err := p.svc.DB.Save(&job).Error; err != nil {
			log.Printf("save generation %s: %v", job.ID, err)
		}
		if err := p.svc.DB.Where("created_at < ? AND status <> ?", time.Now().UTC().Add(-25*time.Hour), apikit.JobRunning).Delete(&generation{}).Error; err != nil {
			log.Printf("expire generations: %v", err)
		}
	}()
	resp, err := run(slot)
	job.NodeID = resp.Node.ID
	if err != nil {
		if resp.Node.ID != "" {
			job.Code, job.Message = "upstream_unavailable", "Image generation failed upstream"
		}
		return
	}
	for _, img := range resp.CreatedImages {
		job.Images = append(job.Images, p.image(img))
	}
	job.Status, job.Code, job.Message = apikit.JobSucceeded, "", ""
}

func (p *Program) getGeneration(ctx context.Context, in *resourceID) (*output[generation], error) {
	var job generation
	if err := p.svc.DB.WithContext(ctx).First(&job, "id=? AND caller=?", in.ID, apikit.CallerFrom(ctx)).Error; err != nil {
		return nil, programError(err)
	}
	return &output[generation]{job}, nil
}
