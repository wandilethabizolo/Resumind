import { GoogleGenAI, Type } from '@google/genai';
import { and, eq, gte } from 'drizzle-orm';
import { db, getDatabaseConnectionInfo } from '../../db/index.ts';
import { aiUsageEvents } from '../../db/schema.ts';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export const FAIR_USE_LIMIT_PER_HOUR = 40;
export const FAIR_USE_LIMIT_PER_DAY = 120;

const inFlightAiUsers = new Set<number>();
const aiUsageHistory = new Map<number, number[]>();

export async function withAiConcurrencyLock<T>(userId: number, fn: () => Promise<T>): Promise<T> {
  if (inFlightAiUsers.has(userId)) {
    const err = new Error(
      'Another AI request is currently running for your account. Please wait a moment.'
    ) as Error & { status?: number };
    err.status = 429;
    throw err;
  }
  inFlightAiUsers.add(userId);
  try {
    return await fn();
  } finally {
    inFlightAiUsers.delete(userId);
  }
}

export interface FairUseStats {
  used: number;
  limit: number;
  remaining: number;
  dailyUsed: number;
  dailyLimit: number;
  dailyRemaining: number;
}

function getRecentMemoryTimestamps(userId: number): number[] {
  const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const recent = (aiUsageHistory.get(userId) || []).filter((ts) => ts >= oneDayAgo);
  if (recent.length === 0) {
    aiUsageHistory.delete(userId);
  } else {
    aiUsageHistory.set(userId, recent);
  }
  return recent;
}

export async function getAiFairUseStats(userId: number): Promise<FairUseStats> {
  const nowMs = Date.now();
  const oneHourAgo = new Date(nowMs - 60 * 60 * 1000);
  const oneDayAgo = new Date(nowMs - 24 * 60 * 60 * 1000);

  if (getDatabaseConnectionInfo().mode === 'database_url') {
    try {
      const rows = await db
        .select({ createdAt: aiUsageEvents.createdAt })
        .from(aiUsageEvents)
        .where(and(eq(aiUsageEvents.userId, userId), gte(aiUsageEvents.createdAt, oneDayAgo)));

      const dailyUsed = rows.length;
      const used = rows.filter((r) => r.createdAt >= oneHourAgo).length;
      return {
        used,
        limit: FAIR_USE_LIMIT_PER_HOUR,
        remaining: Math.max(0, FAIR_USE_LIMIT_PER_HOUR - used),
        dailyUsed,
        dailyLimit: FAIR_USE_LIMIT_PER_DAY,
        dailyRemaining: Math.max(0, FAIR_USE_LIMIT_PER_DAY - dailyUsed),
      };
    } catch {
      // Fallback to in-memory counter if database is temporarily unreachable
    }
  }

  const recent = getRecentMemoryTimestamps(userId);
  const used = recent.filter((ts) => ts >= oneHourAgo.getTime()).length;
  const dailyUsed = recent.length;
  return {
    used,
    limit: FAIR_USE_LIMIT_PER_HOUR,
    remaining: Math.max(0, FAIR_USE_LIMIT_PER_HOUR - used),
    dailyUsed,
    dailyLimit: FAIR_USE_LIMIT_PER_DAY,
    dailyRemaining: Math.max(0, FAIR_USE_LIMIT_PER_DAY - dailyUsed),
  };
}

export async function enforceAiFairUse(
  userId: number,
  feature: string,
  metadata: Record<string, unknown> = {}
): Promise<FairUseStats> {
  const stats = await getAiFairUseStats(userId);
  if (stats.used >= FAIR_USE_LIMIT_PER_HOUR) {
    const err = new Error(
      'Fair-use hourly rate limit reached for AI tools. Please try again shortly.'
    ) as Error & { status?: number };
    err.status = 429;
    throw err;
  }
  if (stats.dailyUsed >= FAIR_USE_LIMIT_PER_DAY) {
    const err = new Error(
      `Daily AI fair-use limit reached (${FAIR_USE_LIMIT_PER_DAY} calls per 24 hours). Please try again tomorrow.`
    ) as Error & { status?: number };
    err.status = 429;
    throw err;
  }

  if (getDatabaseConnectionInfo().mode === 'database_url') {
    try {
      await db.insert(aiUsageEvents).values({
        userId,
        feature: feature.slice(0, 80),
        metadata,
      });
    } catch {
      const recent = getRecentMemoryTimestamps(userId);
      recent.push(Date.now());
      aiUsageHistory.set(userId, recent);
    }
  } else {
    const recent = getRecentMemoryTimestamps(userId);
    recent.push(Date.now());
    aiUsageHistory.set(userId, recent);
  }

  return {
    used: stats.used + 1,
    limit: FAIR_USE_LIMIT_PER_HOUR,
    remaining: Math.max(0, FAIR_USE_LIMIT_PER_HOUR - (stats.used + 1)),
    dailyUsed: stats.dailyUsed + 1,
    dailyLimit: FAIR_USE_LIMIT_PER_DAY,
    dailyRemaining: Math.max(0, FAIR_USE_LIMIT_PER_DAY - (stats.dailyUsed + 1)),
  };
}


export async function generateInterviewQuestionsWithGemini(params: {
  targetRole: string;
  experienceLevel: string;
  background?: string;
}) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Generate 5 realistic interview questions for a ${params.experienceLevel} level "${params.targetRole}" candidate.
${params.background ? `Candidate background:\n${params.background}` : ''}
Mix behavioral, technical/domain, and problem-solving questions.`,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            category: { type: Type.STRING },
            question: { type: Type.STRING },
          },
          required: ['id', 'category', 'question'],
        },
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '[]').trim());
  return Array.isArray(parsed)
    ? parsed.map((q, idx) => ({
        id: String(q.id || `q-${idx + 1}`),
        category: String(q.category || 'General'),
        question: String(q.question || ''),
      }))
    : [];
}


export async function draftJobDescriptionWithGemini(params: {
  title: string;
  department: string;
  location: string;
  country: string;
  employmentType: string;
  experienceLevel: string;
  notes?: string;
}) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Draft an inclusive, structured job vacancy for a company hiring in ${params.location}, ${params.country}.
Role Title: ${params.title}
Department: ${params.department}
Employment Type: ${params.employmentType}
Experience Level: ${params.experienceLevel}
Additional Hiring Context: ${params.notes || 'Standard role scope'}

Return clear, non-discriminatory role responsibilities and objective skill/experience requirements ready for recruiter review.`,
    config: {
      systemInstruction:
        'You are an HR recruitment specialist. Write clear, objective job descriptions and requirements without biased or exclusionary language.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING, description: 'Role overview and key responsibilities.' },
          requirements: {
            type: Type.STRING,
            description: 'Objective qualifications, technical skills, and experience criteria.',
          },
        },
        required: ['description', 'requirements'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());
  return {
    description: String(parsed.description ?? ''),
    requirements: String(parsed.requirements ?? ''),
  };
}

export async function explainCandidateMatchWithGemini(params: {
  jobTitle: string;
  jobDescription: string;
  jobRequirements: string;
  candidateHeadline: string;
  candidateSkills: string[];
  cvText: string;
}) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Provide an advisory, explainable skills and experience comparison between this role and candidate profile/CV.
Do NOT make hiring decisions, reject candidates, or reference protected characteristics.

Role Title: ${params.jobTitle}
Role Description: ${params.jobDescription}
Role Requirements: ${params.jobRequirements || 'Not specified'}

Candidate Headline: ${params.candidateHeadline}
Listed Skills: ${params.candidateSkills.join(', ') || 'None listed'}
Submitted CV Extract:
${params.cvText.slice(0, 6000) || 'No CV text attached'}`,
    config: {
      systemInstruction:
        'You provide transparent, advisory skill-gap explanations for human recruiters. Focus strictly on job-relevant skills, experience evidence, and interview follow-up topics.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          matchSummary: { type: Type.STRING },
          matchedSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          missingEvidence: { type: Type.ARRAY, items: { type: Type.STRING } },
          interviewFocusAreas: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['matchSummary', 'matchedSkills', 'missingEvidence', 'interviewFocusAreas'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());
  return {
    matchSummary: String(parsed.matchSummary ?? ''),
    matchedSkills: Array.isArray(parsed.matchedSkills) ? parsed.matchedSkills.map(String) : [],
    missingEvidence: Array.isArray(parsed.missingEvidence)
      ? parsed.missingEvidence.map(String)
      : [],
    interviewFocusAreas: Array.isArray(parsed.interviewFocusAreas)
      ? parsed.interviewFocusAreas.map(String)
      : [],
  };
}

export async function extractTextFromPdfWithGemini(buffer: Buffer): Promise<string> {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: [
      {
        inlineData: {
          mimeType: 'application/pdf',
          data: buffer.toString('base64'),
        },
      },
      'Extract all readable text from this resume/CV PDF faithfully in plain text, preserving section headings, dates, job titles, companies, education, and skills. Do not add commentary or invent missing lines.',
    ],
  });
  return (response.text ?? '').trim();
}

export async function analyzeCvJobMatchWithGemini(params: {
  targetJobTitle: string;
  jobDescription: string;
  jobRequirements?: string;
  cvText: string;
  candidateHeadline?: string;
  candidateSkills?: string[];
  candidateAbout?: string;
}) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Analyze how well this candidate's resume/CV and profile align with the target job vacancy.
Give an honest, constructive, evidence-based match assessment for the candidate.

Target Role: ${params.targetJobTitle}
Role Description:
${params.jobDescription.slice(0, 5000)}
Role Requirements:
${(params.jobRequirements || 'Not specified').slice(0, 3000)}

Candidate Headline: ${params.candidateHeadline || 'Not provided'}
Candidate Listed Skills: ${(params.candidateSkills || []).join(', ') || 'None listed'}
Candidate Summary: ${(params.candidateAbout || '').slice(0, 1200) || 'Not provided'}
Candidate CV Text:
${params.cvText.slice(0, 8000) || 'No CV file text provided'}`,
    config: {
      systemInstruction:
        'You are an experienced executive career strategist and ATS specialist. Evaluate CV-to-job alignment objectively using only evidence present in the candidate CV/profile vs. the job requirements.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          matchScore: {
            type: Type.INTEGER,
            description: 'Overall alignment score from 0 to 100 based on skills, experience, and domain fit.',
          },
          summary: {
            type: Type.STRING,
            description: 'Concise 2-3 sentence executive summary of job fit.',
          },
          strengths: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Matched qualifications, skills, and achievements backed by the CV.',
          },
          weaknesses: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Missing skills, experience gaps, or unclear evidence relative to the role.',
          },
          recommendations: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Concrete actions to improve candidacy or CV before applying.',
          },
          tailoredBullets: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '3-5 rewritten impact-focused CV bullet points tailored to this specific vacancy.',
          },
          matchNotes: {
            type: Type.STRING,
            description: 'Short positioning advice for the cover note and recruiter outreach.',
          },
        },
        required: [
          'matchScore',
          'summary',
          'strengths',
          'weaknesses',
          'recommendations',
          'tailoredBullets',
          'matchNotes',
        ],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());
  const rawScore = Number(parsed.matchScore ?? 0);
  const matchScore = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : 0;

  return {
    matchScore,
    summary: String(parsed.summary ?? ''),
    strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String) : [],
    weaknesses: Array.isArray(parsed.weaknesses) ? parsed.weaknesses.map(String) : [],
    recommendations: Array.isArray(parsed.recommendations) ? parsed.recommendations.map(String) : [],
    tailoredBullets: Array.isArray(parsed.tailoredBullets) ? parsed.tailoredBullets.map(String) : [],
    matchNotes: String(parsed.matchNotes ?? ''),
  };
}

export async function coachJobSeekerWithGemini(params: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  focusArea?: string;
  candidateName: string;
  candidateHeadline?: string;
  candidateLocation?: string;
  candidateSkills?: string[];
  experiencesSummary?: string;
  educationSummary?: string;
  recentMatchSummary?: string;
  recentInterviewSummary?: string;
  pendingActionSteps?: string[];
  completedActionSteps?: string[];
  cvText?: string;
  targetJob?: {
    title: string;
    organizationName: string;
    description: string;
    requirements: string;
  } | null;
}) {
  const ai = getAiClient();
  const historyTranscript = params.history
    .slice(-10)
    .map((m) => `${m.role === 'user' ? 'Candidate' : 'Coach'}: ${m.text}`)
    .join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `You are coaching ${params.candidateName}.
Focus Area: ${params.focusArea || 'General Career & Job Strategy'}
Candidate Headline: ${params.candidateHeadline || 'Not specified'}
Location: ${params.candidateLocation || 'Not specified'}
Listed Skills: ${(params.candidateSkills || []).join(', ') || 'None listed'}
${params.experiencesSummary ? `\nExperience Highlights:\n${params.experiencesSummary}` : ''}
${params.educationSummary ? `\nEducation:\n${params.educationSummary}` : ''}
${params.recentMatchSummary ? `\nRecent CV Job Match Gaps & Scores:\n${params.recentMatchSummary}` : ''}
${params.recentInterviewSummary ? `\nRecent Mock Interview Performance:\n${params.recentInterviewSummary}` : ''}
${params.completedActionSteps?.length ? `\nAction Steps Already Completed by Candidate:\n- ${params.completedActionSteps.join('\n- ')}` : ''}
${params.pendingActionSteps?.length ? `\nOpen Pending Action Steps:\n- ${params.pendingActionSteps.join('\n- ')}` : ''}
${params.cvText ? `\nActive CV Extract:\n${params.cvText.slice(0, 6000)}` : '\nActive CV Extract: No CV uploaded yet.'}
${
  params.targetJob
    ? `\nTarget Vacancy:\nRole: ${params.targetJob.title} at ${params.targetJob.organizationName}\nDescription: ${params.targetJob.description.slice(0, 2500)}\nRequirements: ${params.targetJob.requirements.slice(0, 1500)}`
    : ''
}
${historyTranscript ? `\nRecent Coaching Conversation:\n${historyTranscript}` : ''}

Latest Candidate Question / Request:
${params.message}`,
    config: {
      systemInstruction:
        'You are ResuMind AI Job Coach, a pragmatic, encouraging, and deeply practical career coach. Ground every piece of advice in the candidate profile, work history, CV extract, match-gap findings, interview performance, completed action steps, and target vacancy when provided. Give specific wording, before/after CV bullet rewrites, quantifiable impact framing, salary/negotiation tactics, or interview prep rather than generic platitudes.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          threadTitle: {
            type: Type.STRING,
            description: 'Short 3-6 word topic title summarizing this coaching session.',
          },
          reply: {
            type: Type.STRING,
            description: 'Clear, structured coaching response in markdown-free plain paragraphs or crisp bullet points.',
          },
          actionSteps: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '2-4 immediate concrete next steps the candidate can execute today.',
          },
          suggestedPrompts: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '2-3 natural follow-up questions the candidate might ask next.',
          },
        },
        required: ['threadTitle', 'reply', 'actionSteps', 'suggestedPrompts'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());
  return {
    threadTitle: String(parsed.threadTitle ?? '').trim() || 'Career Coaching Session',
    reply: String(parsed.reply ?? ''),
    actionSteps: Array.isArray(parsed.actionSteps) ? parsed.actionSteps.map(String) : [],
    suggestedPrompts: Array.isArray(parsed.suggestedPrompts)
      ? parsed.suggestedPrompts.map(String)
      : [],
  };
}

export async function evaluateInterviewAnswerWithGemini(params: {
  targetRole: string;
  experienceLevel: string;
  category: string;
  question: string;
  answer: string;
  cvText?: string;
}) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Evaluate a candidate's practice interview response.

Role: ${params.targetRole} (${params.experienceLevel} level)
Question Category: ${params.category}
Interview Question: ${params.question}
Candidate Answer:
${params.answer}
${params.cvText ? `\nCandidate CV Reference:\n${params.cvText.slice(0, 3500)}` : ''}`,
    config: {
      systemInstruction:
        'You are a senior hiring panel interviewer and interview coach. Evaluate answers using STAR clarity, technical/domain depth, concrete outcomes, and communication precision. If the score is below 7/10 or lacks measurable outcomes, provide a sharp single followUpQuestion to probe for stronger evidence.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          score: {
            type: Type.INTEGER,
            description: 'Answer quality rating from 1 to 10.',
          },
          evaluation: {
            type: Type.STRING,
            description: 'Balanced assessment highlighting what worked well and what missed the mark.',
          },
          improvements: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '2-4 specific ways to strengthen this answer or metrics to include.',
          },
          followUpQuestion: {
            type: Type.STRING,
            description:
              'If score < 7, a focused follow-up interview probe asking for missing STAR metrics or technical specifics; empty string if score >= 7.',
          },
        },
        required: ['score', 'evaluation', 'improvements', 'followUpQuestion'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());
  const rawScore = Number(parsed.score ?? 5);
  const score = Number.isFinite(rawScore) ? Math.max(1, Math.min(10, Math.round(rawScore))) : 5;
  return {
    score,
    evaluation: String(parsed.evaluation ?? ''),
    improvements: Array.isArray(parsed.improvements) ? parsed.improvements.map(String) : [],
    followUpQuestion:
      score < 7 && typeof parsed.followUpQuestion === 'string' && parsed.followUpQuestion.trim()
        ? parsed.followUpQuestion.trim()
        : undefined,
  };
}

export async function evaluateInterviewFollowUpWithGemini(params: {
  targetRole: string;
  experienceLevel: string;
  originalQuestion: string;
  originalAnswer: string;
  followUpQuestion: string;
  followUpAnswer: string;
}) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Evaluate the candidate's follow-up interview clarification.

Role: ${params.targetRole} (${params.experienceLevel} level)
Original Question: ${params.originalQuestion}
Initial Answer: ${params.originalAnswer}
Follow-Up Probe: ${params.followUpQuestion}
Follow-Up Answer: ${params.followUpAnswer}`,
    config: {
      systemInstruction:
        'You are a senior hiring panel interviewer. Assess how effectively the candidate answered the follow-up probe with concrete evidence or metrics, and provide an updated overall score (1-10) for the full exchange.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          updatedScore: { type: Type.INTEGER },
          followUpFeedback: { type: Type.STRING },
        },
        required: ['updatedScore', 'followUpFeedback'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());
  const rawScore = Number(parsed.updatedScore ?? 7);
  return {
    updatedScore: Number.isFinite(rawScore) ? Math.max(1, Math.min(10, Math.round(rawScore))) : 7,
    followUpFeedback: String(parsed.followUpFeedback ?? ''),
  };
}

export async function generateCoverLetterWithGemini(params: {
  candidateName: string;
  candidateHeadline?: string;
  candidateSkills?: string[];
  cvText?: string;
  jobTitle: string;
  organizationName: string;
  jobDescription: string;
  jobRequirements?: string;
}) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Write a crisp, persuasive, authentic cover note (150-240 words) for a job application. Do not use placeholders like [Your Name] or clichés.

Candidate Name: ${params.candidateName}
Headline: ${params.candidateHeadline || 'Professional'}
Skills: ${(params.candidateSkills || []).join(', ') || 'See CV'}
CV Extract:
${(params.cvText || '').slice(0, 5000) || 'No CV uploaded; rely on headline and skills.'}

Target Role: ${params.jobTitle}
Employer: ${params.organizationName}
Job Description:
${params.jobDescription.slice(0, 3000)}
Requirements:
${(params.jobRequirements || '').slice(0, 2000)}`,
    config: {
      systemInstruction:
        'You are an expert career writer. Draft genuine, concise application cover notes that connect real evidence from the candidate CV/profile directly to the employer role.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          coverNote: { type: Type.STRING },
        },
        required: ['coverNote'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());
  return {
    coverNote: String(parsed.coverNote ?? ''),
  };
}

