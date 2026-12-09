import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// ============================================================================
// 1. IDENTITY, SESSIONS & RBAC
// ============================================================================

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    role: text('role').notNull().default('user'), // 'user' | 'moderator' | 'admin' | 'superadmin'
    accountType: text('account_type').notNull().default('professional'), // 'professional' | 'student' | 'recruiter' | 'company_admin'
    status: text('status').notNull().default('active'), // 'active' | 'suspended'
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    mfaSecret: text('mfa_secret'),
    emailVerified: boolean('email_verified').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('users_email_lower_idx').on(sql`lower(${table.email})`),
    index('users_role_idx').on(table.role),
    index('users_status_idx').on(table.status),
    check('users_role_check', sql`${table.role} in ('user', 'moderator', 'admin', 'superadmin')`),
    check(
      'users_account_type_check',
      sql`${table.accountType} in ('professional', 'student', 'recruiter', 'company_admin')`
    ),
    check('users_status_check', sql`${table.status} in ('active', 'suspended')`),
  ]
);

export const sessions = pgTable(
  'sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sessionKey: text('session_key').notNull().unique(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    mfaVerified: boolean('mfa_verified').notNull().default(false),
    revoked: boolean('revoked').notNull().default(false),
    lastActiveAt: timestamp('last_active_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('sessions_user_idx').on(table.userId)]
);

// ============================================================================
// 2. PROFESSIONAL PROFILES
// ============================================================================

export interface ExperienceItem {
  id: string;
  title: string;
  company: string;
  location: string;
  startDate: string;
  endDate: string;
  current: boolean;
  description: string;
}

export interface EducationItem {
  id: string;
  institution: string;
  degree: string;
  field: string;
  startYear: string;
  endYear: string;
  description: string;
}

export interface CertificateItem {
  id: string;
  name: string;
  issuer: string;
  issueDate: string;
  credentialUrl?: string;
}

export interface ProjectItem {
  id: string;
  name: string;
  role: string;
  summary: string;
  url?: string;
}

export const profiles = pgTable(
  'profiles',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    headline: text('headline').notNull().default('Professional on ResuMind'),
    about: text('about').notNull().default(''),
    location: text('location').notNull().default('Mbabane'),
    country: text('country').notNull().default('Eswatini'),
    currentPosition: text('current_position').notNull().default(''),
    avatarUrl: text('avatar_url').notNull().default(''),
    coverUrl: text('cover_url').notNull().default(''),
    website: text('website').notNull().default(''),
    linkedinUrl: text('linkedin_url').notNull().default(''),
    githubUrl: text('github_url').notNull().default(''),
    contactEmail: text('contact_email').notNull().default(''),
    visibility: text('visibility').notNull().default('public'), // 'public' | 'connections' | 'private'
    showEmail: boolean('show_email').notNull().default(false),
    openToWork: boolean('open_to_work').notNull().default(true),
    readReceiptsEnabled: boolean('read_receipts_enabled').notNull().default(true),
    experiences: jsonb('experiences').$type<ExperienceItem[]>().notNull().default([]),
    education: jsonb('education').$type<EducationItem[]>().notNull().default([]),
    skills: jsonb('skills').$type<string[]>().notNull().default([]),
    certificates: jsonb('certificates').$type<CertificateItem[]>().notNull().default([]),
    projects: jsonb('projects').$type<ProjectItem[]>().notNull().default([]),
    achievements: jsonb('achievements').$type<string[]>().notNull().default([]),
    languages: jsonb('languages').$type<string[]>().notNull().default([]),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('profiles_country_idx').on(table.country),
    index('profiles_visibility_idx').on(table.visibility),
    check('profiles_visibility_check', sql`${table.visibility} in ('public', 'connections', 'private')`),
  ]
);

// ============================================================================
// 3. ORGANIZATIONS & MEMBERSHIP
// ============================================================================

export const organizations = pgTable(
  'organizations',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    industry: text('industry').notNull().default('Technology'),
    location: text('location').notNull().default('Mbabane'),
    country: text('country').notNull().default('Eswatini'),
    website: text('website').notNull().default(''),
    description: text('description').notNull().default(''),
    logoUrl: text('logo_url').notNull().default(''),
    coverUrl: text('cover_url').notNull().default(''),
    size: text('size').notNull().default('11-50 employees'),
    verified: boolean('verified').notNull().default(false),
    verificationStatus: text('verification_status').notNull().default('pending'), // 'pending' | 'verified' | 'rejected'
    status: text('status').notNull().default('active'), // 'active' | 'suspended'
    createdById: integer('created_by_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('orgs_country_idx').on(table.country),
    index('orgs_created_by_idx').on(table.createdById),
    check(
      'organizations_verification_status_check',
      sql`${table.verificationStatus} in ('pending', 'verified', 'rejected')`
    ),
    check('organizations_status_check', sql`${table.status} in ('active', 'suspended')`),
  ]
);

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull().default('recruiter'), // 'owner' | 'admin' | 'recruiter' | 'hiring_manager' | 'interviewer' | 'viewer'
    status: text('status').notNull().default('active'), // 'active' | 'invited' | 'suspended' | 'removed'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('org_member_unique_idx').on(table.organizationId, table.userId),
    index('org_member_user_idx').on(table.userId),
    check(
      'org_member_role_check',
      sql`${table.role} in ('owner', 'admin', 'recruiter', 'hiring_manager', 'interviewer', 'viewer')`
    ),
    check(
      'org_member_status_check',
      sql`${table.status} in ('active', 'invited', 'suspended', 'removed')`
    ),
  ]
);

// ============================================================================
// 4. PROFESSIONAL NETWORKING & FEED
// ============================================================================

export const posts = pgTable(
  'posts',
  {
    id: serial('id').primaryKey(),
    authorId: integer('author_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    content: text('content').notNull(),
    imageUrl: text('image_url'),
    imageStorageKey: text('image_storage_key'),
    videoUrl: text('video_url'),
    videoStorageKey: text('video_storage_key'),
    videoDurationSeconds: integer('video_duration_seconds'),
    topic: text('topic').notNull().default('Career Growth'),
    postType: text('post_type').notNull().default('update'), // 'update' | 'achievement' | 'article' | 'repost'
    repostOfId: integer('repost_of_id').references((): AnyPgColumn => posts.id, {
      onDelete: 'set null',
    }),
    visibility: text('visibility').notNull().default('public'), // 'public' | 'connections'
    moderationStatus: text('moderation_status').notNull().default('approved'), // 'approved' | 'flagged' | 'removed'
    viewsCount: integer('views_count').notNull().default(0),
    clicksCount: integer('clicks_count').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('posts_author_idx').on(table.authorId),
    index('posts_org_idx').on(table.organizationId),
    index('posts_created_idx').on(table.createdAt),
    index('posts_moderation_idx').on(table.moderationStatus),
    index('posts_topic_idx').on(table.topic),
    check('posts_post_type_check', sql`${table.postType} in ('update', 'achievement', 'article', 'repost')`),
    check('posts_visibility_check', sql`${table.visibility} in ('public', 'connections')`),
    check('posts_moderation_check', sql`${table.moderationStatus} in ('approved', 'flagged', 'removed')`),
  ]
);

export const postReactions = pgTable(
  'post_reactions',
  {
    id: serial('id').primaryKey(),
    postId: integer('post_id')
      .references(() => posts.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    type: text('type').notNull().default('like'), // 'like' | 'love' | 'celebrate' | 'support' | 'insightful' | 'funny' | 'dislike' | 'hate'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('post_reaction_unique_idx').on(table.postId, table.userId),
    index('post_reactions_user_idx').on(table.userId),
    check(
      'post_reactions_type_check',
      sql`${table.type} in ('like', 'love', 'celebrate', 'support', 'insightful', 'funny', 'dislike', 'hate')`
    ),
  ]
);

export const savedPosts = pgTable(
  'saved_posts',
  {
    id: serial('id').primaryKey(),
    postId: integer('post_id')
      .references(() => posts.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('saved_post_unique_idx').on(table.postId, table.userId),
    index('saved_posts_user_idx').on(table.userId),
  ]
);

export const postAnalyticsEvents = pgTable(
  'post_analytics_events',
  {
    id: serial('id').primaryKey(),
    postId: integer('post_id')
      .references(() => posts.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    eventType: text('event_type').notNull(), // 'view' | 'click'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('post_analytics_post_idx').on(table.postId),
    index('post_analytics_user_post_idx').on(table.postId, table.userId, table.eventType),
    check('post_analytics_event_type_check', sql`${table.eventType} in ('view', 'click')`),
  ]
);

export const comments = pgTable(
  'comments',
  {
    id: serial('id').primaryKey(),
    postId: integer('post_id')
      .references(() => posts.id, { onDelete: 'cascade' })
      .notNull(),
    authorId: integer('author_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    parentId: integer('parent_id').references((): AnyPgColumn => comments.id, {
      onDelete: 'cascade',
    }),
    content: text('content').notNull(),
    moderationStatus: text('moderation_status').notNull().default('approved'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('comments_post_idx').on(table.postId),
    index('comments_author_idx').on(table.authorId),
    check('comments_moderation_check', sql`${table.moderationStatus} in ('approved', 'flagged', 'removed')`),
  ]
);

export const commentReactions = pgTable(
  'comment_reactions',
  {
    id: serial('id').primaryKey(),
    commentId: integer('comment_id')
      .references(() => comments.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('comment_reaction_unique_idx').on(table.commentId, table.userId)]
);

export const connections = pgTable(
  'connections',
  {
    id: serial('id').primaryKey(),
    requesterId: integer('requester_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    recipientId: integer('recipient_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'accepted' | 'rejected'
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('connections_pair_unique_idx').on(table.requesterId, table.recipientId),
    index('connections_recipient_idx').on(table.recipientId),
    check('connections_no_self_check', sql`${table.requesterId} <> ${table.recipientId}`),
    check('connections_status_check', sql`${table.status} in ('pending', 'accepted', 'rejected')`),
  ]
);

export const follows = pgTable(
  'follows',
  {
    id: serial('id').primaryKey(),
    followerId: integer('follower_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    followingId: integer('following_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('follows_pair_unique_idx').on(table.followerId, table.followingId),
    index('follows_following_idx').on(table.followingId),
    check('follows_no_self_check', sql`${table.followerId} <> ${table.followingId}`),
  ]
);

export const blocks = pgTable(
  'blocks',
  {
    id: serial('id').primaryKey(),
    blockerId: integer('blocker_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    blockedId: integer('blocked_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('blocks_pair_unique_idx').on(table.blockerId, table.blockedId),
    index('blocks_blocked_idx').on(table.blockedId),
    check('blocks_no_self_check', sql`${table.blockerId} <> ${table.blockedId}`),
  ]
);

export const trendingKeywords = pgTable(
  'trending_keywords',
  {
    id: serial('id').primaryKey(),
    keyword: text('keyword').notNull(),
    category: text('category').notNull().default('search'),
    count: integer('count').notNull().default(1),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('trending_keyword_cat_unique_idx').on(sql`lower(${table.keyword})`, table.category),
    index('trending_keywords_count_idx').on(table.category, table.count),
    check('trending_keywords_count_check', sql`${table.count} >= 1`),
  ]
);

// ============================================================================
// 5. JOBS & RECRUITMENT
// ============================================================================

export const jobs = pgTable(
  'jobs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    postedById: integer('posted_by_id').references(() => users.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    department: text('department').notNull().default('General'),
    description: text('description').notNull(),
    requirements: text('requirements').notNull().default(''),
    location: text('location').notNull(),
    country: text('country').notNull().default('Eswatini'),
    workArrangement: text('work_arrangement').notNull().default('hybrid'), // 'remote' | 'hybrid' | 'onsite'
    employmentType: text('employment_type').notNull().default('full-time'), // 'full-time' | 'part-time' | 'contract' | 'internship'
    experienceLevel: text('experience_level').notNull().default('mid'), // 'entry' | 'mid' | 'senior' | 'executive'
    salaryRange: text('salary_range').notNull().default(''),
    status: text('status').notNull().default('published'), // 'draft' | 'published' | 'paused' | 'closed' | 'archived' | 'moderated'
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('jobs_org_idx').on(table.organizationId),
    index('jobs_status_idx').on(table.status),
    index('jobs_status_created_idx').on(table.status, table.createdAt),
    index('jobs_country_idx').on(table.country),
    check('jobs_work_arrangement_check', sql`${table.workArrangement} in ('remote', 'hybrid', 'onsite')`),
    check(
      'jobs_employment_type_check',
      sql`${table.employmentType} in ('full-time', 'part-time', 'contract', 'internship')`
    ),
    check(
      'jobs_experience_level_check',
      sql`${table.experienceLevel} in ('entry', 'mid', 'senior', 'executive')`
    ),
    check(
      'jobs_status_check',
      sql`${table.status} in ('draft', 'published', 'paused', 'closed', 'archived', 'moderated')`
    ),
  ]
);

export const savedJobs = pgTable(
  'saved_jobs',
  {
    id: serial('id').primaryKey(),
    jobId: integer('job_id')
      .references(() => jobs.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('saved_job_unique_idx').on(table.jobId, table.userId),
    index('saved_jobs_user_idx').on(table.userId),
  ]
);

// ============================================================================
// 6. AI CAREER STUDIO & CV DOCUMENTS
// ============================================================================

export const cvDocuments = pgTable(
  'cv_documents',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    storageBucket: text('storage_bucket').notNull().default('cvs'),
    storageKey: text('storage_key').notNull().default(''),
    extractedText: text('extracted_text').notNull().default(''),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('cv_docs_user_idx').on(table.userId)]
);

export interface CvBuilderData {
  fullName: string;
  headline: string;
  email: string;
  phone: string;
  location: string;
  summary: string;
  experiences: ExperienceItem[];
  education: EducationItem[];
  skills: string[];
  certifications: string[];
  languages: string[];
}

export const cvVersions = pgTable(
  'cv_versions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    template: text('template').notNull().default('executive'), // 'executive' | 'modern' | 'civic'
    data: jsonb('data').$type<CvBuilderData>().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('cv_versions_user_idx').on(table.userId)]
);

export const cvAnalyses = pgTable(
  'cv_analyses',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    cvDocumentId: integer('cv_document_id').references(() => cvDocuments.id, {
      onDelete: 'set null',
    }),
    jobId: integer('job_id').references(() => jobs.id, {
      onDelete: 'set null',
    }),
    matchScore: integer('match_score').notNull().default(0),
    targetJobTitle: text('target_job_title').notNull().default(''),
    jobDescription: text('job_description').notNull().default(''),
    summary: text('summary').notNull(),
    strengths: jsonb('strengths').$type<string[]>().notNull().default([]),
    weaknesses: jsonb('weaknesses').$type<string[]>().notNull().default([]),
    recommendations: jsonb('recommendations').$type<string[]>().notNull().default([]),
    tailoredBullets: jsonb('tailored_bullets').$type<string[]>().notNull().default([]),
    matchNotes: text('match_notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('cv_analyses_user_idx').on(table.userId),
    check('cv_analyses_score_check', sql`${table.matchScore} >= 0 AND ${table.matchScore} <= 100`),
  ]
);

export const aiDocuments = pgTable(
  'ai_documents',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    docType: text('doc_type').notNull().default('cover_letter'), // 'cover_letter' | 'career_guidance' | 'bio' | 'document'
    title: text('title').notNull(),
    targetRole: text('target_role').notNull().default(''),
    content: text('content').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('ai_docs_user_idx').on(table.userId)]
);

export interface InterviewQuestionItem {
  id: string;
  question: string;
  category: string;
  answer?: string;
  evaluation?: string;
  improvements?: string[];
  score?: number;
  followUpQuestion?: string;
  followUpAnswer?: string;
  followUpFeedback?: string;
}

export interface CoachActionStep {
  id: string;
  text: string;
  done: boolean;
}

export const coachThreads = pgTable(
  'coach_threads',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull().default('Career Coaching Session'),
    focusArea: text('focus_area').notNull().default('CV & Positioning'),
    jobId: integer('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    cvDocumentId: integer('cv_document_id').references(() => cvDocuments.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('coach_threads_user_idx').on(table.userId, table.updatedAt)]
);

export const coachMessages = pgTable(
  'coach_messages',
  {
    id: serial('id').primaryKey(),
    threadId: integer('thread_id')
      .references(() => coachThreads.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull(), // 'user' | 'assistant'
    text: text('text').notNull(),
    actionSteps: jsonb('action_steps').$type<CoachActionStep[]>().notNull().default([]),
    suggestedPrompts: jsonb('suggested_prompts').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('coach_messages_thread_idx').on(table.threadId, table.createdAt),
    check('coach_messages_role_check', sql`${table.role} in ('user', 'assistant')`),
  ]
);

export const storedFiles = pgTable(
  'stored_files',
  {
    id: serial('id').primaryKey(),
    storageKey: text('storage_key').notNull().unique(),
    scope: text('scope').notNull().default('cv'), // 'cv' | 'video' | 'image'
    mimeType: text('mime_type').notNull().default('application/octet-stream'),
    byteSize: integer('byte_size').notNull().default(0),
    dataBase64: text('data_base64').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('stored_files_scope_idx').on(table.scope)]
);

export const aiInterviewSessions = pgTable(
  'ai_interview_sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    targetRole: text('target_role').notNull(),
    experienceLevel: text('experience_level').notNull().default('mid'),
    questions: jsonb('questions').$type<InterviewQuestionItem[]>().notNull().default([]),
    overallFeedback: text('overall_feedback').notNull().default(''),
    status: text('status').notNull().default('active'), // 'active' | 'completed'
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('ai_interview_user_idx').on(table.userId),
    check('ai_interview_status_check', sql`${table.status} in ('active', 'completed')`),
  ]
);

export const aiUsageEvents = pgTable(
  'ai_usage_events',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    feature: text('feature').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('ai_usage_user_created_idx').on(table.userId, table.createdAt)]
);

export const jobApplications = pgTable(
  'job_applications',
  {
    id: serial('id').primaryKey(),
    jobId: integer('job_id')
      .references(() => jobs.id, { onDelete: 'cascade' })
      .notNull(),
    applicantId: integer('applicant_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    cvDocumentId: integer('cv_document_id').references(() => cvDocuments.id, {
      onDelete: 'set null',
    }),
    // Immutable historical snapshot preserved even if candidate edits or deletes their CV later
    cvTitle: text('cv_title'),
    cvFileName: text('cv_file_name'),
    cvMimeType: text('cv_mime_type'),
    cvStorageKey: text('cv_storage_key'),
    cvExtractedText: text('cv_extracted_text'),
    coverLetter: text('cover_letter').notNull().default(''),
    stage: text('stage').notNull().default('submitted'), // 'submitted' | 'screening' | 'shortlisted' | 'interview' | 'offer' | 'hired' | 'rejected' | 'withdrawn'
    employerNotes: text('employer_notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('job_application_unique_idx').on(table.jobId, table.applicantId),
    index('job_applications_applicant_idx').on(table.applicantId),
    index('job_applications_job_stage_idx').on(table.jobId, table.stage),
    check(
      'job_applications_stage_check',
      sql`${table.stage} in ('submitted', 'screening', 'shortlisted', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')`
    ),
  ]
);

export const applicationHistory = pgTable(
  'application_history',
  {
    id: serial('id').primaryKey(),
    applicationId: integer('application_id')
      .references(() => jobApplications.id, { onDelete: 'cascade' })
      .notNull(),
    fromStage: text('from_stage').notNull().default(''),
    toStage: text('to_stage').notNull(),
    changedById: integer('changed_by_id').references(() => users.id, { onDelete: 'set null' }),
    note: text('note').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('app_history_app_idx').on(table.applicationId)]
);

export const interviews = pgTable(
  'interviews',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    applicationId: integer('application_id')
      .references(() => jobApplications.id, { onDelete: 'cascade' })
      .notNull(),
    scheduledById: integer('scheduled_by_id').references(() => users.id, { onDelete: 'set null' }),
    interviewType: text('interview_type').notNull().default('video'), // 'video' | 'in_person' | 'phone'
    scheduledAt: timestamp('scheduled_at').notNull(),
    locationOrLink: text('location_or_link').notNull().default(''),
    notes: text('notes').notNull().default(''),
    status: text('status').notNull().default('scheduled'), // 'scheduled' | 'completed' | 'cancelled'
    feedback: text('feedback').notNull().default(''),
    outcome: text('outcome').notNull().default('pending'), // 'pending' | 'pass' | 'hold' | 'reject'
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('interviews_org_idx').on(table.organizationId),
    index('interviews_app_idx').on(table.applicationId),
    check('interviews_type_check', sql`${table.interviewType} in ('video', 'in_person', 'phone')`),
    check('interviews_status_check', sql`${table.status} in ('scheduled', 'completed', 'cancelled')`),
    check('interviews_outcome_check', sql`${table.outcome} in ('pending', 'pass', 'hold', 'reject')`),
  ]
);

export const talentPools = pgTable(
  'talent_pools',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    createdById: integer('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('talent_pools_org_idx').on(table.organizationId)]
);

export const talentPoolMembers = pgTable(
  'talent_pool_members',
  {
    id: serial('id').primaryKey(),
    poolId: integer('pool_id')
      .references(() => talentPools.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    addedById: integer('added_by_id').references(() => users.id, { onDelete: 'set null' }),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('talent_pool_member_unique_idx').on(table.poolId, table.userId),
    index('talent_pool_members_user_idx').on(table.userId),
  ]
);

// ============================================================================
// 7. MESSAGING & NOTIFICATIONS
// ============================================================================

export const conversations = pgTable('conversations', {
  id: serial('id').primaryKey(),
  isRequest: boolean('is_request').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const conversationMembers = pgTable(
  'conversation_members',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .references(() => conversations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    accepted: boolean('accepted').notNull().default(true),
    lastReadAt: timestamp('last_read_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('conv_member_unique_idx').on(table.conversationId, table.userId),
    index('conv_member_user_idx').on(table.userId),
  ]
);

export const messages = pgTable(
  'messages',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .references(() => conversations.id, { onDelete: 'cascade' })
      .notNull(),
    senderId: integer('sender_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('messages_conv_created_idx').on(table.conversationId, table.createdAt)]
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    actorId: integer('actor_id').references(() => users.id, { onDelete: 'set null' }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    linkTab: text('link_tab').notNull().default('home'),
    entityId: integer('entity_id'),
    read: boolean('read').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('notifications_user_read_idx').on(table.userId, table.read),
    index('notifications_user_created_idx').on(table.userId, table.createdAt),
  ]
);

// ============================================================================
// 8. TRUST, MODERATION & AUDIT LOGS
// ============================================================================

export const reports = pgTable(
  'reports',
  {
    id: serial('id').primaryKey(),
    reporterId: integer('reporter_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    targetType: text('target_type').notNull(), // 'post' | 'comment' | 'user' | 'job' | 'organization' | 'message'
    targetId: integer('target_id').notNull(),
    reason: text('reason').notNull(),
    details: text('details').notNull().default(''),
    status: text('status').notNull().default('open'), // 'open' | 'resolved' | 'dismissed'
    reviewedById: integer('reviewed_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolutionNotes: text('resolution_notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('reports_status_idx').on(table.status),
    check(
      'reports_target_type_check',
      sql`${table.targetType} in ('post', 'comment', 'user', 'job', 'organization', 'message')`
    ),
    check('reports_status_check', sql`${table.status} in ('open', 'resolved', 'dismissed')`),
  ]
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: serial('id').primaryKey(),
    actorId: integer('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull().default('system'),
    targetId: integer('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ipAddress: text('ip_address').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('audit_created_idx').on(table.createdAt),
    index('audit_actor_idx').on(table.actorId),
  ]
);

// ============================================================================
// RELATIONS
// ============================================================================

export const usersRelations = relations(users, ({ one, many }) => ({
  profile: one(profiles, { fields: [users.id], references: [profiles.userId] }),
  sessions: many(sessions),
  posts: many(posts),
  organizationMemberships: many(organizationMembers),
  notifications: many(notifications),
  cvDocuments: many(cvDocuments),
  applications: many(jobApplications),
  coachThreads: many(coachThreads),
}));

export const profilesRelations = relations(profiles, ({ one }) => ({
  user: one(users, { fields: [profiles.userId], references: [users.id] }),
}));

export const organizationsRelations = relations(organizations, ({ one, many }) => ({
  creator: one(users, { fields: [organizations.createdById], references: [users.id] }),
  members: many(organizationMembers),
  jobs: many(jobs),
  interviews: many(interviews),
  talentPools: many(talentPools),
}));

export const organizationMembersRelations = relations(organizationMembers, ({ one }) => ({
  organization: one(organizations, {
    fields: [organizationMembers.organizationId],
    references: [organizations.id],
  }),
  user: one(users, { fields: [organizationMembers.userId], references: [users.id] }),
}));

export const postsRelations = relations(posts, ({ one, many }) => ({
  author: one(users, { fields: [posts.authorId], references: [users.id] }),
  organization: one(organizations, {
    fields: [posts.organizationId],
    references: [organizations.id],
  }),
  repostOf: one(posts, { fields: [posts.repostOfId], references: [posts.id] }),
  reactions: many(postReactions),
  comments: many(comments),
}));

export const commentsRelations = relations(comments, ({ one, many }) => ({
  post: one(posts, { fields: [comments.postId], references: [posts.id] }),
  author: one(users, { fields: [comments.authorId], references: [users.id] }),
  parent: one(comments, { fields: [comments.parentId], references: [comments.id] }),
  reactions: many(commentReactions),
}));

export const jobsRelations = relations(jobs, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [jobs.organizationId],
    references: [organizations.id],
  }),
  postedBy: one(users, { fields: [jobs.postedById], references: [users.id] }),
  applications: many(jobApplications),
}));

export const jobApplicationsRelations = relations(jobApplications, ({ one, many }) => ({
  job: one(jobs, { fields: [jobApplications.jobId], references: [jobs.id] }),
  applicant: one(users, { fields: [jobApplications.applicantId], references: [users.id] }),
  cvDocument: one(cvDocuments, {
    fields: [jobApplications.cvDocumentId],
    references: [cvDocuments.id],
  }),
  history: many(applicationHistory),
  interviews: many(interviews),
}));

export const applicationHistoryRelations = relations(applicationHistory, ({ one }) => ({
  application: one(jobApplications, {
    fields: [applicationHistory.applicationId],
    references: [jobApplications.id],
  }),
  changedBy: one(users, { fields: [applicationHistory.changedById], references: [users.id] }),
}));

export const interviewsRelations = relations(interviews, ({ one }) => ({
  organization: one(organizations, {
    fields: [interviews.organizationId],
    references: [organizations.id],
  }),
  application: one(jobApplications, {
    fields: [interviews.applicationId],
    references: [jobApplications.id],
  }),
  scheduledBy: one(users, { fields: [interviews.scheduledById], references: [users.id] }),
}));

export const talentPoolsRelations = relations(talentPools, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [talentPools.organizationId],
    references: [organizations.id],
  }),
  creator: one(users, { fields: [talentPools.createdById], references: [users.id] }),
  members: many(talentPoolMembers),
}));

export const talentPoolMembersRelations = relations(talentPoolMembers, ({ one }) => ({
  pool: one(talentPools, { fields: [talentPoolMembers.poolId], references: [talentPools.id] }),
  user: one(users, { fields: [talentPoolMembers.userId], references: [users.id] }),
  addedBy: one(users, { fields: [talentPoolMembers.addedById], references: [users.id] }),
}));

export const cvDocumentsRelations = relations(cvDocuments, ({ one }) => ({
  user: one(users, { fields: [cvDocuments.userId], references: [users.id] }),
}));

export const coachThreadsRelations = relations(coachThreads, ({ one, many }) => ({
  user: one(users, { fields: [coachThreads.userId], references: [users.id] }),
  job: one(jobs, { fields: [coachThreads.jobId], references: [jobs.id] }),
  cvDocument: one(cvDocuments, {
    fields: [coachThreads.cvDocumentId],
    references: [cvDocuments.id],
  }),
  messages: many(coachMessages),
}));

export const coachMessagesRelations = relations(coachMessages, ({ one }) => ({
  thread: one(coachThreads, { fields: [coachMessages.threadId], references: [coachThreads.id] }),
  user: one(users, { fields: [coachMessages.userId], references: [users.id] }),
}));

export const conversationsRelations = relations(conversations, ({ many }) => ({
  members: many(conversationMembers),
  messages: many(messages),
}));

export const conversationMembersRelations = relations(conversationMembers, ({ one }) => ({
  conversation: one(conversations, {
    fields: [conversationMembers.conversationId],
    references: [conversations.id],
  }),
  user: one(users, { fields: [conversationMembers.userId], references: [users.id] }),
}));

export const messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id],
  }),
  sender: one(users, { fields: [messages.senderId], references: [users.id] }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(users, { fields: [notifications.userId], references: [users.id] }),
  actor: one(users, { fields: [notifications.actorId], references: [users.id] }),
}));

export const reportsRelations = relations(reports, ({ one }) => ({
  reporter: one(users, { fields: [reports.reporterId], references: [users.id] }),
  reviewedBy: one(users, { fields: [reports.reviewedById], references: [users.id] }),
}));
