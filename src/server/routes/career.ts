import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { NextFunction, Response, Router } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import multer from 'multer';
import mammoth from 'mammoth';
import { z } from 'zod';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import {
  aiDocuments,
  aiInterviewSessions,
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
import { nextNumericId } from '../../shared/ids.ts';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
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
import {
  buildUserStorageKey,
  downloadPrivateObject,
  removePrivateObject,
  STORAGE_BUCKETS,
  uploadPrivateObject,
} from '../services/supabaseStorage.ts';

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

function isPostgresActive(): boolean {
  return getDatabaseConnectionInfo().mode === 'database_url';
}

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

function safeRemoveTempCvFile(filePath: string) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup failure
  }
}

async function extractTextFromBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<string> {
  const ext = path.extname(fileName).toLowerCase();
  const mime = mimeType.toLowerCase();

  if (ext === '.docx' || mime.includes('wordprocessingml')) {
    const result = await mammoth.extractRawText({ buffer });
    return (result.value || '').trim();
  }
  if (ext === '.txt' || ext === '.md' || mime.startsWith('text/')) {
    return buffer.toString('utf8').trim();
  }
  return await extractTextFromPdfWithGemini(buffer);
}

router.get('/fair-use', requireAuth, async (req: AuthRequest, res) => {
  const fairUse = await getAiFairUseStats(req.dbUser!.id);
  res.json({ fairUse });
});

router.get('/cvs', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.json({ cvs: [] });
  }

  const rows = await db
    .select()
    .from(cvDocuments)
    .where(eq(cvDocuments.userId, req.dbUser!.id))
    .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt));

  res.json({
    cvs: rows.map((c) => ({
      id: c.id,
      userId: c.userId,
      title: c.title,
      fileName: c.fileName,
      mimeType: c.mimeType,
      fileSize: c.fileSize,
      extractedText: c.extractedText,
      isPrimary: c.isPrimary,
      hasFile: Boolean(c.storageKey || c.extractedText),
      createdAt: c.createdAt.toISOString(),
    })),
  });
});

router.post('/cvs/extract', requireAuth, handleCvUploadMiddleware, async (req: AuthRequest, res) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: 'Please choose a PDF, DOCX, or TXT CV file to upload.' });
  }
  const ext = path.extname(file.originalname || file.filename).toLowerCase();

  try {
    const buffer = await fs.promises.readFile(file.path);
    const extractedText = await extractTextFromBuffer(
      buffer,
      file.originalname || file.filename,
      file.mimetype || ''
    );
    safeRemoveTempCvFile(file.path);

    if (!extractedText || extractedText.length < 15) {
      return res.status(400).json({
        error:
          'Could not extract readable text from this file. Please upload a text-based PDF, DOCX, or TXT CV.',
      });
    }

    const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const defaultTitle = path.basename(file.originalname || 'Resume', ext).slice(0, 120) || 'My CV';

    res.status(200).json({
      title: (rawTitle || defaultTitle).slice(0, 160),
      fileName: path.basename(file.originalname || file.filename).slice(0, 240),
      mimeType: (file.mimetype || 'application/octet-stream').slice(0, 120),
      fileSize: file.size,
      extractedText: extractedText.slice(0, 60000),
    });
  } catch (error: unknown) {
    safeRemoveTempCvFile(file.path);
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to process and extract text from this CV file right now.',
    });
  }
});

router.post('/cvs/upload', requireAuth, handleCvUploadMiddleware, async (req: AuthRequest, res) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: 'Please choose a PDF, DOCX, or TXT CV file to upload.' });
  }
  const ext = path.extname(file.originalname || file.filename).toLowerCase() || '.pdf';
  const safeFileName = path.basename(file.originalname || file.filename).slice(0, 240);
  const mimeType = (file.mimetype || 'application/octet-stream').slice(0, 120);

  try {
    const buffer = await fs.promises.readFile(file.path);
    const extractedText = await extractTextFromBuffer(buffer, safeFileName, mimeType);
    safeRemoveTempCvFile(file.path);

    if (!extractedText || extractedText.length < 15) {
      return res.status(400).json({
        error:
          'Could not extract readable text from this file. Please upload a text-based PDF, DOCX, or TXT CV.',
      });
    }

    const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const defaultTitle = path.basename(file.originalname || 'Resume', ext).slice(0, 120) || 'My CV';
    const title = (rawTitle || defaultTitle).slice(0, 160);
    const userId = req.dbUser!.id;
    const isPrimaryFlag = req.body?.isPrimary === 'true';

    if (!isPostgresActive()) {
      return res.status(201).json({
        cv: {
          id: nextNumericId(),
          userId,
          title,
          fileName: safeFileName,
          mimeType,
          fileSize: file.size,
          extractedText: extractedText.slice(0, 60000),
          isPrimary: isPrimaryFlag,
          hasFile: false,
          createdAt: new Date().toISOString(),
        },
      });
    }

    const storageKey = buildUserStorageKey(userId, safeFileName, ext);
    await uploadPrivateObject({
      bucket: STORAGE_BUCKETS.CVS,
      storageKey,
      buffer,
      mimeType,
    });

    const existingCount = await db
      .select({ id: cvDocuments.id })
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, userId));

    const makePrimary = isPrimaryFlag || existingCount.length === 0;

    const created = await db.transaction(async (tx) => {
      if (makePrimary && existingCount.length > 0) {
        await tx
          .update(cvDocuments)
          .set({ isPrimary: false, updatedAt: new Date() })
          .where(eq(cvDocuments.userId, userId));
      }

      const [row] = await tx
        .insert(cvDocuments)
        .values({
          userId,
          title,
          fileName: safeFileName,
          mimeType,
          fileSize: file.size,
          storageBucket: STORAGE_BUCKETS.CVS,
          storageKey,
          extractedText: extractedText.slice(0, 60000),
          isPrimary: makePrimary,
        })
        .returning();
      return row;
    });

    res.status(201).json({
      cv: {
        id: created.id,
        userId: created.userId,
        title: created.title,
        fileName: created.fileName,
        mimeType: created.mimeType,
        fileSize: created.fileSize,
        extractedText: created.extractedText,
        isPrimary: created.isPrimary,
        hasFile: true,
        createdAt: created.createdAt.toISOString(),
      },
    });
  } catch (error: unknown) {
    safeRemoveTempCvFile(file.path);
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to process and extract text from this CV file right now.',
    });
  }
});

router.patch('/cvs/:id/primary', requireAuth, async (req: AuthRequest, res) => {
  const cvId = Number(req.params.id);
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: 'Invalid CV ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  const userId = req.dbUser!.id;
  const [target] = await db
    .select()
    .from(cvDocuments)
    .where(and(eq(cvDocuments.id, cvId), eq(cvDocuments.userId, userId)))
    .limit(1);
  if (!target) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  const updated = await db.transaction(async (tx) => {
    await tx
      .update(cvDocuments)
      .set({ isPrimary: false, updatedAt: new Date() })
      .where(eq(cvDocuments.userId, userId));
    const [row] = await tx
      .update(cvDocuments)
      .set({ isPrimary: true, updatedAt: new Date() })
      .where(eq(cvDocuments.id, cvId))
      .returning();
    return row;
  });

  res.json({ cv: updated });
});

router.get('/cvs/:id/download', requireAuth, async (req: AuthRequest, res) => {
  const cvId = Number(req.params.id);
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: 'Invalid CV ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  const userId = req.dbUser!.id;
  const isStaff = ['admin', 'superadmin'].includes(req.dbUser!.role);

  const [cv] = await db.select().from(cvDocuments).where(eq(cvDocuments.id, cvId)).limit(1);

  let fileName = '';
  let mimeType = 'application/octet-stream';
  let storageKey = '';
  let extractedText = '';
  let authorized = false;

  if (cv) {
    fileName = cv.fileName;
    mimeType = cv.mimeType;
    storageKey = cv.storageKey;
    extractedText = cv.extractedText;

    if (cv.userId === userId || isStaff) {
      authorized = true;
    } else {
      const [orgMatch] = await db
        .select({ id: jobApplications.id })
        .from(jobApplications)
        .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
        .innerJoin(
          organizationMembers,
          and(
            eq(organizationMembers.organizationId, jobs.organizationId),
            eq(organizationMembers.userId, userId),
            eq(organizationMembers.status, 'active')
          )
        )
        .where(eq(jobApplications.cvDocumentId, cv.id))
        .limit(1);
      authorized = Boolean(orgMatch);
    }
  } else {
    // Fallback to immutable job application snapshot if candidate later removed CV from vault
    const [appRow] = await db
      .select({ app: jobApplications, job: jobs })
      .from(jobApplications)
      .innerJoin(jobs, eq(jobs.id, jobApplications.jobId))
      .where(eq(jobApplications.id, cvId))
      .limit(1);

    if (appRow) {
      if (appRow.app.applicantId === userId || isStaff) {
        authorized = true;
      } else {
        const [member] = await db
          .select({ id: organizationMembers.id })
          .from(organizationMembers)
          .where(
            and(
              eq(organizationMembers.organizationId, appRow.job.organizationId),
              eq(organizationMembers.userId, userId),
              eq(organizationMembers.status, 'active')
            )
          )
          .limit(1);
        authorized = Boolean(member);
      }
      if (authorized) {
        fileName = appRow.app.cvFileName || `application-${appRow.app.id}-cv.txt`;
        mimeType = appRow.app.cvMimeType || 'text/plain; charset=utf-8';
        storageKey = appRow.app.cvStorageKey || '';
        extractedText = appRow.app.cvExtractedText || '';
      }
    }
  }

  if (!authorized || (!fileName && !extractedText && !storageKey)) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  if (storageKey) {
    const obj = await downloadPrivateObject({
      bucket: STORAGE_BUCKETS.CVS,
      storageKey,
    }).catch(() => null);
    if (obj) {
      res.setHeader('Content-Type', obj.mimeType || mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(fileName)}"`);
      res.setHeader('Content-Length', obj.buffer.byteLength);
      return res.send(obj.buffer);
    }
  }

  const baseName = fileName.replace(/\.(pdf|docx?|txt|md)$/i, '') || `cv-${cvId}`;
  const textBuffer = Buffer.from(extractedText || '', 'utf8');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}.txt"`);
  res.setHeader('Content-Length', textBuffer.byteLength);
  res.send(textBuffer);
});

router.delete('/cvs/:id', requireAuth, async (req: AuthRequest, res) => {
  const cvId = Number(req.params.id);
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: 'Invalid CV ID' });
  }
  if (!isPostgresActive()) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  const [existing] = await db
    .select()
    .from(cvDocuments)
    .where(and(eq(cvDocuments.id, cvId), eq(cvDocuments.userId, req.dbUser!.id)))
    .limit(1);
  if (!existing) {
    return res.status(404).json({ error: 'CV document not found' });
  }

  if (existing.storageKey) {
    void removePrivateObject({
      bucket: STORAGE_BUCKETS.CVS,
      storageKey: existing.storageKey,
    });
  }

  await db.delete(cvDocuments).where(eq(cvDocuments.id, cvId));
  res.json({ deleted: true });
});

router.get('/coach/overview', requireAuth, async (req: AuthRequest, res) => {
  const userId = req.dbUser!.id;
  const fairUse = await getAiFairUseStats(userId);
  if (!isPostgresActive()) {
    return res.json({
      fairUse,
      cvs: [],
      analyses: [],
      documents: [],
      interviews: [],
      coachThreads: [],
      activeThreadMessages: [],
    });
  }

  const [cvsRows, analysisRows, docRows, interviewRows, threadRows] = await Promise.all([
    db
      .select()
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, userId))
      .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt)),
    db
      .select()
      .from(cvAnalyses)
      .where(eq(cvAnalyses.userId, userId))
      .orderBy(desc(cvAnalyses.createdAt))
      .limit(20),
    db
      .select()
      .from(aiDocuments)
      .where(eq(aiDocuments.userId, userId))
      .orderBy(desc(aiDocuments.createdAt))
      .limit(20),
    db
      .select()
      .from(aiInterviewSessions)
      .where(eq(aiInterviewSessions.userId, userId))
      .orderBy(desc(aiInterviewSessions.updatedAt))
      .limit(15),
    db
      .select()
      .from(coachThreads)
      .where(eq(coachThreads.userId, userId))
      .orderBy(desc(coachThreads.updatedAt))
      .limit(15),
  ]);

  const activeThreadMessages =
    threadRows.length > 0
      ? await db
          .select()
          .from(coachMessages)
          .where(and(eq(coachMessages.threadId, threadRows[0].id), eq(coachMessages.userId, userId)))
          .orderBy(coachMessages.createdAt)
      : [];

  res.json({
    fairUse,
    cvs: cvsRows.map((c) => ({
      ...c,
      hasFile: Boolean(c.storageKey || c.extractedText),
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    })),
    analyses: analysisRows.map((a) => ({
      ...a,
      createdAt: a.createdAt.toISOString(),
    })),
    documents: docRows.map((d) => ({
      ...d,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    })),
    interviews: interviewRows.map((i) => ({
      ...i,
      createdAt: i.createdAt.toISOString(),
      updatedAt: i.updatedAt.toISOString(),
    })),
    coachThreads: threadRows.map((t) => ({
      id: t.id,
      title: t.title,
      focusArea: t.focusArea,
      jobId: t.jobId,
      cvDocumentId: t.cvDocumentId,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    })),
    activeThreadMessages: activeThreadMessages.map((m) => ({
      id: m.id,
      threadId: m.threadId,
      role: m.role,
      text: m.text,
      actionSteps: m.actionSteps || [],
      suggestedPrompts: m.suggestedPrompts || [],
      createdAt: m.createdAt.toISOString(),
    })),
  });
});

router.post('/analyze-ai', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    targetJobTitle: z.string().min(1).max(200),
    jobDescription: z.string().min(1).max(12000),
    jobRequirements: z.string().max(8000).optional(),
    cvText: z.string().max(50000).default(''),
    candidateHeadline: z.string().max(240).optional(),
    candidateSkills: z.array(z.string()).max(60).optional(),
    candidateAbout: z.string().max(4000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid job match analysis request.' });
  }

  const userId = req.dbUser!.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'cv_job_match');
      const analysis = await analyzeCvJobMatchWithGemini(parsed.data);
      return { analysis, fairUse };
    });
    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to analyze CV match right now.',
    });
  }
});

router.post('/cover-letter-ai', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    candidateName: z.string().max(160).optional(),
    candidateHeadline: z.string().max(240).optional(),
    candidateSkills: z.array(z.string()).max(60).optional(),
    cvText: z.string().max(50000).optional(),
    jobTitle: z.string().min(1).max(200),
    organizationName: z.string().min(1).max(200),
    jobDescription: z.string().min(1).max(12000),
    jobRequirements: z.string().max(8000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid cover note request' });
  }

  const userId = req.dbUser!.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'cover_letter_draft');
      const generated = await generateCoverLetterWithGemini({
        candidateName: parsed.data.candidateName || req.dbUser!.fullName,
        candidateHeadline: parsed.data.candidateHeadline,
        candidateSkills: parsed.data.candidateSkills || [],
        cvText: parsed.data.cvText || '',
        jobTitle: parsed.data.jobTitle,
        organizationName: parsed.data.organizationName,
        jobDescription: parsed.data.jobDescription,
        jobRequirements: parsed.data.jobRequirements,
      });
      return { coverNote: generated.coverNote, fairUse };
    });
    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to generate cover note right now.',
    });
  }
});

router.post('/coach-chat-ai', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    message: z.string().min(2).max(3000),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(6000) }))
      .max(16)
      .default([]),
    focusArea: z.string().max(120).optional(),
    candidateName: z.string().max(160).optional(),
    candidateHeadline: z.string().max(240).optional(),
    candidateLocation: z.string().max(240).optional(),
    candidateSkills: z.array(z.string()).max(60).optional(),
    experiencesSummary: z.string().max(4000).optional(),
    educationSummary: z.string().max(3000).optional(),
    recentMatchSummary: z.string().max(3000).optional(),
    recentInterviewSummary: z.string().max(3000).optional(),
    pendingActionSteps: z.array(z.string()).max(12).optional(),
    completedActionSteps: z.array(z.string()).max(12).optional(),
    cvText: z.string().max(50000).optional(),
    targetJob: z
      .object({
        title: z.string(),
        organizationName: z.string(),
        description: z.string(),
        requirements: z.string(),
      })
      .nullable()
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please enter a valid coaching question.' });
  }

  const userId = req.dbUser!.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_job_coach');
      const coaching = await coachJobSeekerWithGemini({
        ...parsed.data,
        candidateName: parsed.data.candidateName || req.dbUser!.fullName,
      });
      return { ...coaching, fairUse };
    });
    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'AI Job Coach is temporarily unavailable.',
    });
  }
});

router.post('/interviews/start-ai', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    targetRole: z.string().min(2).max(160),
    experienceLevel: z.enum(['entry', 'mid', 'senior', 'executive']).default('mid'),
    background: z.string().max(12000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please provide a valid target role for interview prep.' });
  }

  const userId = req.dbUser!.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_start');
      const questions = await generateInterviewQuestionsWithGemini(parsed.data);
      return { questions, fairUse };
    });
    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to generate mock interview questions.',
    });
  }
});

router.post('/interviews/evaluate-ai', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    targetRole: z.string().min(1).max(160),
    experienceLevel: z.string().min(1).max(40),
    category: z.string().min(1).max(80),
    question: z.string().min(1).max(1000),
    answer: z.string().min(5).max(5000),
    cvText: z.string().max(10000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please provide an answer of at least 5 characters.' });
  }

  const userId = req.dbUser!.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_eval');
      const feedback = await evaluateInterviewAnswerWithGemini(parsed.data);
      return { feedback, fairUse };
    });
    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to evaluate interview response right now.',
    });
  }
});

router.post('/interviews/followup-ai', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    targetRole: z.string().min(1).max(160),
    experienceLevel: z.string().min(1).max(40),
    originalQuestion: z.string().min(1).max(1000),
    originalAnswer: z.string().max(5000).default(''),
    followUpQuestion: z.string().min(1).max(1000),
    followUpAnswer: z.string().min(5).max(4000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ error: 'Please provide a follow-up response of at least 5 characters.' });
  }

  const userId = req.dbUser!.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_followup');
      const feedback = await evaluateInterviewFollowUpWithGemini(parsed.data);
      return { feedback, fairUse };
    });
    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to evaluate follow-up answer right now.',
    });
  }
});

router.post('/match-job', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.status(503).json({ error: 'PostgreSQL database is not configured' });
  }

  const userId = req.dbUser!.id;
  const schema = z.object({
    jobId: z.number().int().positive().optional(),
    cvDocumentId: z.number().int().positive().optional(),
    targetJobTitle: z.string().max(200).optional(),
    jobDescription: z.string().max(12000).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid job match analysis request.' });
  }

  let targetJobTitle = (parsed.data.targetJobTitle || '').trim();
  let jobDescription = (parsed.data.jobDescription || '').trim();
  let jobRequirements = '';
  const resolvedJobId = parsed.data.jobId ?? null;

  if (resolvedJobId) {
    const [row] = await db
      .select({ job: jobs, orgName: organizations.name })
      .from(jobs)
      .leftJoin(organizations, eq(organizations.id, jobs.organizationId))
      .where(eq(jobs.id, resolvedJobId))
      .limit(1);
    if (!row) {
      return res.status(404).json({ error: 'Selected job vacancy was not found' });
    }
    targetJobTitle = `${row.job.title} — ${row.orgName || 'Employer'}`;
    jobDescription = row.job.description;
    jobRequirements = row.job.requirements;
  }

  if (!targetJobTitle || !jobDescription) {
    return res.status(400).json({
      error: 'Please select an open vacancy or provide a target job title and description.',
    });
  }

  const [cvsRows, myProf] = await Promise.all([
    db
      .select()
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, userId))
      .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt)),
    db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1).then((r) => r[0]),
  ]);

  const chosenCv = parsed.data.cvDocumentId
    ? cvsRows.find((c) => c.id === parsed.data.cvDocumentId) || null
    : cvsRows[0] || null;

  if (parsed.data.cvDocumentId && !chosenCv) {
    return res.status(404).json({ error: 'Selected CV document was not found' });
  }

  const skills = myProf?.skills || [];
  if (!chosenCv && (!myProf || (!myProf.about && skills.length === 0))) {
    return res.status(400).json({
      error:
        'Please upload a CV or complete your profile skills/summary before running Job Match.',
    });
  }

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'cv_job_match');
      const aiAnalysis = await analyzeCvJobMatchWithGemini({
        targetJobTitle,
        jobDescription,
        jobRequirements,
        cvText: chosenCv?.extractedText || '',
        candidateHeadline: myProf?.headline || '',
        candidateSkills: skills,
        candidateAbout: myProf?.about || '',
      });

      const [saved] = await db
        .insert(cvAnalyses)
        .values({
          userId,
          cvDocumentId: chosenCv?.id ?? null,
          jobId: resolvedJobId,
          matchScore: Math.max(0, Math.min(100, Math.round(aiAnalysis.matchScore))),
          targetJobTitle: targetJobTitle.slice(0, 200),
          jobDescription: jobDescription.slice(0, 12000),
          summary: aiAnalysis.summary.slice(0, 4000),
          strengths: aiAnalysis.strengths.slice(0, 20),
          weaknesses: aiAnalysis.weaknesses.slice(0, 20),
          recommendations: aiAnalysis.recommendations.slice(0, 20),
          tailoredBullets: aiAnalysis.tailoredBullets.slice(0, 20),
          matchNotes: aiAnalysis.matchNotes.slice(0, 4000),
        })
        .returning();

      return {
        analysis: { ...saved, createdAt: saved.createdAt.toISOString() },
        fairUse,
      };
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
  if (!isPostgresActive()) {
    return res.status(503).json({ error: 'PostgreSQL database is not configured' });
  }

  const jobId = Number(req.body?.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return res.status(400).json({ error: 'Invalid cover note request' });
  }

  const [jobRow] = await db
    .select({ job: jobs, orgName: organizations.name })
    .from(jobs)
    .leftJoin(organizations, eq(organizations.id, jobs.organizationId))
    .where(eq(jobs.id, jobId))
    .limit(1);
  if (!jobRow) {
    return res.status(404).json({ error: 'Job vacancy not found' });
  }

  const userId = req.dbUser!.id;
  const [cvsRows, myProf] = await Promise.all([
    db
      .select()
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, userId))
      .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt)),
    db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1).then((r) => r[0]),
  ]);

  const cvDocumentId = Number(req.body?.cvDocumentId);
  const chosenCv = Number.isInteger(cvDocumentId)
    ? cvsRows.find((c) => c.id === cvDocumentId) || cvsRows[0] || null
    : cvsRows[0] || null;
  const orgName = jobRow.orgName || 'Employer';

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'cover_letter_draft');
      const generated = await generateCoverLetterWithGemini({
        candidateName: req.dbUser!.fullName,
        candidateHeadline: myProf?.headline || '',
        candidateSkills: myProf?.skills || [],
        cvText: chosenCv?.extractedText || '',
        jobTitle: jobRow.job.title,
        organizationName: orgName,
        jobDescription: jobRow.job.description,
        jobRequirements: jobRow.job.requirements,
      });

      const [savedDoc] = await db
        .insert(aiDocuments)
        .values({
          userId,
          docType: 'cover_letter',
          title: `Cover Note: ${jobRow.job.title} (${orgName})`.slice(0, 180),
          targetRole: jobRow.job.title.slice(0, 160),
          content: generated.coverNote.slice(0, 20000),
        })
        .returning();

      return {
        coverNote: generated.coverNote,
        document: {
          ...savedDoc,
          createdAt: savedDoc.createdAt.toISOString(),
          updatedAt: savedDoc.updatedAt.toISOString(),
        },
        fairUse,
      };
    });
    res.json(result);
  } catch (error: unknown) {
    const errObj = error as Error & { status?: number };
    res.status(errObj.status || 500).json({
      error: errObj.message || 'Unable to generate cover note right now.',
    });
  }
});

router.get('/coach/threads/:id/messages', requireAuth, async (req: AuthRequest, res) => {
  const threadId = Number(req.params.id);
  if (!Number.isInteger(threadId) || threadId <= 0 || !isPostgresActive()) {
    return res.status(404).json({ error: 'Coaching thread not found' });
  }

  const userId = req.dbUser!.id;
  const [thread] = await db
    .select()
    .from(coachThreads)
    .where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, userId)))
    .limit(1);
  if (!thread) {
    return res.status(404).json({ error: 'Coaching thread not found' });
  }

  const msgs = await db
    .select()
    .from(coachMessages)
    .where(and(eq(coachMessages.threadId, threadId), eq(coachMessages.userId, userId)))
    .orderBy(coachMessages.createdAt);

  res.json({
    thread: {
      ...thread,
      createdAt: thread.createdAt.toISOString(),
      updatedAt: thread.updatedAt.toISOString(),
    },
    messages: msgs.map((m) => ({
      ...m,
      createdAt: m.createdAt.toISOString(),
    })),
  });
});

router.delete('/coach/threads/:id', requireAuth, async (req: AuthRequest, res) => {
  const threadId = Number(req.params.id);
  if (!Number.isInteger(threadId) || threadId <= 0 || !isPostgresActive()) {
    return res.status(404).json({ error: 'Coaching thread not found' });
  }

  const [deleted] = await db
    .delete(coachThreads)
    .where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, req.dbUser!.id)))
    .returning({ id: coachThreads.id });

  if (!deleted) {
    return res.status(404).json({ error: 'Coaching thread not found' });
  }
  res.json({ deleted: true });
});

router.patch('/coach/messages/:messageId/steps/:stepId', requireAuth, async (req: AuthRequest, res) => {
  const messageId = Number(req.params.messageId);
  const stepId = decodeURIComponent(req.params.stepId || '');
  if (!Number.isInteger(messageId) || messageId <= 0 || !isPostgresActive()) {
    return res.status(404).json({ error: 'Coaching message not found' });
  }

  const [existing] = await db
    .select()
    .from(coachMessages)
    .where(and(eq(coachMessages.id, messageId), eq(coachMessages.userId, req.dbUser!.id)))
    .limit(1);

  if (!existing) {
    return res.status(404).json({ error: 'Coaching message not found' });
  }

  const updatedSteps = (existing.actionSteps || []).map((s) =>
    s.id === stepId ? { ...s, done: Boolean(req.body?.done) } : s
  );

  const [updated] = await db
    .update(coachMessages)
    .set({ actionSteps: updatedSteps })
    .where(eq(coachMessages.id, messageId))
    .returning();

  res.json({ message: updated });
});

router.post('/coach/chat', requireAuth, async (req: AuthRequest, res) => {
  if (!isPostgresActive()) {
    return res.status(503).json({ error: 'PostgreSQL database is not configured' });
  }

  const schema = z.object({
    message: z.string().trim().min(2).max(3000),
    threadId: z.number().int().positive().nullable().optional(),
    focusArea: z.string().max(120).optional(),
    jobId: z.number().int().positive().nullable().optional(),
    cvDocumentId: z.number().int().positive().nullable().optional(),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(6000) }))
      .max(16)
      .optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please enter a valid coaching question.' });
  }

  const userId = req.dbUser!.id;
  const { message, focusArea } = parsed.data;

  const [cvsRows, myProf, recentMatches, recentInterviews] = await Promise.all([
    db
      .select()
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, userId))
      .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt)),
    db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1).then((r) => r[0]),
    db
      .select()
      .from(cvAnalyses)
      .where(eq(cvAnalyses.userId, userId))
      .orderBy(desc(cvAnalyses.createdAt))
      .limit(3),
    db
      .select()
      .from(aiInterviewSessions)
      .where(eq(aiInterviewSessions.userId, userId))
      .orderBy(desc(aiInterviewSessions.updatedAt))
      .limit(3),
  ]);

  const chosenCv = parsed.data.cvDocumentId
    ? cvsRows.find((c) => c.id === parsed.data.cvDocumentId) || cvsRows[0] || null
    : cvsRows[0] || null;

  let targetJob: {
    title: string;
    organizationName: string;
    description: string;
    requirements: string;
  } | null = null;
  if (parsed.data.jobId) {
    const [jRow] = await db
      .select({ job: jobs, orgName: organizations.name })
      .from(jobs)
      .leftJoin(organizations, eq(organizations.id, jobs.organizationId))
      .where(eq(jobs.id, parsed.data.jobId))
      .limit(1);
    if (jRow) {
      targetJob = {
        title: jRow.job.title,
        organizationName: jRow.orgName || 'Employer',
        description: jRow.job.description,
        requirements: jRow.job.requirements,
      };
    }
  }

  let threadId = parsed.data.threadId ?? null;
  let storedHistory: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  const completedSteps: string[] = [];
  const pendingSteps: string[] = [];

  if (threadId) {
    const [existingThread] = await db
      .select()
      .from(coachThreads)
      .where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, userId)))
      .limit(1);

    if (existingThread) {
      const existingMsgs = await db
        .select()
        .from(coachMessages)
        .where(eq(coachMessages.threadId, threadId))
        .orderBy(coachMessages.createdAt);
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
    } else {
      threadId = null;
    }
  }

  const experiencesSummary = (myProf?.experiences || [])
    .slice(0, 5)
    .map((e) => `${e.title} at ${e.company} (${e.startDate} - ${e.current ? 'Present' : e.endDate})`)
    .join('; ');
  const educationSummary = (myProf?.education || [])
    .slice(0, 3)
    .map((ed) => `${ed.degree} ${ed.field ? `in ${ed.field} ` : ''}at ${ed.institution}`)
    .join('; ');
  const recentMatchSummary = recentMatches
    .map((m) => `${m.targetJobTitle}: ${m.matchScore}% match; gaps: ${(m.weaknesses || []).slice(0, 3).join(', ')}`)
    .join('\n');
  const recentInterviewSummary = recentInterviews
    .map((s) => `${s.targetRole} (${s.experienceLevel})`)
    .join('; ');

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_job_coach');
      const coaching = await coachJobSeekerWithGemini({
        message,
        history: storedHistory.length > 0 ? storedHistory : parsed.data.history || [],
        focusArea,
        candidateName: req.dbUser!.fullName,
        candidateHeadline: myProf?.headline || '',
        candidateLocation: myProf ? `${myProf.location}, ${myProf.country}` : undefined,
        candidateSkills: myProf?.skills || [],
        experiencesSummary,
        educationSummary,
        recentMatchSummary,
        recentInterviewSummary,
        pendingActionSteps: pendingSteps.slice(-6),
        completedActionSteps: completedSteps.slice(-6),
        cvText: chosenCv?.extractedText || '',
        targetJob,
      });

      const structuredSteps = (coaching.actionSteps || [])
        .slice(0, 20)
        .map((txt: string, idx: number) => ({
          id: `step-${Date.now()}-${idx}`,
          text: String(txt),
          done: false,
        }));

      const persisted = await db.transaction(async (tx) => {
        let threadRow: typeof coachThreads.$inferSelect;
        if (!threadId) {
          [threadRow] = await tx
            .insert(coachThreads)
            .values({
              userId,
              title: (coaching.threadTitle || 'Career Coaching Session').slice(0, 160),
              focusArea: (focusArea || 'CV & Positioning').slice(0, 120),
              jobId: parsed.data.jobId ?? null,
              cvDocumentId: chosenCv?.id ?? null,
            })
            .returning();
        } else {
          [threadRow] = await tx
            .update(coachThreads)
            .set({
              focusArea: (focusArea || 'CV & Positioning').slice(0, 120),
              jobId: parsed.data.jobId ?? undefined,
              cvDocumentId: chosenCv?.id ?? undefined,
              updatedAt: new Date(),
            })
            .where(eq(coachThreads.id, threadId))
            .returning();
        }

        const [userMsg] = await tx
          .insert(coachMessages)
          .values({
            threadId: threadRow.id,
            userId,
            role: 'user',
            text: message.slice(0, 15000),
            actionSteps: [],
            suggestedPrompts: [],
          })
          .returning();

        const [assistantMsg] = await tx
          .insert(coachMessages)
          .values({
            threadId: threadRow.id,
            userId,
            role: 'assistant',
            text: coaching.reply.slice(0, 15000),
            actionSteps: structuredSteps,
            suggestedPrompts: (coaching.suggestedPrompts || []).slice(0, 10),
          })
          .returning();

        return { threadRow, userMsg, assistantMsg };
      });

      return {
        thread: {
          ...persisted.threadRow,
          createdAt: persisted.threadRow.createdAt.toISOString(),
          updatedAt: persisted.threadRow.updatedAt.toISOString(),
        },
        userMessage: {
          ...persisted.userMsg,
          createdAt: persisted.userMsg.createdAt.toISOString(),
        },
        assistantMessage: {
          ...persisted.assistantMsg,
          createdAt: persisted.assistantMsg.createdAt.toISOString(),
        },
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
  if (!isPostgresActive()) {
    return res.status(503).json({ error: 'PostgreSQL database is not configured' });
  }

  const schema = z.object({
    targetRole: z.string().trim().min(2).max(160),
    experienceLevel: z.enum(['entry', 'mid', 'senior', 'executive']).default('mid'),
    jobId: z.number().int().positive().nullable().optional(),
    cvDocumentId: z.number().int().positive().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please provide a valid target role for interview prep.' });
  }

  const userId = req.dbUser!.id;
  const [cvsRows, myProf, jobRow] = await Promise.all([
    db
      .select()
      .from(cvDocuments)
      .where(eq(cvDocuments.userId, userId))
      .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt)),
    db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1).then((r) => r[0]),
    parsed.data.jobId
      ? db.select().from(jobs).where(eq(jobs.id, parsed.data.jobId)).limit(1).then((r) => r[0])
      : Promise.resolve(undefined),
  ]);

  const chosenCv = parsed.data.cvDocumentId
    ? cvsRows.find((c) => c.id === parsed.data.cvDocumentId) || cvsRows[0] || null
    : cvsRows[0] || null;

  const jobContext = jobRow
    ? `Target Vacancy Requirements:\n${jobRow.requirements}\n${jobRow.description.slice(0, 1200)}`
    : '';
  const background = [
    myProf?.headline ? `Headline: ${myProf.headline}` : '',
    myProf?.skills?.length ? `Skills: ${myProf.skills.join(', ')}` : '',
    chosenCv?.extractedText ? `CV Extract:\n${chosenCv.extractedText.slice(0, 3000)}` : '',
    jobContext,
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_start');
      const questions = await generateInterviewQuestionsWithGemini({
        targetRole: parsed.data.targetRole,
        experienceLevel: parsed.data.experienceLevel,
        background,
      });

      const [session] = await db
        .insert(aiInterviewSessions)
        .values({
          userId,
          targetRole: parsed.data.targetRole,
          experienceLevel: parsed.data.experienceLevel,
          questions: questions.slice(0, 20),
          overallFeedback: '',
          status: 'active',
        })
        .returning();

      return {
        session: {
          ...session,
          createdAt: session.createdAt.toISOString(),
          updatedAt: session.updatedAt.toISOString(),
        },
        fairUse,
      };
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
  if (!Number.isInteger(sessionId) || sessionId <= 0 || !isPostgresActive()) {
    return res.status(404).json({ error: 'Practice interview session not found' });
  }

  const schema = z.object({
    questionId: z.string().min(1),
    answer: z.string().trim().min(5).max(5000),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please provide an answer of at least 5 characters.' });
  }

  const userId = req.dbUser!.id;
  const [session] = await db
    .select()
    .from(aiInterviewSessions)
    .where(and(eq(aiInterviewSessions.id, sessionId), eq(aiInterviewSessions.userId, userId)))
    .limit(1);
  if (!session) {
    return res.status(404).json({ error: 'Practice interview session not found' });
  }

  const qItem = (session.questions || []).find((q) => q.id === parsed.data.questionId);
  if (!qItem) {
    return res.status(404).json({ error: 'Question not found in this interview session' });
  }

  const [primaryCv] = await db
    .select({ extractedText: cvDocuments.extractedText })
    .from(cvDocuments)
    .where(eq(cvDocuments.userId, userId))
    .orderBy(desc(cvDocuments.isPrimary), desc(cvDocuments.createdAt))
    .limit(1);

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_eval');
      const feedback = await evaluateInterviewAnswerWithGemini({
        targetRole: session.targetRole,
        experienceLevel: session.experienceLevel,
        category: qItem.category,
        question: qItem.question,
        answer: parsed.data.answer,
        cvText: primaryCv?.extractedText?.slice(0, 8000) || '',
      });

      const updatedQuestions = session.questions.map((q) =>
        q.id === parsed.data.questionId
          ? {
              ...q,
              answer: parsed.data.answer,
              evaluation: feedback.evaluation,
              improvements: feedback.improvements,
              score: feedback.score,
              ...(feedback.followUpQuestion ? { followUpQuestion: feedback.followUpQuestion } : {}),
            }
          : q
      );

      const allAnswered = updatedQuestions.every((q) => Boolean(q.answer && q.evaluation));
      const overallFeedback = allAnswered
        ? `Completed all ${updatedQuestions.length} questions for ${session.targetRole}. Review each answer's STAR refinements before your real interview.`
        : session.overallFeedback;

      const [updated] = await db
        .update(aiInterviewSessions)
        .set({
          questions: updatedQuestions,
          status: allAnswered ? 'completed' : 'active',
          overallFeedback,
          updatedAt: new Date(),
        })
        .where(eq(aiInterviewSessions.id, sessionId))
        .returning();

      return {
        session: {
          ...updated,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        },
        feedback,
        fairUse,
      };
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
  if (!Number.isInteger(sessionId) || sessionId <= 0 || !isPostgresActive()) {
    return res.status(404).json({ error: 'Practice interview session not found' });
  }

  const schema = z.object({
    questionId: z.string().min(1),
    followUpAnswer: z.string().trim().min(5).max(4000),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please provide a follow-up response of at least 5 characters.' });
  }

  const userId = req.dbUser!.id;
  const [session] = await db
    .select()
    .from(aiInterviewSessions)
    .where(and(eq(aiInterviewSessions.id, sessionId), eq(aiInterviewSessions.userId, userId)))
    .limit(1);
  if (!session) {
    return res.status(404).json({ error: 'Practice interview session not found' });
  }

  const qItem = (session.questions || []).find((q) => q.id === parsed.data.questionId);
  if (!qItem || !qItem.followUpQuestion) {
    return res.status(404).json({ error: 'Follow-up prompt not found for this question' });
  }

  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, 'ai_mock_interview_followup');
      const feedback = await evaluateInterviewFollowUpWithGemini({
        targetRole: session.targetRole,
        experienceLevel: session.experienceLevel,
        originalQuestion: qItem.question,
        originalAnswer: qItem.answer || '',
        followUpQuestion: qItem.followUpQuestion!,
        followUpAnswer: parsed.data.followUpAnswer,
      });

      const updatedQuestions = session.questions.map((q) =>
        q.id === parsed.data.questionId
          ? {
              ...q,
              score: feedback.updatedScore,
              followUpAnswer: parsed.data.followUpAnswer,
              followUpFeedback: feedback.followUpFeedback,
            }
          : q
      );

      const [updated] = await db
        .update(aiInterviewSessions)
        .set({
          questions: updatedQuestions,
          updatedAt: new Date(),
        })
        .where(eq(aiInterviewSessions.id, sessionId))
        .returning();

      return {
        session: {
          ...updated,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        },
        feedback,
        fairUse,
      };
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
