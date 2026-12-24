/**
 * Worker initialization singleton.
 *
 * Lazily creates and initializes the ParsingWorkerManager the first time
 * it's requested. Uses a real IngestionPipeline's processDocument method
 * as the processing function for each worker.
 *
 * This avoids the need for a separate startup script — the workers spin up
 * on the first API call that touches them (e.g. GET /api/workers or
 * POST /api/config with a worker count change).
 */

import { ParsingWorkerManager } from './parsing-worker-manager';
import { prisma } from '@/lib/db/prisma';
import { createLogger } from '@/lib/logger';
import { getServicesManager } from '@/lib/services-manager';
import { lancedbPath } from '@/lib/profiles';

const logger = createLogger('WorkerInit');

/**
 * Module state lives on globalThis. In `next dev`, an HMR re-evaluation of this
 * module (any edit in its import graph) would otherwise reset these to their
 * initial values while the real watcher, workers and daemon keep running —
 * the health page then says "not registered" for services that are up, and a
 * second `getWorkerManager()` would start a second set. Same reason the
 * Prisma client map and the profile cache live on globalThis.
 */
interface WorkerInitState {
  managerInstance: ParsingWorkerManager | null;
  initPromise: Promise<ParsingWorkerManager> | null;
  daemonStarted: boolean;
  coreServicesStarted: boolean;
  shuttingDown: boolean;
  shutdownHandlersRegistered: boolean;
}
const S: WorkerInitState = ((globalThis as unknown as { __ssWorkerInit?: WorkerInitState }).__ssWorkerInit ??= {
  managerInstance: null,
  initPromise: null,
  daemonStarted: false,
  coreServicesStarted: false,
  shuttingDown: false,
  shutdownHandlersRegistered: false,
});

/**
 * Build a processDocument function that creates a lightweight pipeline
 * for each document. We import lazily to avoid circular deps and heavy
 * module loading at import time.
 */
async function buildProcessDocumentFn(): Promise<(documentId: string, filePath: string) => Promise<void>> {
  // Lazy imports to keep the module lightweight
  const { PDFParser } = await import('@/lib/ingestion/pdf-parser');
  const { OCREngine } = await import('@/lib/ingestion/ocr-engine');
  const { LangChainTextChunker } = await import('@/lib/ingestion/langchain-text-chunker');
  const { VectorStore } = await import('@/lib/vector/vector-store');
  const { scheduleIndexUpdate } = await import('@/lib/vector/index-update');
  const { IngestionPipeline } = await import('@/lib/ingestion/ingestion-pipeline');
  const { getConfig } = await import('@/lib/db/config');

  const config = await getConfig();

  const pdfParser = new PDFParser();
  // StructuredChunker chunks block-carrying pages structurally (real
  // headings, atomic tables, furniture excluded) and delegates pages
  // without blocks to LangChainTextChunker unchanged — so with
  // docparseEnabled off this is byte-identical to the bare chunker.
  const { StructuredChunker } = await import('@/lib/ingestion/structured-chunker');
  const textChunker = new StructuredChunker(new LangChainTextChunker());

  // Instantiate OCR engine based on admin config
  let ocrEngine: import('@/lib/ingestion/ocr-engine').IOCREngine;
  let ocrWorkerFactory: (() => import('@/lib/ingestion/ocr-engine').IOCREngine) | undefined;

  if (config.ocrProvider === 'ollama') {
    const { OllamaOCREngine } = await import('@/lib/ingestion/ollama-ocr-engine');
    const ocrHost = config.ocrOllamaHost || config.ollamaHost || 'http://localhost:11434';
    const ocrModel = config.ocrOllamaModel || 'richardyoung/olmocr2:7b-q8';
    const ocrOrchestrator = !!config.ocrUseOrchestrator;

    logger.info('OCR route', {
      host: ocrHost,
      model: ocrModel,
      orchestrator: ocrOrchestrator,
      note: ocrOrchestrator ? 'host resolved per-request via fleet-router' : 'static host',
    });

    const ocrTimeoutMs = config.ocrTimeoutMs;
    ocrEngine = new OllamaOCREngine({ host: ocrHost, model: ocrModel, useOrchestrator: ocrOrchestrator, timeoutMs: ocrTimeoutMs });
    // Ollama vision models should be called sequentially (one GPU request at a time)
    ocrWorkerFactory = () => new OllamaOCREngine({ host: ocrHost, model: ocrModel, useOrchestrator: ocrOrchestrator, timeoutMs: ocrTimeoutMs });
    logger.info('OCR provider: Ollama', { host: ocrHost, model: ocrModel });
  } else {
    ocrEngine = new OCREngine();
    ocrWorkerFactory = () => new OCREngine();
    logger.info('OCR provider: Local PaddleOCR');
  }

  // Instantiate the embedding provider based on admin config.
  // The switch that used to live here is now shared with the Fix Partial
  // repair path, which had a stale hand-copy of it — see the factory's
  // module header for what that cost.
  const { createEmbeddingProvider } = await import('@/lib/ingestion/embedding-provider-factory');
  const embeddingProvider = await createEmbeddingProvider(config, 'worker-init');
  logger.info('Embedding route', {
    ...(config.embeddingProvider === 'ollama' ? { ollamaHost: config.ollamaHost, ollamaModel: config.ollamaModel, orchestrator: !!config.embeddingUseOrchestrator } : {}),
    ...(config.embeddingProvider === 'openrouter' ? { openRouterEnabled: config.openRouterEnabled, openRouterEmbeddingModel: config.openRouterEmbeddingModel } : {}),
  });

  const vectorStore = new VectorStore({
    dbPath: lancedbPath(),
    tableName: process.env.LANCEDB_TABLE || 'chunks',
  });
  await vectorStore.initialize();

  // For Ollama OCR, allow 2 concurrent requests (minicpm-v ~8GB, A6000 has 48GB).
  // For local PaddleOCR, use the user-configured concurrency.
  const effectiveOcrConcurrency = config.ocrProvider === 'ollama'
    ? Math.min(config.ocrConcurrency ?? 2, 3)
    : config.ocrConcurrency;

  const pipeline = new IngestionPipeline(
    pdfParser,
    ocrEngine,
    textChunker,
    embeddingProvider,
    vectorStore,
    prisma,
    {
      embeddingBatchSize: config.embeddingBatchSize,
      ocrConcurrency: effectiveOcrConcurrency,
      ocrThreshold: config.ocrThreshold,
      ocrRemote: config.ocrProvider === 'ollama',
      readinessEnabled: config.readinessEnabled,
      readinessThreshold: config.readinessThreshold,
      readinessGating: config.readinessGating,
      preprocessSettings: {
        upscale: config.ocrUpscale,
        minWidth: config.ocrMinWidth,
        minDpi: config.ocrMinDpi,
        grayscale: config.ocrGrayscale,
        normalize: config.ocrNormalize,
        clahe: config.ocrClahe,
        claheClipLimit: config.ocrClaheClipLimit,
        sharpen: config.ocrSharpen,
        sharpenSigma: config.ocrSharpenSigma,
        resize: config.ocrResize,
        maxWidth: config.ocrMaxWidth,
        pngCompressionLevel: config.ocrPngCompression,
      },
    },
    ocrWorkerFactory,
  );

  logger.info('IngestionPipeline created for workers');

  return async (documentId: string, filePath: string) => {
    try {
      await pipeline.processDocument(documentId, filePath);
    } finally {
      scheduleIndexUpdate();
    }
  };
}

/**
 * Process function for the JobQueue when the worker failed to start: builds
 * the pipeline on first use and keeps it; a failed build is retried next time.
 */
let lazyPipeline: Promise<(documentId: string, filePath: string) => Promise<void>> | null = null;
async function lazyProcessDocument(documentId: string, filePath: string): Promise<void> {
  if (!lazyPipeline) {
    lazyPipeline = buildProcessDocumentFn().catch((err) => {
      lazyPipeline = null;
      throw err;
    });
  }
  const fn = await lazyPipeline;
  await fn(documentId, filePath);
}

/**
 * Get (or create) the singleton ParsingWorkerManager.
 * Safe to call from any API route — only initializes once.
 */
export async function getWorkerManager(): Promise<ParsingWorkerManager> {
  if (S.managerInstance) return S.managerInstance;

  if (!S.initPromise) {
    S.initPromise = (async () => {
      try {
        // Recover orphaned PROCESSING documents from previous server run.
        // These documents were mid-pipeline when the server restarted —
        // re-queue them so they get re-processed cleanly.
        const orphaned = await prisma.$executeRaw`
          UPDATE "Document" SET "status" = 'QUEUED', "errorMessage" = NULL
          WHERE "status" = 'PROCESSING'
        `;
        if (orphaned > 0) {
          logger.info(`Recovered ${orphaned} orphaned PROCESSING documents → QUEUED`);
        }

        // Auto-queue unparsed documents that have a filing attached.
        // On restart, any filed document that isn't INDEXED or already QUEUED/PROCESSING
        // should be queued for parsing automatically.
        const autoQueued = await prisma.$executeRaw`
          UPDATE "Document" SET "status" = 'QUEUED', "errorMessage" = NULL
          WHERE "filingId" IS NOT NULL
            AND "status" NOT IN ('QUEUED', 'PROCESSING', 'INDEXED')
        `;
        if (autoQueued > 0) {
          logger.info(`Auto-queued ${autoQueued} unparsed documents with filings`);
        }

        logger.info('Initializing ParsingWorkerManager...');
        const processDocument = await buildProcessDocumentFn();
        const manager = new ParsingWorkerManager(processDocument, prisma);
        await manager.initialize(); // reads count from Config table
        S.managerInstance = manager;
        getServicesManager().registerParsingWorkerManager(manager);
        logger.info('ParsingWorkerManager initialized', { workerCount: manager.getWorkerCount() });

        // Start the background scanner daemon (fire-and-forget)
        startDaemonIfNeeded();

        // Start core services: FileWatcher, JobQueue, MCP Server (fire-and-forget)
        startCoreServicesIfNeeded(processDocument);

        // Register cross-platform shutdown handlers
        registerShutdownHandlers();

        return manager;
      } catch (err) {
        // Reset so next call retries instead of returning the failed promise
        S.initPromise = null;
        const e = err as Error;
        logger.error(
          'Embedding/parsing worker failed to start. Starting the GPU relay (3002), FileWatcher and JobQueue without it; documents will fail to parse until this is fixed.',
          { error: e?.message ?? String(err), stack: e?.stack },
        );
        // The relay, watcher and queue do not need the worker. Before this,
        // a worker failure (e.g. a missing libonnxruntime.so) left all of
        // them down. The queue gets a lazy process function that retries the
        // pipeline build per document.
        await startCoreServicesIfNeeded(lazyProcessDocument);
        registerShutdownHandlers();
        throw err;
      }
    })();
  }

  return S.initPromise;
}


/**
 * Reinitialize the ingestion pipeline with fresh config from the database.
 * Call this after the admin changes embedding provider/model/host so that
 * running workers pick up the new settings without a server restart.
 */
export async function reinitializePipeline(): Promise<void> {
  if (!S.managerInstance) {
    logger.warn('reinitializePipeline called but no manager exists — skipping');
    return;
  }

  logger.info('Reinitializing ingestion pipeline with fresh config...');
  const newProcessFn = await buildProcessDocumentFn();
  await S.managerInstance.replaceProcessFn(newProcessFn);
  logger.info('Pipeline reinitialized — workers restarted with new embedding provider');
}

/**
 * Profile switch, half one: stop everything that holds a handle on the
 * current profile's database or watches its case folders. Returns the names
 * of what was stopped. The GPU relay, sidecar loops and the JobLog reaper are
 * not profile-bound and stay up.
 */
export async function stopProfileBoundServices(): Promise<string[]> {
  const stopped: string[] = [];
  const sm = getServicesManager();

  const daemon = (sm as any).backgroundDaemon;
  if (daemon?.stop) {
    try { await daemon.stop(); stopped.push('background-daemon'); } catch (err) { logger.warn('daemon stop failed', { err }); }
    (sm as any).backgroundDaemon = null;
  }
  S.daemonStarted = false;

  if (S.managerInstance) {
    try { await S.managerInstance.stopAll(); stopped.push('parsing-workers'); } catch (err) { logger.warn('parsing manager stop failed', { err }); }
    S.managerInstance = null;
    S.initPromise = null;
    (sm as any).parsingWorkerManager = null;
  }

  const watcher = (sm as any).fileWatcher;
  if (watcher?.stop) {
    try { await watcher.stop(); stopped.push('file-watcher'); } catch (err) { logger.warn('watcher stop failed', { err }); }
    (sm as any).fileWatcher = null;
  }
  (sm as any).jobQueue = null;
  (sm as any).toolRegistry = null;
  S.coreServicesStarted = false;

  logger.info('Profile-bound services stopped', { stopped });
  return stopped;
}

/**
 * Profile switch, half two: bring the parsing manager, daemon, watcher, job
 * queue and tool registry back up against whatever profile is active now.
 * Same path as first boot, so there is one way services start.
 */
export async function startProfileBoundServices(): Promise<void> {
  await getWorkerManager();
}

/**
 * Start the BackgroundScannerDaemon if not already running.
 * Runs the PID controller loop, processes UI/BG queues, and seeds background tasks.
 * Fire-and-forget — errors are logged but don't crash the app.
 */
async function startDaemonIfNeeded(): Promise<void> {
  if (S.daemonStarted) return;
  S.daemonStarted = true;

  try {
    const { isRedisAvailable } = await import('@/lib/redis');
    if (!(await isRedisAvailable())) {
      logger.warn('Redis not available, skipping daemon startup');
      S.daemonStarted = false;
      return;
    }

    const { WorkerPoolService } = await import('./worker-pool-service');
    const { FolderIndexService } = await import('./folder-index-service');
    const { BackgroundScannerDaemon } = await import('./background-scanner-daemon');

    const pool = await WorkerPoolService.fromConfig();
    const index = new FolderIndexService();

    const { getConfig } = await import('@/lib/db/config');
    const appCfg = await getConfig();
    const daemon = new BackgroundScannerDaemon(pool, index, {
      maxParsingWorkers: appCfg.maxParsingWorkers,
    });

    // Attach parsing manager so daemon can dynamically scale parsing workers
    if (S.managerInstance) {
      daemon.setParsingManager(S.managerInstance);
    }

    // Register pool and daemon with ServicesManager for health checks
    const sm = getServicesManager();
    sm.registerWorkerPoolService(pool);
    sm.registerBackgroundDaemon(daemon);

    // Track the main process PID for the daemon
    await sm.trackWorkerPid('daemon', process.pid);

    // Run in background — don't await
    daemon.start().catch(err => {
      logger.error('BackgroundScannerDaemon crashed', err);
      S.daemonStarted = false; // allow restart on next worker init
    });

    logger.info('BackgroundScannerDaemon started');
  } catch (err) {
    logger.error('Failed to start BackgroundScannerDaemon', err);
    S.daemonStarted = false;
  }
}

/**
 * Start core services (FileWatcher, JobQueue, MCP Server) and register
 * them with ServicesManager so health checks show green indicators.
 * Fire-and-forget — errors are logged but don't crash the app.
 */

/**
 * Register signal handlers for graceful shutdown on all platforms.
 * Listens for SIGTERM, SIGINT, and SIGBREAK (Windows).
 */
function registerShutdownHandlers(): void {
  // Once per process: a profile switch re-runs getWorkerManager(), and a
  // second set of SIGTERM listeners would run the shutdown twice.
  if (S.shutdownHandlersRegistered) return;
  S.shutdownHandlersRegistered = true;
  const shutdown = async (signal: string) => {
    if (S.shuttingDown) return;
    S.shuttingDown = true;
    logger.info(`Received ${signal}, shutting down gracefully...`);

    try {
      // Stop background scanner daemon
      const sm = getServicesManager();
      const daemon = (sm as any).backgroundDaemon;
      if (daemon?.stop) {
        await daemon.stop();
        logger.info('BackgroundScannerDaemon stopped');
      }

      // Stop all parsing workers
      if (S.managerInstance) {
        await S.managerInstance.stopAll();
        logger.info('ParsingWorkerManager stopped');
      }

      // Stop FileWatcher
      const watcher = (sm as any).fileWatcher;
      if (watcher?.stop) {
        await watcher.stop();
        logger.info('FileWatcher stopped');
      }

      // Clean up PID files
      const fs = await import('fs/promises');
      const path = await import('path');
      const pidDir = path.join(process.cwd(), '.pids');
      try {
        const files = await fs.readdir(pidDir);
        for (const f of files) {
          await fs.unlink(path.join(pidDir, f)).catch(() => {});
        }
        await fs.rmdir(pidDir).catch(() => {});
        logger.info('PID directory cleaned up');
      } catch {
        // .pids may not exist
      }
    } catch (err) {
      logger.error('Error during shutdown', err);
    }

    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // SIGBREAK is Windows-specific (Ctrl+Break)
  if (process.platform === 'win32') {
    process.on('SIGBREAK' as any, () => shutdown('SIGBREAK'));
  }
}

export async function startCoreServicesIfNeeded(
  processDocument: (documentId: string, filePath: string) => Promise<void>,
): Promise<void> {
  if (S.coreServicesStarted) return;
  S.coreServicesStarted = true;

  const sm = getServicesManager();

  // Each block has its own try: a failure in one (e.g. the DB query for case
  // paths) must not stop the GPU relay or the others from starting.
  try {
    // --- FileWatcher ---
    const { FileWatcher } = await import('./file-watcher');
    const cases = await prisma.case.findMany({ select: { path: true } });
    const casePaths = cases.map(c => c.path);

    // Always registered, even with zero paths: `applyCaseSideEffects`
    // (lib/haystack/commit.ts) reaches the watcher through the ServicesManager
    // to `addPath()` a newly created case, and a fresh profile has no cases
    // yet. The watcher starts chokidar on its first `addPath` (task 56).
    const fileWatcher = new FileWatcher({ watchPaths: casePaths }, prisma);
    await fileWatcher.start();
    sm.registerFileWatcher(fileWatcher);
    await sm.trackWorkerPid('file-watcher', process.pid);
    if (casePaths.length > 0) logger.info('FileWatcher started', { pathCount: casePaths.length });
    else logger.info('FileWatcher registered with no case paths — starts on the first case');
  } catch (err) {
    logger.error('Failed to start FileWatcher', err);
  }

  try {
    // --- JobQueue ---
    const { JobQueue } = await import('./job-queue');
    const jobQueue = new JobQueue({}, processDocument, prisma);
    sm.registerJobQueue(jobQueue);
    logger.info('JobQueue registered');
  } catch (err) {
    logger.error('Failed to start JobQueue', err);
  }

  try {
    // --- MCP ToolRegistry (tools served via Next.js API at /api/mcp/execute) ---
    const { getToolRegistry } = await import('@/lib/mcp/get-tool-registry');
    const registry = await getToolRegistry();
    sm.registerToolRegistry(registry);
    logger.info('MCP ToolRegistry registered (served via /api/mcp/execute)');
  } catch (err) {
    logger.error('Failed to register MCP ToolRegistry', err);
  }

  {

    // --- File-system sidecar link (fileSystemSideCar, folder-status profile) ---
    // Off unless FS_SIDECAR_USERS is set. See fileSystemSideCar docs/soundsuite.md.
    try {
      const { startFsSidecarLinkFromEnv } = await import('@/lib/fs-sidecar/start');
      const link = await startFsSidecarLinkFromEnv((level, msg, meta) =>
        level === 'warn' ? logger.warn(msg, meta) : logger.info(msg, meta),
      );
      if (link) logger.info(`File-system sidecar link started on port ${link.port}`);
    } catch (err) {
      logger.warn('Failed to start file-system sidecar link', { error: (err as Error).message });
    }

    // --- GPU WebSocket Relay (sidecars connect here for tunneled communication) ---
    try {
      const { startWsRelay } = await import('@/lib/gpu/ws-relay');
      startWsRelay();
      logger.info('GPU WebSocket relay started on port 3002');
    } catch (err) {
      logger.warn('Failed to start GPU WebSocket relay', { error: (err as Error).message });
    }

    // --- Command Queue Cleanup (expires stale commands) ---
    try {
      const { startCleanupLoop } = await import('@/lib/gpu/command-queue');
      startCleanupLoop();
      logger.info('Sidecar command queue cleanup loop started');
    } catch (err) {
      logger.warn('Failed to start command queue cleanup', { error: (err as Error).message });
    }

    // --- Minimum Online Enforcement (ensures N containers stay running per role) ---
    try {
      const { startMinOnlineEnforcement } = await import('@/lib/gpu/fleet-router');
      startMinOnlineEnforcement();
      logger.info('Minimum-online enforcement loop started');
    } catch (err) {
      logger.warn('Failed to start min-online enforcement', { error: (err as Error).message });
    }

    // --- Fleet follower (fleet.source = follow: keeps the sidecarmaster fleet copy fresh; idle in local mode) ---
    try {
      const { startFleetFollower } = await import('@/lib/gpu/fleet-follower');
      startFleetFollower();
    } catch (err) {
      logger.warn('Failed to start fleet follower', { error: (err as Error).message });
    }

    // --- Sidecar Reconnect Watchdog (reverse-pushes canonical master URL to stale sidecars) ---
    try {
      const { startSidecarReconnectWatchdog } = await import('@/lib/gpu/sidecar-reconnect-watchdog');
      startSidecarReconnectWatchdog();
      logger.info('Sidecar reconnect watchdog started');
    } catch (err) {
      logger.warn('Failed to start sidecar reconnect watchdog', { error: (err as Error).message });
    }

    // --- Stale JobLog Reaper (closes orphan jobs from worker crashes/restarts) ---
    try {
      const { startJobLogReaper } = await import('@/lib/ingestion/joblog-reaper');
      startJobLogReaper();
      logger.info('JobLog reaper started');
    } catch (err) {
      logger.warn('Failed to start JobLog reaper', { error: (err as Error).message });
    }
  }
}
