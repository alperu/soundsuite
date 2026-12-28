# Changelog

## [1.7.1](https://github.com/alperu/soundsuite/compare/v1.7.0...v1.7.1) (2026-12-28)


### Bug Fixes

* **ai:** current OpenAI, Claude, Gemini, Groq and Grok models ([0b26e4d](https://github.com/alperu/soundsuite/commit/0b26e4db19b1533009e76dd98bed9cc00f23d3f3))

## [1.7.0](https://github.com/alperu/soundsuite/compare/v1.6.0...v1.7.0) (2026-12-27)


### Features

* **case:** tidy the selection controls in the tag-fill panel ([855693b](https://github.com/alperu/soundsuite/commit/855693b030b1b769628c6084296b4481391b7cb1))
* **filings:** set Filed by and Filed on when a filing is added ([a1efea4](https://github.com/alperu/soundsuite/commit/a1efea4a9c3fb4f2719503205ef6fcace6e2631d))
* **ingestion:** one OCR outcome per page, and a full-page second try ([80e12e8](https://github.com/alperu/soundsuite/commit/80e12e83bbd735b5d8b6c46be05afbeec61df684))
* **mcp:** build the text of a page from its chunks, and find a quotation in it ([663780b](https://github.com/alperu/soundsuite/commit/663780b96d6291afc29dd794cfae32da7811ac6d))
* **mcp:** say how many pages have no searchable text ([a9731f4](https://github.com/alperu/soundsuite/commit/a9731f439349d16d83ae08181509848a917679ea))
* **mcp:** verify_citation checks up to 150 quotations against the pages they cite ([56d9529](https://github.com/alperu/soundsuite/commit/56d9529252bb9c9f0e287bbd097efeef25562134))
* **personas:** merge and delete follow every link to a person (task 79) ([5c85fa3](https://github.com/alperu/soundsuite/commit/5c85fa3d0e6d7afa590dc0316f1636c57f6b9887))
* **personas:** show the people of the case first, and create one in the picker (task 81) ([d90d0b9](https://github.com/alperu/soundsuite/commit/d90d0b98e9919a65d72289fa9289b54f09badf42))
* **scan:** a completeness object on every answer ([048a549](https://github.com/alperu/soundsuite/commit/048a549836789adf7353d7ec4bca3a7a40779b48))
* **scan:** ask about one page, and get an honest zero ([22ac9d6](https://github.com/alperu/soundsuite/commit/22ac9d6e70b814e25282f07102c2d4e10a36a400))
* **scan:** give the transcript lines of the match, when they are clear ([e3bafd9](https://github.com/alperu/soundsuite/commit/e3bafd9def4c0dd6722807e11a2287aa9a87c45e))
* **scan:** ocrTolerant finds a phrase that differs only in OCR spacing ([0b3e504](https://github.com/alperu/soundsuite/commit/0b3e504682d5b87f9838485fd8e2e3c967994f7f))
* **scan:** return only the row fields a caller asks for ([529ddd1](https://github.com/alperu/soundsuite/commit/529ddd1dafeb23725a8840cf627c5e4a93dde031))
* **scan:** send many phrases, and get an answer for each ([b0dd6cd](https://github.com/alperu/soundsuite/commit/b0dd6cd6ca3350d02d95edae9dd2e7a1e6190237))
* **search:** find who filed a document and when (task 80) ([c085702](https://github.com/alperu/soundsuite/commit/c0857026faabbd75f3d81f141b37ac79d7cc8367))
* **tags:** one "Filed by" slot on every filing type ([4919dc7](https://github.com/alperu/soundsuite/commit/4919dc7728af18a11d08c4bcc48ff66a79f93e89))
* **tags:** propose "Filed by", and let the user choose the person (task 78) ([be21f9b](https://github.com/alperu/soundsuite/commit/be21f9b3992a0b8227a36f68c29524d718edb60b))
* **tags:** read the filed date on the pages where it is (task 77) ([9312cb0](https://github.com/alperu/soundsuite/commit/9312cb030619f50cd6333c6285b76b784b215f3a))
* **tags:** show a status for every tag in the case (task 76) ([1b95624](https://github.com/alperu/soundsuite/commit/1b95624fb051abfd6fc5f1ec50e8239edba4928f))


### Bug Fixes

* **api:** put the access check on every search route ([2eb70cd](https://github.com/alperu/soundsuite/commit/2eb70cdbbedd65df8143fc5e37c2b93c7b67fef5))
* **citations:** a comment in the PDF is not the text of the page ([4fd8e81](https://github.com/alperu/soundsuite/commit/4fd8e81be722a71b6d84039fcceb30c38a188add))
* **citations:** build the citation input in one place ([7717a6e](https://github.com/alperu/soundsuite/commit/7717a6eb8194ed99e8b0c23ee3048fabcfa9b9c0))
* **citations:** keep a real line 1 on page 1 ([831379a](https://github.com/alperu/soundsuite/commit/831379a0a297186a6583a6c653ce8e07981926b9))
* **filings:** a change of type loses no date (task 82) ([0eb48e7](https://github.com/alperu/soundsuite/commit/0eb48e7e68075d1ed5020bbed3ec336524ede060))
* **filings:** a filing takes the filed date its new row has (task 82) ([ec8576b](https://github.com/alperu/soundsuite/commit/ec8576b5c9cc47a7f689891557867ee56c2bd71a))
* **filings:** keep the tags when a filing changes type (task 82) ([65d840d](https://github.com/alperu/soundsuite/commit/65d840d6c06b00d3b5e955b89cf1af22beb7401b))
* **ingestion:** a letterhead adds no exhibit row on every page ([6bc2271](https://github.com/alperu/soundsuite/commit/6bc227106100f7471adf885abb3b89eecdc729e9))
* **ingestion:** index a repeated exhibit image on every page that shows it ([49b1577](https://github.com/alperu/soundsuite/commit/49b15773cff69d0fd9db629c67309bfdb607547d))
* **ingestion:** keep the OCR text of a page with a thin text layer ([cdd983b](https://github.com/alperu/soundsuite/commit/cdd983bcc47af22381dc0a865ca1e7e1d620733b))
* **ingestion:** keep unused headings and the middle of long figures ([50e20a9](https://github.com/alperu/soundsuite/commit/50e20a987abd89fcdc9c373d8a58b08873f4ffe9))
* **ingestion:** lose no word when a page keeps its OCR text ([618ea1c](https://github.com/alperu/soundsuite/commit/618ea1c121c5bc32416aaef6e1010ab4f247d4dd))
* **ingestion:** page OCR sends an image that pages share once ([31a02ec](https://github.com/alperu/soundsuite/commit/31a02ec6d2bb6075a7f9c4e912af2eba74356aac))
* **ocr:** a failed backup after a cut answer does not fail the document ([33d397d](https://github.com/alperu/soundsuite/commit/33d397de50d8c25b163a686cf532b6ca3d75e2a1))
* **ocr:** never trade a longer cut text for a shorter answer, and keep old rows when a repair reads nothing ([a73c997](https://github.com/alperu/soundsuite/commit/a73c99798f31a811d05be27be388b7c9ec78d3ea))
* **ocr:** read a page again when the OCR server stops in the middle of it ([4476f1a](https://github.com/alperu/soundsuite/commit/4476f1a12b6c4a35ffbe3e54aa7391859eac3ac4))
* **ocr:** read the whole page, and index OCR text beside an unreadable text layer ([64c11c0](https://github.com/alperu/soundsuite/commit/64c11c01c185beb49426ce34385476cd4ea5e3c8))
* **repair:** a lost first chunk stays visible when page 1 is repaired ([bd5b391](https://github.com/alperu/soundsuite/commit/bd5b391ca1939c5fa711a8e2f8ae4da11fa9926d))
* **repair:** a page repair keeps exhibit rows and the draft mark ([52622f0](https://github.com/alperu/soundsuite/commit/52622f073451d3061074c28de9707e73b9c8b8da))
* **repair:** a page repair keeps the chunk numbers of the document in order ([7558f60](https://github.com/alperu/soundsuite/commit/7558f607c06ffb284f3b6dfeb5e83c9c533fb7dc))
* **repair:** do not read all images when no repaired page can have an exhibit ([b5e883a](https://github.com/alperu/soundsuite/commit/b5e883a79de33a641d7e6c6b1d1a5fea7e65ab3c))
* **repair:** index an exhibit image once when page OCR reads it too ([b4f6457](https://github.com/alperu/soundsuite/commit/b4f64576503b88942fb5a319abb87360c73ee287))
* **repair:** keep the page row of a scan that is in no exhibit ([08348c1](https://github.com/alperu/soundsuite/commit/08348c1bc87e86d140046d34a695f47d90afc31f))
* **repair:** keep the printed lines of a Reporter's Record, and draw a page when its picture gives only a few words ([1a415ff](https://github.com/alperu/soundsuite/commit/1a415ffd82a5a13a75aaa3c4fce931d5a845e6a0))
* **rlm:** name this master by the URL each sidecar knows it by ([a70833e](https://github.com/alperu/soundsuite/commit/a70833ed5afc62837e7af09d3e3daa1720716a87))
* **scan:** a cursor belongs to one query ([bd2ae4b](https://github.com/alperu/soundsuite/commit/bd2ae4bd0ab1f390dc100fe32aa159e3c7fd94a5))
* **scan:** a scan that read nothing proves nothing ([9a856fb](https://github.com/alperu/soundsuite/commit/9a856fba3a5cbaeff90592d1c9306f1ca29b68ca))
* **scan:** a tab or a line end in a plain phrase matches a space ([139e728](https://github.com/alperu/soundsuite/commit/139e728af9fe34775edcce7c1ef0d847ea8004f8))
* **scan:** claim no proof when chunks were not read or not indexed ([f882842](https://github.com/alperu/soundsuite/commit/f8828424c9b02753025701ddace12feac58eb2e9))
* **scan:** do not call a word proven absent when the document writes it with accents ([c80c477](https://github.com/alperu/soundsuite/commit/c80c477b2d46e4785ce29e1a81a5754a05aea5b5))
* **scan:** do not call a word proven absent when the index cannot find it ([318e3c0](https://github.com/alperu/soundsuite/commit/318e3c082b44bd6f94f2d76d85b0c113d37885d7))
* **scan:** keep the index figures of each profile apart ([c5d8a22](https://github.com/alperu/soundsuite/commit/c5d8a22d8d728707451a6ea68c4f024df3d3242e))
* **scan:** poolCapped is false when a full scan took over ([03b62b4](https://github.com/alperu/soundsuite/commit/03b62b42046ab25f115b9757f5af9924d68d734b))
* **scan:** say if a match is in the page text or in the added line ([72ceaa4](https://github.com/alperu/soundsuite/commit/72ceaa43346130a63fc043c65a696090c1021b09))
* **scan:** say that an absent phrase can still run over a chunk or page break ([f86568e](https://github.com/alperu/soundsuite/commit/f86568e61b345114da65da204e8e0e677193a629))
* **search:** a filter clause cannot leave its case or its draft status ([d4134fe](https://github.com/alperu/soundsuite/commit/d4134fe421aef9544ec23edcda88386a59de507a))
* **tags:** a check and its proposal show the same stored value ([07829f0](https://github.com/alperu/soundsuite/commit/07829f0828633d387e4d66127d6b49bed73259b8))
* **tags:** keep one filed date, and do not propose a value that is stored ([4768ca8](https://github.com/alperu/soundsuite/commit/4768ca87177fbc243378378411583d8b5e73c440))
* **tags:** tag-fill and undo keep a value that changed since ([947325e](https://github.com/alperu/soundsuite/commit/947325e68b6f05496dc9ffa3ebf48b4b66211541))
* **tags:** tag-fill and undo never link a person who is gone (task 75) ([dda9222](https://github.com/alperu/soundsuite/commit/dda92223045a3976515fef63cb7b323d8decb37b))
* **tags:** text that is not a date does not empty the filed date (task 72) ([c68c8e3](https://github.com/alperu/soundsuite/commit/c68c8e353f06d2344666dc45dd99314e8358c6a8))
* **tags:** the button on a file row shows its proposals for review ([716b9ae](https://github.com/alperu/soundsuite/commit/716b9aebf69bfd09578f2a0031ad15df6398cc77))
* **tags:** the tag panel saves only what the user changed ([20fb02d](https://github.com/alperu/soundsuite/commit/20fb02d66889efe883a40038b6ca870707798c93))
* **tags:** undo puts back a link in the old form of an id (task 75) ([19c3e34](https://github.com/alperu/soundsuite/commit/19c3e346d952f1145dcc1a335bcf10ab8bb52bf2))
* **vector:** read the current table, and keep the keyword index up to date ([51db77a](https://github.com/alperu/soundsuite/commit/51db77ab08975924ea43825f59fc45704e8c07fc))
* **vector:** update the keyword index after the admin backfills ([1720b52](https://github.com/alperu/soundsuite/commit/1720b52048f05ed5d6dbb405ce912e3757cde57f))
* **verify:** a part of a number is not an exact quotation ([c5ed2d2](https://github.com/alperu/soundsuite/commit/c5ed2d26b1e3fdb81f30918918b6fd0f0862fa23))
* **verify:** do not use a chunk whose comments cannot be told from the page ([caa47cf](https://github.com/alperu/soundsuite/commit/caa47cf55526b45797995b34d91687901c024744))

## [1.6.0](https://github.com/alperu/soundsuite/compare/v1.5.0...v1.6.0) (2026-12-15)


### Features

* **ingestion:** PDFium (`@hyzyla/pdfium`, WASM, in a worker-thread pool) replaces pdfdown for first-pass PDF text and images; pages with little text still fall back to pdfjs per page. Reads every page of six problem documents (task 61-03) ([91248eb](https://github.com/alperu/soundsuite/commit/91248ebf))
* **embeddings:** OpenRouter is an embedding provider choice on the admin page ([98c68e9](https://github.com/alperu/soundsuite/commit/98c68e9d))


### Bug Fixes

* **ocr:** a page where the OCR model loops ("token repeat limit reached", or a repetition loop in the output) no longer fails its whole document. It goes to two backups (the image at 60 % width, then `repeat_penalty` 1.3); a page that still loops gets no text, like any other quality-gate rejection. The OCR cache no longer keeps rejected pages ([6d6ffb9](https://github.com/alperu/soundsuite/commit/6d6ffb9a))
* **logger:** a details object passed as the error no longer prints `[object Object]`; FleetRouter `/acquire` and `/release` failures now show their cause ([5d0091a](https://github.com/alperu/soundsuite/commit/5d0091a2))
* **sidecar:** 2.7.13, released through sidecarmaster: a stale HTTP fallback no longer clears a live WebSocket's heartbeat, and commands that arrive over HTTP always post their result ([fbc84d7](https://github.com/alperu/soundsuite/commit/fbc84d74))
* **vector:** refuse embeddings whose width differs from the vector column ([b24ed23](https://github.com/alperu/soundsuite/commit/b24ed235))
* **ingestion:** load the pdfjs legacy build on the server ([f41ed10](https://github.com/alperu/soundsuite/commit/f41ed10c))
* **docker:** ship pdftoppm and the pdfjs worker in the runtime image; PDF smoke test at build time ([6380bd7](https://github.com/alperu/soundsuite/commit/6380bd70), [9c0362d](https://github.com/alperu/soundsuite/commit/9c0362d9))
* **ingestion:** cap pdfdown's rayon thread pool ([09b6b90](https://github.com/alperu/soundsuite/commit/09b6b902))
* **deploy:** cap the basws42 app container at 16 CPUs / 24 GB and limit native thread pools ([d7d6cb4](https://github.com/alperu/soundsuite/commit/d7d6cb45))
* **embeddings:** stale-model banner under cloud-only embedding routing ([d32c757](https://github.com/alperu/soundsuite/commit/d32c7577))

## [1.5.0](https://github.com/alperu/soundsuite/compare/v1.4.1...v1.5.0) (2026-11-20)


### Features

* **sidecar:** group sidecar containers in Docker Desktop with compose labels ([f8dfac3](https://github.com/alperu/soundsuite/commit/f8dfac3926976b48bb7608f0b49da682ad8b77aa))


### Bug Fixes

* **sidecar:** a NetBird restart with the same IP keeps sockets already on the tunnel ([2e69ccd](https://github.com/alperu/soundsuite/commit/2e69ccd65e658fddb7f0f4d1184bea78fdff615c))
* **sidecar:** launcher project-name check matches the TypeScript rule ([34c58bf](https://github.com/alperu/soundsuite/commit/34c58bfa6792b65386353105aaaf2be0795cd17a))
* **sidecar:** the orphan sweep never stops the NetBird and Caddy companions ([409b190](https://github.com/alperu/soundsuite/commit/409b190270c97e4f9bf43ebf6290ce74845e5ecb))

## [1.4.1](https://github.com/alperu/soundsuite/compare/v1.4.0...v1.4.1) (2026-09-19)

> Requested as "Sound Suite 1.4.01". Semantic versioning has no leading zeros, so the tag and
> `package.json` carry **1.4.1**; read "1.4.01" and "1.4.1" as the same release.

### Release Notes

Two days, 23 commits, 123 files, +9,742 / −851 lines, 11 new test suites. Three themes:
**profiles** (several isolated data sets in one install, switchable from the sidebar and over
MCP), **Haystack vendor ops + model-driven ETL** (the case graph and the ingestion pipeline are
now callable by an AI client through a catalogued, gated op surface, with a dashboard page that
lets a model read a folder of PDFs and propose the whole mapping), and **resilience of the
service layer** under profile switches and dev-server reloads.

#### Profiles — one active data set per install (`docs/tasks/54-profiles.md`)

* **Layout.** `data/<name>/` holds a profile: `profile.json`, `sound-suite.db`, `lancedb/`,
  `chat/`, `chat-attachments/`, `ocr-captures/`, `backups/`. `data/profiles.json` names the
  active one. Profiles are **discovered from disk**, never listed in code; `SS_PROFILE` forces one
  at boot, `SS_DATA_ROOT` relocates `data/`.
* **Runtime.** `prisma` and the Kysely `db` are proxies over per-profile clients — 119 importers
  unchanged. `lancedbPath()` replaces every `process.env.LANCEDB_PATH || './data/lancedb'`
  (27 sites). Chat history, attachments, OCR captures and backups resolve per profile at call time.
* **Switching** is process-wide (design A, chosen over per-session state for debuggability):
  registry → stop watcher / parsing workers / scanner daemon → release DB clients → rebuild the
  MCP tool registry → restart. Measured 45 ms – 3 s. In-flight parses are re-queued by the
  boot-time orphan recovery.
* **Sidebar.** A profile dropdown above **Cases** (name · case count), "＋ New profile…" inline
  with "copy settings from", and an **edit button** opening a panel: display name, description,
  folder rename (non-active only), delete (non-active only, never the last one). Delete **moves**
  the folder to `data/.trash/<name>-<timestamp>`; nothing empties it automatically
  (`docs/tasks/55-profile-crud.md`).
* **API.** `GET/POST /api/profiles`, `GET/POST /api/profiles/active`,
  `GET/PATCH/DELETE /api/profiles/[name]`. New profiles clone the **schema** of the active
  profile's SQLite (`sqlite_master` DDL + the `_prisma_migrations` ledger, no rows) — the Prisma
  CLI is unreliable on an empty file (`db push` trips on the JSON `@default("{}")` DDL,
  `migrate deploy` on a data-dependent migration).
* **MCP.** `profile_list` (every profile, active flag, cases in each) and `profile_use(name)`.
  **Every** tool result carries `profile`; `/api/mcp/execute` and the `:3001` server also send
  `x-ss-profile`. An optional `expectProfile` param on **any** tool refuses the call with
  `PROFILE_MISMATCH` (HTTP 409) when it names a profile other than the active one — a guard, not
  a router.
* **Machine state is shared** (`docs/tasks/56-system-db.md`). `HostRoleAssignment`,
  `HostProvisioning`, `SidecarCommand`, `AdminUser`, `McpSession`, `ModelDownload` route to
  `data/system.db`, created on first use and seeded from every profile with `INSERT OR IGNORE`.
  Redis is **not** partitioned: cached case keys are UUID-rooted and never collide, and fleet
  state must be global. `/api/health` now leads with a `profile` block (active, legacy flag,
  available profiles, sqlite / lancedb / system paths).
* **Scripts.** `scripts/profiles-migrate.mjs <name>` moves the pre-profiles layout into
  `data/<name>/` by rename (refuses while :3000/:3001 listen or the WAL is non-empty) and repoints
  `.env`. `scripts/manage.mjs` and `prisma.config.ts` resolve the active profile
  (`--profile <name>` / `SS_PROFILE`), so `db:migrate`, `db:backup`, `db:restore` target it.
* **Legacy mode.** A checkout with no profile directory runs exactly as before under the
  synthetic name `legacy`; the dropdown is disabled and says to run the migration.

#### Haystack vendor ops and the MCP bridge (`docs/tasks/53-haystack-etl-ops-and-auto-ingest.md`)

Implements phases 1–3 of `docs/PLAN-haystack-mcp-agentic-etl.md`.

* **One catalogue, three surfaces.** `src/lib/haystack/ops/catalogue.ts` describes each `ss*` op
  (params, doc, exposure). The Haystack HTTP `ops` grid now emits `params`, `doc` and
  `ssExposure` per row; the HTTP adapter coerces query/body params against it; the MCP bridge
  (`mcp/tools/haystack-ops.ts`) generates one tool per op, named as the op.
* **Read ops** (both MCP profiles): `ssScopeGraph` (summary per case or one case drilled to
  filings, with a real `unconnected` count), `ssWorklist` (filings whose **defining** link is
  empty, with the deterministic suggestion and its reasons — the same selection the browser
  workbench uses, lifted to `src/lib/scope/worklist.ts`), `ssFolderSurvey` (disk vs database by
  path then SHA-256: known / moved / new / orphaned / ignored, nested-case detection),
  `ssIngestStatus` (per-case status counts; `DISCOVERED` named separately from `INDEXED`),
  `ssReadCase` (meta = whole-case truth, rows = documents).
* **Write ops** (routed only, `dryRun` defaults to true): `ssCaseEnsure`,
  `ssPromoteDiscovered`, `ssRequeueErrored`, `ssAutoIngestApply`. A `dryRun: false` from MCP or
  the bearer-key HTTP API is refused unless the server runs with **`SS_HAYSTACK_WRITE=1`**; the
  same-origin dashboard proxy is exempt — the person at the keyboard is the review gate. The
  standard `commit` op is deliberately **not** bridged.
* Every `ss*` grid's meta carries `profile`.

#### Model-driven auto-ingestion (Haystack ETL)

* **`ssAutoIngestPlan(path)`** walks a folder, reads the **first two pages** of each PDF, and asks
  OpenRouter (default `deepseek/deepseek-v4.1-flash`) for: the case identity from the caption
  (cause number, court, parties, evidence quote; disagreement between sampled files is
  **reported, never resolved**); per file **what / who / when** — canonical filing type, clean
  title, which side filed it and who signed, `filedOn` from the **clerk's file stamp only**
  (`stampEvidence` verbatim; a signature date is never a filing date), `signedOn` separately,
  confidence, evidence, and which motion a response / reply / order answers; a target subfolder
  per file. The regex detector runs beside the model so disagreements are visible. Writes nothing.
* **`ssAutoIngestApply(plan)`** never re-runs the model. Idempotent steps: Case found by path or
  created via `commitEntity` (with `ssProvenance`); optional move into per-kind subfolders with the
  Document row re-pathed **before** the watcher sees the rename; Filing found by slug or created;
  entity row through `ensure-filing` (never a raw create); `filedOn` / `signedOn` as real spec
  tags and `filedBy` / `author` / `stampEvidence` under one namespaced `ssEtl` tag; Document
  attached by hash and `DISCOVERED → QUEUED`; `respondingTo` / `replyingTo` / `resolves` /
  `motionRef` links only where the target resolved in this run.
* **Pages.** `/haystack-management` is the rete block view on its Editor tab (what the nav entry
  always reached); `/haystack-management/etl` is the ETL panel (path → plan → editable review
  table → dry run → armed apply); `/haystack-management/ops` lists cases with real unconnected
  counts and the live op catalogue. Nav gained **Haystack ETL** under **Haystack Management**,
  same typography and icon column as every other entry.
* **Skill.** `skills/soundsuite-etl/SKILL.md` — the ETL procedure for Claude Desktop: survey,
  plan, review honestly, apply twice, ingest, work the judgment queue, stop conditions, privacy.

#### Case management

* Three columns — **Cases | Filings | content** — with two draggable splitters. Widths and the
  **last case / filing selection** persist in IndexedDB (`caseManagement.layout`,
  `caseManagement.lastSelection`); opening bare `/case-management` restores the last selection
  when that case still exists. The old `localStorage` sidebar width is read once as a fallback.

#### Service layer

* **Survives dev HMR and profile switches.** `worker-init` state and the `ServicesManager`
  singleton live on `globalThis`; the file watcher is **always registered** (starts chokidar on
  the first `addPath`, so a fresh profile discovers its first case); `/api/health` self-heals by
  kicking the one start path when nothing is registered.
* **RLM sandbox failover** (`stream-rlm`): a network failure or 5xx on one sandbox host now
  excludes it and re-resolves the next healthy host instead of skipping RLM for the whole run;
  4xx (409 master identity, 400, 413) still does not fail over.

#### Documentation, specs, tooling

* `docs/SPEC-saas-hosted-multi-tenant.md` revised: **OCR on the customer's OpenRouter key**
  (§2.5, prerequisites P9–P11), a **shared `ss-rlm-sandbox` pool** warm for every tenant's data
  calls (§3.6, Phase 2b), the profiles note (§1.2); totals ~48 → ~60 days.
* `docs/PLAN-haystack-mcp-agentic-etl.md` status updated; tasks 53–56 written.
* `CLAUDE.md` split into a lean per-session file, `AGENTS.md` and path-scoped rules
  (`.claude/rules/`: sidecar release, testing, marketing website); marketing deploy landmines
  recorded; terse-output rule added.
* `ast-grep` project config (`sgconfig.yml`, `.ast-grep/rules`) with custom Fantom / Axon /
  Xeto / trio tree-sitter languages.
* Sidecar **2.4.15** — two internal network references removed from published text; no code path
  change.

#### Upgrade notes

1. Stop the dashboard, then `node scripts/profiles-migrate.mjs <name> --display "<Name>"`
   (`--dry-run` first). It renames `prisma/data/sound-suite.db`, `data/lancedb`, `data/chat`,
   `data/chat-attachments`, `data/ocr-captures` into `data/<name>/` and rewrites `.env`.
   Without it the install runs in legacy mode, unchanged.
2. `data/system.db` appears on first use; nothing to do.
3. Agent writes through the Haystack ops need `SS_HAYSTACK_WRITE=1` on the server. Dashboard
   applies do not.
4. `LANCEDB_PATH`, `DATABASE_URL` in `.env` are now fallbacks for shell scripts only; the running
   app follows `data/profiles.json`.

#### Known issues

* `src/services/__tests__/file-watcher.test.ts` fails 9/9 before and after this release
  (constructs a bare `PrismaClient()` without the Prisma 7 driver adapter).
* Five pre-existing `tsc` errors (`case-management/[caseNumber]/page.tsx`, extended-client
  assignability in `worker-init.ts` / `get-tool-registry.ts`) are unchanged.
* `Config` is per profile by design but also carries machine-ish keys (Ollama host, OpenRouter
  key, worker counts); they are copied at profile creation and drift afterwards.
* Background parsing runs only for the active profile.

### Features

* **profiles:** one active data set per install, sidebar switcher, MCP `profile_list` / `profile_use`, `expectProfile` guard, profile stamp on every result ([efe20d6](https://github.com/alperu/soundsuite/commit/efe20d69))
* **profiles:** edit / rename / delete from the sidebar; `PATCH` / `DELETE /api/profiles/[name]` ([8e93755](https://github.com/alperu/soundsuite/commit/8e937552))
* **profiles:** machine state in shared `data/system.db`; Redis no longer profile-prefixed ([799612f](https://github.com/alperu/soundsuite/commit/799612f2))
* **haystack:** vendor op catalogue, HTTP adapter, MCP bridge, model-driven auto-ingestion, lifted worklist, Haystack Management + ETL pages, ETL skill ([21e2ecd](https://github.com/alperu/soundsuite/commit/21e2ecd9))
* **haystack:** Management restores the rete block view; catalogue moves to `/haystack-management/ops` ([f638763](https://github.com/alperu/soundsuite/commit/f6387631))
* **case-management:** three columns with two splitters; widths and last selection in IndexedDB ([d4c18b7](https://github.com/alperu/soundsuite/commit/d4c18b75))
* **health:** report the active profile first ([6727565](https://github.com/alperu/soundsuite/commit/6727565b))
* **rlm:** fail over to the next sandbox host instead of ending the run ([35a3be3](https://github.com/alperu/soundsuite/commit/35a3be34))

### Bug Fixes

* services survive dev HMR and profile switches; watcher always registered; `/api/health` self-heals ([411f812](https://github.com/alperu/soundsuite/commit/411f812d))
* nav: Haystack ETL entry aligned with sibling links ([b040aaa](https://github.com/alperu/soundsuite/commit/b040aaa9))

### Documentation

* SaaS spec: OCR on the customer's key, shared sandbox pool, profiles note ([6a59fde](https://github.com/alperu/soundsuite/commit/6a59fdeb))
* CLAUDE.md split into per-session file + AGENTS.md + path-scoped rules; deploy landmines; ast-grep config ([83814b7](https://github.com/alperu/soundsuite/commit/83814b71), [873b267](https://github.com/alperu/soundsuite/commit/873b2677), [feedf13](https://github.com/alperu/soundsuite/commit/feedf13c))
* Sidecar 2.4.15 — remove two internal network references ([42a9f04](https://github.com/alperu/soundsuite/commit/42a9f04b))

## [1.4.0](https://github.com/alperu/soundsuite/compare/v1.3.6...v1.4.0) (2026-09-17)


### Features

* **mcp:** close v5 residual gaps; wire the outline model to admin config ([931ae89](https://github.com/alperu/soundsuite/commit/931ae891ccd85d2d1f2f5990a42893996f3fd377))
* **mcp:** guard the API surface, add discovery tools, make scan a real regex ([7d148b3](https://github.com/alperu/soundsuite/commit/7d148b398898722760594814407c0661843ef113))
* **mcp:** make local evidence citable and bounded (v4 fixes) ([c4cee6f](https://github.com/alperu/soundsuite/commit/c4cee6fa83eaea466d333cdfbe46e9a86e9cba94))
* **mcp:** split the MCP surface into local (evidence) and routed (LLM router) profiles ([59a9236](https://github.com/alperu/soundsuite/commit/59a92365fa04f093184bdb50bb4a32b3f390ac07))
* **search:** draft-record guard + v3 MCP follow-up fixes ([0cb5dd8](https://github.com/alperu/soundsuite/commit/0cb5dd8f4ce28d78fa1842664485a34128d5f0da))


### Bug Fixes

* a fully-stale fleet reported a role unavailable instead of unknown ([4fa2f5b](https://github.com/alperu/soundsuite/commit/4fa2f5bd40619218159a85635f82b8e5561362e2))
* **mcp:** assertCasesExist fails loudly when it cannot validate ([e581586](https://github.com/alperu/soundsuite/commit/e5815863887fd6591c33a19e288c5a9ac3fe80c7))
* **mcp:** citation parity under caseIds ([af0986d](https://github.com/alperu/soundsuite/commit/af0986db1350fa9e6fe74520ec76e7f99c8a863c))
* **mcp:** multi-case scoping, parameter typing, and no ORM leaks on the search tools ([d838531](https://github.com/alperu/soundsuite/commit/d8385310e33df1a6fb94f3bf877015ef899ab4ac))
* **mcp:** scan_for_pattern recall soundness — branch coverage and honest exhaustion ([1ee0a4f](https://github.com/alperu/soundsuite/commit/1ee0a4ff3c243331cd787eaedc465f7ae7223e62))

## [1.3.6](https://github.com/alperu/soundsuite/compare/v1.3.5...v1.3.6) (2026-09-03)


### Features

* **search:** always-visible delete on selected preset with confirm dialog ([47e09db](https://github.com/alperu/soundsuite/commit/47e09db3a1fd6c8dbd0c70c2e55469d9f145e85f))


### Miscellaneous Chores

* pin next release ([8708d99](https://github.com/alperu/soundsuite/commit/8708d99b88397789b120402da30ca5b12edfe1a2))

## [1.3.5](https://github.com/alperu/soundsuite/compare/v1.3.4...v1.3.5) (2026-09-03)


### Features

* **ai:** add Claude Fable 5.1 to the Anthropic model catalog with adaptive-effort support ([0e907b7](https://github.com/alperu/soundsuite/commit/0e907b71ff1b195cb40b14b59fa8a4490ea31706))


### Miscellaneous Chores

* pin next release ([54b70a6](https://github.com/alperu/soundsuite/commit/54b70a60360b3b90d0ea0f7a321e20ce3e515475))

## [1.3.4](https://github.com/alperu/soundsuite/compare/v1.3.3...v1.3.4) (2026-08-31)


### Release Notes

* **Cloudflare Tunnel integration (untested):** the plumbing is in place — an admin Cloudflare tab stores the tunnel domain/credentials (secrets masked), probes cloudflared/metrics/public reachability, and generates a locked-down `config.yml` — but the integration has **not been end-to-end tested against a live tunnel yet**.
* **OAuth for remote MCP (Claude Desktop):** the generated tunnel config exposes only `/api/mcp` and the OAuth discovery path (`/.well-known/oauth-protected-resource`), so Claude Desktop can connect to Sound Suite as a remote MCP server with `MCP_AUTH_MODE=oauth` — no port forwarding, TLS at the Cloudflare edge.


### Features

* **admin:** log-off button moved to left nav sidebar below Docs link (single instance, session-aware) ([f1bfde8](https://github.com/alperu/soundsuite/commit/f1bfde88dcd7193e1947445ede7e28063cd382cf))
* **admin:** move log-off button below docs panel; hide sidebar on standalone login page ([7529a9f](https://github.com/alperu/soundsuite/commit/7529a9fa5f3e6a01e1c0d39bd2c1d103ad9e8533))
* **admin:** show logged-in username above log-off button in sidebar ([2fedb2f](https://github.com/alperu/soundsuite/commit/2fedb2fb216d0e7e4254092b6d35f5be0c024d70))
* **admin:** Users, Sessions, and Cloudflare tabs with cookie-based admin login ([8a0e05d](https://github.com/alperu/soundsuite/commit/8a0e05ded19104d3c3a21bccd9c06ab19732331a))


### Bug Fixes

* **scope:** multi-ref hub press opens the per-link menu instead of grabbing blind ([b622f4f](https://github.com/alperu/soundsuite/commit/b622f4fcd539f0e6efe4101a7823bb08b6dd5bcf))


### Performance Improvements

* **mcp:** cap query_case_knowledge rerank pool (115s→~5s), add phase timing + dev HMR registry rebuild; add MCP improvements report ([8fc8da6](https://github.com/alperu/soundsuite/commit/8fc8da6272dbf48e40a14e115b9b880f42b46bae))


### Miscellaneous Chores

* pin next release ([422c62e](https://github.com/alperu/soundsuite/commit/422c62ec7b4a51d7961b929ecd253bdcd5172552))

## [1.3.3](https://github.com/alperu/soundsuite/compare/v1.3.2...v1.3.3) (2026-08-20)


### Features

* **scope:** dedicated linkTo lane — target-first drags work on occupied hubs ([79ecb17](https://github.com/alperu/soundsuite/commit/79ecb1703681b414a3550ba2b85f237b162e3335))
* **scope:** full motion names + every writable slot visible when empty ([fde91a6](https://github.com/alperu/soundsuite/commit/fde91a623cba6309094cdafb958b888bdea9544d))
* **scope:** orderRef edges render + hub gains a safe press row ([319f8bf](https://github.com/alperu/soundsuite/commit/319f8bf8d0c12a58fe3f44c002b80aa743ea2a7e))


### Bug Fixes

* **scope:** orders expose a writable motionRef input on both surfaces ([581f880](https://github.com/alperu/soundsuite/commit/581f8804416f5401c32a365e4ab8ba479966bdd0))
* **scope:** records kinds offer only caseRef; held orderRef renders; aimed drags never write a different fact ([69f5619](https://github.com/alperu/soundsuite/commit/69f5619c7129f8be984f7a1901e8c6cee9d2c3e8))
* **scope:** slot rows arm link drags + atomic entity-row materialisation ([8cfa408](https://github.com/alperu/soundsuite/commit/8cfa408a3b5a4003f188dda94b0e56ea301a42e6))
* **scope:** whole block is a drop target — drag-to-link no longer requires hitting a 7px socket ([06d0338](https://github.com/alperu/soundsuite/commit/06d0338e109a7a35bbaa3491465a5afe97f4b0a9))


### Miscellaneous Chores

* pin next release ([4ccac47](https://github.com/alperu/soundsuite/commit/4ccac4732496bd1a0b68f65740851a854256351d))

## [1.3.2](https://github.com/alperu/soundsuite/compare/v1.3.1...v1.3.2) (2026-08-14)


### Features

* **scope+test:** containment fan router, test-infra archaeology paid down ([ad8a340](https://github.com/alperu/soundsuite/commit/ad8a3407ab3e41f132f24440e711dae678e0293b))
* **scope:** complete linking UX — badges, menus, picker, pairing workbench ([2898798](https://github.com/alperu/soundsuite/commit/2898798384d5087ae10f4bc60daa8ac3294f4657))
* **scope:** Haystack Block View — visual scope editor, entity linking, and search-scope override ([dbadca4](https://github.com/alperu/soundsuite/commit/dbadca4b27da18c39e2580c617b672fcbe0512ed))
* **scope:** selection-persistent edges, attachment→order links, Haystack Management nav ([e1ca5fd](https://github.com/alperu/soundsuite/commit/e1ca5fdebb03d6e73668a1cbbc2e23803ae4d512))
* **scope:** zoom-compensated slot labels + layout polish ([4affaaf](https://github.com/alperu/soundsuite/commit/4affaaf6a975177eb2b823bbd5de7e54bca27eda))


### Bug Fixes

* **scope:** edge-to-circle alignment corpus-wide, show-all includes containment, pin-until-hide links ([02d7e0f](https://github.com/alperu/soundsuite/commit/02d7e0f2500cd27397d95c369f99dddecebb5f5c))
* **scope:** real clicks select blocks, ref edges route through channels, panel opens the entity's own row ([7caacf6](https://github.com/alperu/soundsuite/commit/7caacf62356a44d7fc4ebf609aa053206cbd0f0e))


### Miscellaneous Chores

* sync release-please manifest to v1.3.1, pin next release ([df528b9](https://github.com/alperu/soundsuite/commit/df528b9d0ee37c210cfece5a1d67f0bb830c0d34))

## [1.3.1](https://github.com/alperu/soundsuite/compare/v1.3.0...v1.3.1) (2026-08-12)

### Features

* **search:** server-persisted search presets — SearchPreset table + /api/search/presets CRUD, one-time IndexedDB migration, preset dropdown right-aligned in the top bar ([6edfa6e](https://github.com/alperu/soundsuite/commit/6edfa6e))
* **search:** deep-search research trace streams into a collapsible Thoughts panel (plain-text rendering, auto-open while streaming) and persists on the turn for history replay ([6edfa6e](https://github.com/alperu/soundsuite/commit/6edfa6e))
* **ai:** per-model capability registry (effort tiers + request-param routing, output-token param, temperature tolerance, thinking applicability) driving the draft panel, MCP ai-helper, and summarizer; model list refresh with Gemini in the provider fallback order ([57278b0](https://github.com/alperu/soundsuite/commit/57278b0))
* **ai:** prompt caching — cacheTtl setting (default 1h) for deep search ([9df1f04](https://github.com/alperu/soundsuite/commit/9df1f04))


### Bug Fixes

* **search:** synthesis no longer leaks raw retrieved evidence into the answer — closing instruction after the excerpt block, 24K shared history cap, preamble splitter safety net, and a clear error instead of a context dump when synthesis produces nothing ([6edfa6e](https://github.com/alperu/soundsuite/commit/6edfa6e))
* **search:** module-scoped chat session id — conversations survive the Deep/Compare route-segment remount ([9ab4a37](https://github.com/alperu/soundsuite/commit/9ab4a37))
* **search:** history sessions keep source provenance across save/reload ([95f8ce5](https://github.com/alperu/soundsuite/commit/95f8ce5))
* **search:** per-token thoughts accumulation was O(N²); now a single accumulating string ([6edfa6e](https://github.com/alperu/soundsuite/commit/6edfa6e))

## [1.3.0](https://github.com/alperu/soundsuite/compare/v1.2.0...v1.3.0) (2026-08-10)

### Features

* **docparse:** hybrid structured document parsing — pdfjs block extraction (headings, paragraphs, tables, figures, page furniture) + OCR task escalation with OTSL table output, block-aware StructuredChunker, persisted page structure ([06ea50a](https://github.com/alperu/soundsuite/commit/06ea50a), [f556a4f](https://github.com/alperu/soundsuite/commit/f556a4f), [5efaa14](https://github.com/alperu/soundsuite/commit/5efaa14), [5ccd934](https://github.com/alperu/soundsuite/commit/5ccd934), [e66684b](https://github.com/alperu/soundsuite/commit/e66684b))
* **metaview:** Meta View structure inspector at /vectors/metaview — bounding-box overlays, RR speaker coloring + legend, figure-OCR overlay, stored-chunk view ([eb9de9a](https://github.com/alperu/soundsuite/commit/eb9de9a), [69a51f5](https://github.com/alperu/soundsuite/commit/69a51f5), [8ced971](https://github.com/alperu/soundsuite/commit/8ced971))
* **rr:** Reporter's Record transcript structure with line numbers — chunk text byte-identical, block-derived line stamping ([2aba21f](https://github.com/alperu/soundsuite/commit/2aba21f), [1cafb52](https://github.com/alperu/soundsuite/commit/1cafb52))
* **search:** structural metadata end-to-end — block type / heading path / speakers / table markdown columns, ranking boosts + structure hints, table markdown in synthesis, result breadcrumbs, MCP + operator-view parity ([1880d15](https://github.com/alperu/soundsuite/commit/1880d15), [2d35013](https://github.com/alperu/soundsuite/commit/2d35013), [0f388d7](https://github.com/alperu/soundsuite/commit/0f388d7), [9dd9073](https://github.com/alperu/soundsuite/commit/9dd9073))
* **readiness:** AI readiness scoring — v2 page-average model with integrity floor, per-page PageScore + per-chunk scores, blank-page classification, backfill endpoint, score surfaces on documents/vectors/pagereport ([aa874fe](https://github.com/alperu/soundsuite/commit/aa874fe), [6a6525f](https://github.com/alperu/soundsuite/commit/6a6525f))
* **ocr:** PaddleOCR-VL-1.6 vision model option with fixed-task prompts and model-aware fleet eligibility (Docker-only models excluded from Mac hosts at catalog, assignment, push, and routing layers) ([b450a5e](https://github.com/alperu/soundsuite/commit/b450a5e))
* **vectors:** URL-addressable tools (/vectors/{tool}/{filter}/{selection}), persisted per-tool settings, sortable headers, page-image viewer segment ([d2831d3](https://github.com/alperu/soundsuite/commit/d2831d3), [00061da](https://github.com/alperu/soundsuite/commit/00061da), [2d3c8ac](https://github.com/alperu/soundsuite/commit/2d3c8ac))
* **render:** pdftoppm-first page rendering with immutable browser caching and adjacent-page warming ([15c4355](https://github.com/alperu/soundsuite/commit/15c4355), [64b509d](https://github.com/alperu/soundsuite/commit/64b509d))


### Bug Fixes

* **ingestion:** garbled (CID) text layers are detected and force-OCR'd at ingest; image-less pages get a full-page render fallback instead of being skipped — repairs survive reprocessing ([ca2663b](https://github.com/alperu/soundsuite/commit/ca2663b))
* **ocr:** quality gate for observed garbage classes (repetition loops, unexpected script, LaTeX recitation, letter soup); run-together rejection is a character-ratio test with URL/email/path whitelisting instead of any-single-token ([04e43b4](https://github.com/alperu/soundsuite/commit/04e43b4), [d56a23b](https://github.com/alperu/soundsuite/commit/d56a23b))
* **embedding:** per-batch retry with exponential backoff, failed-host exclusion via fleet re-resolution, and a request timeout — one host disconnect no longer fails the document ([84d107d](https://github.com/alperu/soundsuite/commit/84d107d))
* **reindex:** targeted per-page extraction (whole-document pass eliminated), docparse structure parity, ink-verified blank classification, overall-progress display for batch repairs ([6a6525f](https://github.com/alperu/soundsuite/commit/6a6525f))
* **render:** CID-keyed font CMaps load correctly — pages with damaged embedded fonts no longer render body-less ([15c4355](https://github.com/alperu/soundsuite/commit/15c4355))
* **pipeline:** structure stage publishes live per-page progress with a heartbeat — long runs no longer display "Starting…" ([3316d8c](https://github.com/alperu/soundsuite/commit/3316d8c))
* **vectors:** pagereport re-syncs URL params on soft navigation (?status= filters apply without a fresh load) ([c7d2bc2](https://github.com/alperu/soundsuite/commit/c7d2bc2))
* **privacy:** repository rule + scrub — no case-identifying data in tracked files or commit messages; synthetic test fixtures ([dc829f5](https://github.com/alperu/soundsuite/commit/dc829f5), [fcf2103](https://github.com/alperu/soundsuite/commit/fcf2103))

## [1.2.0](https://github.com/alperu/soundsuite/compare/v1.1.0...v1.2.0) (2026-06-22)


### Features

* **gpu:** admin-configurable per-model GPU weight (--gpu-memory-utilization) ([de4a543](https://github.com/alperu/soundsuite/commit/de4a543ede0286ca168c10e8240ecad317378203))
* **gpu:** raise shipped reranker gpu-memory-utilization default 0.6 → 0.85 ([dd9ff36](https://github.com/alperu/soundsuite/commit/dd9ff368328db6ec9cda59e6a10815c068d158b2))
* **rerank:** operator-tunable interactive timeout + enforce-eager toggle ([41261b0](https://github.com/alperu/soundsuite/commit/41261b070c656f56897c514a9b1fc8033f814c63))
* **rerank:** pool-size setting + explicit reranker restart on container-arg change ([ed64f34](https://github.com/alperu/soundsuite/commit/ed64f34e5ec31779ec25229f9b727d315d89fc77))


### Bug Fixes

* **rerank:** always push reranker gpu-memory-utilization default (0.85) ([1dfc0d9](https://github.com/alperu/soundsuite/commit/1dfc0d9f6f490852db89357090df931730e503a9))

## [1.1.0](https://github.com/alperu/soundsuite/compare/v1.0.2...v1.1.0) (2026-06-10)


### Features

* **ai:** add Claude Fable 5 to model picker ([435903d](https://github.com/alperu/soundsuite/commit/435903dda54b8940e8ad8faa8480d36b0dd2f757))
* **gpu:** add ss-code-embedding role (jina-code-embeddings-1.5B) across admin + sidecar ([31e3927](https://github.com/alperu/soundsuite/commit/31e3927fb43f91a5ea2951d000382a7213af3d3d))
* **ui:** add SoundSuite brand logo to sidebar + app favicon ([c3fb40e](https://github.com/alperu/soundsuite/commit/c3fb40ed5467993667caff2927dff9a97c2f86df))


### Bug Fixes

* **code-embedding:** pull jina model via hf.co GGUF ref (was unpullable bare name) ([fbd6ba8](https://github.com/alperu/soundsuite/commit/fbd6ba89bd259fdb2b748f0bb1982271dc0503f9))
* **deep-search:** only honor and/or operators inside {{ }} chips ([9b15196](https://github.com/alperu/soundsuite/commit/9b151960f462b494218f5643b84c39431a786849))
* **deep-search:** prevent blank Fable 5 synthesis at high effort ([6c9428d](https://github.com/alperu/soundsuite/commit/6c9428dc78f0bc62acd26f5a79f77155540660aa))
* **search:** only run Axon boolean validation inside {{ }} chips ([1decabd](https://github.com/alperu/soundsuite/commit/1decabdd56f28e230ae227624aa0799fcb17e95b))
* **search:** persist per-turn deletion in chat history ([03e4725](https://github.com/alperu/soundsuite/commit/03e4725ca1cfd86ed448d8e3de5d4c5d4204a145))

## 1.0.2 (2026-06-08)

### Bug Fixes

- **RLM Deep Search synthesis no longer loops.** The recursive evidence-gathering loop could
  exhaust its rounds without producing a report ("RLM synthesis failed: tool-use loop exceeded
  maxRounds"). Fixed by capping the seed context fed to the RLM and forcing a final answer on
  the last round, so the gathered evidence always reaches the synthesis stage.
- **RLM tool calls now parse correctly.** Switched the vLLM tool-call parser to `qwen3_xml`
  (the format the model actually emits) so tool calls are structured instead of relying on a
  regex fallback.
- **RLM context window corrected** to the model's native 40960 tokens (was an invalid 65536
  that prevented vLLM from starting), with `fp8` KV cache and dedicated-GPU utilization.
- Deep Search synthesis follows the model you select — no hardcoded default.

### Internal

- Pinned the vLLM image (`v0.21.0`) for reproducible RLM/reranker serving (sidecar v2.3.69).
- Decomposed the 1,968-line Haystack `[op]` route into focused `lib/haystack/*` modules
  (cache, refs, entities, ensure-filing, commit) with a typed op-handler registry.
- Recovered ~22 API route tests that silently never ran (jsdom → node test env) and rewrote
  the stale `mcp-api` / `exhibits` suites.
- RLM serving reference added: `docs/rlm-endpoint.md`.

## 1.0.1 (2026-06-08)

### Features

- **XETO / Project Haystack legal data model.** Cases, motions, filings, persons
  (judge / movant / respondent / clerk / reporter), exhibits, and hearings are now
  first-class, typed entities with tag-based references — so the system understands the
  structure of a case, not just its text. Models are assigned per-motion via a structured
  tag panel (`caseRef`, `judgeRef`, `fileRef`, amendment/supersession links), and refs
  resolve to live entity records.
- **Graph-aware retrieval.** New `query_case_graph` MCP tool (amendment lineage,
  motions-by-person, related-motions) traversing the entity graph, wired into the RLM tool
  loop so the agent can choose structural lookups.
- **Adaptive-RAG query router** (opt-in "Auto"): picks single-shot / deep / RLM per query.
- **RLM (Recursive Language Model)** evidence-gathering with context-budget enforcement and
  tool-result caps.
- **Docker packaging:** multi-stage image (`node:22-bookworm-slim`), `docker compose`,
  GHCR publish, and a buildable release zip. A blank database is created on first run; no
  data is baked into the image.
- **Automated releases** (release-please + Conventional Commits) and a CI build/test workflow.
- Hybrid-fusion constants (RRF `k`, soft-boost) are now configurable.

### Bug Fixes

- Search: materialized `{{ }}` filter chips now travel into the submitted query (fixes
  intermittent "0 matches").
- Deep Search is reachable when a filter chip is applied.
- Reranker: shorter interactive timeout with graceful first-stage fallback (no more 90 s
  hangs) and an explicit "results not reranked" signal.
- `next build` / the Docker image now build cleanly; eliminated `.next/standalone`
  over-tracing bloat (≈245 MB image).

### Build / Infrastructure

- Prisma 7 with the native `better-sqlite3` driver adapter; Next.js 16.2 (Turbopack
  production builds); Claude Opus 4.8 support.
