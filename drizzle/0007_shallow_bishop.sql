ALTER TABLE "turns" ADD COLUMN "turn_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "turns_session_key_idx" ON "turns" USING btree ("session_id","turn_key");