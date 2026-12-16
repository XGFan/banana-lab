package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/XGFan/joy-api/apikit"

	"banana-lab/internal/config"
	"banana-lab/internal/model"
	"banana-lab/internal/service"
	"banana-lab/internal/service/adapter"
	"banana-lab/internal/storage"
)

// Always run the repository mock on a fresh loopback port, even when a real
// proxy is configured in the developer's environment.
func programMock(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "mock-llm")
	if out, err := exec.Command("go", "build", "-o", bin, "../../cmd/mock-llm").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatal(err)
	}
	l.Close()
	cmd := exec.Command(bin, "-port", port)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	for range 200 {
		if conn, err := net.DialTimeout("tcp", addr, 100*time.Millisecond); err == nil {
			conn.Close()
			return "http://" + addr
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatal("mock-llm failed to start")
	return ""
}

func programCall(t *testing.T, h http.Handler, method, path, key, body, contentType, idem string, status int) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	if contentType == "" {
		contentType = "application/json"
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Idempotency-Key", idem)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if req.MultipartForm != nil {
		if err := req.MultipartForm.RemoveAll(); err != nil {
			t.Fatal(err)
		}
	}
	if w.Code != status {
		t.Fatalf("%s %s: got %d want %d: %.500s", method, path, w.Code, status, w.Body.String())
	}
	if status >= 400 {
		var e apikit.Error
		if json.Unmarshal(w.Body.Bytes(), &e) != nil || e.Code == "" || e.Message == "" {
			t.Fatalf("invalid error %s", w.Body.String())
		}
	}
	return w
}

func decodeProgram[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestProgram(t *testing.T) {
	dir := t.TempDir()
	db, err := model.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB.Close() })
	if err := model.Migrate(db); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PROXY_BASE_URL", programMock(t))
	const modelID = "gpt-image-2"
	registry := config.NewRegistry([]config.Model{{ID: modelID, Enabled: true, Label: "Test"}})
	proxy := service.NewProxyClient(os.Getenv("PROXY_BASE_URL"), "Authorization", "mock", &http.Client{Timeout: 30 * time.Second}, []adapter.Entry{{ModelID: modelID, Adapter: "openai_images"}})
	svc := &service.GenerateService{DB: db, Storage: storage.Storage{Root: dir}, Proxy: proxy, Limiter: service.NewConcurrencyLimiter(1)}
	setup := func(raw string) *Program {
		keys, err := apikit.ParseClientKeys(raw)
		if err != nil {
			t.Fatal(err)
		}
		p, err := NewProgram(svc, registry, "https://images.example.com/", keys)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(p.Wait)
		return p
	}
	off := setup("")
	p := setup("test:fixture,other:another")
	get := func(path string, status int) *httptest.ResponseRecorder {
		return programCall(t, p, "GET", path, "fixture", "", "", "", status)
	}
	post := func(path, body, key string, status int) *httptest.ResponseRecorder {
		return programCall(t, p, "POST", path, "fixture", body, "", key, status)
	}
	doc := decodeProgram[struct {
		Paths map[string]map[string]struct {
			Cost bool `json:"x-cost"`
		}
	}](t, programCall(t, off, "GET", "/openapi.json", "", "", "", "", 200))
	routes := map[string]string{
		"/v1/models": "GET", "/v1/uploads": "POST", "/v1/generations": "POST", "/v1/generations/{id}": "GET", "/v1/prompts/{id}/rerolls": "POST", "/v1/prompts": "GET", "/v1/prompts/{id}/tree": "GET", "/v1/nodes/{id}": "GET", "/v1/images": "GET",
	}
	if len(doc.Paths) != len(routes) {
		t.Fatalf("unexpected paths %v", doc.Paths)
	}
	for path, method := range routes {
		op, ok := doc.Paths[path][strings.ToLower(method)]
		if !ok || op.Cost != (method == "POST" && path != "/v1/uploads") {
			t.Errorf("bad documentation for %s", path)
		}
		path = strings.ReplaceAll(path, "{id}", "missing")
		programCall(t, p, method, path, "", "", "", "", 401)
		programCall(t, p, method, path, "wrong", "", "", "", 401)
		programCall(t, off, method, path, "fixture", "", "", "", 404)
	}
	for _, path := range []string{"/", "/api/models", "/assets/images/a", "/v1/../api/models", "/v1/%2e%2e/api/models", "/openapi.yaml", "/v1/archive", "/v1/prompt-snippets", "/v1/nodes/missing", "/v1/prompts/missing/tree", "/v1/generations/missing"} {
		get(path, 404)
	}
	get("/v1/prompts?cursor=bad", 422)
	get("/v1/images?limit=101", 422)
	post("/v1/prompts/missing/rerolls", "{}", "", 404)
	post("/v1/generations", `{"prompt":"x","mode":"txt2img","model":"bad"}`, "", 422)
	post("/v1/generations", `{"prompt":"x","mode":"txt2img","model":"gpt-image-2","params":{"bad":true}}`, "", 422)
	post("/v1/generations", `{"prompt":"x","mode":"img2img","model":"gpt-image-2"}`, "", 422)
	post("/v1/generations", `{"prompt":"x","mode":"img2img","model":"gpt-image-2","reference_image_ids":[]}`, "", 422)
	models := decodeProgram[apikit.Page[modelInfo]](t, get("/v1/models", 200))
	if len(models.Items) != 1 || models.Items[0].ParamsSchema["properties"] == nil || models.HasMore {
		t.Fatal("missing model schema")
	}
	registry.Models[0].ID = "invalid"
	get("/v1/models", 500)
	registry.Models[0].ID = modelID
	upload := func(valid bool, padding, status int) *httptest.ResponseRecorder {
		t.Helper()
		var buf bytes.Buffer
		writer := multipart.NewWriter(&buf)
		part, err := writer.CreateFormFile("file", "input.png")
		if err != nil {
			t.Fatal(err)
		}
		if valid {
			if err := png.Encode(part, image.NewRGBA(image.Rect(0, 0, 8, 8))); err != nil {
				t.Fatal(err)
			}
			if _, err := part.Write(make([]byte, padding)); err != nil {
				t.Fatal(err)
			}
		} else {
			fmt.Fprint(part, "invalid")
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		return programCall(t, p, "POST", "/v1/uploads", "fixture", buf.String(), writer.FormDataContentType(), "", status)
	}
	upload(false, 0, 422)
	ref := decodeProgram[imageLink](t, upload(true, 2<<20, 200))
	oversized := upload(true, 20<<20, 413)
	if fields := decodeProgram[map[string]string](t, oversized); len(fields) != 2 || fields["error"] == "" || fields["message"] == "" {
		t.Fatalf("unexpected upload error: %v", fields)
	}
	if ref.ID == "" || !strings.HasPrefix(ref.URL, "https://images.example.com/assets/uploads/") {
		t.Fatal(ref)
	}
	body := fmt.Sprintf(`{"model":"gpt-image-2","prompt":"sun","mode":"img2img","reference_image_ids":[%q]}`, ref.ID)
	release, ok := svc.Limiter.TryAcquire()
	if !ok {
		t.Fatal("unexpected busy")
	}
	busy := post("/v1/generations", body, "one", 429)
	if busy.Header().Get("Retry-After") == "" {
		t.Fatal("missing retry interval")
	}
	release()
	submit := func(path, body, key string) generation {
		w := post(path, body, key, 202)
		if w.Header().Get("Retry-After") == "" {
			t.Fatal("missing retry interval")
		}
		accepted := decodeProgram[apikit.AcceptedBody](t, w)
		replay := post(path, body, key, 202)
		if w.Body.String() != replay.Body.String() {
			t.Fatal("idempotency replay differs")
		}
		p.Wait()
		programCall(t, p, "GET", accepted.PollURL, "another", "", "", "", 404)
		job := decodeProgram[generation](t, get(accepted.PollURL, 200))
		if job.ID != accepted.ID || job.NodeID == "" {
			t.Fatal(job)
		}
		return job
	}
	first := submit("/v1/generations", body, "one")
	if first.Status != apikit.JobSucceeded || len(first.Images) == 0 || !strings.HasPrefix(first.Images[0].URL, "https://images.example.com/assets/images/") {
		t.Fatal(first)
	}
	post("/v1/generations", strings.Replace(body, "sun", "moon", 1), "one", 409)
	rerollPath := "/v1/prompts/" + first.NodeID + "/rerolls"
	second := submit(rerollPath, "{}", "two")
	if second.Status != apikit.JobSucceeded || second.NodeID != first.NodeID || len(second.Images) == 0 || second.Images[0].ID == first.Images[0].ID {
		t.Fatal(second)
	}
	post(rerollPath, `{"model":"other"}`, "two", 409)
	node := decodeProgram[nodeInfo](t, get("/v1/nodes/"+first.NodeID, 200))
	if len(node.Results) != len(first.Images)+len(second.Images) || len(node.ReferenceImages) != 1 {
		t.Fatal(node)
	}
	failed := submit("/v1/generations", strings.Replace(body, "sun", "mock:moderation_blocked", 1), "three")
	if failed.Status != apikit.JobFailed || failed.Code == "" || failed.Message == "" {
		t.Fatal(failed)
	}
	tree := decodeProgram[treeInfo](t, get("/v1/prompts/"+first.NodeID+"/tree", 200))
	if tree.RootID != first.NodeID || len(tree.Nodes) != 1 {
		t.Fatal(tree)
	}
	for _, path := range []string{"/v1/prompts", "/v1/images"} {
		page := decodeProgram[apikit.Page[imageLink]](t, get(path+"?limit=1", 200))
		if !page.HasMore || page.NextCursor == nil || len(page.Items) != 1 || page.Items[0].ID == "" {
			t.Fatal(page)
		}
		next := decodeProgram[apikit.Page[imageLink]](t, get(path+"?limit=1&cursor="+*page.NextCursor, 200))
		if len(next.Items) != 1 || next.Items[0].ID == page.Items[0].ID {
			t.Fatal(next)
		}
	}
	p = setup("test:fixture")
	if replay := decodeProgram[apikit.AcceptedBody](t, post("/v1/generations", body, "one", 202)); replay.ID != first.ID {
		t.Fatal(replay)
	}
	if job := decodeProgram[generation](t, get("/v1/generations/"+first.ID, 200)); job.Status != apikit.JobSucceeded {
		t.Fatal(job)
	}
}
