# AGENTS.md — Banana Lab Local

## 构建 / 运行 / 测试命令

### Go 后端（仓库根目录执行）
```bash
go run ./cmd/server                          # 需要 PROXY_BASE_URL、PROXY_AUTH_HEADER_VALUE 与 config.yaml 的 models: 数组
go test ./...                                # 全量
go test ./internal/api                       # 单包
go test ./internal/api -run TestArchiveListInvalidRange  # 单用例
```
- 格式化用 `gofmt`；无 `golangci-lint` 配置。
- `webui_embed.go` 以 `//go:embed web/dist/*` 内嵌前端，`web/dist` 不存在时 Go 编译失败，需先执行 `npm --prefix web run build`。

### 前端 Web（在 `web/` 目录执行）
```bash
npm run dev                                  # Vite，/api 与 /assets 代理到 VITE_BACKEND_ORIGIN（默认 http://127.0.0.1:8000）
npm run build                                # tsc -b && vite build
npm run lint                                 # eslint .（flat config，无 Prettier）
npm run test                                 # Vitest（jsdom），src/**/*.test.{ts,tsx}
npx vitest run src/path/to/foo.test.tsx      # 单文件
npx vitest run -t "test name"                # 单用例
npm run test:e2e                             # Playwright
npx playwright test tests/e2e/smoke.spec.ts  # 单个 E2E 文件
```
- 后端代码默认端口为 `8080`，而 Vite 代理默认指向 `8000`；`config.yaml` 未入库，本地联调需让两者一致（设 `server_port`/`SERVER_PORT` 或 `VITE_BACKEND_ORIGIN`）。
- `./dev.sh`（仓库根目录）：先构建 `web/dist`，再同时启动后端（`BACKEND_PORT`，默认 8000）与 Vite（`FRONTEND_PORT`，默认 5173）；Go 代码改动后需重启脚本。
- `@xgfan/prompt-editor` 用仓库内的 `web/vendor/xgfan-prompt-editor-0.0.1.tgz`（prompt-editor 项目 `dist-pack/` 的打包产物）；升级时替换该文件再 `npm install`。
- 根目录 `playwright.config.ts` 复用 `web/playwright.config.ts`，也可在根目录执行 `npx playwright test`。

### E2E 启动细节（`web/playwright.config.ts`）
- 先构建前端，再启动后端（`SERVER_PORT=18080`、`BANANA_FORCE_RESET_DB=1`、`STORAGE_ROOT=./storage-e2e`、mock 上游）、mock-llm（`18081`）与 Vite（`5173`，`VITE_BACKEND_ORIGIN=http://127.0.0.1:18080`）；启动前会 `kill -9` 占用这些端口的进程，本地复用已运行的服务。
- 单线程执行（`workers: 1`、`fullyParallel: false`），避免并发冲突。

### 测试专用启动脚本（LLM 使用）
```bash
bash scripts/start-test-stack.sh   # 后端 :38080、前端 :35173、mock-llm :38081，先释放占用端口
BACKEND_PORT=39080 FRONTEND_PORT=39173 MOCK_PORT=39081 bash scripts/start-test-stack.sh
```
- 日志写入 `.sisyphus/evidence/`。
- 需要拉起测试用前后端时优先使用该脚本，避免占用默认端口。

### 生图测试 Mock 强制策略
所有涉及上游生图调用（`ProxyClient.Generate`）的自动化测试（CI、E2E、Go 测试）**必须**将 `PROXY_BASE_URL` 指向本地 `cmd/mock-llm`，**严禁**调用真实上游 API。Playwright 已自动配置为 mock（`18081`），不得覆盖为真实地址；纯单元测试不受此限制。手动运行：
```bash
go run ./cmd/mock-llm -port 18081
PROXY_BASE_URL=http://127.0.0.1:18081 PROXY_AUTH_HEADER_VALUE=mock go test ./...
```

### 部署
- `.woodpecker.yaml`：push master → Go/Web 单测 → 构建 `docker.test4x.com/xgfan/banana-lab:<sha8>`（`Dockerfile` 多阶段，前端产物内嵌）→ `plugin-flux-bump` 改 infra 仓库 `k8s/apps/banana-lab/` 的 image 行，Flux 拉取部署。
- 线上 `https://maliang.test4x.com`，内外网都经 tinyauth 登录。容器的 `config.yaml`（models 注册表）来自 infra 里的 ConfigMap，新增/停用模型改那里；上游走集群内 `cli-proxy-api:8317`，密钥在 SOPS Secret。

## 架构要点
- 单个 Go 二进制（`cmd/server`）同时提供 `/api/*` JSON API、`/assets/images` 与 `/assets/uploads` 静态目录，以及内嵌的 Vite 构建产物（SPA fallback）。
- API 路由全部在 `cmd/server/main.go` 注册，`internal/api/router.go` 只注册 `/api/health`。
- 配置优先级：环境变量 > `config.yaml` > 代码默认值。`MODEL_ID` 环境变量已弃用、不再读取。
- 多模型链路（新增模型需同时覆盖以下几处）：
  - `config.yaml` 的 `models:` 数组是唯一的模型注册表，首个条目为默认模型且必须 `enabled`。每项须声明 `adapter`（`openai_images` | `gemini_chat_completions`），并经 `model_type`（缺省取 `id`）对应到 `internal/config/schemas/` 中内嵌的 JSON Schema（draft-07），对应不上则启动失败。
  - 参数 schema 由后端持有，经 `GET /api/models/:id/params_schema` 下发；前端 `ParamPanel` 按 schema 自绘表单（未使用 rjsf）。字段可声明 `"x-visible-when": {"output_format": ["gif"]}`：条件不满足时前端隐藏该字段并从提交的 `params` 中剔除；跨字段的硬约束用 draft-07 `allOf`/`if`/`then` 写在 schema 里。
  - `POST /api/generate` 与 reroll 用 `Registry.ValidateParams` 按 schema 校验 `params`，错误码区分 `unknown_model` / `model_disabled` / `invalid`（附字段错误）。已禁用的模型仍可 `Lookup`，以便解析历史结果的 `model_id`。
  - `ProxyClient.Generate` 按模型 ID 从 `internal/service/adapter` 取适配器：`openai_images` 无源图走 `/images/generations`（JSON），有源图走 `/images/edits`（multipart）；`gemini_chat_completions` 走 `/chat/completions`，参考图以 data URL 内联。`cmd/mock-llm` 模拟这三个端点；提示词含 `mock:moderation_blocked` 时，两个 images 端点返回 400，供测试触发上游失败。
  - 上游代理是 CLIProxyAPI：Gemini 的宽高比/尺寸放顶层 `image_config`，输出模态用 `modalities`，思考等级、背景等原生字段放 `generationConfig`（较新版本的代理把它并入 Gemini 请求，思考等级会被校正到该模型支持的档位），联网搜索用 `tools: [{"google_search": {}}]`；代理会忽略顶层 `thinking_config` 与 `response_modalities`。
- 数据模型：`PromptNode` 只承载 prompt、fragments、mode、标题与树的父指针；模型、参数与参考图记在 `Result` 上（`model_id`、`params` JSON、`reference_image_ids`），同一节点可挂多个模型的结果。img2img 节点创建时把参考图复制到 `images/img2img/inputs/<node_id>/`（首次生成失败也在），经 `GET /api/nodes/:id` 的 `reference_images` 返回；reroll 换模型或节点无结果时用这份副本。每次 generate 都新建节点（`parent_node_id` 指向的父节点 mode 必须一致）；reroll 的模型缺省取节点最近一个 active 结果的模型，参数为该模型最近一次参数叠加请求中的覆盖项。`Result.status` 为 `active`/`archived`/`deleted`，`source_asset_id`/`source_domain` 记录 img2img / reroll 来源。`Asset.domain` 为 `txt2img`/`img2img`，`Asset.origin` 为 `generated`/`uploaded`。
- SQLite：`model.Open` 强制 WAL 与 `max_open_conns=1`；`Migrate` 只做 AutoMigrate，不迁移数据。`EnsureLegacySchemaGuard` 遇到旧 `sessions`/`nodes` 表，或 `prompt_nodes` 残留已移除的列（`model_id`、`image_size` 等）时拒绝启动；设置 `BANANA_FORCE_RESET_DB=1` 会删表重建。
- 生成并发由 `ConcurrencyLimiter` 控制（`MAX_CONCURRENT`，默认 1），超限返回 429 `busy`；generate 与 reroll 调用上游失败时返回 502 `upstream`，附带 `node` 与上游错误原文 `message`；页面只显示简短原因，原文经 `ErrorText` 的图标点击查看。

## 代码风格与约定

### Go 后端
- 包名小写简短；导入顺序：标准库 → 第三方 → `banana-lab/...`。
- 错误处理用 `if err != nil` 早返回，不吞错误。
- JSON 字段通过 `json:"snake_case"` tag 命名；可空字段用指针类型。
- API 错误体为简洁错误码，如 `{ "error": "invalid" | "internal" | "not_found" }`。

### TypeScript / React（web）
- `tsconfig.app.json` 开启 `strict` 与 `noUnusedLocals`/`noUnusedParameters`。
- 组件文件名用 `PascalCase.tsx`；单引号、带分号。
- API 类型字段与后端一致使用 `snake_case`；`src/lib/api.ts` 的 `apiFetch` 统一解析后端 `error`/`message` 字段并抛出异常。

## 问题排查原则
遇到 Bug 必须先自行排查闭环，不得未经复现就询问用户：
1. 读代码定位故障点及影响范围。
2. 通过浏览器操作或测试用例复现，保留日志、截图等证据。
3. 修复后重新执行复现步骤或测试，确认已解决且无回归；配置/启动流程类改动须本地启动验证，不能只凭推理宣称修复。
4. 自检完成后仍有不确定性，再向用户汇报结论。
