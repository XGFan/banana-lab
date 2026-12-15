package main

import (
	"context"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/XGFan/joy-api/apikit"
	"github.com/gin-gonic/gin"

	webui "banana-lab"
	"banana-lab/internal/api"
	"banana-lab/internal/config"
	"banana-lab/internal/model"
	"banana-lab/internal/service"
	"banana-lab/internal/service/adapter"
	"banana-lab/internal/storage"
)

func main() {
	cfg, err := config.LoadFromEnv()
	if err != nil {
		log.Fatalf("加载配置失败: %v", err)
	}

	keys, err := apikit.ParseClientKeys(os.Getenv("CLIENT_API_KEYS"))
	if err != nil {
		log.Fatal(err)
	}
	port := 8081
	if raw := strings.TrimSpace(os.Getenv("API_PORT")); raw != "" {
		port, err = strconv.Atoi(raw)
		if err != nil || port < 1 || port > 65535 {
			log.Fatal("Invalid API_PORT")
		}
	}
	if port == cfg.ServerPort {
		log.Fatal("API_PORT must differ from SERVER_PORT")
	}
	publicURL := strings.TrimSpace(os.Getenv("PUBLIC_URL"))
	if publicURL == "" {
		publicURL = fmt.Sprintf("http://localhost:%d", cfg.ServerPort)
	}
	u, err := url.Parse(publicURL)
	if err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") || u.RawQuery != "" || u.Fragment != "" {
		log.Fatal("Invalid PUBLIC_URL")
	}
	storageRoot := strings.TrimSpace(cfg.StorageRoot)
	if storageRoot == "" {
		storageRoot = "./storage"
	}
	if err := os.MkdirAll(storageRoot, 0o755); err != nil {
		log.Fatalf("创建存储目录失败: %v", err)
	}

	dbPath := strings.TrimSpace(cfg.DBPath)
	if dbPath == "" {
		dbPath = filepath.Join(storageRoot, "banana-lab.db")
	}

	db, err := model.Open(dbPath)
	if err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}
	forceResetDB := model.IsTruthyFlag(os.Getenv(model.ForceResetDBEnv))
	if err := model.EnsureLegacySchemaGuard(db, forceResetDB); err != nil {
		log.Fatalf("数据库安全闸阻断启动: %v", err)
	}
	if err := model.Migrate(db); err != nil {
		log.Fatalf("数据库迁移失败: %v", err)
	}
	promptsHandler := &api.PromptsHandler{DB: db}
	promptSnippetsHandler := &api.PromptSnippetsHandler{DB: db}
	nodesHandler := &api.NodesHandler{DB: db}
	resultsHandler := &api.ResultsHandler{DB: db}
	archiveHandler := &api.ArchiveHandler{DB: db}
	libraryHandler := &api.LibraryHandler{DB: db}

	store := storage.Storage{Root: storageRoot}
	adapterEntries := make([]adapter.Entry, 0, len(cfg.Models))
	for _, m := range cfg.Models {
		adapterEntries = append(adapterEntries, adapter.Entry{ModelID: m.ID, Adapter: m.Adapter})
	}
	proxy := service.NewProxyClient(
		cfg.ProxyBaseURL,
		cfg.ProxyAuthHeaderName,
		cfg.ProxyAuthHeaderValue,
		&http.Client{Timeout: cfg.GenerateTimeout},
		adapterEntries,
	)
	limiter := service.NewConcurrencyLimiter(cfg.MaxConcurrent)
	genSvc := &service.GenerateService{
		DB:      db,
		Storage: store,
		Proxy:   proxy,
		Limiter: limiter,
	}
	registry := config.NewRegistry(cfg.Models)
	generateHandler := &api.GenerateHandler{Service: genSvc, Registry: registry}
	modelsHandler := &api.ModelsHandler{Registry: registry}

	uiFS, _ := webui.FS()

	router := gin.New()
	// gin.Logger already logs c.Error(...). gin.ErrorLogger would also append those errors
	// to the response body, after the handler's own JSON, which clients then fail to parse.
	router.Use(gin.Logger(), gin.Recovery())
	router.Static("/assets/images", filepath.Join(storageRoot, "images"))
	router.Static("/assets/uploads", filepath.Join(storageRoot, "uploads"))

	api.RegisterRoutes(router)
	apiGroup := router.Group("/api")
	apiGroup.GET("/prompts", promptsHandler.List)
	apiGroup.PATCH("/prompts/:id", promptsHandler.Update)
	apiGroup.POST("/prompt-snippets", promptSnippetsHandler.Create)
	apiGroup.GET("/prompt-snippets", promptSnippetsHandler.List)
	apiGroup.PUT("/prompt-snippets", promptSnippetsHandler.ReplaceAll)
	apiGroup.PATCH("/prompt-snippets/:id", promptSnippetsHandler.Update)
	apiGroup.DELETE("/prompt-snippets/:id", promptSnippetsHandler.Delete)
	apiGroup.GET("/prompts/:id/tree", (&api.PromptTreeHandler{DB: db}).Get)
	apiGroup.DELETE("/prompts/:id", nodesHandler.Delete)
	apiGroup.POST("/prompts/:id/reroll", generateHandler.Reroll)
	apiGroup.GET("/nodes/:id", nodesHandler.Get)
	apiGroup.DELETE("/nodes/:id", nodesHandler.Delete)
	apiGroup.DELETE("/results/:id", resultsHandler.Delete)
	apiGroup.GET("/archive", archiveHandler.List)
	apiGroup.GET("/library", libraryHandler.List)
	apiGroup.GET("/models", modelsHandler.List)
	apiGroup.GET("/models/:id/params_schema", modelsHandler.ParamsSchema)
	apiGroup.POST("/upload", (&api.UploadHandler{DB: db, Storage: store}).Handle)
	apiGroup.POST("/generate", generateHandler.Handle)

	router.NoRoute(func(c *gin.Context) {
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			c.Status(http.StatusNotFound)
			return
		}
		if strings.HasPrefix(c.Request.URL.Path, "/api/") {
			c.Status(http.StatusNotFound)
			return
		}

		filePath := strings.TrimPrefix(c.Request.URL.Path, "/")
		if filePath == "" {
			filePath = "index.html"
		}

		data, err := fs.ReadFile(uiFS, filePath)
		if err != nil {
			filePath = "index.html"
			data, err = fs.ReadFile(uiFS, filePath)
			if err != nil {
				c.Status(http.StatusInternalServerError)
				return
			}
		}

		contentType := mime.TypeByExtension(filepath.Ext(filePath))
		if contentType == "" {
			contentType = "application/octet-stream"
		}
		c.Data(http.StatusOK, contentType, data)
	})

	program, err := api.NewProgram(genSvc, registry, publicURL, keys)
	if err != nil {
		log.Fatal(err)
	}
	webServer := &http.Server{Addr: fmt.Sprintf(":%d", cfg.ServerPort), Handler: router}
	apiServer := &http.Server{Addr: fmt.Sprintf(":%d", port), Handler: program, ReadHeaderTimeout: 10 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	failures := make(chan error, 2)
	for _, server := range []*http.Server{webServer, apiServer} {
		go func() { failures <- server.ListenAndServe() }()
	}
	select {
	case err := <-failures:
		log.Fatal(err)
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), cfg.GenerateTimeout+10*time.Second)
	defer cancel()
	for _, server := range []*http.Server{apiServer, webServer} {
		if err := server.Shutdown(shutdown); err != nil {
			log.Printf("Shutdown: %v", err)
			return
		}
	}
	done := make(chan struct{})
	go func() { program.Wait(); close(done) }()
	select {
	case <-done:
	case <-shutdown.Done():
		log.Print("Timed out waiting for image generation")
	}
}
