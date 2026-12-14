package api

import (
	"encoding/json"
	"errors"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"gorm.io/gorm"

	"banana-lab/internal/config"
	"banana-lab/internal/model"
	"banana-lab/internal/service"
)

type GenerateHandler struct {
	Service  *service.GenerateService
	Registry *config.Registry
}

type generateRequest struct {
	ParentNodeID      *string                     `json:"parent_node_id"`
	Mode              string                      `json:"mode" binding:"required"`
	Prompt            string                      `json:"prompt" binding:"required"`
	Model             string                      `json:"model" binding:"required"`
	Params            map[string]any              `json:"params"`
	Fragments         model.PromptCollectionState `json:"fragments"`
	ReferenceImageIDs []string                    `json:"reference_image_ids"`
}

func isValidPromptCollectionState(state model.PromptCollectionState) bool {
	if state == nil {
		return false
	}

	rawGroupOrder, ok := state["groupOrder"]
	if !ok {
		return false
	}
	groupOrder, ok := rawGroupOrder.([]any)
	if !ok {
		return false
	}

	rawGroups, ok := state["groups"]
	if !ok {
		return false
	}
	groups, ok := rawGroups.(map[string]any)
	if !ok {
		return false
	}

	rawPrompts, ok := state["prompts"]
	if !ok {
		return false
	}
	prompts, ok := rawPrompts.(map[string]any)
	if !ok {
		return false
	}

	for _, rawGroupID := range groupOrder {
		groupID, ok := rawGroupID.(string)
		if !ok || strings.TrimSpace(groupID) == "" {
			return false
		}
		if _, ok := groups[groupID]; !ok {
			return false
		}
	}

	for groupID, rawGroup := range groups {
		group, ok := rawGroup.(map[string]any)
		if !ok {
			return false
		}

		groupIDInBody, ok := group["id"].(string)
		if !ok || strings.TrimSpace(groupIDInBody) == "" || groupIDInBody != groupID {
			return false
		}
		if _, ok := group["name"].(string); !ok {
			return false
		}
		if _, ok := group["collapsed"].(bool); !ok {
			return false
		}

		rawPromptIDs, ok := group["promptIds"]
		if !ok {
			return false
		}
		promptIDs, ok := rawPromptIDs.([]any)
		if !ok {
			return false
		}
		for _, rawPromptID := range promptIDs {
			promptID, ok := rawPromptID.(string)
			if !ok || strings.TrimSpace(promptID) == "" {
				return false
			}
			if _, ok := prompts[promptID]; !ok {
				return false
			}
		}
	}

	for promptID, rawPrompt := range prompts {
		prompt, ok := rawPrompt.(map[string]any)
		if !ok {
			return false
		}

		id, ok := prompt["id"].(string)
		if !ok || strings.TrimSpace(id) == "" || id != promptID {
			return false
		}
		if _, ok := prompt["content"].(string); !ok {
			return false
		}
		if !isValidTimestampLike(prompt["createdAt"]) {
			return false
		}
		if !isValidTimestampLike(prompt["updatedAt"]) {
			return false
		}
	}

	return true
}

func isNumberLike(value any) bool {
	switch value.(type) {
	case float64, float32, int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64, json.Number:
		return true
	default:
		return false
	}
}

func isValidTimestampLike(value any) bool {
	if isNumberLike(value) {
		return true
	}
	text, ok := value.(string)
	if !ok {
		return false
	}
	return strings.TrimSpace(text) != ""
}

type rerollRequest struct {
	Model  *string        `json:"model"`
	Params map[string]any `json:"params"`
}

func nodeNotFoundResponse(c *gin.Context) {
	c.JSON(404, gin.H{"error": "not_found", "message": "node not found"})
}

func writeParamsValidationError(c *gin.Context, code string, fields []config.FieldError) {
	payload := gin.H{"error": code}
	if len(fields) > 0 {
		payload["fields"] = fields
	}
	c.JSON(400, payload)
}

func (h *GenerateHandler) Handle(c *gin.Context) {
	var raw map[string]json.RawMessage
	if err := c.ShouldBindBodyWith(&raw, binding.JSON); err != nil {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	if _, exists := raw["source_image_id"]; exists {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}

	var req generateRequest
	if err := c.ShouldBindBodyWith(&req, binding.JSON); err != nil {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	req.Mode = strings.TrimSpace(req.Mode)
	req.Prompt = strings.TrimSpace(req.Prompt)
	req.Model = strings.TrimSpace(req.Model)
	if req.Mode != model.PromptModeTxt2Img && req.Mode != model.PromptModeImg2Img {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	if req.Prompt == "" {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	if req.Model == "" {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	if rawFragments, exists := raw["fragments"]; exists && string(rawFragments) != "null" {
		if !isValidPromptCollectionState(req.Fragments) {
			c.JSON(400, gin.H{"error": "invalid"})
			return
		}
	}
	if len(req.ReferenceImageIDs) > 5 {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	if h == nil || h.Service == nil {
		c.JSON(500, gin.H{"error": "internal"})
		return
	}

	params := req.Params
	if params == nil {
		params = map[string]any{}
	}
	code, fields, verr := h.Registry.ValidateParams(req.Model, params)
	if verr != nil {
		c.Error(verr)
		c.JSON(500, gin.H{"error": "internal"})
		return
	}
	if code != "" {
		writeParamsValidationError(c, code, fields)
		return
	}

	resp, err := h.Service.HandleGenerate(c.Request.Context(), service.GenerateRequest{
		Mode:              req.Mode,
		ParentNodeID:      req.ParentNodeID,
		Prompt:            req.Prompt,
		Model:             req.Model,
		Params:            params,
		Fragments:         req.Fragments,
		ReferenceImageIDs: req.ReferenceImageIDs,
	})
	if err != nil {
		if errors.Is(err, service.ErrBusy) {
			c.JSON(429, gin.H{"error": "busy"})
			return
		}
		if errors.Is(err, service.ErrNodeNotFound) {
			nodeNotFoundResponse(c)
			return
		}
		if errors.Is(err, service.ErrParentModeMismatch) || errors.Is(err, service.ErrInvalidGenerateMode) {
			c.JSON(400, gin.H{"error": "invalid"})
			return
		}
		c.Error(err)
		// If the prompt node was already persisted (Phase 1 of HandleGenerate
		// committed before the upstream call failed), return it alongside the
		// error so the client can navigate to the saved prompt.
		if resp.Node.ID != "" {
			writeUpstreamError(c, err, resp.Node)
			return
		}
		c.JSON(500, gin.H{"error": "internal"})
		return
	}

	c.JSON(200, gin.H{"node": resp.Node, "images": resp.Images, "results": resp.Results})
}

// writeUpstreamError reports a failed upstream call. `message` is the upstream's
// own error text; the web UI shows it only when the user opens the details.
func writeUpstreamError(c *gin.Context, err error, node model.Node) {
	c.JSON(502, gin.H{"error": "upstream", "message": err.Error(), "node": node})
}

func (h *GenerateHandler) Reroll(c *gin.Context) {
	var raw map[string]json.RawMessage
	if err := c.ShouldBindBodyWith(&raw, binding.JSON); err != nil {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	for key := range raw {
		if key != "model" && key != "params" {
			c.JSON(400, gin.H{"error": "invalid"})
			return
		}
	}

	var req rerollRequest
	if err := c.ShouldBindBodyWith(&req, binding.JSON); err != nil {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	if req.Model != nil {
		trimmedModel := strings.TrimSpace(*req.Model)
		if trimmedModel == "" {
			c.JSON(400, gin.H{"error": "invalid"})
			return
		}
		req.Model = &trimmedModel
	}

	nodeID := strings.TrimSpace(c.Param("id"))
	if nodeID == "" {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	if h == nil || h.Service == nil {
		c.JSON(500, gin.H{"error": "internal"})
		return
	}

	// Resolve the model to use for validation: explicit override or the
	// latest result's model on the node. A node with no active result (e.g.
	// the first generation failed upstream after the prompt was persisted)
	// has no model to fall back to — surface that explicitly instead of
	// validating against an empty id and returning the misleading
	// "unknown_model".
	effectiveModel := ""
	if req.Model != nil {
		effectiveModel = *req.Model
	} else {
		latest, ok, err := latestResultModelForNode(h.Service.DB, nodeID)
		if err != nil {
			c.Error(err)
			c.JSON(500, gin.H{"error": "internal"})
			return
		}
		if !ok {
			nodeNotFoundResponse(c)
			return
		}
		effectiveModel = latest
	}
	if strings.TrimSpace(effectiveModel) == "" {
		c.JSON(400, gin.H{"error": "model_required"})
		return
	}

	// Build effective params: latest result's params ⊕ request overrides.
	baseline, err := latestParamsForNodeAndModel(h.Service.DB, nodeID, effectiveModel)
	if err != nil {
		c.Error(err)
		c.JSON(500, gin.H{"error": "internal"})
		return
	}
	effective := map[string]any{}
	for k, v := range baseline {
		effective[k] = v
	}
	for k, v := range req.Params {
		effective[k] = v
	}

	code, fields, verr := h.Registry.ValidateParams(effectiveModel, effective)
	if verr != nil {
		c.Error(verr)
		c.JSON(500, gin.H{"error": "internal"})
		return
	}
	if code != "" {
		writeParamsValidationError(c, code, fields)
		return
	}

	resp, err := h.Service.HandleReroll(c.Request.Context(), nodeID, service.RerollRequest{
		Model:  req.Model,
		Params: req.Params,
	})
	if err != nil {
		if errors.Is(err, service.ErrBusy) {
			c.JSON(429, gin.H{"error": "busy"})
			return
		}
		if errors.Is(err, service.ErrNodeNotFound) {
			nodeNotFoundResponse(c)
			return
		}
		c.Error(err)
		if resp.Node.ID != "" {
			writeUpstreamError(c, err, resp.Node)
			return
		}
		c.JSON(500, gin.H{"error": "internal"})
		return
	}

	c.JSON(200, gin.H{"node": resp.Node, "images": resp.Images, "results": resp.Results})
}

// latestResultModelForNode returns the model_id of the most recent active Result
// on the given node. If no active result exists and the node is present it
// returns the zero string with ok=true — the caller decides whether to reject.
// The ok=false return indicates the node itself does not exist.
func latestResultModelForNode(db *gorm.DB, nodeID string) (string, bool, error) {
	var node model.Node
	if err := db.Where("id = ? AND deleted_at IS NULL", nodeID).First(&node).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", false, nil
		}
		return "", false, err
	}
	var latest model.Result
	err := db.Where("node_id = ? AND status = ?", nodeID, model.ResultStatusActive).
		Order("created_at desc").
		First(&latest).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", true, nil
		}
		return "", false, err
	}
	return latest.ModelID, true, nil
}

// latestParamsForNodeAndModel returns the params JSON decoded from the most
// recent active Result on the given node whose model_id matches. If no such
// result exists, an empty map is returned.
func latestParamsForNodeAndModel(db *gorm.DB, nodeID, modelID string) (map[string]any, error) {
	var latest model.Result
	err := db.Where("node_id = ? AND model_id = ? AND status = ?", nodeID, modelID, model.ResultStatusActive).
		Order("created_at desc").
		First(&latest).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return map[string]any{}, nil
		}
		return nil, err
	}
	if len(latest.Params) == 0 {
		return map[string]any{}, nil
	}
	out := map[string]any{}
	if err := json.Unmarshal(latest.Params, &out); err != nil {
		return nil, err
	}
	return out, nil
}
