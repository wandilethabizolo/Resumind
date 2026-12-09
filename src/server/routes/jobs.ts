import { Router } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import {
  applicationHistory,
  cvDocuments,
  interviews,
  jobApplications,
  jobs,
  organizationMembers,
  organizations,
  savedJobs,
} from '../../db/schema.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
import { createNotification } from '../services/notifications.ts';
import { buildInterviewIcs } from '../services/notificationsDispatch.ts';
import { copyCvSnapshotObject } from '../services/supabaseStorage.ts';

const router = Router();

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

router.get('/', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ jobs: [] });
  }

  const userId = req.dbUser!.id;
  const qStr = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const country = typeof req.query.country === 'string' ? req.query.country.trim() : '';
  const location = typeof req.query.location === 'string' ? req.query.location.trim().toLowerCase() : '';
  const workArrangement =
    typeof req.query.workArrangement === 'string' ? req.query.workArrangement.trim() : '';
  const employmentType =
    typeof req.query.employmentType === 'string' ? req.query.employmentType.trim() : '';
  const experienceLevel =
    typeof req.query.experienceLevel === 'string' ? req.query.experienceLevel.trim() : '';
  const verifiedOnly = req.query.verifiedOnly === 'true';
  const postedWithin = typeof req.query.postedWithin === 'string' ? req.query.postedWithin.trim() : '';
  const cutoffMs =
    postedWithin === '7d'
      ? Date.now() - 7 * 86400_000
      : postedWithin === '30d'
        ? Date.now() - 30 * 86400_000
        : 0;

  const [jobRows, savedRows, myAppRows] = await Promise.all([
    db
      .select({
        job: jobs,
        org: organizations,
      })
      .from(jobs)
      .innerJoin(organizations, eq(organizations.id, jobs.organizationId))
      .where(and(eq(jobs.status, 'published'), eq(organizations.status, 'active')))
      .orderBy(desc(jobs.createdAt))
      .limit(100),
    db.select({ jobId: savedJobs.jobId }).from(savedJobs).where(eq(savedJobs.userId, userId)),
    db
      .select({ jobId: jobApplications.jobId, stage: jobApplications.stage })
      .from(jobApplications)
      .where(eq(jobApplications.applicantId, userId)),
  ]);

  const savedSet = new Set<number>(savedRows.map((s) => s.jobId));
  const appliedMap = new Map<number, string>(myAppRows.map((a) => [a.jobId, a.stage]));

  const filtered = jobRows
    .filter(({ job: j, org }) => {
      if (country && j.country !== country) return false;
      if (location && !j.location.toLowerCase().includes(location)) return false;
      if (workArrangement && j.workArrangement !== workArrangement) return false;
      if (employmentType && j.employmentType !== employmentType) return false;
      if (experienceLevel && j.experienceLevel !== experienceLevel) return false;
      if (verifiedOnly && !org.verified) return false;
      if (cutoffMs && j.createdAt.getTime() < cutoffMs) return false;
      if (qStr) {
        const hay = `${j.title} ${j.description} ${j.requirements} ${org.name}`.toLowerCase();
        if (!hay.includes(qStr)) return false;
      }
      return true;
    })
    .slice(0, 60)
    .map(({ job: j, org }) => ({
      id: j.id,
      organizationId: j.organizationId,
      title: j.title,
      department: j.department,
      description: j.description,
      requirements: j.requirements,
      location: j.location,
      country: j.country,
      workArrangement: j.workArrangement,
      employmentType: j.employmentType,
      experienceLevel: j.experienceLevel,
      salaryRange: j.salaryRange,
      status: j.status,
      expiresAt: j.expiresAt ? j.expiresAt.toISOString() : null,
      createdAt: j.createdAt.toISOString(),
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
        industry: org.industry,
        verified: org.verified,
        location: org.location,
        country: org.country,
      },
      isSaved: savedSet.has(j.id),
      applicationStage: appliedMap.get(j.id) ?? null,
    }));

  res.json({ jobs: filtered });
});

router.get('/applications/me', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ applications: [] });
  }

  const userId = req.dbUser!.id;
  const appRows = await db
    .select({
      app: jobApplications,
      job: jobs,
      org: organizations,
    })
    .from(jobApplications)
    .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
    .innerJoin(organizations, eq(organizations.id, jobs.organizationId))
    .where(eq(jobApplications.applicantId, userId))
    .orderBy(desc(jobApplications.updatedAt));

  const appIds = appRows.map((r) => r.app.id);
  const [historyRows, interviewRows] =
    appIds.length > 0
      ? await Promise.all([
          db
            .select()
            .from(applicationHistory)
            .where(inArray(applicationHistory.applicationId, appIds))
            .orderBy(applicationHistory.createdAt),
          db
            .select()
            .from(interviews)
            .where(inArray(interviews.applicationId, appIds))
            .orderBy(desc(interviews.scheduledAt)),
        ])
      : [[], []];

  const historyByApp = new Map<number, typeof historyRows>();
  for (const h of historyRows) {
    const list = historyByApp.get(h.applicationId) || [];
    list.push(h);
    historyByApp.set(h.applicationId, list);
  }

  const interviewsByApp = new Map<number, typeof interviewRows>();
  for (const iv of interviewRows) {
    const list = interviewsByApp.get(iv.applicationId) || [];
    list.push(iv);
    interviewsByApp.set(iv.applicationId, list);
  }

  const applications = appRows.map(({ app, job, org }) => ({
    id: app.id,
    jobId: app.jobId,
    cvDocumentId: app.cvDocumentId ?? null,
    coverLetter: app.coverLetter,
    stage: app.stage,
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    job: {
      ...job,
      expiresAt: job.expiresAt ? job.expiresAt.toISOString() : null,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
    },
    organization: {
      id: org.id,
      name: org.name,
      verified: org.verified,
      location: org.location,
      country: org.country,
    },
    history: (historyByApp.get(app.id) || []).map((h) => ({
      id: h.id,
      fromStage: h.fromStage,
      toStage: h.toStage,
      note: h.note,
      createdAt: h.createdAt.toISOString(),
    })),
    interviews: (interviewsByApp.get(app.id) || []).map((iv) => ({
      id: iv.id,
      applicationId: iv.applicationId,
      interviewType: iv.interviewType,
      scheduledAt: iv.scheduledAt.toISOString(),
      locationOrLink: iv.locationOrLink,
      notes: iv.notes,
      status: iv.status,
    })),
  }));

  res.json({ applications });
});

router.post('/interviews/ics', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    interviewId: z.number().int().positive(),
    jobTitle: z.string().min(1).max(200),
    organizationName: z.string().min(1).max(200),
    candidateName: z.string().max(160).optional(),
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
    candidateName: parsed.data.candidateName || req.dbUser!.fullName,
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

router.get('/interviews/:interviewId/ics', requireAuth, async (req: AuthRequest, res) => {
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
      app: jobApplications,
      job: jobs,
      org: organizations,
    })
    .from(interviews)
    .innerJoin(jobApplications, eq(jobApplications.id, interviews.applicationId))
    .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
    .innerJoin(organizations, eq(organizations.id, interviews.organizationId))
    .where(eq(interviews.id, interviewId))
    .limit(1);

  if (!row) {
    return res.status(404).json({ error: 'Interview not found' });
  }

  const userId = req.dbUser!.id;
  const isStaff = ['admin', 'superadmin'].includes(req.dbUser!.role);
  if (row.app.applicantId !== userId && !isStaff) {
    const [member] = await db
      .select({ id: organizationMembers.id })
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.organizationId, row.org.id),
          eq(organizationMembers.userId, userId),
          eq(organizationMembers.status, 'active')
        )
      )
      .limit(1);
    if (!member) {
      return res.status(403).json({ error: 'Not authorized to download this calendar invite' });
    }
  }

  const ics = buildInterviewIcs({
    interviewId: row.interview.id,
    jobTitle: row.job.title,
    organizationName: row.org.name,
    candidateName: req.dbUser!.fullName,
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
});

router.post('/:id/save', requireAuth, async (req: AuthRequest, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return res.status(400).json({ error: 'Invalid job ID' });
  }
  if (!isPostgresActive()) {
    return res.json({ saved: true });
  }

  const userId = req.dbUser!.id;
  const [existing] = await db
    .select({ id: savedJobs.id })
    .from(savedJobs)
    .where(and(eq(savedJobs.jobId, jobId), eq(savedJobs.userId, userId)))
    .limit(1);

  if (existing) {
    await db.delete(savedJobs).where(eq(savedJobs.id, existing.id));
    return res.json({ saved: false });
  }

  await db.insert(savedJobs).values({ jobId, userId }).onConflictDoNothing();
  res.json({ saved: true });
});

router.post('/:id/apply', requireAuth, async (req: AuthRequest, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return res.status(400).json({ error: 'Invalid job ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Job vacancy is not open for applications' });
  }

  const schema = z.object({
    cvDocumentId: z.number().int().positive().nullable().optional(),
    coverLetter: z.string().max(10000).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid application payload' });
  }

  const userId = req.dbUser!.id;
  const [jobRow] = await db
    .select({ job: jobs, org: organizations })
    .from(jobs)
    .innerJoin(organizations, eq(organizations.id, jobs.organizationId))
    .where(eq(jobs.id, jobId))
    .limit(1);

  if (!jobRow || jobRow.job.status !== 'published' || jobRow.org.status !== 'active') {
    return res.status(404).json({ error: 'Job vacancy is not open for applications' });
  }

  let selectedCv: typeof cvDocuments.$inferSelect | null = null;
  if (parsed.data.cvDocumentId) {
    const [cv] = await db
      .select()
      .from(cvDocuments)
      .where(and(eq(cvDocuments.id, parsed.data.cvDocumentId), eq(cvDocuments.userId, userId)))
      .limit(1);
    if (!cv) {
      return res.status(403).json({ error: 'Selected CV document does not belong to you' });
    }
    selectedCv = cv;
  }

  const [existing] = await db
    .select()
    .from(jobApplications)
    .where(and(eq(jobApplications.jobId, jobId), eq(jobApplications.applicantId, userId)))
    .limit(1);

  const coverLetter = (parsed.data.coverLetter || '').trim();

  if (existing) {
    if (existing.stage !== 'withdrawn') {
      return res.status(409).json({ error: 'You have already applied for this vacancy' });
    }

    const snapshotKey =
      selectedCv && selectedCv.storageKey
        ? await copyCvSnapshotObject({
            sourceStorageKey: selectedCv.storageKey,
            applicationId: existing.id,
            fileName: selectedCv.fileName,
            mimeType: selectedCv.mimeType,
          }).catch(() => null)
        : null;

    const [updated] = await db.transaction(async (tx) => {
      const [app] = await tx
        .update(jobApplications)
        .set({
          stage: 'submitted',
          coverLetter,
          cvDocumentId: selectedCv?.id ?? null,
          cvTitle: selectedCv?.title ?? null,
          cvFileName: selectedCv?.fileName ?? null,
          cvMimeType: selectedCv?.mimeType ?? null,
          cvStorageKey: snapshotKey,
          cvExtractedText: selectedCv?.extractedText?.slice(0, 60000) ?? null,
          updatedAt: new Date(),
        })
        .where(eq(jobApplications.id, existing.id))
        .returning();

      await tx.insert(applicationHistory).values({
        applicationId: existing.id,
        fromStage: 'withdrawn',
        toStage: 'submitted',
        changedById: userId,
        note: 'Candidate re-submitted application',
      });
      return [app];
    });

    return res.json({ application: updated });
  }

  const created = await db.transaction(async (tx) => {
    const [app] = await tx
      .insert(jobApplications)
      .values({
        jobId,
        applicantId: userId,
        cvDocumentId: selectedCv?.id ?? null,
        cvTitle: selectedCv?.title ?? null,
        cvFileName: selectedCv?.fileName ?? null,
        cvMimeType: selectedCv?.mimeType ?? null,
        cvStorageKey: null,
        cvExtractedText: selectedCv?.extractedText?.slice(0, 60000) ?? null,
        coverLetter,
        stage: 'submitted',
      })
      .returning();

    await tx.insert(applicationHistory).values({
      applicationId: app.id,
      fromStage: '',
      toStage: 'submitted',
      changedById: userId,
      note: 'Application submitted',
    });

    return app;
  });

  if (selectedCv && selectedCv.storageKey) {
    const snapshotKey = await copyCvSnapshotObject({
      sourceStorageKey: selectedCv.storageKey,
      applicationId: created.id,
      fileName: selectedCv.fileName,
      mimeType: selectedCv.mimeType,
    }).catch(() => null);
    if (snapshotKey) {
      await db
        .update(jobApplications)
        .set({ cvStorageKey: snapshotKey })
        .where(eq(jobApplications.id, created.id));
      created.cvStorageKey = snapshotKey;
    }
  }

  // Notify active org owners, admins, and recruiters
  const reviewers = await db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, jobRow.org.id),
        eq(organizationMembers.status, 'active'),
        sql`${organizationMembers.role} in ('owner', 'admin', 'recruiter')`
      )
    );

  await Promise.all(
    reviewers.map((r) =>
      createNotification({
        userId: r.userId,
        actorId: userId,
        type: 'job_application',
        title: `New application for ${jobRow.job.title}`,
        body: `${req.dbUser!.fullName} submitted an application.`,
        linkTab: 'employers',
        entityId: jobId,
      })
    )
  );

  res.status(201).json({ application: created });
});

router.post('/applications/:appId/withdraw', requireAuth, async (req: AuthRequest, res) => {
  const appId = Number(req.params.appId);
  if (!Number.isInteger(appId) || appId <= 0) {
    return res.status(400).json({ error: 'Invalid application ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'Application not found' });
  }

  const userId = req.dbUser!.id;
  const [existing] = await db
    .select()
    .from(jobApplications)
    .where(and(eq(jobApplications.id, appId), eq(jobApplications.applicantId, userId)))
    .limit(1);

  if (!existing) {
    return res.status(404).json({ error: 'Application not found' });
  }
  if (['offer', 'hired', 'rejected', 'withdrawn'].includes(existing.stage)) {
    return res.status(400).json({ error: `Cannot withdraw application in '${existing.stage}' stage` });
  }

  const [updated] = await db.transaction(async (tx) => {
    const [app] = await tx
      .update(jobApplications)
      .set({ stage: 'withdrawn', updatedAt: new Date() })
      .where(eq(jobApplications.id, appId))
      .returning();

    await tx.insert(applicationHistory).values({
      applicationId: appId,
      fromStage: existing.stage,
      toStage: 'withdrawn',
      changedById: userId,
      note: 'Withdrawn by candidate',
    });
    return [app];
  });

  res.json({ application: updated });
});

export default router;
