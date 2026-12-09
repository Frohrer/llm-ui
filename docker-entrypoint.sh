#!/bin/bash
set -e

# Wait for postgres
echo "Waiting for PostgreSQL to be ready..."
/wait-for-it.sh db:5432 -t 60

# Setup database schema
echo "Setting up database schema..."

# First, push the schema to create/update tables
echo "Pushing database schema..."
npm run db:push
if [ $? -ne 0 ]; then
    echo "Failed to push database schema"
    exit 1
fi

# Then run the specific migration for is_shared column on existing databases
echo "Adding is_shared column if needed..."
psql -f scripts/add-is-shared-column.sql
if [ $? -ne 0 ]; then
    echo "Failed to add is_shared column"
    exit 1
fi

# Run full-text search migration
echo "Setting up full-text search..."
psql -f migrations/0002_add_fulltext_search.sql
if [ $? -ne 0 ]; then
    echo "Failed to setup full-text search (may already be applied)"
    # Don't exit - migration might already be applied
fi

# Fix tsvector size limit for large content (deprecated by 0004)
echo "Fixing tsvector size limit..."
psql -f migrations/0003_fix_tsvector_size_limit.sql
if [ $? -ne 0 ]; then
    echo "Failed to fix tsvector size limit (may already be applied)"
    # Don't exit - migration might already be applied
fi

# Smart image exclusion from search (handles images and long text properly)
echo "Applying smart image exclusion from search..."
psql -f migrations/0004_smart_image_exclusion_from_search.sql
if [ $? -ne 0 ]; then
    echo "Failed to apply smart image exclusion (may already be applied)"
    # Don't exit - migration might already be applied
fi

# Add NSFW flag to conversations
echo "Adding NSFW flag to conversations..."
psql -f migrations/0005_add_nsfw_flag.sql
if [ $? -ne 0 ]; then
    echo "Failed to add NSFW flag (may already be applied)"
    # Don't exit - migration might already be applied
fi

# Add is_admin column to users
echo "Adding is_admin column to users..."
psql -f migrations/0006_add_is_admin_to_users.sql
if [ $? -ne 0 ]; then
    echo "Failed to add is_admin column (may already be applied)"
fi

# Create model_settings table
echo "Creating model_settings table..."
psql -f migrations/0007_create_model_settings.sql
if [ $? -ne 0 ]; then
    echo "Failed to create model_settings table (may already be applied)"
fi

# Add performance indexes for conversation/message queries
echo "Adding performance indexes..."
psql -f migrations/0008_add_performance_indexes.sql
if [ $? -ne 0 ]; then
    echo "Failed to add performance indexes (may already be applied)"
fi

# Add memory indexes (memories table itself is created by db:push above)
echo "Adding memory indexes..."
psql -f migrations/0009_create_memories.sql
if [ $? -ne 0 ]; then
    echo "Failed to add memory indexes (may already be applied)"
fi

# Memory decay backfill + index swap (columns created by db:push above)
echo "Applying memory decay migration..."
psql -f migrations/0010_memory_decay.sql
if [ $? -ne 0 ]; then
    echo "Failed to apply memory decay migration (may already be applied)"
fi

# PII redaction: index + settings-row seed (tables created by db:push above)
echo "Applying PII redaction migration..."
psql -f migrations/0011_pii_redaction.sql
if [ $? -ne 0 ]; then
    echo "Failed to apply PII redaction migration (may already be applied)"
fi

# Memory <-> conversation link: FK swap to ON DELETE CASCADE + index
echo "Applying memory/conversation cascade migration..."
psql -f migrations/0012_memory_conversation_cascade.sql
if [ $? -ne 0 ]; then
    echo "Failed to apply memory/conversation cascade migration (may already be applied)"
fi

# PII: Sonnet verification columns (also created by db:push above)
echo "Applying PII LLM verification migration..."
psql -f migrations/0013_pii_llm_verify.sql
if [ $? -ne 0 ]; then
    echo "Failed to apply PII LLM verification migration (may already be applied)"
fi

echo "Database schema setup completed!"

# Start the application
echo "Starting application..."
exec node dist/index.js