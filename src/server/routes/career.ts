import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { NextFunction, Response, Router } from 'express';
import multer from 'multer';
import mammoth from 'mammoth';
import { asc, and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, runQuery } from '../../db/index.ts';
import {
  aiDocuments,
  aiInterviewSessions,
  CoachActionStep,
  coachMessages,
  coachThreads,
  cvAnalyses,
  cvDocuments,
  jobApplications,
  jobs,
  organizationMembers,
  organizations,
  profiles,
} from '../../db/schema.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
import { getClientIp, recordAuditEvent } from '../services/audit.ts';
import {
  hydrateStoredFileToDisk,
  persistStoredFile,
  removeStoredFile,
} from '../services/fileStore.ts';
import {
  analyzeCvJobMatchWithGemini,
  coachJobSeekerWithGemini,
  enforceAiFairUse,
  evaluateInterviewAnswerWithGemini,
  evaluateInterviewFollowUpWithGemini,
  extractTextFromPdfWithGemini,
  generateCoverLetterWithGemini,
  generateInterviewQuestionsWithGemini,
  getAiFairUseStats,
  withAiConcurrencyLock,
} from '../services/gemini.ts';
import { enforceCvVaultQuota } from '../services/limits.ts';

const router = Router();

const MAX_CV_BYTES = 10 * 1024 * 1024; // 10 MB
const CV_UPLOAD_DIR = path.resolve(process.cwd(), 'uploads', 'cvs');
fs.mkdirSync(CV_UPLOAD_DIR, { recursive: true });

const ALLOWED_CV_EXTENSIONS = new Set(['.pdf', '.docx', '.txt', '.md']);
const ALLOWED_CV_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
]);

const cvStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(CV_UPLOAD_DIR, { recursive: true });
    cb(null, CV_UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_CV_EXTENSIONS.has(ext) ? ext : '.pdf';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const uploadCv = multer({
  storage: cvStorage,
  limits: { fileSize: MAX_CV_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (ALLOWED_CV_EXTENSIONS.has(ext) || ALLOWED_CV_MIMES.has(mime)) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported CV format. Upload PDF, DOCX, TXT, or Markdown (.md).'));
    }
  },
});

function handleCvUploadMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  uploadCv.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'CV file exceeds the 10 MB size limit.' });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to process uploaded CV file.',
    });
  });
}

function safeRemoveCvFile(storageKey: string) {
  if (!storageKey) return;
  try {
    const resolved = path.resolve(CV_UPLOAD_DIR, path.basename(storageKey));
    if (resolved.startsWith(CV_UPLOAD_DIR + path.sep) && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch {
    // ignore cleanup failure
  }
}

async function resolveUserCvText(userId: number, cvDocumentId?: number | null) {
  if (cvDocumentId) {
    const [cv] = await runQuery('career.findSpecificCv', () =>
      db
        .select()
        .from(cvDocuments)
        .where(and(eq(cvDocuments.id, cvDocumentId), eq(cvDocuments.userId, userId)))
        .limit(1)
    );
    return cv ?? null;
  }

  const rows = await runQuery('career.findPrimaryCv', () =>
    db
      .select()
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, userId))
      .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt))
      .limit(1)
  );
  return rows[0] ?? null;
}

// ============================================================================
// CV DOCUMENT VAULT (Upload, List, Primary, Download, Delete)
// ============================================================================

router.get('/cvs', requireAuth, async (req: AuthRequest, res) => {
  const rows = await runQuery('career.listCvs', () =>
    db
      .select()
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, req.dbUser!.id))
      .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt))
  );

  res.json({
    cvs: rows.map(({ storageKey, ...rest }) => ({
      ...rest,
      hasFile: Boolean(storageKey),
    })),
  });
});

router.post('/cvs/upload', requireAuth, handleCvUploadMiddleware, async (req: AuthRequest, res) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: 'Please choose a PDF, DOCX, or TXT CV file to upload.' });
  }

  const userId = req.dbUser!.id;
  const ext = path.extname(file.originalname || file.filename).toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();

  try {
    await enforceCvVaultQuota(userId, file.size);

    const buffer = await fs.promises.readFile(file.path);
    let extractedText = '';

    if (ext === '.docx' || mime.includes('wordprocessingml')) {
      const result = await mammoth.extractRawText({ buffer });
      extractedText = (result.value || '').trim();
    } else if (ext === '.txt' || ext === '.md' || mime.startsWith('text/')) {
      extractedText = buffer.toString('utf8').trim();
    } else {
      // PDF extraction via Gemini document understanding
      extractedText = await extractTextFromPdfWithGemini(buffer);
    }

    if (!extractedText || extractedText.length < 15) {
      safeRemoveCvFile(file.filename);
      return res.status(400).json({
        error:
          'Could not extract readable text from this file. Please upload a text-based PDF, DOCX, or TXT CV.',
      });
    }

    const existingCvs = await runQuery('career.existingCvCount', () =>
      db.select({ id: cvDocuments.id }).from(cvDocuments).where(eq(cvDocuments.userId, userId))
    );

    const makePrimary = existingCvs.length === 0 || req.body?.isPrimary === 'true';
    if (makePrimary && existingCvs.length > 0) {
      await runQuery('career.clearPrimaryCv', () =>
        db.update(cvDocuments).set({ isPrimary: false }).where(eq(cvDocuments.userId, userId))
      );
    }

    const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const defaultTitle = path.basename(file.originalname || 'Resume', ext).slice(0, 120) || 'My CV';

    await persistStoredFile({
      storageKey: file.filename,
      scope: 'cv',
      mimeType: file.mimetype || 'application/octet-stream',
      buffer,
    });

    const [created] = await runQuery('career.insertCv', () =>
      db
        .insert(cvDocuments)
        .values({
          userId,
          title: (rawTitle || defaultTitle).slice(0, 120),
          fileName: path.basename(file.originalname || file.filename).slice(0, 200),
          mimeType: file.mimetype || 'application/octet-stream',
          fileSize: file.size,
          storageKey: file.filename,
          extractedText: extractedText.slice(0, 40000),
          isPrimary: makePrimary,
        })
        .returning()
    );

    await recordAuditEvent({
      actorId: userId,
      action: 'cv.uploaded',
      targetType: 'cv_document',
      targetId: created.id,
      metadata: { fileName: created.fileName, fileSize: created.fileSize },
      ipAddress: getClientIp(req),
    });

    const { storageKey: _hiddenKey, ...safeCv } = created;
    res.status(201).json({
      cv: {
        ...safeCv,
        hasFile: true,
      },
    });
  } catch (error: unknown) {
    safeRemoveCvFile(file.filename);
    console.error('CV upload/extraction error:', error);
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error:
        errObj.message || 'Unable to process and extract text from this CV file right now.',
    });
  }
});

router.patch('/cvs/:id/primary', requireAuth, async (req: AuthRequest, res) => {
  const cvId = Number(req.params.id);
  const userId = req.dbUser!.id;
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: 'Invalid CV ID' });
  }

  const [target] = await runQuery('career.findCvPrimary', () =>
    db
      .select()
      .from(cvDocuments)
      .where(and(eq(cvDocuments.id, cvId), eq(cvDocuments.userId, userId)))
      .limit(1)
  );
  if (!target) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  await runQuery('career.unsetPrimaries', () =>
    db.update(cvDocuments).set({ isPrimary: false }).where(eq(cvDocuments.userId, userId))
  );
  const [updated] = await runQuery('career.setPrimary', () =>
    db.update(cvDocuments).set({ isPrimary: true }).where(eq(cvDocuments.id, cvId)).returning()
  );

  const { storageKey, ...safeCv } = updated;
  res.json({ cv: { ...safeCv, hasFile: Boolean(storageKey) } });
});

router.get('/cvs/:id/download', requireAuth, async (req: AuthRequest, res) => {
  const cvId = Number(req.params.id);
  const userId = req.dbUser!.id;
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: 'Invalid CV ID' });
  }

  const [cv] = await runQuery('career.findCvDownload', () =>
    db.select().from(cvDocuments).where(eq(cvDocuments.id, cvId)).limit(1)
  );
  if (!cv) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  let authorized = cv.userId === userId;
  if (!authorized) {
    // Allow recruiters/hiring team members if the candidate submitted this CV to their org's job
    const matchingApp = await runQuery('career.checkRecruiterCvAccess', () =>
      db
        .select({ appId: jobApplications.id })
        .from(jobApplications)
        .innerJoin(jobs, eq(jobApplications.jobId, jobs.id))
        .innerJoin(
          organizationMembers,
          eq(organizationMembers.organizationId, jobs.organizationId)
        )
        .where(
          and(
            eq(jobApplications.cvDocumentId, cvId),
            eq(organizationMembers.userId, userId),
            eq(organizationMembers.status, 'active')
          )
        )
        .limit(1)
    );
    authorized = Boolean(matchingApp[0]);
  }

  if (!authorized) {
    return res.status(403).json({ error: 'You are not authorized to download this CV.' });
  }

  if (cv.storageKey) {
    const hydrated = await hydrateStoredFileToDisk({
      storageKey: cv.storageKey,
      scope: 'cv',
      diskDir: CV_UPLOAD_DIR,
    });
    if (hydrated && fs.existsSync(hydrated.filePath)) {
      res.setHeader('Content-Type', cv.mimeType || hydrated.mimeType || 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${cv.fileName.replace(/["\\]/g, '_')}"`
      );
      return fs.createReadStream(hydrated.filePath).pipe(res);
    }
  }

  // Fallback to extracted text download if binary file isn't stored
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${cv.title.replace(/[^a-zA-Z0-9._-]+/g, '_')}.txt"`
  );
  res.send(cv.extractedText || '');
});

router.delete('/cvs/:id', requireAuth, async (req: AuthRequest, res) => {
  const cvId = Number(req.params.id);
  const userId = req.dbUser!.id;
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: 'Invalid CV ID' });
  }

  const [existing] = await runQuery('career.findCvDelete', () =>
    db
      .select()
      .from(cvDocuments)
      .where(and(eq(cvDocuments.id, cvId), eq(cvDocuments.userId, userId)))
      .limit(1)
  );
  if (!existing) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  await runQuery('career.deleteCv', () =>
    db.delete(cvDocuments).where(and(eq(cvDocuments.id, cvId), eq(cvDocuments.userId, userId)))
  );
  await removeStoredFile({ storageKey: existing.storageKey, diskDir: CV_UPLOAD_DIR });

  res.json({ deleted: true });
});

// ============================================================================
// AI CAREER COACH OVERVIEW, JOB MATCHING, COVER NOTE & MOCK INTERVIEWS
// ============================================================================

router.get('/coach/overview', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const [fairUse, cvs, analyses, documents, interviews, threads] = await Promise.all([
      getAiFairUseStats(userId),
      runQuery('career.overviewCvs', () =>
        db
          .select()
          .from(cvDocuments)
          .where(eq(cvDocuments.userId, userId))
          .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt))
      ),
      runQuery('career.overviewAnalyses', () =>
        db
          .select()
          .from(cvAnalyses)
          .where(eq(cvAnalyses.userId, userId))
          .orderBy(desc(cvAnalyses.createdAt))
          .limit(20)
      ),
      runQuery('career.overviewDocs', () =>
        db
          .select()
          .from(aiDocuments)
          .where(eq(aiDocuments.userId, userId))
          .orderBy(desc(aiDocuments.createdAt))
          .limit(20)
      ),
      runQuery('career.overviewInterviews', () =>
        db
          .select()
          .from(aiInterviewSessions)
          .where(eq(aiInterviewSessions.userId, userId))
          .orderBy(desc(aiInterviewSessions.updatedAt))
          .limit(15)
      ),
      runQuery('career.overviewCoachThreads', () =>
        db
          .select()
          .from(coachThreads)
          .where(eq(coachThreads.userId, userId))
          .orderBy(desc(coachThreads.updatedAt))
          .limit(15)
      ),
    ]);

    let activeThreadMessages: Array<typeof coachMessages.$inferSelect> = [];
    if (threads.length > 0) {
      activeThreadMessages = await runQuery('career.overviewThreadMessages', () =>
        db
          .select()
          .from(coachMessages)
          .where(and(eq(coachMessages.threadId, threads[0].id), eq(coachMessages.userId, userId)))
          .orderBy(asc(coachMessages.createdAt))
      );
    }

    res.json({
      fairUse,
      cvs: cvs.map(({ storageKey, ...rest }) => ({ ...rest, hasFile: Boolean(storageKey) })),
      analyses,
      documents,
      interviews,
      coachThreads: threads,
      activeThreadMessages,
    });
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to load AI Job Coach overview right now.',
    });
  }
});

router.post('/match-job', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    jobId: z.number().int().positive().optional().nullable(),
    cvDocumentId: z.number().int().positive().optional().nullable(),
    targetJobTitle: z.string().max(200).optional(),
    jobDescription: z.string().max(12000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid job match request payload' });
  }

  const userId = req.dbUser!.id;
  let targetJobTitle = (parsed.data.targetJobTitle || '').trim();
  let jobDescription = (parsed.data.jobDescription || '').trim();
  let jobRequirements = '';
  let resolvedJobId: number | null = null;

  if (parsed.data.jobId) {
    const [jobRow] = await runQuery('career.matchFindJob', () =>
      db
        .select({
          job: jobs,
          orgName: organizations.name,
        })
        .from(jobs)
        .innerJoin(organizations, eq(jobs.organizationId, organizations.id))
        .where(eq(jobs.id, parsed.data.jobId!))
        .limit(1)
    );
    if (!jobRow) {
      return res.status(404).json({ error: 'Selected job vacancy was not found' });
    }
    resolvedJobId = jobRow.job.id;
    targetJobTitle = `${jobRow.job.title} — ${jobRow.orgName}`;
    jobDescription = jobRow.job.description;
    jobRequirements = jobRow.job.requirements;
  }

  if (!targetJobTitle || !jobDescription) {
    return res.status(400).json({
      error: 'Please select an open vacancy or provide a target job title and description.',
    });
  }

  const [cv, [profile]] = await Promise.all([
    resolveUserCvText(userId, parsed.data.cvDocumentId),
    runQuery('career.matchFindProfile', () =>
      db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1)
    ),
  ]);

  if (parsed.data.cvDocumentId && !cv) {
    return res.status(404).json({ error: 'Selected CV document was not found' });
  }
  if (!cv && (!profile || (!profile.about && (profile.skills || []).length === 0))) {
    return res.status(400).json({
      error: 'Please upload a CV or complete your profile skills/summary before running Job Match.',
    });
  }

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'cv_job_match');
      const analysis = await analyzeCvJobMatchWithGemini({
        targetJobTitle,
        jobDescription,
        jobRequirements,
        cvText: cv?.extractedText || '',
        candidateHeadline: profile?.headline,
        candidateSkills: profile?.skills || [],
        candidateAbout: profile?.about,
      });

      const [saved] = await runQuery('career.saveAnalysis', () =>
        db
          .insert(cvAnalyses)
          .values({
            userId,
            cvDocumentId: cv?.id ?? null,
            jobId: resolvedJobId,
            matchScore: analysis.matchScore,
            targetJobTitle,
            jobDescription: jobDescription.slice(0, 6000),
            summary: analysis.summary,
            strengths: analysis.strengths,
            weaknesses: analysis.weaknesses,
            recommendations: analysis.recommendations,
            tailoredBullets: analysis.tailoredBullets,
            matchNotes: analysis.matchNotes,
          })
          .returning()
      );

      return { analysis: saved, fairUse };
    });

    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to analyze CV match right now.',
    });
  }
});

router.post('/cover-letter', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    jobId: z.number().int().positive(),
    cvDocumentId: z.number().int().positive().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid cover note request' });
  }

  const userId = req.dbUser!.id;
  const [jobRow] = await runQuery('career.coverFindJob', () =>
    db
      .select({
        job: jobs,
        orgName: organizations.name,
      })
      .from(jobs)
      .innerJoin(organizations, eq(jobs.organizationId, organizations.id))
      .where(eq(jobs.id, parsed.data.jobId))
      .limit(1)
  );
  if (!jobRow) {
    return res.status(404).json({ error: 'Job vacancy not found' });
  }

  const [cv, [profile]] = await Promise.all([
    resolveUserCvText(userId, parsed.data.cvDocumentId),
    runQuery('career.coverFindProfile', () =>
      db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1)
    ),
  ]);

  try {
    const payload = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'cover_letter_draft');
      const generated = await generateCoverLetterWithGemini({
        candidateName: req.dbUser!.fullName,
        candidateHeadline: profile?.headline,
        candidateSkills: profile?.skills || [],
        cvText: cv?.extractedText || '',
        jobTitle: jobRow.job.title,
        organizationName: jobRow.orgName,
        jobDescription: jobRow.job.description,
        jobRequirements: jobRow.job.requirements,
      });

      const [savedDoc] = await runQuery('career.saveCoverDoc', () =>
        db
          .insert(aiDocuments)
          .values({
            userId,
            docType: 'cover_letter',
            title: `Cover Note: ${jobRow.job.title} (${jobRow.orgName})`,
            targetRole: jobRow.job.title,
            content: generated.coverNote,
          })
          .returning()
      );

      return {
        coverNote: generated.coverNote,
        document: savedDoc,
        fairUse,
      };
    });

    res.json(payload);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to generate cover note right now.',
    });
  }
});

router.get('/coach/threads/:id/messages', requireAuth, async (req: AuthRequest, res) => {
  const threadId = Number(req.params.id);
  const userId = req.dbUser!.id;
  if (!Number.isInteger(threadId) || threadId <= 0) {
    return res.status(400).json({ error: 'Invalid thread ID' });
  }

  const [thread] = await runQuery('career.findCoachThread', () =>
    db
      .select()
      .from(coachThreads)
      .where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, userId)))
      .limit(1)
  );
  if (!thread) {
    return res.status(404).json({ error: 'Coaching thread not found' });
  }

  const msgs = await runQuery('career.listCoachMessages', () =>
    db
      .select()
      .from(coachMessages)
      .where(and(eq(coachMessages.threadId, threadId), eq(coachMessages.userId, userId)))
      .orderBy(asc(coachMessages.createdAt))
  );

  res.json({ thread, messages: msgs });
});

router.delete('/coach/threads/:id', requireAuth, async (req: AuthRequest, res) => {
  const threadId = Number(req.params.id);
  const userId = req.dbUser!.id;
  if (!Number.isInteger(threadId) || threadId <= 0) {
    return res.status(400).json({ error: 'Invalid thread ID' });
  }

  const [existing] = await runQuery('career.findCoachThreadDel', () =>
    db
      .select()
      .from(coachThreads)
      .where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, userId)))
      .limit(1)
  );
  if (!existing) {
    return res.status(404).json({ error: 'Coaching thread not found' });
  }

  await runQuery('career.deleteCoachThread', () =>
    db.delete(coachThreads).where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, userId)))
  );

  res.json({ deleted: true });
});

router.patch(
  '/coach/messages/:messageId/steps/:stepId',
  requireAuth,
  async (req: AuthRequest, res) => {
    const messageId = Number(req.params.messageId);
    const stepId = String(req.params.stepId || '').trim();
    const userId = req.dbUser!.id;
    const done = Boolean(req.body?.done);

    if (!Number.isInteger(messageId) || messageId <= 0 || !stepId) {
      return res.status(400).json({ error: 'Invalid message or action step ID' });
    }

    const [msg] = await runQuery('career.findCoachMsgStep', () =>
      db
        .select()
        .from(coachMessages)
        .where(and(eq(coachMessages.id, messageId), eq(coachMessages.userId, userId)))
        .limit(1)
    );
    if (!msg) {
      return res.status(404).json({ error: 'Coaching message not found' });
    }

    const updatedSteps: CoachActionStep[] = (msg.actionSteps || []).map((step) =>
      step.id === stepId ? { ...step, done } : step
    );

    const [updated] = await runQuery('career.updateCoachStep', () =>
      db
        .update(coachMessages)
        .set({ actionSteps: updatedSteps })
        .where(eq(coachMessages.id, messageId))
        .returning()
    );

    res.json({ message: updated });
  }
);

router.post('/coach/chat', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    threadId: z.number().int().positive().optional().nullable(),
    message: z.string().min(2).max(3000),
    focusArea: z.string().max(120).optional(),
    jobId: z.number().int().positive().optional().nullable(),
    cvDocumentId: z.number().int().positive().optional().nullable(),
    history: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          text: z.string().max(4000),
        })
      )
      .max(16)
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please enter a valid coaching question.' });
  }

  const userId = req.dbUser!.id;
  const [cv, [profile], recentMatches, recentInterviews] = await Promise.all([
    resolveUserCvText(userId, parsed.data.cvDocumentId),
    runQuery('career.coachProfile', () =>
      db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1)
    ),
    runQuery('career.coachRecentMatches', () =>
      db
        .select()
        .from(cvAnalyses)
        .where(eq(cvAnalyses.userId, userId))
        .orderBy(desc(cvAnalyses.createdAt))
        .limit(3)
    ),
    runQuery('career.coachRecentInterviews', () =>
      db
        .select()
        .from(aiInterviewSessions)
        .where(eq(aiInterviewSessions.userId, userId))
        .orderBy(desc(aiInterviewSessions.updatedAt))
        .limit(3)
    ),
  ]);

  let targetJob: {
    title: string;
    organizationName: string;
    description: string;
    requirements: string;
  } | null = null;
  if (parsed.data.jobId) {
    const [jobRow] = await runQuery('career.coachJob', () =>
      db
        .select({ job: jobs, orgName: organizations.name })
        .from(jobs)
        .innerJoin(organizations, eq(jobs.organizationId, organizations.id))
        .where(eq(jobs.id, parsed.data.jobId!))
        .limit(1)
    );
    if (jobRow) {
      targetJob = {
        title: jobRow.job.title,
        organizationName: jobRow.orgName,
        description: jobRow.job.description,
        requirements: jobRow.job.requirements,
      };
    }
  }

  let activeThread: typeof coachThreads.$inferSelect | null = null;
  let storedHistory: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  const completedSteps: string[] = [];
  const pendingSteps: string[] = [];

  if (parsed.data.threadId) {
    const [foundThread] = await runQuery('career.coachFindThread', () =>
      db
        .select()
        .from(coachThreads)
        .where(and(eq(coachThreads.id, parsed.data.threadId!), eq(coachThreads.userId, userId)))
        .limit(1)
    );
    if (foundThread) {
      activeThread = foundThread;
      const existingMsgs = await runQuery('career.coachLoadMsgs', () =>
        db
          .select()
          .from(coachMessages)
          .where(eq(coachMessages.threadId, foundThread.id))
          .orderBy(asc(coachMessages.createdAt))
      );
      storedHistory = existingMsgs.slice(-10).map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: m.text,
      }));
      for (const m of existingMsgs) {
        for (const step of m.actionSteps || []) {
          if (step.done) completedSteps.push(step.text);
          else pendingSteps.push(step.text);
        }
      }
    }
  }

  const experiencesSummary = (profile?.experiences || [])
    .slice(0, 5)
    .map((e) => `${e.title} at ${e.company} (${e.startDate} - ${e.current ? 'Present' : e.endDate})`)
    .join('; ');
  const educationSummary = (profile?.education || [])
    .slice(0, 3)
    .map((ed) => `${ed.degree} ${ed.field ? `in ${ed.field} ` : ''}at ${ed.institution}`)
    .join('; ');
  const recentMatchSummary = recentMatches
    .map(
      (m) =>
        `${m.targetJobTitle}: ${m.matchScore}% match; gaps: ${(m.weaknesses || []).slice(0, 3).join(', ')}`
    )
    .join('\n');
  const recentInterviewSummary = recentInterviews
    .map((s) => {
      const answered = (s.questions || []).filter((q) => typeof q.score === 'number');
      const avg =
        answered.length > 0
          ? (
              answered.reduce((acc, q) => acc + (q.score || 0), 0) / answered.length
            ).toFixed(1)
          : 'N/A';
      return `${s.targetRole} (${s.experienceLevel}): avg ${avg}/10`;
    })
    .join('; ');

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_job_coach');
      const coaching = await coachJobSeekerWithGemini({
        message: parsed.data.message.trim(),
        history: storedHistory.length > 0 ? storedHistory : parsed.data.history || [],
        focusArea: parsed.data.focusArea,
        candidateName: req.dbUser!.fullName,
        candidateHeadline: profile?.headline,
        candidateLocation: profile ? `${profile.location}, ${profile.country}` : undefined,
        candidateSkills: profile?.skills || [],
        experiencesSummary: experiencesSummary || undefined,
        educationSummary: educationSummary || undefined,
        recentMatchSummary: recentMatchSummary || undefined,
        recentInterviewSummary: recentInterviewSummary || undefined,
        pendingActionSteps: pendingSteps.slice(-6),
        completedActionSteps: completedSteps.slice(-6),
        cvText: cv?.extractedText,
        targetJob,
      });

      if (!activeThread) {
        const [createdThread] = await runQuery('career.createCoachThread', () =>
          db
            .insert(coachThreads)
            .values({
              userId,
              title: coaching.threadTitle.slice(0, 120),
              focusArea: (parsed.data.focusArea || 'CV & Positioning').slice(0, 120),
              jobId: parsed.data.jobId ?? null,
              cvDocumentId: cv?.id ?? null,
            })
            .returning()
        );
        activeThread = createdThread;
      } else {
        await runQuery('career.touchCoachThread', () =>
          db
            .update(coachThreads)
            .set({
              focusArea: parsed.data.focusArea || activeThread!.focusArea,
              jobId: parsed.data.jobId ?? activeThread!.jobId,
              cvDocumentId: cv?.id ?? activeThread!.cvDocumentId,
              updatedAt: new Date(),
            })
            .where(eq(coachThreads.id, activeThread!.id))
        );
      }

      const [savedUserMsg] = await runQuery('career.insertCoachUserMsg', () =>
        db
          .insert(coachMessages)
          .values({
            threadId: activeThread!.id,
            userId,
            role: 'user',
            text: parsed.data.message.trim(),
            actionSteps: [],
            suggestedPrompts: [],
          })
          .returning()
      );

      const structuredSteps: CoachActionStep[] = (coaching.actionSteps || []).map(
        (txt: string, idx: number) => ({
          id: `step-${Date.now()}-${idx}`,
          text: txt,
          done: false,
        })
      );

      const [savedAssistantMsg] = await runQuery('career.insertCoachAssistantMsg', () =>
        db
          .insert(coachMessages)
          .values({
            threadId: activeThread!.id,
            userId,
            role: 'assistant',
            text: coaching.reply,
            actionSteps: structuredSteps,
            suggestedPrompts: coaching.suggestedPrompts,
          })
          .returning()
      );

      return {
        thread: activeThread,
        userMessage: savedUserMsg,
        assistantMessage: savedAssistantMsg,
        reply: coaching.reply,
        actionSteps: structuredSteps,
        suggestedPrompts: coaching.suggestedPrompts,
        fairUse,
      };
    });

    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'AI Job Coach is temporarily unavailable.',
    });
  }
});

router.post('/interviews', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    targetRole: z.string().min(2).max(160),
    experienceLevel: z.enum(['entry', 'mid', 'senior', 'executive']).default('mid'),
    jobId: z.number().int().positive().optional().nullable(),
    cvDocumentId: z.number().int().positive().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please provide a valid target role for interview prep.' });
  }

  const userId = req.dbUser!.id;
  const [cv, [profile]] = await Promise.all([
    resolveUserCvText(userId, parsed.data.cvDocumentId),
    runQuery('career.interviewProfile', () =>
      db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1)
    ),
  ]);

  let jobContext = '';
  if (parsed.data.jobId) {
    const [jobRow] = await runQuery('career.interviewJob', () =>
      db.select().from(jobs).where(eq(jobs.id, parsed.data.jobId!)).limit(1)
    );
    if (jobRow) {
      jobContext = `Target Vacancy Requirements:\n${jobRow.requirements}\n${jobRow.description.slice(0, 1200)}`;
    }
  }

  const background = [
    profile?.headline ? `Headline: ${profile.headline}` : '',
    profile?.skills?.length ? `Skills: ${profile.skills.join(', ')}` : '',
    cv?.extractedText ? `CV Extract:\n${cv.extractedText.slice(0, 3000)}` : '',
    jobContext,
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_start');
      const questions = await generateInterviewQuestionsWithGemini({
        targetRole: parsed.data.targetRole.trim(),
        experienceLevel: parsed.data.experienceLevel,
        background: background || undefined,
      });

      const [created] = await runQuery('career.createInterviewSession', () =>
        db
          .insert(aiInterviewSessions)
          .values({
            userId,
            targetRole: parsed.data.targetRole.trim(),
            experienceLevel: parsed.data.experienceLevel,
            questions,
            overallFeedback: '',
            status: 'active',
          })
          .returning()
      );
      return { session: created, fairUse };
    });

    res.status(201).json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to generate mock interview questions.',
    });
  }
});

router.post('/interviews/:id/answer', requireAuth, async (req: AuthRequest, res) => {
  const sessionId = Number(req.params.id);
  const schema = z.object({
    questionId: z.string().min(1).max(80),
    answer: z.string().min(5).max(5000),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(sessionId) || sessionId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Please provide an answer of at least 5 characters.' });
  }

  const userId = req.dbUser!.id;
  const [session] = await runQuery('career.findInterviewSession', () =>
    db
      .select()
      .from(aiInterviewSessions)
      .where(and(eq(aiInterviewSessions.id, sessionId), eq(aiInterviewSessions.userId, userId)))
      .limit(1)
  );
  if (!session) {
    return res.status(404).json({ error: 'Practice interview session not found' });
  }

  const questionItem = session.questions.find((q) => q.id === parsed.data.questionId);
  if (!questionItem) {
    return res.status(404).json({ error: 'Question not found in this interview session' });
  }

  const cv = await resolveUserCvText(userId);

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_eval');
      const feedback = await evaluateInterviewAnswerWithGemini({
        targetRole: session.targetRole,
        experienceLevel: session.experienceLevel,
        category: questionItem.category,
        question: questionItem.question,
        answer: parsed.data.answer.trim(),
        cvText: cv?.extractedText,
      });

      const updatedQuestions = session.questions.map((q) =>
        q.id === parsed.data.questionId
          ? {
              ...q,
              answer: parsed.data.answer.trim(),
              evaluation: feedback.evaluation,
              improvements: feedback.improvements,
              score: feedback.score,
              followUpQuestion: feedback.followUpQuestion,
            }
          : q
      );

      const allAnswered = updatedQuestions.every((q) => Boolean(q.answer && q.evaluation));
      const overallFeedback = allAnswered
        ? `Completed all ${updatedQuestions.length} questions for ${session.targetRole}. Review each answer's STAR refinements before your real interview.`
        : session.overallFeedback;

      const [updated] = await runQuery('career.updateInterviewSession', () =>
        db
          .update(aiInterviewSessions)
          .set({
            questions: updatedQuestions,
            status: allAnswered ? 'completed' : 'active',
            overallFeedback,
            updatedAt: new Date(),
          })
          .where(eq(aiInterviewSessions.id, sessionId))
          .returning()
      );

      return { session: updated, feedback, fairUse };
    });

    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to evaluate interview response right now.',
    });
  }
});

router.post('/interviews/:id/followup', requireAuth, async (req: AuthRequest, res) => {
  const sessionId = Number(req.params.id);
  const schema = z.object({
    questionId: z.string().min(1).max(80),
    followUpAnswer: z.string().min(5).max(4000),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(sessionId) || sessionId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Please provide a follow-up response of at least 5 characters.' });
  }

  const userId = req.dbUser!.id;
  const [session] = await runQuery('career.findInterviewSessionFollowUp', () =>
    db
      .select()
      .from(aiInterviewSessions)
      .where(and(eq(aiInterviewSessions.id, sessionId), eq(aiInterviewSessions.userId, userId)))
      .limit(1)
  );
  if (!session) {
    return res.status(404).json({ error: 'Practice interview session not found' });
  }

  const questionItem = session.questions.find((q) => q.id === parsed.data.questionId);
  if (!questionItem || !questionItem.followUpQuestion) {
    return res.status(404).json({ error: 'Follow-up prompt not found for this question' });
  }

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_followup');
      const feedback = await evaluateInterviewFollowUpWithGemini({
        targetRole: session.targetRole,
        experienceLevel: session.experienceLevel,
        originalQuestion: questionItem.question,
        originalAnswer: questionItem.answer || '',
        followUpQuestion: questionItem.followUpQuestion!,
        followUpAnswer: parsed.data.followUpAnswer.trim(),
      });

      const updatedQuestions = session.questions.map((q) =>
        q.id === parsed.data.questionId
          ? {
              ...q,
              score: feedback.updatedScore,
              followUpAnswer: parsed.data.followUpAnswer.trim(),
              followUpFeedback: feedback.followUpFeedback,
            }
          : q
      );

      const [updated] = await runQuery('career.updateInterviewFollowUp', () =>
        db
          .update(aiInterviewSessions)
          .set({
            questions: updatedQuestions,
            updatedAt: new Date(),
          })
          .where(eq(aiInterviewSessions.id, sessionId))
          .returning()
      );

      return { session: updated, feedback, fairUse };
    });

    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to evaluate follow-up answer right now.',
    });
  }
});

export default router;
