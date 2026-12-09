export type AppTab =
  | 'home'
  | 'network'
  | 'jobs'
  | 'coach'
  | 'messages'
  | 'notifications'
  | 'profile'
  | 'employers'
  | 'admin';

export type AccountType = 'professional' | 'student' | 'recruiter' | 'company_admin';

export type ReactionType =
  | 'like'
  | 'love'
  | 'celebrate'
  | 'support'
  | 'insightful'
  | 'funny'
  | 'dislike'
  | 'hate';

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

export interface UserAccount {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: 'user' | 'moderator' | 'admin' | 'superadmin';
  accountType?: AccountType;
  status: 'active' | 'suspended';
  mfaEnabled: boolean;
  emailVerified: boolean;
}

export interface UserProfile {
  id: number;
  userId: number;
  headline: string;
  about: string;
  location: string;
  country: string;
  currentPosition: string;
  avatarUrl: string;
  coverUrl: string;
  website: string;
  linkedinUrl: string;
  githubUrl: string;
  visibility: 'public' | 'connections' | 'private';
  showEmail: boolean;
  openToWork: boolean;
  readReceiptsEnabled: boolean;
  experiences: ExperienceItem[];
  education: EducationItem[];
  skills: string[];
  certificates: CertificateItem[];
  projects: ProjectItem[];
  achievements: string[];
  languages: string[];
}

export interface OrganizationSummary {
  id: number;
  name: string;
  slug: string;
  industry: string;
  location: string;
  country: string;
  website: string;
  description: string;
  logoUrl: string;
  coverUrl: string;
  size: string;
  verified: boolean;
  verificationStatus: 'pending' | 'verified' | 'rejected';
  status: 'active' | 'suspended';
  memberRole?: 'owner' | 'admin' | 'recruiter' | 'hiring_manager' | 'interviewer' | 'viewer' | null;
}

export interface FeedPost {
  id: number;
  authorId: number;
  authorName: string;
  authorHeadline: string;
  authorAvatar: string;
  authorLocation: string;
  organizationId: number | null;
  organization: { id: number; name: string; verified: boolean } | null;
  content: string;
  imageUrl: string | null;
  videoUrl: string | null;
  videoDurationSeconds?: number | null;
  topic: string;
  postType: 'update' | 'achievement' | 'article' | 'repost';
  visibility: 'public' | 'connections';
  reactionCount: number;
  reactionBreakdown?: Partial<Record<ReactionType, number>>;
  commentCount: number;
  userReaction: ReactionType | string | null;
  isSaved: boolean;
  viewsCount?: number;
  clicksCount?: number;
  createdAt: string;
}

export interface PostAnalytics {
  postId: number;
  contentPreview: string;
  topic: string;
  visibility: 'public' | 'connections';
  createdAt: string;
  viewsCount: number;
  uniqueViewers: number;
  clicksCount: number;
  reactionsCount: number;
  reactionBreakdown: Partial<Record<ReactionType, number>>;
  commentsCount: number;
  savesCount: number;
  repostsCount: number;
  totalEngagements: number;
  ctr: number;
  engagementRate: number;
}

export interface JobListing {
  id: number;
  organizationId: number;
  title: string;
  department?: string;
  description: string;
  requirements: string;
  location: string;
  country: string;
  workArrangement: 'remote' | 'hybrid' | 'onsite';
  employmentType: 'full-time' | 'part-time' | 'contract' | 'internship';
  experienceLevel: 'entry' | 'mid' | 'senior' | 'executive';
  salaryRange: string;
  status: 'draft' | 'published' | 'paused' | 'closed' | 'archived' | 'moderated';
  expiresAt?: string | null;
  createdAt: string;
  organization: {
    id: number;
    name: string;
    slug: string;
    industry: string;
    verified: boolean;
    location: string;
    country: string;
  };
  isSaved?: boolean;
  applicationStage?: string | null;
}

export interface CvDocumentSummary {
  id: number;
  userId: number;
  title: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  extractedText: string;
  isPrimary: boolean;
  hasFile?: boolean;
  createdAt: string;
}

export interface CvMatchAnalysis {
  id: number;
  cvDocumentId: number | null;
  jobId: number | null;
  matchScore: number;
  targetJobTitle: string;
  jobDescription: string;
  summary: string;
  strengths: string[];
  weaknesses: string[];
  recommendations: string[];
  tailoredBullets: string[];
  matchNotes: string;
  createdAt: string;
}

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

export interface CoachThreadSummary {
  id: number;
  title: string;
  focusArea: string;
  jobId: number | null;
  cvDocumentId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CoachMessageItem {
  id: number | string;
  threadId?: number;
  role: 'user' | 'assistant';
  text: string;
  actionSteps: CoachActionStep[];
  suggestedPrompts: string[];
  createdAt?: string;
}

export interface FairUseQuota {
  used: number;
  limit: number;
  remaining: number;
  dailyUsed?: number;
  dailyLimit?: number;
  dailyRemaining?: number;
}

export interface AiInterviewSessionSummary {
  id: number;
  targetRole: string;
  experienceLevel: string;
  questions: InterviewQuestionItem[];
  overallFeedback: string;
  status: 'active' | 'completed';
  createdAt: string;
  updatedAt: string;
}
