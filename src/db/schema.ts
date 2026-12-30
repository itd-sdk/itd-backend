import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid
} from 'drizzle-orm/pg-core'
import { v7 as uuidv7 } from 'uuid'
import { newMessageId } from '../lib/message-id'

// Millisecond precision keeps JS Date <-> Postgres round-trips exact (keyset cursors rely on it)
const ts = (name: string) => timestamp(name, { withTimezone: true, precision: 3, mode: 'date' })
const id = () =>
  uuid('id')
    .primaryKey()
    .$defaultFn(() => uuidv7())
const createdAt = () => ts('created_at').notNull().defaultNow()

export type Role = 'user' | 'admin'
export type AccessType = 'everyone' | 'followers' | 'mutual' | 'nobody'
export type SpanType = 'monospace' | 'strike' | 'bold' | 'italic' | 'spoiler' | 'underline' | 'hashtag' | 'link' | 'quote' | 'mention'
export type Span = { offset: number; length: number; type: SpanType; url?: string | null; tag?: string | null }
export type FileKind = 'image' | 'video' | 'audio'
export type NotificationType =
  | 'like'
  | 'comment'
  | 'reply'
  | 'repost'
  | 'mention'
  | 'follow'
  | 'follow_request'
  | 'follow_accepted'
  | 'comment_like'
  | 'comment_mention'
  | 'wall_post'

// ---------------------------------------------------------------- auth

export const accounts = pgTable('accounts', {
  id: id(),
  // login: Telegram username, lowercase without @
  telegram: text('telegram').notNull().unique(),
  // chat that confirmed the account; codes keep going there even if the username changes
  telegramChatId: text('telegram_chat_id'),
  passwordHash: text('password_hash').notNull(),
  verifiedAt: ts('verified_at'),
  roles: text('roles').array().$type<Role[]>().notNull().default(sql`'{user}'::text[]`),
  bannedAt: ts('banned_at'),
  bannedUntil: ts('banned_until'),
  banReason: text('ban_reason'),
  passwordChangedAt: ts('password_changed_at'),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').notNull().defaultNow()
})

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    deviceId: text('device_id'),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    ipCountry: text('ip_country'),
    ipCity: text('ip_city'),
    deviceType: text('device_type').$type<'desktop' | 'mobile'>().notNull().default('desktop'),
    osName: text('os_name').notNull().default('Unknown'),
    osVersion: integer('os_version'),
    deviceModel: text('device_model'),
    clientName: text('client_name'),
    clientVersion: text('client_version'),
    createdAt: createdAt(),
    lastUsedAt: ts('last_used_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    revokeReason: text('revoke_reason')
  },
  (t) => [index('sessions_account_idx').on(t.accountId), index('sessions_expires_idx').on(t.expiresAt)]
)

// a change of the Telegram that waits out its delay (the «Подождать 7 дней» proof)
export const contactChanges = pgTable(
  'contact_changes',
  {
    id: id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'telegram'>().notNull(),
    newValue: text('new_value').notNull(),
    // where codes for the new value go once applied
    newChatId: text('new_chat_id'),
    appliesAt: ts('applies_at').notNull(),
    createdAt: createdAt(),
    canceledAt: ts('canceled_at'),
    appliedAt: ts('applied_at')
  },
  (t) => [index('contact_changes_account_idx').on(t.accountId), index('contact_changes_due_idx').on(t.appliesAt)]
)

// ---------------------------------------------------------------- files

export const files = pgTable(
  'files',
  {
    id: id(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    url: text('url').notNull(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    size: integer('size').notNull(),
    kind: text('kind').$type<FileKind>().notNull(),
    width: integer('width'),
    height: integer('height'),
    duration: integer('duration'),
    thumbnailUrl: text('thumbnail_url'),
    purpose: text('purpose').$type<'media' | 'avatar'>().notNull().default('media'),
    createdAt: createdAt(),
    deletedAt: ts('deleted_at')
  },
  (t) => [index('files_owner_idx').on(t.ownerId, t.createdAt)]
)

// ---------------------------------------------------------------- pins (profile badges)

export const pins = pgTable('pins', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  url: text('url'),
  createdAt: createdAt()
})

// ---------------------------------------------------------------- users (profiles)

export const users = pgTable(
  'users',
  {
    id: uuid('id')
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    username: text('username').notNull(),
    displayName: text('display_name').notNull(),
    // emoji avatar; users sharing the same emoji form a "clan"
    avatar: text('avatar').notNull(),
    avatarFileId: uuid('avatar_file_id').references(() => files.id, { onDelete: 'set null' }),
    bannerFileId: uuid('banner_file_id').references(() => files.id, { onDelete: 'set null' }),
    bio: text('bio'),
    verified: boolean('verified').notNull().default(false),
    phoneVerified: boolean('phone_verified').notNull().default(false),
    // denormalized from accounts.banned_at so content queries can hide banned authors cheaply
    isBanned: boolean('is_banned').notNull().default(false),
    isPrivate: boolean('is_private').notNull().default(false),
    wallAccess: text('wall_access').$type<AccessType>().notNull().default('everyone'),
    likesVisibility: text('likes_visibility').$type<AccessType>().notNull().default('everyone'),
    messageAccess: text('message_access').$type<AccessType>().notNull().default('everyone'),
    showLastSeen: boolean('show_last_seen').notNull().default(true),
    lastSeenAt: ts('last_seen_at'),
    pinnedPostId: uuid('pinned_post_id').references((): AnyPgColumn => posts.id, { onDelete: 'set null' }),
    activePinSlug: text('active_pin_slug').references(() => pins.slug, { onDelete: 'set null' }),
    followersCount: integer('followers_count').notNull().default(0),
    followingCount: integer('following_count').notNull().default(0),
    postsCount: integer('posts_count').notNull().default(0),
    deletedAt: ts('deleted_at'),
    restoreDeadline: ts('restore_deadline'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow()
  },
  (t) => [
    uniqueIndex('users_username_lower_idx').on(sql`lower(${t.username})`),
    index('users_avatar_idx').on(t.avatar),
    index('users_followers_idx').on(t.followersCount),
    index('users_username_trgm_idx').using('gin', sql`lower(${t.username}) gin_trgm_ops`),
    index('users_display_name_trgm_idx').using('gin', sql`lower(${t.displayName}) gin_trgm_ops`)
  ]
)

export const userPins = pgTable(
  'user_pins',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    pinSlug: text('pin_slug')
      .notNull()
      .references(() => pins.slug, { onDelete: 'cascade' }),
    grantedAt: ts('granted_at').notNull().defaultNow()
  },
  (t) => [primaryKey({ columns: [t.userId, t.pinSlug] })]
)

// ---------------------------------------------------------------- social graph

export const follows = pgTable(
  'follows',
  {
    followerId: uuid('follower_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    followingId: uuid('following_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.followerId, t.followingId] }), index('follows_following_idx').on(t.followingId, t.createdAt)]
)

export const followRequests = pgTable(
  'follow_requests',
  {
    requesterId: uuid('requester_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetId: uuid('target_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.requesterId, t.targetId] }), index('follow_requests_target_idx').on(t.targetId, t.createdAt)]
)

export const blocks = pgTable(
  'blocks',
  {
    blockerId: uuid('blocker_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blockedId: uuid('blocked_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), index('blocks_blocked_idx').on(t.blockedId)]
)

// ---------------------------------------------------------------- posts

export const posts = pgTable(
  'posts',
  {
    id: id(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    wallRecipientId: uuid('wall_recipient_id').references(() => users.id, { onDelete: 'cascade' }),
    originalPostId: uuid('original_post_id').references((): AnyPgColumn => posts.id, { onDelete: 'set null' }),
    content: text('content').notNull().default(''),
    spans: jsonb('spans').$type<Span[]>().notNull().default([]),
    likesCount: integer('likes_count').notNull().default(0),
    commentsCount: integer('comments_count').notNull().default(0),
    repostsCount: integer('reposts_count').notNull().default(0),
    viewsCount: integer('views_count').notNull().default(0),
    dominantEmoji: text('dominant_emoji'),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
    deletedBy: uuid('deleted_by'),
    createdAt: createdAt()
  },
  (t) => [
    index('posts_author_idx').on(t.authorId, t.createdAt),
    index('posts_wall_idx').on(t.wallRecipientId, t.createdAt),
    index('posts_created_idx').on(t.createdAt),
    index('posts_original_idx').on(t.originalPostId),
    uniqueIndex('posts_one_repost_idx')
      .on(t.authorId, t.originalPostId)
      .where(sql`${t.originalPostId} is not null and ${t.deletedAt} is null`)
  ]
)

export const postAttachments = pgTable(
  'post_attachments',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull().default(0)
  },
  (t) => [primaryKey({ columns: [t.postId, t.fileId] }), index('post_attachments_file_idx').on(t.fileId)]
)

export const postLikes = pgTable(
  'post_likes',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    // liker's clan (emoji avatar) at like time, used for the post's dominant emoji
    clan: text('clan').notNull(),
    createdAt: createdAt()
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.postId] }),
    index('post_likes_post_idx').on(t.postId),
    index('post_likes_user_idx').on(t.userId, t.createdAt)
  ]
)

export const postViews = pgTable(
  'post_views',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.postId, t.userId] }), index('post_views_user_idx').on(t.userId)]
)

export const hashtags = pgTable(
  'hashtags',
  {
    id: id(),
    name: text('name').notNull().unique(),
    postsCount: integer('posts_count').notNull().default(0),
    createdAt: createdAt(),
    lastUsedAt: ts('last_used_at').notNull().defaultNow()
  },
  (t) => [index('hashtags_name_trgm_idx').using('gin', sql`${t.name} gin_trgm_ops`), index('hashtags_posts_idx').on(t.postsCount)]
)

export const postHashtags = pgTable(
  'post_hashtags',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    hashtagId: uuid('hashtag_id')
      .notNull()
      .references(() => hashtags.id, { onDelete: 'cascade' }),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.hashtagId, t.postId] }), index('post_hashtags_tag_idx').on(t.hashtagId, t.createdAt), index('post_hashtags_post_idx').on(t.postId)]
)

// ---------------------------------------------------------------- polls

export const polls = pgTable('polls', {
  id: id(),
  postId: uuid('post_id')
    .notNull()
    .unique()
    .references(() => posts.id, { onDelete: 'cascade' }),
  question: text('question').notNull(),
  multipleChoice: boolean('multiple_choice').notNull().default(false),
  totalVotes: integer('total_votes').notNull().default(0),
  createdAt: createdAt()
})

export const pollOptions = pgTable(
  'poll_options',
  {
    id: id(),
    pollId: uuid('poll_id')
      .notNull()
      .references(() => polls.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    position: smallint('position').notNull(),
    votesCount: integer('votes_count').notNull().default(0)
  },
  (t) => [index('poll_options_poll_idx').on(t.pollId)]
)

export const pollVotes = pgTable(
  'poll_votes',
  {
    pollId: uuid('poll_id')
      .notNull()
      .references(() => polls.id, { onDelete: 'cascade' }),
    optionId: uuid('option_id')
      .notNull()
      .references(() => pollOptions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.optionId, t.userId] }), index('poll_votes_poll_user_idx').on(t.pollId, t.userId)]
)

// ---------------------------------------------------------------- comments

export const comments = pgTable(
  'comments',
  {
    id: id(),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // replies are one level deep: rootId points to the top-level comment
    rootId: uuid('root_id').references((): AnyPgColumn => comments.id, { onDelete: 'cascade' }),
    replyToUserId: uuid('reply_to_user_id').references(() => users.id, { onDelete: 'set null' }),
    content: text('content').notNull().default(''),
    spans: jsonb('spans').$type<Span[]>().notNull().default([]),
    likesCount: integer('likes_count').notNull().default(0),
    repliesCount: integer('replies_count').notNull().default(0),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
    createdAt: createdAt()
  },
  (t) => [index('comments_post_idx').on(t.postId, t.createdAt), index('comments_root_idx').on(t.rootId, t.createdAt), index('comments_author_idx').on(t.authorId)]
)

export const commentAttachments = pgTable(
  'comment_attachments',
  {
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull().default(0)
  },
  (t) => [primaryKey({ columns: [t.commentId, t.fileId] }), index('comment_attachments_file_idx').on(t.fileId)]
)

export const commentLikes = pgTable(
  'comment_likes',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.userId, t.commentId] }), index('comment_likes_comment_idx').on(t.commentId)]
)

// ---------------------------------------------------------------- notifications

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').$type<NotificationType>().notNull(),
    targetType: text('target_type').$type<'post'>(),
    targetId: uuid('target_id'),
    subjectType: text('subject_type').$type<'post' | 'comment'>(),
    subjectId: uuid('subject_id'),
    preview: text('preview'),
    title: text('title'),
    link: text('link'),
    expiresAt: ts('expires_at'),
    dedupeKey: text('dedupe_key'),
    readAt: ts('read_at'),
    createdAt: createdAt()
  },
  (t) => [
    index('notifications_recipient_idx').on(t.recipientId, t.createdAt),
    index('notifications_unread_idx')
      .on(t.recipientId)
      .where(sql`${t.readAt} is null`),
    uniqueIndex('notifications_dedupe_idx')
      .on(t.recipientId, t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null`)
  ]
)

export const notificationSettings = pgTable('notification_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(true),
  webEnabled: boolean('web_enabled').notNull().default(true),
  sound: boolean('sound').notNull().default(true),
  follows: boolean('follows').notNull().default(true),
  wallPosts: boolean('wall_posts').notNull().default(true),
  likes: boolean('likes').notNull().default(true),
  comments: boolean('comments').notNull().default(true),
  replies: boolean('replies').notNull().default(true),
  mentions: boolean('mentions').notNull().default(true),
  updatedAt: ts('updated_at').notNull().defaultNow()
})

// ---------------------------------------------------------------- moderation

export const reports = pgTable(
  'reports',
  {
    id: id(),
    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetType: text('target_type').$type<'post' | 'user' | 'comment'>().notNull(),
    targetId: uuid('target_id').notNull(),
    reason: text('reason').$type<'spam' | 'violence' | 'hate' | 'adult' | 'fraud' | 'other'>().notNull(),
    description: text('description').notNull().default(''),
    status: text('status').$type<'pending' | 'resolved' | 'rejected'>().notNull().default('pending'),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: ts('resolved_at'),
    createdAt: createdAt()
  },
  (t) => [uniqueIndex('reports_unique_idx').on(t.reporterId, t.targetType, t.targetId), index('reports_status_idx').on(t.status, t.createdAt)]
)

export const bannedWords = pgTable('banned_words', {
  word: text('word').primaryKey(),
  createdAt: createdAt()
})

export const verificationRequests = pgTable(
  'verification_requests',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    videoUrl: text('video_url').notNull(),
    status: text('status').$type<'pending' | 'approved' | 'rejected'>().notNull().default('pending'),
    rejectionReason: text('rejection_reason'),
    reviewedBy: uuid('reviewed_by'),
    reviewedAt: ts('reviewed_at'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow()
  },
  (t) => [index('verification_user_idx').on(t.userId, t.createdAt), index('verification_status_idx').on(t.status)]
)

// ---------------------------------------------------------------- platform content

export const appVersions = pgTable('app_versions', {
  name: text('name').primaryKey(),
  minVersion: text('min_version').notNull(),
  latestVersion: text('latest_version').notNull(),
  updateUrl: text('update_url').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow()
})

export const changelog = pgTable('changelog', {
  version: text('version').primaryKey(),
  date: text('date').notNull(),
  changes: text('changes').array().notNull().default(sql`'{}'::text[]`),
  createdAt: createdAt()
})

export type AnnouncementButton = { title: string; style: 'primary' | 'secondary'; action: { type: 'dismiss' | 'link'; url?: string | null } }

export const announcements = pgTable('announcements', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description'),
  additionalText: text('additional_text'),
  image: jsonb('image').$type<{ url: string; width?: number | null; height?: number | null } | null>(),
  buttons: jsonb('buttons').$type<AnnouncementButton[]>().notNull().default([]),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt()
})

// ---- messenger (chats of the web client, /api/v1/messenger)

/** A text span of a chat message, in the client's format (offsets in UTF-16 code units) */
export type ChatEntity = { type: string; offset?: number; length?: number; url?: string; post_id?: string; sticker_id?: string }

/** A direct chat: one per pair of users, its members in sorted order */
export const chats = pgTable(
  'chats',
  {
    id: id(),
    type: smallint('type').notNull().default(0),
    userLow: uuid('user_low')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userHigh: uuid('user_high')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // who opened it: an empty chat is listed for them only
    createdBy: uuid('created_by').notNull(),
    lastMessageId: uuid('last_message_id'),
    lastMessageAt: ts('last_message_at'),
    createdAt: createdAt()
  },
  (t) => [uniqueIndex('chats_pair_uq').on(t.userLow, t.userHigh)]
)

export const chatMembers = pgTable(
  'chat_members',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    isPinned: boolean('is_pinned').notNull().default(false),
    isMuted: boolean('is_muted').notNull().default(false),
    markedUnread: boolean('marked_unread').notNull().default(false),
    lastReadId: uuid('last_read_id'),
    lastReadAt: ts('last_read_at'),
    // messages up to this one are gone for the member (cleared history, deleted chat)
    clearedBeforeId: uuid('cleared_before_id'),
    // the chat was deleted for the member; a new message brings it back
    hiddenAt: ts('hidden_at'),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.chatId, t.userId] }), index('chat_members_user_idx').on(t.userId)]
)

export const chatMessages = pgTable(
  'chat_messages',
  {
    // ordered like a timeuuid: the client sorts messages by id (src/lib/message-id.ts)
    id: uuid('id').primaryKey().$defaultFn(newMessageId),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // the client's idempotency key: a retried send returns the stored message
    clientMessageId: uuid('client_message_id'),
    text: text('text'),
    entities: jsonb('entities').$type<ChatEntity[]>(),
    attachmentIds: uuid('attachment_ids').array().notNull().default(sql`'{}'::uuid[]`),
    replyToId: uuid('reply_to_id'),
    forwardedFromChat: uuid('forwarded_from_chat'),
    forwardedFromMsg: uuid('forwarded_from_msg'),
    forwardedFromSenderId: uuid('forwarded_from_sender_id'),
    forwardedFromName: text('forwarded_from_name'),
    reactionVersion: integer('reaction_version').notNull().default(0),
    // a voice message was played by the recipient
    heardAt: ts('heard_at'),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
    createdAt: createdAt()
  },
  (t) => [
    index('chat_messages_chat_idx').on(t.chatId, t.id),
    uniqueIndex('chat_messages_client_id_uq').on(t.senderId, t.clientMessageId)
  ]
)

/** «Delete for me» */
export const chatHiddenMessages = pgTable(
  'chat_hidden_messages',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' })
  },
  (t) => [primaryKey({ columns: [t.userId, t.messageId] })]
)

export const chatReactions = pgTable(
  'chat_reactions',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    emoji: text('emoji').notNull(),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })]
)

/** Files sent in chats: any type (documents too), stored with a safe extension */
export const chatFiles = pgTable(
  'chat_files',
  {
    id: id(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    url: text('url').notNull(),
    // as declared by the client (it decides how to show the file); the stored type is sniffed
    mime: text('mime').notNull(),
    filename: text('filename'),
    size: bigint('size', { mode: 'number' }).notNull(),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    waveform: text('waveform'),
    thumbhash: text('thumbhash'),
    thumbKey: text('thumb_key'),
    thumbUrl: text('thumb_url'),
    thumbWidth: integer('thumb_width'),
    thumbHeight: integer('thumb_height'),
    createdAt: createdAt()
  },
  (t) => [index('chat_files_owner_idx').on(t.ownerId)]
)

/** What happened in the user's chats, in order: /updates replays it, the WebSocket pushes it live */
export const messengerEvents = pgTable(
  'messenger_events',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.userId, t.seq] }), index('messenger_events_created_idx').on(t.createdAt)]
)

/** Sticker packs a user added or removed (a pack without a row has its default state) */
export const userStickerPacks = pgTable(
  'user_sticker_packs',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    packId: text('pack_id').notNull(),
    installed: boolean('installed').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow()
  },
  (t) => [primaryKey({ columns: [t.userId, t.packId] })]
)

export const messengerState = pgTable('messenger_state', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0)
})

// ---- the winter game (/newyear)

/** A player of the winter game: their look and progress (catches, hits, finds, achievements, best scores) */
export const winterPlayers = pgTable('winter_players', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  look: jsonb('look').$type<Record<string, unknown>>(),
  progress: jsonb('progress').$type<Record<string, unknown>>().notNull(),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').notNull().defaultNow()
})

/** The best score of a player in a mini-game of the winter game */
export const winterScores = pgTable(
  'winter_scores',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    game: text('game').notNull(),
    score: integer('score').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow()
  },
  (t) => [primaryKey({ columns: [t.userId, t.game] }), index('winter_scores_board_idx').on(t.game, t.score)]
)

// a player's house on the lane behind the yard: model, furniture layout, who may come in
export const winterHouses = pgTable(
  'winter_houses',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    model: integer('model').notNull(),
    layout: jsonb('layout').notNull(),
    revision: integer('revision').notNull().default(0),
    visible: boolean('visible').notNull().default(true),
    guests: boolean('guests').notNull().default(false),
    // the link that lets someone in: /newyear?home=<code>
    code: text('code').notNull(),
    decor: jsonb('decor').$type<Record<string, number>>().notNull().default({}),
    // furniture taken from the shop (product ids of the catalogue)
    stock: jsonb('stock').$type<number[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow()
  },
  (t) => [uniqueIndex('winter_houses_code_idx').on(t.code)]
)
