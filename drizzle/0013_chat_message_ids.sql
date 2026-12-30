-- Chat message ids move from UUIDv7 to the timeuuid-like order of src/lib/message-id.ts (the same mapping)
CREATE FUNCTION openitd_message_id(u uuid) RETURNS uuid LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  b bytea;
  ms bigint;
  v bigint;
  r bytea := '\x00000000000010000000000000000000'::bytea;
BEGIN
  IF u IS NULL OR substr(u::text, 15, 1) <> '7' THEN
    RETURN u;
  END IF;
  b := decode(replace(u::text, '-', ''), 'hex');
  ms := (get_byte(b, 0)::bigint << 40) | (get_byte(b, 1)::bigint << 32) | (get_byte(b, 2)::bigint << 24)
    | (get_byte(b, 3)::bigint << 16) | (get_byte(b, 4)::bigint << 8) | get_byte(b, 5);
  v := ((ms % 1000) << 46)
    | (((get_byte(b, 6) & 15)::bigint << 8 | get_byte(b, 7)) << 34)
    | ((get_byte(b, 8) & 63)::bigint << 28)
    | (get_byte(b, 9)::bigint << 20) | (get_byte(b, 10)::bigint << 12) | (get_byte(b, 11)::bigint << 4)
    | (get_byte(b, 12) >> 4);
  r := set_byte(r, 0, ((ms / 1000) >> 24)::int & 255);
  r := set_byte(r, 1, ((ms / 1000) >> 16)::int & 255);
  r := set_byte(r, 2, ((ms / 1000) >> 8)::int & 255);
  r := set_byte(r, 3, (ms / 1000)::int & 255);
  FOR i IN 0..7 LOOP
    r := set_byte(r, 8 + i, ((v >> (7 * (7 - i))) & 127)::int);
  END LOOP;
  RETURN encode(r, 'hex')::uuid;
END $$;--> statement-breakpoint
ALTER TABLE "chat_hidden_messages" DROP CONSTRAINT "chat_hidden_messages_message_id_chat_messages_id_fk";--> statement-breakpoint
ALTER TABLE "chat_reactions" DROP CONSTRAINT "chat_reactions_message_id_chat_messages_id_fk";--> statement-breakpoint
UPDATE "chat_messages" SET "id" = openitd_message_id("id"), "reply_to_id" = openitd_message_id("reply_to_id"), "forwarded_from_msg" = openitd_message_id("forwarded_from_msg");--> statement-breakpoint
UPDATE "chat_hidden_messages" SET "message_id" = openitd_message_id("message_id");--> statement-breakpoint
UPDATE "chat_reactions" SET "message_id" = openitd_message_id("message_id");--> statement-breakpoint
UPDATE "chats" SET "last_message_id" = openitd_message_id("last_message_id");--> statement-breakpoint
UPDATE "chat_members" SET "last_read_id" = openitd_message_id("last_read_id"), "cleared_before_id" = openitd_message_id("cleared_before_id");--> statement-breakpoint
ALTER TABLE "chat_hidden_messages" ADD CONSTRAINT "chat_hidden_messages_message_id_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_reactions" ADD CONSTRAINT "chat_reactions_message_id_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
DROP FUNCTION openitd_message_id(uuid);
