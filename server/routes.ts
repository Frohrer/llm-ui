import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { WebSocketServer } from "ws";
import { db } from "@db";
import { modelSettings } from "@db/schema";
import { eq, and, asc, sql } from "drizzle-orm";
import { loadProviderConfigs } from "./config/loader";
import { cloudflareAuthMiddleware, requireAdmin } from "./middleware/auth";
import knowledgeRoutes from "./routes/knowledge";
import conversationsRoutes from "./routes/conversations";
import toolsRoutes from "./routes/tools";
import customToolsRoutes from "./routes/custom-tools";
import userPreferencesRoutes from "./routes/user-preferences";
import memoryRouter from "./routes/memory";
import credentialsRouter from "./routes/credentials";
import cronclawRouter from "./routes/cronclaw";
import adminModelsRouter from "./routes/admin/models";
import adminPiiRouter from "./routes/admin/pii";
import {
  openaiRouter,
  anthropicRouter,
  deepseekRouter,
  geminiRouter,
  falRouter,
  grokRouter,
  superModelRouter,
  ollamaRouter,
  openrouterRouter,
  initializeOpenAI,
  initializeAnthropic,
  initializeDeepSeek,
  initializeGemini,
  initializeFal,
  initializeGrok,
  initializeSuperModel,
  initializeOllama,
  initializeOpenRouter,
  getSuperModelStatus,
} from "./routes/providers";
import { uploadSingleMiddleware, extractTextFromFile, transformUrlToProxy } from "./file-handler";
import { handleRealtimeVoiceConnection } from "./routes/realtime-voice";
import transcribeRouter from "./routes/transcribe";

// Providers that support DB-backed model management (seeding + refresh)
const SEEDABLE_PROVIDERS = ["openai", "anthropic", "deepseek", "grok", "gemini", "ollama", "falai", "openrouter"];

// Load provider configurations at startup and seed model_settings if empty
let providerConfigs: Awaited<ReturnType<typeof loadProviderConfigs>>;
loadProviderConfigs()
  .then(async (configs) => {
    providerConfigs = configs;
    // Seed model_settings for all supported providers from static config if table is empty
    await seedModelSettingsIfEmpty(configs);
  })
  .catch((error) => {
    console.error("Failed to load provider configurations:", error);
    process.exit(1);
  });

async function seedModelSettingsIfEmpty(configs: Awaited<ReturnType<typeof loadProviderConfigs>>) {
  try {
    for (const providerId of SEEDABLE_PROVIDERS) {
      const config = configs.find((c) => c.id === providerId);
      if (!config) continue;

      const existing = await db
        .select()
        .from(modelSettings)
        .where(eq(modelSettings.provider_id, providerId))
        .limit(1);

      if (existing.length > 0) continue; // Already seeded

      console.log(`Seeding model_settings for ${config.name} from static config...`);
      for (const model of config.models) {
        await db.insert(modelSettings).values({
          provider_id: providerId,
          model_id: model.id,
          display_name: model.name,
          context_length: model.contextLength,
          is_enabled: true,
          is_default: model.defaultModel || false,
          source: "static",
          owned_by: providerId,
          parameters: (model as any).parameters || null,
        });
      }
      console.log(`Seeded ${config.models.length} ${config.name} models into model_settings`);
    }
  } catch (error) {
    console.error("Error seeding model_settings:", error);
  }
}

// Initialize API clients based on available API keys
const clientsInitialized: Record<string, boolean> = {
  openai: false,
  anthropic: false,
  deepseek: false,
  gemini: false,
  fal: false,
  grok: false,
  superModel: false,
  ollama: false,
  openrouter: false
};

// Initialize clients from environment variables
if (process.env.OPENAI_API_KEY) {
  clientsInitialized.openai = initializeOpenAI();
}

if (process.env.ANTHROPIC_API_KEY) {
  clientsInitialized.anthropic = initializeAnthropic();
}

if (process.env.DEEPSEEK_API_KEY) {
  clientsInitialized.deepseek = initializeDeepSeek();
}

if (process.env.GEMINI_API_KEY) {
  clientsInitialized.gemini = initializeGemini();
}

if (process.env.FAL_KEY) {
  clientsInitialized.fal = initializeFal();
}

if (process.env.XAI_KEY) {
  clientsInitialized.grok = initializeGrok();
}

if (process.env.OLLAMA_API_URL) {
  clientsInitialized.ollama = initializeOllama();
}

if (process.env.OPENROUTER_API_KEY) {
  clientsInitialized.openrouter = initializeOpenRouter();
}

// Initialize super model if all required providers are available
clientsInitialized.superModel = initializeSuperModel();

export async function registerRoutes(app: Express): Promise<Server> {
  // Health check endpoint (no auth required)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      providers: clientsInitialized
    });
  });

  // Apply authentication middleware to all /api routes
  app.use("/api", cloudflareAuthMiddleware);

  // Add endpoint to get current user info
  app.get("/api/user", (req, res) => {
    res.json(req.user);
  });

  // Add provider configurations endpoint - only return providers with available API keys
  app.get("/api/providers", async (_req, res) => {
    try {
      if (!providerConfigs) {
        providerConfigs = await loadProviderConfigs();
      }

      // Filter providers based on available API keys
      const availableProviders = providerConfigs.filter((provider) => {
        switch (provider.id) {
          case "openai":
            return clientsInitialized.openai;
          case "anthropic":
            return clientsInitialized.anthropic;
          case "deepseek":
            return clientsInitialized.deepseek;
          case "gemini":
            return clientsInitialized.gemini;
          case "falai":
            return clientsInitialized.fal;
          case "grok":
            return clientsInitialized.grok;
          case "super-model":
            return clientsInitialized.superModel;
          case "ollama":
            return clientsInitialized.ollama;
          case "openrouter":
            return clientsInitialized.openrouter;
          default:
            return false;
        }
      });

      // For seedable providers, replace models with enabled models from DB if model_settings has entries
      const result = await Promise.all(
        availableProviders.map(async (provider) => {
          if (SEEDABLE_PROVIDERS.includes(provider.id)) {
            try {
              const dbModels = await db
                .select()
                .from(modelSettings)
                .where(
                  and(
                    eq(modelSettings.provider_id, provider.id),
                    eq(modelSettings.is_enabled, true),
                  ),
                )
                .orderBy(sql`${modelSettings.sort_order} ASC NULLS LAST`, asc(modelSettings.id));

              if (dbModels.length > 0) {
                return {
                  ...provider,
                  models: dbModels.map((m) => ({
                    id: m.model_id,
                    name: m.display_name || m.model_id,
                    contextLength: m.context_length || 128000,
                    defaultModel: m.is_default,
                    skipSystemPrompt: m.skip_system_prompt,
                  })),
                };
              }
            } catch (err) {
              console.error(`Error loading ${provider.id} model settings from DB:`, err);
            }
          }
          return provider;
        }),
      );

      res.json(result);
    } catch (error) {
      console.error("Error fetching provider configurations:", error);
      res
        .status(500)
        .json({ error: "Failed to fetch provider configurations" });
    }
  });

  // Register provider routes
  app.use('/api/chat/openai', openaiRouter);
  app.use('/api/chat/anthropic', anthropicRouter);
  app.use('/api/chat/deepseek', deepseekRouter);
  app.use('/api/chat/gemini', geminiRouter);
  app.use('/api/chat/falai', falRouter);
  app.use('/api/chat/grok', grokRouter);
  app.use('/api/chat/super-model', superModelRouter);
  app.use('/api/chat/ollama', ollamaRouter);
  app.use('/api/chat/openrouter', openrouterRouter);

  // Register transcription route
  app.use('/api/chat/transcribe', transcribeRouter);

  // Register conversation routes
  app.use('/api/conversations', conversationsRoutes);

  // Register knowledge routes
  app.use('/api/knowledge', knowledgeRoutes);

  // Register tools routes
  app.use('/api/tools', toolsRoutes);

  // Register custom tools routes
  app.use(customToolsRoutes);

  // Register user preferences routes
  app.use('/api/user', userPreferencesRoutes);

  // Persistent-memory management (each user sees and deletes only their own)
  app.use('/api/memory', memoryRouter);

  // Encrypted credentials custom tools receive as env vars (each user sees only their own)
  app.use('/api/credentials', credentialsRouter);
  app.use('/api/cronclaw', cronclawRouter);

  // Register admin routes (require admin role)
  app.use('/api/admin/models', requireAdmin, adminModelsRouter);
  app.use('/api/admin/pii', requireAdmin, adminPiiRouter);

  // Statistics endpoint: admin only
  app.get('/api/stats', requireAdmin, async (req: Request, res: Response) => {
    try {

      // Import inside to avoid top-level cycles
      const { conversations, messages } = await import('@db/schema');
      const { eq, asc } = await import('drizzle-orm');

      // Pull all messages for the current user joined with conversation metadata
      const rows = await db
        .select({
          conversationId: conversations.id,
          model: conversations.model,
          provider: conversations.provider,
          messageId: messages.id,
          role: messages.role,
          content: messages.content,
          metadata: messages.metadata,
          createdAt: messages.created_at,
        })
        .from(conversations)
        .innerJoin(messages, eq(messages.conversation_id, conversations.id))
        .where(eq(conversations.user_id, req.user.id))
        .orderBy(asc(messages.created_at));

      type Row = typeof rows[number];

      // Helper: approximate tokens if not provided by provider
      const estimateTokenCount = (text: string | null | undefined): number => {
        if (!text) return 0;
        const EULER = 2.7182818284590;
        const len = text.length;
        const base = len / EULER;
        const margin = len > 2000 ? 8 : 2;
        return Math.ceil(base) + margin;
      };

      const lastUserTimestampByConversation = new Map<number, Date>();
      const lastUserApproxTokensByConversation = new Map<number, number>();
      const latencyEvents: { timestamp: string; model: string; provider: string; latencyMs: number }[] = [];
      const ttfbEvents: { timestamp: string; model: string; provider: string; ttfbMs: number }[] = [];
      const ttftEvents: { timestamp: string; model: string; provider: string; ttftMs: number }[] = [];
      let totalTokens = 0;
      const tokensPerModel = new Map<string, number>(); // key: `${provider}:${model}` -> total tokens (assistant messages, includes input+output via metadata if available)

      for (const row of rows) {
        const convId = row.conversationId as unknown as number;
        const model = row.model as unknown as string;
        const provider = row.provider as unknown as string;
        const createdAt = row.createdAt as unknown as Date;
        const key = `${provider}:${model}`;

        if (row.role === 'user') {
          // Track last user message timestamp and approx token count for latency/reference
          lastUserTimestampByConversation.set(convId, createdAt);
          const approxUserTokens = estimateTokenCount(row.content as unknown as string);
          lastUserApproxTokensByConversation.set(convId, approxUserTokens);
          continue;
        }

        if (row.role === 'assistant') {
          // Compute latency from most recent prior user message in the same conversation
          const userTs = lastUserTimestampByConversation.get(convId);
          if (userTs) {
            const latencyMs = Math.max(0, createdAt.getTime() - userTs.getTime());
            latencyEvents.push({ timestamp: createdAt.toISOString(), model, provider, latencyMs });
          }

          // Token counting: prefer provider usage metadata first
          let tokensForMsg = 0;
          const md: any = row.metadata as any;
          // Capture TTFT events if available
          if (md) {
            if (typeof md.ttfb_ms === 'number') {
              ttfbEvents.push({ timestamp: createdAt.toISOString(), model, provider, ttfbMs: md.ttfb_ms });
            }
            if (typeof md.ttft_ms === 'number') {
              ttftEvents.push({ timestamp: createdAt.toISOString(), model, provider, ttftMs: md.ttft_ms });
            }
          }

          if (md) {
            if (typeof md.total_tokens === 'number') {
              tokensForMsg = md.total_tokens;
            } else if (
              typeof md.input_tokens === 'number' || typeof md.output_tokens === 'number'
            ) {
              const inTok = typeof md.input_tokens === 'number' ? md.input_tokens : 0;
              const outTok = typeof md.output_tokens === 'number' ? md.output_tokens : 0;
              tokensForMsg = inTok + outTok;
            } else if (typeof md.approx_input_tokens === 'number') {
              // Fallback: approximate input tokens + estimate output tokens from assistant content
              const outputEstimate = estimateTokenCount(row.content as unknown as string);
              tokensForMsg = md.approx_input_tokens + outputEstimate;
            }
          }

          if (tokensForMsg === 0) {
            // Final fallback: approximate input from last user message + assistant content
            const approxUser = lastUserApproxTokensByConversation.get(convId) || 0;
            const approxAssistant = estimateTokenCount(row.content as unknown as string);
            tokensForMsg = approxUser + approxAssistant;
          }

          totalTokens += tokensForMsg;
          tokensPerModel.set(key, (tokensPerModel.get(key) || 0) + tokensForMsg);
        }
      }

      // Aggregate average per model
      const latencyAgg = new Map<string, { sum: number; count: number; model: string; provider: string }>();
      for (const e of latencyEvents) {
        const key = `${e.provider}:${e.model}`;
        const v = latencyAgg.get(key) || { sum: 0, count: 0, model: e.model, provider: e.provider };
        v.sum += e.latencyMs;
        v.count += 1;
        latencyAgg.set(key, v);
      }

      const avgLatencyPerModel = Array.from(latencyAgg.values()).map((v) => ({
        model: v.model,
        provider: v.provider,
        avgMs: v.count ? Math.round(v.sum / v.count) : 0,
        count: v.count,
      }));

      const ttfbAgg = new Map<string, { sum: number; count: number; model: string; provider: string }>();
      for (const e of ttfbEvents) {
        const key = `${e.provider}:${e.model}`;
        const v = ttfbAgg.get(key) || { sum: 0, count: 0, model: e.model, provider: e.provider };
        v.sum += e.ttfbMs;
        v.count += 1;
        ttfbAgg.set(key, v);
      }
      const avgTTFBPerModel = Array.from(ttfbAgg.values()).map((v) => ({
        model: v.model,
        provider: v.provider,
        avgMs: v.count ? Math.round(v.sum / v.count) : 0,
        count: v.count,
      }));

      const ttftAgg = new Map<string, { sum: number; count: number; model: string; provider: string }>();
      for (const e of ttftEvents) {
        const key = `${e.provider}:${e.model}`;
        const v = ttftAgg.get(key) || { sum: 0, count: 0, model: e.model, provider: e.provider };
        v.sum += e.ttftMs;
        v.count += 1;
        ttftAgg.set(key, v);
      }
      const avgTTFTPerModel = Array.from(ttftAgg.values()).map((v) => ({
        model: v.model,
        provider: v.provider,
        avgMs: v.count ? Math.round(v.sum / v.count) : 0,
        count: v.count,
      }));

      const tokensPerModelArr = Array.from(tokensPerModel.entries()).map(([k, total]) => {
        const [prov, mod] = k.split(':');
        return { provider: prov, model: mod, totalTokens: total };
      });

      // Limit latency events to most recent 200 for the chart
      const limitedLatencyEvents = latencyEvents.slice(-200);

      res.json({
        latencyEvents: limitedLatencyEvents,
        avgLatencyPerModel,
        ttfbEvents,
        avgTTFBPerModel,
        ttftEvents,
        avgTTFTPerModel,
        totalTokens,
        tokensPerModel: tokensPerModelArr,
      });
    } catch (error) {
      console.error('Stats endpoint error:', error);
      res.status(500).json({ error: 'Failed to compute stats' });
    }
  });

  // File upload route for chat attachments
  app.post('/api/upload', uploadSingleMiddleware, async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
      }

      // Get file path and determine if it's an image
      const filePath = req.file.path;
      const isImage = req.file.mimetype.startsWith('image/');
      
      // Create URL based on file type
      const baseUrl = process.env.BASE_URL || `http://${req.headers.host}`;
      const urlPath = isImage ? 'uploads/images/' : 'uploads/documents/';
      let url = `${baseUrl}/${urlPath}${req.file.filename}`;
      
      // Transform URL to use proxy domain if available
      url = transformUrlToProxy(url);
      
      // For documents, extract text content
      let text: string | undefined;
      if (!isImage) {
        try {
          text = await extractTextFromFile(filePath);
        } catch (extractError) {
          console.error('Error extracting text from file:', extractError);
          text = `[Error extracting text from ${req.file.originalname}]`;
        }
      }
      
      // Return file info to client
      res.json({
        file: {
          url,
          text,
          originalName: req.file.originalname,
          size: req.file.size,
          mimetype: req.file.mimetype
        }
      });
    } catch (error) {
      console.error('File upload error:', error);
      res.status(500).json({ error: 'File upload failed' });
    }
  });

  // Error handler middleware
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error("Server error:", err);
    res.status(500).json({
      error: err instanceof Error ? err.message : "An unknown error occurred",
    });
  });

  const server = createServer(app);

  // Setup WebSocket server for realtime voice
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url!, `http://${request.headers.host}`).pathname;

    if (pathname === '/api/realtime-voice') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        handleRealtimeVoiceConnection(ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  return server;
}