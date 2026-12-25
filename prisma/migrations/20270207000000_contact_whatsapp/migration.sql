-- Contact form WhatsApp number (owner 2026-12-25). Additive: one nullable column (older messages have none).
ALTER TABLE "ContactMessage" ADD COLUMN "whatsapp" TEXT;
