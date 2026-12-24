-- phone numbers are gone: pending phone changes would otherwise be applied as Telegram changes
DELETE FROM "contact_changes" WHERE "kind" <> 'telegram';--> statement-breakpoint
ALTER TABLE "accounts" DROP CONSTRAINT "accounts_phone_unique";--> statement-breakpoint
ALTER TABLE "accounts" DROP COLUMN "phone";