package api

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"banana-lab/internal/config"
)

// ModelsHandler serves GET /api/models and GET /api/models/:id/params_schema,
// backed by the shared config.Registry.
type ModelsHandler struct {
	Registry *config.Registry
}

type modelDTO struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Adapter string `json:"adapter"`
	Enabled bool   `json:"enabled"`
}

// List returns {"models": [...]}, filtered to enabled==true entries.
func (h *ModelsHandler) List(c *gin.Context) {
	enabled := h.Registry.EnabledList()
	out := make([]modelDTO, 0, len(enabled))
	for _, m := range enabled {
		out = append(out, modelDTO{
			ID:      m.ID,
			Label:   m.Label,
			Adapter: m.Adapter,
			Enabled: m.Enabled,
		})
	}
	c.JSON(200, gin.H{"models": out})
}

// ParamsSchema serves the raw JSON Schema body for the given model id.
//   - 200 application/schema+json when the model is known and enabled
//   - 404 when the model id is unknown
//   - 410 when the model exists but is disabled
func (h *ModelsHandler) ParamsSchema(c *gin.Context) {
	id := strings.TrimSpace(c.Param("id"))
	if id == "" {
		c.JSON(400, gin.H{"error": "invalid"})
		return
	}
	body, found, enabled := h.Registry.ParamsSchemaJSON(id)
	if !found {
		c.JSON(http.StatusNotFound, gin.H{"error": "not_found"})
		return
	}
	if !enabled {
		c.JSON(http.StatusGone, gin.H{"error": "model_disabled"})
		return
	}
	c.Data(http.StatusOK, "application/schema+json", body)
}
