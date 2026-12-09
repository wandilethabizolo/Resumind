import { Router } from 'express';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import {
  applicationHistory,
  interviews,
  jobApplications,
  jobs,
  organizationMembers,
  organizations,
  profiles,
  talentPoolMembers,
  talentPools,
  users,
} from '../../db/schema.ts';
import { AuthRequest, requireAuth, requireOrgRole, requireRole } from '../middleware/auth.ts';
import { getClientIp, recordAuditEvent } from '../services/audit.ts';
import {
  draftJobDescriptionWithGemini,
  enforceAiFairUse,
  explainCandidateMatchWithGemini,
  generateInterviewQuestionsWithGemini,
} from '../services/gemini.ts';
import { createNotification } from '../services/notifications.ts';
import { buildInterviewIcs } from '../services/notificationsDispatch.ts';

const router = Router();

const ALL_ORG_ROLES = ['owner', 'admin', 'recruiter', 'hiring_manager', 'interviewer', 'viewer'];
const RECRUITING_ROLES = ['owner', 'admin', 'recruiter'];
const INTERVIEW_FEEDBACK_ROLES = ['owner', 'admin', 'recruiter', 'hiring_manager', 'interviewer'];

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

router.get('/', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ organizations: [] });
  }

  const qStr = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const userId = req.dbUser!.id;

  const [orgRows, myMemberships] = await Promise.all([
    db
      .select()
      .from(organizations)
      .where(
        and(
          eq(organizations.status, 'active'),
          qStr
            ? or(
                ilike(organizations.name, `%${qStr}%`),
                ilike(organizations.industry, `%${qStr}%`),
                ilike(organizations.location, `%${qStr}%`),
                ilike(organizations.country, `%${qStr}%`)
              )
            : sql`true`
        )
      )
      .orderBy(desc(organizations.createdAt))
      .limit(50),
    db
      .select({
        organizationId: organizationMembers.organizationId,
        role: organizationMembers.role,
      })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.userId, userId), eq(organizationMembers.status, 'active'))),
  ]);

  const roleMap = new Map<number, string>(myMemberships.map((m) => [m.organizationId, m.role]));

  res.json({
    organizations: orgRows.map((o) => ({
      id: o.id,
      name: o.name,
      slug: o.slug,
      industry: o.industry,
      location: o.location,
      country: o.country,
      website: o.website,
      description: o.description,
      logoUrl: o.logoUrl,
      coverUrl: o.coverUrl,
      size: o.size,
      verified: o.verified,
      verificationStatus: o.verificationStatus,
      status: o.status,
      memberRole: roleMap.get(o.id) ?? null,
    })),
  });
});

router.post('/', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(160),
    industry: z.string().trim().max(120).optional(),
    location: z.string().trim().max(120).optional(),
    country: z.string().trim().max(120).optional(),
    website: z.string().trim().max(400).optional(),
    description: z.string().trim().max(4000).optional(),
    size: z.string().trim().max(80).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Organization name must be at least 2 characters' });
  }
  if (!isPostgresActive()) {
    return res.status(503).json({ error: 'PostgreSQL database is not configured' });
  }

  const data = parsed.data;
  const userId = req.dbUser!.id;
  const slugBase = data.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
  const slug = `${slugBase || 'org'}-${Date.now().toString(36)}`;

  const created = await db.transaction(async (tx) => {
    const [org] = await tx
      .insert(organizations)
      .values({
        name: data.name,
        slug: slug.slice(0, 180),
        industry: data.industry || 'Technology',
        location: data.location || 'Mbabane',
        country: data.country || 'Eswatini',
        website: data.website || '',
        description: data.description || '',
        size: data.size || '11-50 employees',
        verified: false,
        verificationStatus: 'pending',
        status: 'active',
        createdById: userId,
      })
      .returning();

    await tx.insert(organizationMembers).values({
      organizationId: org.id,
      userId,
      role: 'owner',
      status: 'active',
    });

    return org;
  });

  await recordAuditEvent({
    actorId: userId,
    action: 'organization.create',
    targetType: 'organization',
    targetId: created.id,
    ipAddress: getClientIp(req),
  });

  res.status(201).json({
    organization: {
      ...created,
      memberRole: 'owner',
    },
  });
});

router.patch('/:id', requireAuth, requireOrgRole(['owner', 'admin']), async (req: AuthRequest, res) => {
  const orgId = Number(req.params.id);
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Organization not found' });
  }

  const [existing] = await db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!existing) {
    return res.status(404).json({ error: 'Organization not found' });
  }

  const schema = z.object({
    name: z.string().trim().min(2).max(160).optional(),
    industry: z.string().trim().max(120).optional(),
    location: z.string().trim().max(120).optional(),
    country: z.string().trim().max(120).optional(),
    website: z.string().trim().max(400).optional(),
    description: z.string().trim().max(4000).optional(),
    size: z.string().trim().max(80).optional(),
    logoUrl: z.string().max(250000).optional(),
    coverUrl: z.string().max(350000).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid organization update payload' });
  }

  const b = parsed.data;
  const [updated] = await db
    .update(organizations)
    .set({
      name: b.name ?? existing.name,
      industry: b.industry ?? existing.industry,
      location: b.location ?? existing.location,
      country: b.country ?? existing.country,
      website: b.website ?? existing.website,
      description: b.description ?? existing.description,
      size: b.size ?? existing.size,
      logoUrl: b.logoUrl ?? existing.logoUrl,
      coverUrl: b.coverUrl ?? existing.coverUrl,
      updatedAt: new Date(),
    })
    .where(eq(organizations.id, orgId))
    .returning();

  res.json({ organization: updated });
});

router.post(
  '/:id/verify-request',
  requireAuth,
  requireOrgRole(['owner', 'admin']),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    if (!isPostgresActive()) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const [updated] = await db
      .update(organizations)
      .set({ verificationStatus: 'pending', updatedAt: new Date() })
      .where(eq(organizations.id, orgId))
      .returning();

    if (!updated) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    await recordAuditEvent({
      actorId: req.dbUser!.id,
      action: 'organization.verify.request',
      targetType: 'organization',
      targetId: orgId,
      ipAddress: getClientIp(req),
    });

    res.json({ organization: updated });
  }
);

router.patch(
  '/:id/verification',
  requireAuth,
  requireRole(['moderator', 'admin', 'superadmin']),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const schema = z.object({
      verificationStatus: z.enum(['pending', 'verified', 'rejected']),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!Number.isInteger(orgId) || orgId <= 0 || !parsed.success) {
      return res.status(400).json({ error: 'Invalid organization verification update' });
    }
    if (!isPostgresActive()) {
      return res.json({
        organization: {
          id: orgId,
          verified: parsed.data.verificationStatus === 'verified',
          verificationStatus: parsed.data.verificationStatus,
        },
      });
    }

    const nextStatus = parsed.data.verificationStatus;
    const [updated] = await db
      .update(organizations)
      .set({
        verified: nextStatus === 'verified',
        verificationStatus: nextStatus,
        updatedAt: new Date(),
      })
      .where(eq(organizations.id, orgId))
      .returning();

    if (!updated) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    await recordAuditEvent({
      actorId: req.dbUser!.id,
      action: `organization.verification.${nextStatus}`,
      targetType: 'organization',
      targetId: orgId,
      ipAddress: getClientIp(req),
    });

    res.json({ organization: updated });
  }
);

router.get('/:id/members', requireAuth, requireOrgRole(ALL_ORG_ROLES), async (req: AuthRequest, res) => {
  const orgId = Number(req.params.id);
  if (!isPostgresActive()) {
    return res.json({ members: [] });
  }

  const rows = await db
    .select({
      member: organizationMembers,
      user: { id: users.id, fullName: users.fullName, email: users.email },
      profile: { headline: profiles.headline },
    })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(
      and(
        eq(organizationMembers.organizationId, orgId),
        sql`${organizationMembers.status} in ('active', 'suspended')`
      )
    )
    .orderBy(organizationMembers.createdAt);

  res.json({
    members: rows.map((r) => ({
      id: r.member.id,
      organizationId: r.member.organizationId,
      userId: r.user.id,
      fullName: r.user.fullName,
      email: r.user.email,
      headline: r.profile?.headline || '',
      role: r.member.role,
      status: r.member.status,
      createdAt: r.member.createdAt.toISOString(),
    })),
  });
});

router.post('/:id/members', requireAuth, requireOrgRole(['owner', 'admin']), async (req: AuthRequest, res) => {
  const orgId = Number(req.params.id);
  const schema = z.object({
    email: z.string().email(),
    role: z.enum(['admin', 'recruiter', 'hiring_manager', 'interviewer', 'viewer']).default('recruiter'),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid email and team role required' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'No registered ResuMind user found with that email' });
  }

  const targetEmail = parsed.data.email.trim().toLowerCase();
  const [targetUser, org] = await Promise.all([
    db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${targetEmail}`)
      .limit(1)
      .then((r) => r[0]),
    db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1).then((r) => r[0]),
  ]);

  if (!org) return res.status(404).json({ error: 'Organization not found' });
  if (!targetUser) {
    return res.status(404).json({ error: 'No registered ResuMind user found with that email' });
  }

  const [existing] = await db
    .select()
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, orgId),
        eq(organizationMembers.userId, targetUser.id)
      )
    )
    .limit(1);

  if (existing?.role === 'owner') {
    return res.status(400).json({ error: 'Cannot reassign organization owner role' });
  }

  let savedMember;
  if (existing) {
    [savedMember] = await db
      .update(organizationMembers)
      .set({ role: parsed.data.role, status: 'active' })
      .where(eq(organizationMembers.id, existing.id))
      .returning();
  } else {
    [savedMember] = await db
      .insert(organizationMembers)
      .values({
        organizationId: orgId,
        userId: targetUser.id,
        role: parsed.data.role,
        status: 'active',
      })
      .returning();
  }

  await createNotification({
    userId: targetUser.id,
    actorId: req.dbUser!.id,
    type: 'organization_invite',
    title: `You were added as ${parsed.data.role.replace('_', ' ')} to ${org.name}`,
    linkTab: 'employers',
    entityId: orgId,
  });

  res.status(201).json({
    member: {
      id: savedMember.id,
      organizationId: orgId,
      userId: targetUser.id,
      fullName: targetUser.fullName,
      email: targetUser.email,
      role: savedMember.role,
      status: savedMember.status,
    },
  });
});

router.delete(
  '/:id/members/:memberId',
  requireAuth,
  requireOrgRole(['owner', 'admin']),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const memberId = Number(req.params.memberId);
    if (!Number.isInteger(memberId) || memberId <= 0 || !isPostgresActive()) {
      return res.status(404).json({ error: 'Team member not found' });
    }

    const [member] = await db
      .select()
      .from(organizationMembers)
      .where(and(eq(organizationMembers.id, memberId), eq(organizationMembers.organizationId, orgId)))
      .limit(1);

    if (!member) {
      return res.status(404).json({ error: 'Team member not found' });
    }
    if (member.role === 'owner') {
      return res.status(400).json({ error: 'Cannot modify or remove organization owner' });
    }

    await db
      .update(organizationMembers)
      .set({ status: 'removed' })
      .where(eq(organizationMembers.id, memberId));

    res.json({ removed: true });
  }
);

router.patch(
  '/:id/members/:memberId',
  requireAuth,
  requireOrgRole(['owner', 'admin']),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const memberId = Number(req.params.memberId);
    if (!Number.isInteger(memberId) || memberId <= 0 || !isPostgresActive()) {
      return res.status(404).json({ error: 'Team member not found' });
    }

    const schema = z.object({
      role: z.enum(['admin', 'recruiter', 'hiring_manager', 'interviewer', 'viewer']).optional(),
      status: z.enum(['active', 'suspended']).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid member update payload' });
    }

    const [member] = await db
      .select()
      .from(organizationMembers)
      .where(and(eq(organizationMembers.id, memberId), eq(organizationMembers.organizationId, orgId)))
      .limit(1);

    if (!member) {
      return res.status(404).json({ error: 'Team member not found' });
    }
    if (member.role === 'owner') {
      return res.status(400).json({ error: 'Cannot modify or remove organization owner' });
    }

    const [updated] = await db
      .update(organizationMembers)
      .set({
        role: parsed.data.role ?? member.role,
        status: parsed.data.status ?? member.status,
      })
      .where(eq(organizationMembers.id, memberId))
      .returning();

    res.json({ member: updated });
  }
);

router.get('/:id/jobs', requireAuth, requireOrgRole(ALL_ORG_ROLES), async (req: AuthRequest, res) => {
  const orgId = Number(req.params.id);
  if (!isPostgresActive()) {
    return res.json({ jobs: [] });
  }

  const [jobRows, appCountRows] = await Promise.all([
    db
      .select()
      .from(jobs)
      .where(eq(jobs.organizationId, orgId))
      .orderBy(desc(jobs.createdAt)),
    db
      .select({
        jobId: jobApplications.jobId,
        count: sql<number>`count(*)::int`,
      })
      .from(jobApplications)
      .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
      .where(eq(jobs.organizationId, orgId))
      .groupBy(jobApplications.jobId),
  ]);

  const counts = new Map<number, number>(appCountRows.map((c) => [c.jobId, c.count]));
  res.json({
    jobs: jobRows.map((j) => ({
      ...j,
      expiresAt: j.expiresAt ? j.expiresAt.toISOString() : null,
      createdAt: j.createdAt.toISOString(),
      updatedAt: j.updatedAt.toISOString(),
      applicantCount: counts.get(j.id) ?? 0,
    })),
  });
});

router.post('/:id/jobs', requireAuth, requireOrgRole(RECRUITING_ROLES), async (req: AuthRequest, res) => {
  const orgId = Number(req.params.id);
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Organization not found' });
  }

  const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!org || org.status === 'suspended') {
    return res.status(403).json({ error: 'Organization not found or suspended' });
  }

  const schema = z.object({
    title: z.string().trim().min(2).max(160),
    department: z.string().trim().max(120).default('General'),
    description: z.string().trim().min(10).max(12000),
    requirements: z.string().trim().max(8000).default(''),
    location: z.string().trim().min(1).max(120).default('Mbabane'),
    country: z.string().trim().min(1).max(120).default('Eswatini'),
    workArrangement: z.enum(['remote', 'hybrid', 'onsite']).default('hybrid'),
    employmentType: z.enum(['full-time', 'part-time', 'contract', 'internship']).default('full-time'),
    experienceLevel: z.enum(['entry', 'mid', 'senior', 'executive']).default('mid'),
    salaryRange: z.string().trim().max(120).default(''),
    status: z.enum(['draft', 'published', 'paused', 'closed', 'archived']).default('published'),
    expiresAt: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid job title and description are required' });
  }

  const d = parsed.data;
  const expiresAtDate = d.expiresAt ? new Date(d.expiresAt) : null;
  const [created] = await db
    .insert(jobs)
    .values({
      organizationId: orgId,
      postedById: req.dbUser!.id,
      title: d.title,
      department: d.department || 'General',
      description: d.description,
      requirements: d.requirements,
      location: d.location,
      country: d.country,
      workArrangement: d.workArrangement,
      employmentType: d.employmentType,
      experienceLevel: d.experienceLevel,
      salaryRange: d.salaryRange,
      status: d.status,
      expiresAt: expiresAtDate && !Number.isNaN(expiresAtDate.getTime()) ? expiresAtDate : null,
    })
    .returning();

  res.status(201).json({
    job: {
      ...created,
      expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
      applicantCount: 0,
    },
  });
});

router.patch(
  '/:id/jobs/:jobId',
  requireAuth,
  requireOrgRole(RECRUITING_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const jobId = Number(req.params.jobId);
    if (!Number.isInteger(jobId) || jobId <= 0 || !isPostgresActive()) {
      return res.status(404).json({ error: 'Job not found in this organization' });
    }

    const [existing] = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.organizationId, orgId)))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Job not found in this organization' });
    }

    const schema = z.object({
      title: z.string().trim().min(2).max(160).optional(),
      department: z.string().trim().max(120).optional(),
      description: z.string().trim().min(10).max(12000).optional(),
      requirements: z.string().trim().max(8000).optional(),
      location: z.string().trim().max(120).optional(),
      country: z.string().trim().max(120).optional(),
      workArrangement: z.enum(['remote', 'hybrid', 'onsite']).optional(),
      employmentType: z.enum(['full-time', 'part-time', 'contract', 'internship']).optional(),
      experienceLevel: z.enum(['entry', 'mid', 'senior', 'executive']).optional(),
      salaryRange: z.string().trim().max(120).optional(),
      status: z.enum(['draft', 'published', 'paused', 'closed', 'archived']).optional(),
      expiresAt: z.string().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid job update payload' });
    }

    const d = parsed.data;
    const [updated] = await db
      .update(jobs)
      .set({
        title: d.title ?? existing.title,
        department: d.department ?? existing.department,
        description: d.description ?? existing.description,
        requirements: d.requirements ?? existing.requirements,
        location: d.location ?? existing.location,
        country: d.country ?? existing.country,
        workArrangement: d.workArrangement ?? existing.workArrangement,
        employmentType: d.employmentType ?? existing.employmentType,
        experienceLevel: d.experienceLevel ?? existing.experienceLevel,
        salaryRange: d.salaryRange ?? existing.salaryRange,
        status: d.status ?? existing.status,
        expiresAt:
          d.expiresAt !== undefined
            ? d.expiresAt && !Number.isNaN(new Date(d.expiresAt).getTime())
              ? new Date(d.expiresAt)
              : null
            : existing.expiresAt,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, jobId))
      .returning();

    res.json({ job: updated });
  }
);

router.get('/:id/applications', requireAuth, requireOrgRole(ALL_ORG_ROLES), async (req: AuthRequest, res) => {
  const orgId = Number(req.params.id);
  if (!isPostgresActive()) {
    return res.json({ applications: [] });
  }

  const rows = await db
    .select({
      app: jobApplications,
      job: jobs,
      applicant: { id: users.id, fullName: users.fullName, email: users.email },
      profile: profiles,
    })
    .from(jobApplications)
    .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
    .innerJoin(users, eq(users.id, jobApplications.applicantId))
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(eq(jobs.organizationId, orgId))
    .orderBy(desc(jobApplications.createdAt));

  const appIds = rows.map((r) => r.app.id);
  const historyRows =
    appIds.length > 0
      ? await db
          .select()
          .from(applicationHistory)
          .where(inArray(applicationHistory.applicationId, appIds))
          .orderBy(applicationHistory.createdAt)
      : [];

  const historyByApp = new Map<number, typeof historyRows>();
  for (const h of historyRows) {
    const list = historyByApp.get(h.applicationId) || [];
    list.push(h);
    historyByApp.set(h.applicationId, list);
  }

  const applications = rows.map(({ app, job, applicant, profile }) => {
    const hasCvSnapshot = Boolean(
      app.cvDocumentId || app.cvExtractedText || app.cvStorageKey || app.cvTitle
    );
    return {
      id: app.id,
      jobId: app.jobId,
      applicantId: app.applicantId,
      cvDocumentId: app.cvDocumentId ?? null,
      coverLetter: app.coverLetter,
      stage: app.stage,
      employerNotes: app.employerNotes,
      createdAt: app.createdAt.toISOString(),
      updatedAt: app.updatedAt.toISOString(),
      jobTitle: job.title,
      jobDescription: job.description,
      jobRequirements: job.requirements,
      applicant: {
        id: applicant.id,
        fullName: applicant.fullName,
        email: applicant.email,
      },
      profile: {
        headline: profile?.headline || '',
        location: profile?.location || '',
        country: profile?.country || '',
        skills: profile?.skills || [],
        avatarUrl: profile?.avatarUrl || '',
      },
      cvDocument: hasCvSnapshot
        ? {
            id: app.cvDocumentId ?? app.id,
            title: app.cvTitle || 'Submitted CV',
            fileName:
              app.cvFileName ||
              `${applicant.fullName.replace(/[^a-zA-Z0-9_-]+/g, '_')}_CV.txt`,
            extractedText: app.cvExtractedText || '',
            hasFile: Boolean(app.cvStorageKey || app.cvExtractedText),
          }
        : null,
      history: (historyByApp.get(app.id) || []).map((h) => ({
        id: h.id,
        fromStage: h.fromStage,
        toStage: h.toStage,
        note: h.note,
        createdAt: h.createdAt.toISOString(),
      })),
    };
  });

  res.json({ applications });
});

router.patch(
  '/:id/applications/:appId/stage',
  requireAuth,
  requireOrgRole(['owner', 'admin', 'recruiter', 'hiring_manager']),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const appId = Number(req.params.appId);
    if (!Number.isInteger(appId) || appId <= 0 || !isPostgresActive()) {
      return res.status(404).json({ error: 'Application not found for this organization' });
    }

    const schema = z.object({
      stage: z.enum([
        'submitted',
        'screening',
        'shortlisted',
        'interview',
        'offer',
        'hired',
        'rejected',
      ]),
      note: z.string().max(1000).optional(),
      employerNotes: z.string().max(4000).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid application stage update' });
    }

    const [row] = await db
      .select({ app: jobApplications, job: jobs })
      .from(jobApplications)
      .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
      .where(and(eq(jobApplications.id, appId), eq(jobs.organizationId, orgId)))
      .limit(1);

    if (!row) {
      return res.status(404).json({ error: 'Application not found for this organization' });
    }

    const prevStage = row.app.stage;
    const nextStage = parsed.data.stage;

    const updated = await db.transaction(async (tx) => {
      const [app] = await tx
        .update(jobApplications)
        .set({
          stage: nextStage,
          employerNotes:
            parsed.data.employerNotes !== undefined
              ? parsed.data.employerNotes
              : row.app.employerNotes,
          updatedAt: new Date(),
        })
        .where(eq(jobApplications.id, appId))
        .returning();

      if (prevStage !== nextStage || parsed.data.note) {
        await tx.insert(applicationHistory).values({
          applicationId: appId,
          fromStage: prevStage,
          toStage: nextStage,
          changedById: req.dbUser!.id,
          note: parsed.data.note || '',
        });
      }
      return app;
    });

    if (prevStage !== nextStage) {
      await createNotification({
        userId: row.app.applicantId,
        actorId: req.dbUser!.id,
        type: 'application_stage',
        title: `Application update: ${row.job.title}`,
        body: `Your application moved to "${nextStage}" stage.`,
        linkTab: 'jobs',
        entityId: row.job.id,
      });
    }

    res.json({ application: updated });
  }
);

router.patch(
  '/:id/applications/:appId/notes',
  requireAuth,
  requireOrgRole(INTERVIEW_FEEDBACK_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const appId = Number(req.params.appId);
    if (!Number.isInteger(appId) || appId <= 0 || !isPostgresActive()) {
      return res.status(404).json({ error: 'Application not found for this organization' });
    }

    const [row] = await db
      .select({ app: jobApplications })
      .from(jobApplications)
      .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
      .where(and(eq(jobApplications.id, appId), eq(jobs.organizationId, orgId)))
      .limit(1);

    if (!row) {
      return res.status(404).json({ error: 'Application not found for this organization' });
    }

    const notes = typeof req.body?.employerNotes === 'string' ? req.body.employerNotes.slice(0, 4000) : '';
    const [updated] = await db
      .update(jobApplications)
      .set({ employerNotes: notes, updatedAt: new Date() })
      .where(eq(jobApplications.id, appId))
      .returning();

    res.json({ application: updated });
  }
);

router.get('/:id/talent', requireAuth, requireOrgRole(RECRUITING_ROLES), async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ candidates: [], total: 0, page: 1, totalPages: 1 });
  }

  const qStr = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const locStr = typeof req.query.location === 'string' ? req.query.location.trim().toLowerCase() : '';
  const skillStr = typeof req.query.skill === 'string' ? req.query.skill.trim().toLowerCase() : '';
  const openOnly = req.query.openToWork === 'true';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limitNum = Math.min(25, Math.max(1, Number(req.query.limit) || 10));

  const rows = await db
    .select({
      profile: profiles,
      user: { id: users.id, fullName: users.fullName, email: users.email, status: users.status },
    })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(and(eq(profiles.visibility, 'public'), eq(users.status, 'active')))
    .limit(150);

  const filtered = rows
    .filter(({ profile: p, user: u }) => {
      if (openOnly && !p.openToWork) return false;
      if (qStr) {
        const hay = `${u.fullName} ${p.headline} ${p.about} ${(p.skills || []).join(' ')}`.toLowerCase();
        if (!hay.includes(qStr)) return false;
      }
      if (locStr && !`${p.location} ${p.country}`.toLowerCase().includes(locStr)) return false;
      if (skillStr && !(p.skills || []).some((s) => s.toLowerCase().includes(skillStr))) return false;
      return true;
    })
    .map(({ profile: p, user: u }) => ({
      ...p,
      userId: u.id,
      fullName: u.fullName,
      email: p.showEmail ? p.contactEmail || u.email : '',
    }));

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limitNum));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * limitNum;

  res.json({
    candidates: filtered.slice(start, start + limitNum),
    total,
    page: safePage,
    totalPages,
  });
});

router.post(
  '/:id/talent/:candidateId/invite',
  requireAuth,
  requireOrgRole(RECRUITING_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const candidateId = Number(req.params.candidateId);
    const jobId = Number(req.body?.jobId);

    if (!Number.isInteger(candidateId) || candidateId <= 0 || !Number.isInteger(jobId) || jobId <= 0) {
      return res.status(400).json({ error: 'Candidate ID and published job ID are required' });
    }
    if (!isPostgresActive()) {
      return res.json({ invited: true });
    }

    const [orgRow, jobRow, candidateRow] = await Promise.all([
      db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1).then((r) => r[0]),
      db
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, jobId), eq(jobs.organizationId, orgId), eq(jobs.status, 'published')))
        .limit(1)
        .then((r) => r[0]),
      db.select({ id: users.id }).from(users).where(eq(users.id, candidateId)).limit(1).then((r) => r[0]),
    ]);

    if (!jobRow) {
      return res.status(404).json({ error: 'Select a published vacancy from this organization' });
    }
    if (!candidateRow) {
      return res.status(404).json({ error: 'Candidate not found' });
    }

    const orgName = orgRow?.name || 'An employer on ResuMind';
    const customMsg = typeof req.body?.message === 'string' ? req.body.message.trim() : '';

    await createNotification({
      userId: candidateId,
      actorId: req.dbUser!.id,
      type: 'job_invitation',
      title: `Invitation to apply: ${jobRow.title}`,
      body: customMsg || `${orgName} invited you to review and apply for "${jobRow.title}".`,
      linkTab: 'jobs',
      entityId: jobId,
    });

    res.json({ invited: true });
  }
);

router.get('/:id/talent-pools', requireAuth, requireOrgRole(ALL_ORG_ROLES), async (req: AuthRequest, res) => {
  const orgId = Number(req.params.id);
  if (!isPostgresActive()) {
    return res.json({ pools: [] });
  }

  const poolRows = await db
    .select()
    .from(talentPools)
    .where(eq(talentPools.organizationId, orgId))
    .orderBy(desc(talentPools.createdAt));

  const poolIds = poolRows.map((p) => p.id);
  const memberRows =
    poolIds.length > 0
      ? await db
          .select({
            member: talentPoolMembers,
            fullName: users.fullName,
            headline: profiles.headline,
            location: profiles.location,
            skills: profiles.skills,
          })
          .from(talentPoolMembers)
          .innerJoin(users, eq(users.id, talentPoolMembers.userId))
          .leftJoin(profiles, eq(profiles.userId, users.id))
          .where(inArray(talentPoolMembers.poolId, poolIds))
      : [];

  res.json({
    pools: poolRows.map((p) => ({
      ...p,
      createdAt: p.createdAt.toISOString(),
      members: memberRows
        .filter((m) => m.member.poolId === p.id)
        .map((m) => ({
          id: m.member.id,
          poolId: m.member.poolId,
          userId: m.member.userId,
          fullName: m.fullName,
          headline: m.headline || '',
          location: m.location || '',
          skills: m.skills || [],
          notes: m.member.notes,
        })),
    })),
  });
});

router.post(
  '/:id/talent-pools',
  requireAuth,
  requireOrgRole(RECRUITING_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const schema = z.object({
      name: z.string().trim().min(1).max(120),
      description: z.string().trim().max(1000).default(''),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Talent pool name is required' });
    }
    if (!isPostgresActive()) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const [created] = await db
      .insert(talentPools)
      .values({
        organizationId: orgId,
        name: parsed.data.name,
        description: parsed.data.description,
        createdById: req.dbUser!.id,
      })
      .returning();

    res.status(201).json({
      pool: {
        ...created,
        createdAt: created.createdAt.toISOString(),
        members: [],
      },
    });
  }
);

router.post(
  '/:id/talent-pools/:poolId/members',
  requireAuth,
  requireOrgRole(RECRUITING_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const poolId = Number(req.params.poolId);
    const candidateId = Number(req.body?.userId);
    if (!Number.isInteger(poolId) || !Number.isInteger(candidateId) || !isPostgresActive()) {
      return res.status(404).json({ error: 'Talent pool not found' });
    }

    const [pool] = await db
      .select()
      .from(talentPools)
      .where(and(eq(talentPools.id, poolId), eq(talentPools.organizationId, orgId)))
      .limit(1);
    if (!pool) {
      return res.status(404).json({ error: 'Talent pool not found' });
    }

    const [created] = await db
      .insert(talentPoolMembers)
      .values({
        poolId,
        userId: candidateId,
        addedById: req.dbUser!.id,
        notes: typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 1000) : '',
      })
      .onConflictDoNothing()
      .returning();

    res.status(201).json({ member: created ?? { poolId, userId: candidateId } });
  }
);

router.delete(
  '/:id/talent-pools/:poolId/members/:memberId',
  requireAuth,
  requireOrgRole(RECRUITING_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const poolId = Number(req.params.poolId);
    const memberId = Number(req.params.memberId);
    if (!isPostgresActive()) {
      return res.status(404).json({ error: 'Talent pool not found' });
    }

    const [pool] = await db
      .select({ id: talentPools.id })
      .from(talentPools)
      .where(and(eq(talentPools.id, poolId), eq(talentPools.organizationId, orgId)))
      .limit(1);
    if (!pool) {
      return res.status(404).json({ error: 'Talent pool not found' });
    }

    await db
      .delete(talentPoolMembers)
      .where(and(eq(talentPoolMembers.id, memberId), eq(talentPoolMembers.poolId, poolId)));

    res.json({ removed: true });
  }
);

router.get('/:id/interviews', requireAuth, requireOrgRole(ALL_ORG_ROLES), async (req: AuthRequest, res) => {
  const orgId = Number(req.params.id);
  if (!isPostgresActive()) {
    return res.json({ interviews: [] });
  }

  const rows = await db
    .select({
      interview: interviews,
      app: jobApplications,
      jobTitle: jobs.title,
      candidateName: users.fullName,
    })
    .from(interviews)
    .innerJoin(jobApplications, eq(jobApplications.id, interviews.applicationId))
    .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
    .innerJoin(users, eq(users.id, jobApplications.applicantId))
    .where(eq(interviews.organizationId, orgId))
    .orderBy(desc(interviews.scheduledAt));

  res.json({
    interviews: rows.map((r) => ({
      ...r.interview,
      scheduledAt: r.interview.scheduledAt.toISOString(),
      createdAt: r.interview.createdAt.toISOString(),
      updatedAt: r.interview.updatedAt.toISOString(),
      jobTitle: r.jobTitle,
      candidateName: r.candidateName,
      candidateId: r.app.applicantId,
    })),
  });
});

router.post(
  '/:id/interviews',
  requireAuth,
  requireOrgRole(['owner', 'admin', 'recruiter', 'hiring_manager']),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    if (!isPostgresActive()) {
      return res.status(404).json({ error: 'Application not found for this organization' });
    }

    const schema = z.object({
      applicationId: z.number().int().positive(),
      interviewType: z.enum(['video', 'in_person', 'phone']).default('video'),
      scheduledAt: z.string().min(4),
      locationOrLink: z.string().max(500).default(''),
      notes: z.string().max(2000).default(''),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid interview schedule payload' });
    }
    const scheduledDate = new Date(parsed.data.scheduledAt);
    if (Number.isNaN(scheduledDate.getTime())) {
      return res.status(400).json({ error: 'Invalid interview date/time' });
    }

    const [row] = await db
      .select({ app: jobApplications, job: jobs })
      .from(jobApplications)
      .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
      .where(
        and(eq(jobApplications.id, parsed.data.applicationId), eq(jobs.organizationId, orgId))
      )
      .limit(1);

    if (!row) {
      return res.status(404).json({ error: 'Application not found for this organization' });
    }

    const created = await db.transaction(async (tx) => {
      const [iv] = await tx
        .insert(interviews)
        .values({
          organizationId: orgId,
          applicationId: row.app.id,
          scheduledById: req.dbUser!.id,
          interviewType: parsed.data.interviewType,
          scheduledAt: scheduledDate,
          locationOrLink: parsed.data.locationOrLink,
          notes: parsed.data.notes,
          status: 'scheduled',
          outcome: 'pending',
        })
        .returning();

      if (['submitted', 'screening', 'shortlisted'].includes(row.app.stage)) {
        await tx
          .update(jobApplications)
          .set({ stage: 'interview', updatedAt: new Date() })
          .where(eq(jobApplications.id, row.app.id));

        await tx.insert(applicationHistory).values({
          applicationId: row.app.id,
          fromStage: row.app.stage,
          toStage: 'interview',
          changedById: req.dbUser!.id,
          note: `Interview scheduled (${parsed.data.interviewType})`,
        });
      }

      return iv;
    });

    await createNotification({
      userId: row.app.applicantId,
      actorId: req.dbUser!.id,
      type: 'interview_scheduled',
      title: `Interview invitation: ${row.job.title}`,
      body: `Scheduled for ${scheduledDate.toLocaleString()} (${parsed.data.interviewType.replace('_', ' ')}).`,
      linkTab: 'jobs',
      entityId: row.job.id,
    });

    res.status(201).json({
      interview: {
        ...created,
        scheduledAt: created.scheduledAt.toISOString(),
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      },
    });
  }
);

router.post('/interviews/ics', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    interviewId: z.number().int().positive(),
    jobTitle: z.string().min(1).max(200),
    organizationName: z.string().min(1).max(200),
    candidateName: z.string().min(1).max(160),
    interviewType: z.string().min(1).max(40).default('video'),
    scheduledAt: z.string().min(4),
    locationOrLink: z.string().max(500).optional(),
    notes: z.string().max(2000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid calendar invite payload' });
  }
  const scheduledDate = new Date(parsed.data.scheduledAt);
  if (Number.isNaN(scheduledDate.getTime())) {
    return res.status(400).json({ error: 'Invalid interview date/time' });
  }

  const ics = buildInterviewIcs({
    interviewId: parsed.data.interviewId,
    jobTitle: parsed.data.jobTitle,
    organizationName: parsed.data.organizationName,
    candidateName: parsed.data.candidateName,
    interviewType: parsed.data.interviewType,
    scheduledAt: scheduledDate,
    locationOrLink: parsed.data.locationOrLink || '',
    notes: parsed.data.notes || '',
  });

  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="resumind-interview-${parsed.data.interviewId}.ics"`
  );
  res.send(ics);
});

router.get(
  '/:id/interviews/:interviewId/ics',
  requireAuth,
  requireOrgRole(ALL_ORG_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const interviewId = Number(req.params.interviewId);
    if (!Number.isInteger(interviewId) || interviewId <= 0) {
      return res.status(400).json({ error: 'Invalid interview ID' });
    }
    if (!isPostgresActive()) {
      return res.status(404).json({ error: 'Interview not found' });
    }

    const [row] = await db
      .select({
        interview: interviews,
        jobTitle: jobs.title,
        orgName: organizations.name,
        candidateName: users.fullName,
      })
      .from(interviews)
      .innerJoin(jobApplications, eq(jobApplications.id, interviews.applicationId))
      .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
      .innerJoin(organizations, eq(organizations.id, interviews.organizationId))
      .innerJoin(users, eq(users.id, jobApplications.applicantId))
      .where(and(eq(interviews.id, interviewId), eq(interviews.organizationId, orgId)))
      .limit(1);

    if (!row) {
      return res.status(404).json({ error: 'Interview not found' });
    }

    const ics = buildInterviewIcs({
      interviewId: row.interview.id,
      jobTitle: row.jobTitle,
      organizationName: row.orgName,
      candidateName: row.candidateName,
      interviewType: row.interview.interviewType,
      scheduledAt: row.interview.scheduledAt,
      locationOrLink: row.interview.locationOrLink,
      notes: row.interview.notes,
    });

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="resumind-interview-${row.interview.id}.ics"`
    );
    res.send(ics);
  }
);

router.patch(
  '/:id/interviews/:interviewId',
  requireAuth,
  requireOrgRole(INTERVIEW_FEEDBACK_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const interviewId = Number(req.params.interviewId);
    if (!Number.isInteger(interviewId) || interviewId <= 0 || !isPostgresActive()) {
      return res.status(404).json({ error: 'Interview not found' });
    }

    const [existing] = await db
      .select()
      .from(interviews)
      .where(and(eq(interviews.id, interviewId), eq(interviews.organizationId, orgId)))
      .limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'Interview not found' });
    }

    const schema = z.object({
      status: z.enum(['scheduled', 'completed', 'cancelled']).optional(),
      feedback: z.string().max(3000).optional(),
      outcome: z.enum(['pending', 'pass', 'hold', 'reject']).optional(),
      scheduledAt: z.string().optional(),
      locationOrLink: z.string().max(500).optional(),
      notes: z.string().max(2000).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid interview update payload' });
    }
    const b = parsed.data;
    const nextScheduledAt =
      b.scheduledAt && !Number.isNaN(new Date(b.scheduledAt).getTime())
        ? new Date(b.scheduledAt)
        : existing.scheduledAt;

    const [updated] = await db
      .update(interviews)
      .set({
        status: b.status ?? existing.status,
        feedback: b.feedback ?? existing.feedback,
        outcome: b.outcome ?? existing.outcome,
        scheduledAt: nextScheduledAt,
        locationOrLink: b.locationOrLink ?? existing.locationOrLink,
        notes: b.notes ?? existing.notes,
        updatedAt: new Date(),
      })
      .where(eq(interviews.id, interviewId))
      .returning();

    res.json({ interview: updated });
  }
);

router.post(
  '/:id/ai/job-draft',
  requireAuth,
  requireOrgRole(RECRUITING_ROLES),
  async (req: AuthRequest, res) => {
    const schema = z.object({
      title: z.string().min(2).max(160),
      department: z.string().max(120).default('General'),
      location: z.string().max(120).default('Mbabane'),
      country: z.string().max(120).default('Eswatini'),
      employmentType: z.string().max(60).default('full-time'),
      experienceLevel: z.string().max(60).default('mid'),
      notes: z.string().max(1000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Job title required for AI draft' });
    }
    try {
      await enforceAiFairUse(req.dbUser!.id, 'recruiter_job_draft');
      const draft = await draftJobDescriptionWithGemini(parsed.data);
      res.json(draft);
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status || 500;
      const msg = err instanceof Error ? err.message : 'AI job draft failed';
      res.status(status).json({ error: msg });
    }
  }
);

router.post(
  '/:id/ai/match-candidate',
  requireAuth,
  requireOrgRole(INTERVIEW_FEEDBACK_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const schema = z.object({
      applicationId: z.number().int().positive().optional(),
      jobTitle: z.string().min(1).max(200).optional(),
      jobDescription: z.string().max(12000).default(''),
      jobRequirements: z.string().max(8000).default(''),
      candidateHeadline: z.string().max(240).default(''),
      candidateSkills: z.array(z.string()).max(60).default([]),
      cvText: z.string().max(45000).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid candidate/job comparison payload required' });
    }

    let payload = {
      jobTitle: parsed.data.jobTitle || '',
      jobDescription: parsed.data.jobDescription,
      jobRequirements: parsed.data.jobRequirements,
      candidateHeadline: parsed.data.candidateHeadline,
      candidateSkills: parsed.data.candidateSkills,
      cvText: parsed.data.cvText,
    };

    if (!payload.jobTitle && parsed.data.applicationId && isPostgresActive()) {
      const [row] = await db
        .select({
          app: jobApplications,
          job: jobs,
          profile: profiles,
        })
        .from(jobApplications)
        .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
        .leftJoin(profiles, eq(profiles.userId, jobApplications.applicantId))
        .where(
          and(eq(jobApplications.id, parsed.data.applicationId), eq(jobs.organizationId, orgId))
        )
        .limit(1);

      if (!row) {
        return res.status(404).json({ error: 'Application not found for this organization' });
      }
      payload = {
        jobTitle: row.job.title,
        jobDescription: row.job.description,
        jobRequirements: row.job.requirements,
        candidateHeadline: row.profile?.headline || '',
        candidateSkills: row.profile?.skills || [],
        cvText: row.app.cvExtractedText || '',
      };
    }

    if (!payload.jobTitle) {
      return res.status(400).json({ error: 'Valid candidate/job comparison payload required' });
    }

    try {
      await enforceAiFairUse(req.dbUser!.id, 'recruiter_candidate_match');
      const result = await explainCandidateMatchWithGemini(payload);
      res.json(result);
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status || 500;
      const msg = err instanceof Error ? err.message : 'AI candidate match failed';
      res.status(status).json({ error: msg });
    }
  }
);

router.post(
  '/:id/ai/interview-questions',
  requireAuth,
  requireOrgRole(INTERVIEW_FEEDBACK_ROLES),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    const schema = z.object({
      applicationId: z.number().int().positive().optional(),
      targetRole: z.string().min(1).max(200).optional(),
      experienceLevel: z.string().max(40).default('mid'),
      background: z.string().max(8000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid targetRole required for interview questions' });
    }

    let targetRole = parsed.data.targetRole || '';
    let experienceLevel = parsed.data.experienceLevel;
    let background = parsed.data.background || '';

    if (!targetRole && parsed.data.applicationId && isPostgresActive()) {
      const [row] = await db
        .select({
          app: jobApplications,
          job: jobs,
          profile: profiles,
        })
        .from(jobApplications)
        .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
        .leftJoin(profiles, eq(profiles.userId, jobApplications.applicantId))
        .where(
          and(eq(jobApplications.id, parsed.data.applicationId), eq(jobs.organizationId, orgId))
        )
        .limit(1);

      if (!row) {
        return res.status(404).json({ error: 'Application not found for this organization' });
      }
      targetRole = row.job.title;
      experienceLevel = row.job.experienceLevel;
      const skills = (row.profile?.skills || []).join(', ');
      background = `Headline: ${row.profile?.headline || ''}\nSkills: ${skills}\nRequirements: ${row.job.requirements}`;
    }

    if (!targetRole) {
      return res.status(400).json({ error: 'Valid targetRole required for interview questions' });
    }

    try {
      await enforceAiFairUse(req.dbUser!.id, 'recruiter_interview_questions');
      const questions = await generateInterviewQuestionsWithGemini({
        targetRole,
        experienceLevel,
        background,
      });
      res.json({ questions });
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status || 500;
      const msg = err instanceof Error ? err.message : 'AI interview question generator failed';
      res.status(status).json({ error: msg });
    }
  }
);

router.get(
  '/:id/analytics',
  requireAuth,
  requireOrgRole(['owner', 'admin', 'recruiter', 'hiring_manager']),
  async (req: AuthRequest, res) => {
    const orgId = Number(req.params.id);
    if (!isPostgresActive()) {
      return res.json({
        totalJobs: 0,
        publishedJobs: 0,
        totalApplications: 0,
        upcomingInterviews: 0,
        completedInterviews: 0,
        byStage: {},
        byDepartment: [],
        byJob: [],
        conversionRates: { shortlistRate: 0, interviewRate: 0, hireRate: 0 },
        suggestedCandidates: [],
        recentActivity: [],
      });
    }

    const range = typeof req.query.range === 'string' ? req.query.range : 'all';
    const filterJobId = req.query.jobId ? Number(req.query.jobId) : null;
    const filterDepartment = typeof req.query.department === 'string' ? req.query.department.trim() : '';
    const sinceMs =
      range === '7d'
        ? Date.now() - 7 * 86400_000
        : range === '30d'
          ? Date.now() - 30 * 86400_000
          : range === '90d'
            ? Date.now() - 90 * 86400_000
            : 0;

    const [orgJobs, orgApps, orgInterviews, candidateRows] = await Promise.all([
      db.select().from(jobs).where(eq(jobs.organizationId, orgId)),
      db
        .select({ app: jobApplications, jobId: jobs.id })
        .from(jobApplications)
        .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
        .where(eq(jobs.organizationId, orgId)),
      db.select().from(interviews).where(eq(interviews.organizationId, orgId)),
      db
        .select({
          profile: profiles,
          user: { id: users.id, fullName: users.fullName, email: users.email, status: users.status },
        })
        .from(profiles)
        .innerJoin(users, eq(users.id, profiles.userId))
        .where(
          and(
            eq(profiles.visibility, 'public'),
            eq(profiles.openToWork, true),
            eq(users.status, 'active')
          )
        )
        .limit(6),
    ]);

    const matchingJobs = orgJobs.filter((j) => {
      if (filterJobId && j.id !== filterJobId) return false;
      if (filterDepartment && (j.department || 'General') !== filterDepartment) return false;
      return true;
    });
    const matchingJobIds = new Set(matchingJobs.map((j) => j.id));

    const filteredApps = orgApps
      .map((r) => r.app)
      .filter((a) => {
        if (!matchingJobIds.has(a.jobId)) return false;
        if (sinceMs && a.createdAt.getTime() < sinceMs) return false;
        return true;
      });
    const filteredAppIds = new Set(filteredApps.map((a) => a.id));

    const filteredInterviews = orgInterviews.filter((iv) => {
      if ((filterJobId || filterDepartment) && !filteredAppIds.has(iv.applicationId)) return false;
      if (sinceMs && iv.createdAt.getTime() < sinceMs) return false;
      return true;
    });

    const byStage: Record<string, number> = {};
    for (const a of filteredApps) {
      byStage[a.stage] = (byStage[a.stage] ?? 0) + 1;
    }

    const byDepartmentMap = new Map<string, { department: string; jobs: number; applicants: number }>();
    for (const j of matchingJobs) {
      const dept = j.department || 'General';
      const entry = byDepartmentMap.get(dept) || { department: dept, jobs: 0, applicants: 0 };
      entry.jobs += 1;
      byDepartmentMap.set(dept, entry);
    }
    const jobDeptLookup = new Map(matchingJobs.map((j) => [j.id, j.department || 'General']));
    for (const a of filteredApps) {
      const dept = jobDeptLookup.get(a.jobId) || 'General';
      const entry = byDepartmentMap.get(dept);
      if (entry) entry.applicants += 1;
    }

    const appsByJobMap = new Map<number, { total: number; shortlisted: number; hired: number }>();
    for (const a of filteredApps) {
      const c = appsByJobMap.get(a.jobId) || { total: 0, shortlisted: 0, hired: 0 };
      c.total += 1;
      if (['shortlisted', 'interview', 'offer', 'hired'].includes(a.stage)) c.shortlisted += 1;
      if (a.stage === 'hired') c.hired += 1;
      appsByJobMap.set(a.jobId, c);
    }

    const nowMs = Date.now();
    const totalAppsCount = filteredApps.length;
    const progressedCount = filteredApps.filter((a) =>
      ['shortlisted', 'interview', 'offer', 'hired'].includes(a.stage)
    ).length;
    const interviewedCount = filteredApps.filter((a) =>
      ['interview', 'offer', 'hired'].includes(a.stage)
    ).length;
    const hiredCount = byStage.hired || 0;

    res.json({
      totalJobs: matchingJobs.length,
      publishedJobs: matchingJobs.filter((j) => j.status === 'published').length,
      totalApplications: totalAppsCount,
      upcomingInterviews: filteredInterviews.filter(
        (i) => i.status === 'scheduled' && i.scheduledAt.getTime() >= nowMs
      ).length,
      completedInterviews: filteredInterviews.filter((i) => i.status === 'completed').length,
      byStage,
      byDepartment: Array.from(byDepartmentMap.values()),
      byJob: matchingJobs.map((j) => ({
        id: j.id,
        title: j.title,
        department: j.department || 'General',
        status: j.status,
        totalApplicants: appsByJobMap.get(j.id)?.total ?? 0,
        shortlistedCount: appsByJobMap.get(j.id)?.shortlisted ?? 0,
        hiredCount: appsByJobMap.get(j.id)?.hired ?? 0,
      })),
      conversionRates: {
        shortlistRate: totalAppsCount > 0 ? Math.round((progressedCount / totalAppsCount) * 100) : 0,
        interviewRate: totalAppsCount > 0 ? Math.round((interviewedCount / totalAppsCount) * 100) : 0,
        hireRate: totalAppsCount > 0 ? Math.round((hiredCount / totalAppsCount) * 100) : 0,
      },
      suggestedCandidates: candidateRows.map(({ profile: p, user: u }) => ({
        ...p,
        userId: u.id,
        fullName: u.fullName,
        email: p.showEmail ? p.contactEmail || u.email : '',
      })),
      recentActivity: [],
    });
  }
);

export default router;
