import { pgTable, text, serial, integer, timestamp, boolean, json, jsonb, real, customType, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { sql } from "drizzle-orm";

// Custom type for PostgreSQL tsvector (full-text search)
const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").unique().notNull(),
  is_admin: boolean("is_admin").default(false).notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

export const conversations = pgTable("conversations", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  title_search: tsvector("title_search"), // Full-text search column
  user_id: integer("user_id").references(() => users.id).notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
  last_message_at: timestamp("last_message_at").defaultNow().notNull(),
  is_nsfw: boolean("is_nsfw").default(false).notNull(),
});

export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  conversation_id: integer("conversation_id")
    .references(() => conversations.id)
    .notNull(),
  role: text("role", { enum: ["user", "assistant", "tool"] }).notNull(),
  content: text("content").notNull(),
  content_search: tsvector("content_search"), // Full-text search column
  metadata: jsonb("metadata").default({}),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

// Knowledge sources table - stores metadata about knowledge sources
export const knowledgeSources = pgTable("knowledge_sources", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").references(() => users.id).notNull(),
  name: text("name").notNull(),
  description: text("description"),
  source_type: text("source_type", { enum: ["file", "text", "url"] }).notNull(),
  file_path: text("file_path"), // For uploaded files
  file_type: text("file_type"), // MIME type for files
  file_size: integer("file_size"), // Size in bytes for files
  content_text: text("content_text"), // For pasted text or extracted from files/URLs
  url: text("url"), // For URL sources
  total_chunks: integer("total_chunks").default(0), // Number of chunks for RAG
  embedding_model: text("embedding_model"), // Model used for embeddings, if any
  is_processed: boolean("is_processed").default(false), // Whether text has been extracted/processed
  use_rag: boolean("use_rag").default(false), // Use RAG for this knowledge source
  is_shared: boolean("is_shared").default(false), // Whether knowledge source is shared across all users
  metadata: json("metadata"), // Flexible field for source-specific metadata
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

// Knowledge content chunks for RAG - stores actual content chunks with embeddings
export const knowledgeContent = pgTable("knowledge_content", {
  id: serial("id").primaryKey(),
  knowledge_source_id: integer("knowledge_source_id")
    .references(() => knowledgeSources.id)
    .notNull(),
  chunk_index: integer("chunk_index").notNull(), // Order of chunks
  content: text("content").notNull(), // Text content of the chunk
  embedding: text("embedding"), // Vector embedding as JSON string
  metadata: json("metadata"), // Metadata about the chunk (page number, etc.)
  created_at: timestamp("created_at").defaultNow().notNull(),
});

// Join table to associate knowledge sources with conversations
export const conversationKnowledge = pgTable("conversation_knowledge", {
  id: serial("id").primaryKey(),
  conversation_id: integer("conversation_id")
    .references(() => conversations.id)
    .notNull(),
  knowledge_source_id: integer("knowledge_source_id")
    .references(() => knowledgeSources.id)
    .notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

// Custom Python tools table - stores user-defined tools
export const customTools = pgTable("custom_tools", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").references(() => users.id).notNull(),
  name: text("name").notNull(), // Tool name (must be unique per user)
  description: text("description").notNull(), // Description for the LLM
  python_code: text("python_code").notNull(), // Python code to execute
  parameters_schema: jsonb("parameters_schema").notNull(), // JSON schema for parameters
  packages: jsonb("packages").default([]), // Python packages to install
  credentials: jsonb("credentials").$type<string[]>().default([]), // Names of the owner's credentials injected as env vars
  is_enabled: boolean("is_enabled").default(true), // Whether the tool is active
  is_shared: boolean("is_shared").default(false), // Whether tool is shared across all users
  execution_count: integer("execution_count").default(0), // Track usage
  last_executed_at: timestamp("last_executed_at"), // Last execution time
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

// Credentials - encrypted secrets that custom tools receive as environment variables.
// Values are AES-256-GCM encrypted with CREDENTIALS_KEY and never returned by the API.
export const credentials = pgTable("credentials", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  name: text("name").notNull(), // Env var base name, e.g. GITHUB_TOKEN
  kind: text("kind", { enum: ["secret", "login", "ssh_key"] }).notNull(),
  username: text("username"), // login / ssh_key
  url: text("url"), // login website or ssh host
  note: text("note"),
  value_encrypted: text("value_encrypted").notNull(), // v1:<iv>:<tag>:<ciphertext>, base64
  hint: text("hint"), // e.g. "ghp_…" for secrets, never set for passwords or keys
  length: integer("length").notNull(),
  last_used_at: timestamp("last_used_at"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  userName: uniqueIndex("credentials_user_name_idx").on(t.user_id, t.name),
}));

// User preferences table - stores user customization settings
export const userPreferences = pgTable("user_preferences", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").references(() => users.id).notNull().unique(),
  primary_color: text("primary_color").default("hsl(250 100% 60%)").notNull(),
  custom_prompt: text("custom_prompt").default(""),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

// Persistent cross-conversation memory (hot tier).
// Distilled facts the extractor pulls out of past conversations and re-injects
// into the system prompt on future turns.
export const memories = pgTable("memories", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").references(() => users.id).notNull(),
  kind: text("kind", {
    enum: ["preference", "fact", "decision", "open_thread", "entity"],
  }).notNull(),
  body: text("body").notNull(),
  // JSON-encoded number[] embedding of `body`. Nullable so a memory still
  // saves if the embedding call fails — it just won't be similarity-retrievable
  // until re-embedded.
  embedding: text("embedding"),
  // Cascade, not set-null: a memory belongs to the chat it came from, and
  // deleting that chat must take it with it. The delete route does this
  // explicitly (it also repairs supersede chains) — the constraint is the
  // backstop for any other delete path.
  source_conversation_id: integer("source_conversation_id").references(() => conversations.id, { onDelete: "cascade" }),
  source_message_id: integer("source_message_id").references(() => messages.id, { onDelete: "set null" }),
  confidence: integer("confidence").default(70).notNull(),
  pinned: boolean("pinned").default(false).notNull(),
  // Lifecycle salience (decay model). Distinct from `confidence` (extractor
  // certainty): strength decays over time and is bumped by reinforcement.
  strength: real("strength").default(1).notNull(),
  // FSRS-style stability: multiplies the kind's base half-life. Grows on each
  // reinforcement (more when the memory was closer to forgotten), so
  // repeatedly-confirmed facts become effectively permanent without pinning.
  stability: real("stability").default(1).notNull(),
  // Decay eviction is invalidation, not deletion (Zep-style). Set when the
  // sweep evicts a row; active-row queries filter on IS NULL. Evicted rows
  // can be resurrected by create-time dedup and are purged much later.
  evicted_at: timestamp("evicted_at"),
  // Nullable with NO default — migration 0010 backfills legacy rows from
  // updated_at, keyed on IS NULL. A defaultNow() here would stamp every
  // existing row at deploy time via db:push and void that backfill.
  // Code sets it explicitly on create/supersede/reinforce; reads coalesce
  // to updated_at ?? created_at.
  last_reinforced_at: timestamp("last_reinforced_at"),
  superseded_by: integer("superseded_by"),
  last_used_at: timestamp("last_used_at"),
  use_count: integer("use_count").default(0).notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

// PII entities - admin-governed dictionary of values that get replaced with
// stable tags before any text is sent to an upstream LLM. Real values only
// ever live locally (DB + client); upstream sees "[PII_EMAIL_3]" style tags.
export const piiEntities = pgTable("pii_entities", {
  id: serial("id").primaryKey(),
  // The literal PII string to redact (matched case-insensitively).
  value: text("value").notNull().unique(),
  type: text("type", {
    enum: ["name", "email", "phone", "ssn", "credit_card", "ip", "address", "custom"],
  }).notNull(),
  // Stable upstream placeholder, stored without brackets (e.g. "PII_EMAIL_3");
  // rendered as "[PII_EMAIL_3]" in outbound text.
  tag: text("tag").notNull().unique(),
  // active: redacted upstream. false_positive: detector was wrong, never
  // redact and never re-propose. allowlisted: admin-declared safe term the
  // LLM should see for inference (e.g. "Philadelphia").
  status: text("status", {
    enum: ["active", "false_positive", "allowlisted"],
  }).default("active").notNull(),
  source: text("source", {
    enum: ["regex", "classifier", "manual"],
  }).default("manual").notNull(),
  // Second opinion from a hosted LLM (Claude Sonnet) on whether a detector
  // find is really PII. null = never checked. "not_pii" verdicts demote the
  // entity to false_positive (detector finds only; manual entries are kept).
  llm_verdict: text("llm_verdict", { enum: ["pii", "not_pii"] }),
  llm_reason: text("llm_reason"),
  llm_checked_at: timestamp("llm_checked_at"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

// PII settings - single global row (admin-managed).
export const piiSettings = pgTable("pii_settings", {
  id: serial("id").primaryKey(),
  enabled: boolean("enabled").default(false).notNull(),
  // NER-based person-name classifier. Runs in-process on CPU via a quantized
  // ONNX model (transformers.js) so classification never leaves the machine.
  classifier_enabled: boolean("classifier_enabled").default(false).notNull(),
  classifier_model: text("classifier_model").default("onnx-community/distilbert-NER-ONNX").notNull(),
  // Ask Claude Sonnet to confirm each new NER find. Sends the candidate value
  // and a short, otherwise-redacted snippet around it to the Anthropic API.
  llm_verify_enabled: boolean("llm_verify_enabled").default(true).notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

// Model settings table - stores admin-managed model configurations per provider
export const modelSettings = pgTable("model_settings", {
  id: serial("id").primaryKey(),
  provider_id: text("provider_id").notNull(),
  model_id: text("model_id").notNull(),
  display_name: text("display_name"),
  context_length: integer("context_length"),
  is_enabled: boolean("is_enabled").default(true).notNull(),
  is_default: boolean("is_default").default(false).notNull(),
  source: text("source", { enum: ["static", "api_discovered"] }).default("static").notNull(),
  owned_by: text("owned_by"),
  sort_order: integer("sort_order"),
  skip_system_prompt: boolean("skip_system_prompt").default(false).notNull(),
  parameters: jsonb("parameters"),
  published_at: timestamp("published_at"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});



// Relations setup
export const conversationsRelations = relations(conversations, ({ one, many }) => ({
  user: one(users, {
    fields: [conversations.user_id],
    references: [users.id],
  }),
  messages: many(messages),
  knowledgeSources: many(conversationKnowledge),
}));

export const messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversation_id],
    references: [conversations.id],
  }),
}));

export const knowledgeSourcesRelations = relations(knowledgeSources, ({ one, many }) => ({
  user: one(users, {
    fields: [knowledgeSources.user_id],
    references: [users.id],
  }),
  chunks: many(knowledgeContent),
  conversations: many(conversationKnowledge),
}));

export const knowledgeContentRelations = relations(knowledgeContent, ({ one }) => ({
  knowledgeSource: one(knowledgeSources, {
    fields: [knowledgeContent.knowledge_source_id],
    references: [knowledgeSources.id],
  }),
}));

export const conversationKnowledgeRelations = relations(conversationKnowledge, ({ one }) => ({
  conversation: one(conversations, {
    fields: [conversationKnowledge.conversation_id],
    references: [conversations.id],
  }),
  knowledgeSource: one(knowledgeSources, {
    fields: [conversationKnowledge.knowledge_source_id],
    references: [knowledgeSources.id],
  }),
}));

export const customToolsRelations = relations(customTools, ({ one }) => ({
  user: one(users, {
    fields: [customTools.user_id],
    references: [users.id],
  }),
}));

export const userPreferencesRelations = relations(userPreferences, ({ one }) => ({
  user: one(users, {
    fields: [userPreferences.user_id],
    references: [users.id],
  }),
}));

export const modelSettingsRelations = relations(modelSettings, () => ({}));

export const memoriesRelations = relations(memories, ({ one }) => ({
  user: one(users, {
    fields: [memories.user_id],
    references: [users.id],
  }),
  sourceConversation: one(conversations, {
    fields: [memories.source_conversation_id],
    references: [conversations.id],
  }),
  sourceMessage: one(messages, {
    fields: [memories.source_message_id],
    references: [messages.id],
  }),
}));



// Schemas for form validation
export const insertUserSchema = createInsertSchema(users);
export const selectUserSchema = createSelectSchema(users);
export const insertConversationSchema = createInsertSchema(conversations);
export const selectConversationSchema = createSelectSchema(conversations);
export const insertMessageSchema = createInsertSchema(messages);
export const selectMessageSchema = createSelectSchema(messages);
export const insertKnowledgeSourceSchema = createInsertSchema(knowledgeSources);
export const selectKnowledgeSourceSchema = createSelectSchema(knowledgeSources);
export const insertKnowledgeContentSchema = createInsertSchema(knowledgeContent);
export const selectKnowledgeContentSchema = createSelectSchema(knowledgeContent);
export const insertConversationKnowledgeSchema = createInsertSchema(conversationKnowledge);
export const selectConversationKnowledgeSchema = createSelectSchema(conversationKnowledge);
export const insertCustomToolSchema = createInsertSchema(customTools);
export const selectCustomToolSchema = createSelectSchema(customTools);
export const insertUserPreferencesSchema = createInsertSchema(userPreferences);
export const selectUserPreferencesSchema = createSelectSchema(userPreferences);
export const insertModelSettingsSchema = createInsertSchema(modelSettings);
export const selectModelSettingsSchema = createSelectSchema(modelSettings);
export const insertMemorySchema = createInsertSchema(memories);
export const selectMemorySchema = createSelectSchema(memories);
export const insertPiiEntitySchema = createInsertSchema(piiEntities);
export const selectPiiEntitySchema = createSelectSchema(piiEntities);
export const insertPiiSettingsSchema = createInsertSchema(piiSettings);
export const selectPiiSettingsSchema = createSelectSchema(piiSettings);


// Type definitions for use in the app
export type InsertUser = typeof users.$inferInsert;
export type SelectUser = typeof users.$inferSelect;
export type InsertConversation = typeof conversations.$inferInsert;
export type SelectConversation = typeof conversations.$inferSelect;
export type InsertMessage = typeof messages.$inferInsert;
export type SelectMessage = typeof messages.$inferSelect;
export type InsertKnowledgeSource = typeof knowledgeSources.$inferInsert;
export type SelectKnowledgeSource = typeof knowledgeSources.$inferSelect;
export type InsertKnowledgeContent = typeof knowledgeContent.$inferInsert;
export type SelectKnowledgeContent = typeof knowledgeContent.$inferSelect;
export type InsertConversationKnowledge = typeof conversationKnowledge.$inferInsert;
export type SelectConversationKnowledge = typeof conversationKnowledge.$inferSelect;
export type InsertCustomTool = typeof customTools.$inferInsert;
export type SelectCustomTool = typeof customTools.$inferSelect;
export type InsertUserPreferences = typeof userPreferences.$inferInsert;
export type SelectUserPreferences = typeof userPreferences.$inferSelect;
export type InsertModelSettings = typeof modelSettings.$inferInsert;
export type SelectModelSettings = typeof modelSettings.$inferSelect;
export type InsertMemory = typeof memories.$inferInsert;
export type SelectMemory = typeof memories.$inferSelect;
export type InsertPiiEntity = typeof piiEntities.$inferInsert;
export type SelectPiiEntity = typeof piiEntities.$inferSelect;
export type InsertPiiSettings = typeof piiSettings.$inferInsert;
export type SelectPiiSettings = typeof piiSettings.$inferSelect;
