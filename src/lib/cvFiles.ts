import { CvDocumentSummary } from '../types';
import { auth } from './firebase';
import {
  createOrSaveCvDocument,
  getCvDocumentForDownload,
  getInterviewDataForIcs,
} from './firestoreApi';
import { isSupabaseConfigured } from './supabase';

function triggerBlobDownload(blob: Blob, fileName: string) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

function parseFilenameFromHeader(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const match = disposition.match(/filename="?([^"]+)"?/i);
  return match?.[1] || fallback;
}

export async function uploadCvDocument(params: {
  file: File;
  title?: string;
  isPrimary?: boolean;
  getAuthHeaders: (forceRefresh?: boolean) => Promise<Record<string, string>>;
}): Promise<CvDocumentSummary> {
  if (isSupabaseConfigured()) {
    const sendUpload = async (forceRefresh = false): Promise<Response> => {
      const headers = await params.getAuthHeaders(forceRefresh);
      const formData = new FormData();
      formData.append('file', params.file);
      if (params.title?.trim()) {
        formData.append('title', params.title.trim());
      }
      if (params.isPrimary !== undefined) {
        formData.append('isPrimary', params.isPrimary ? 'true' : 'false');
      }
      return fetch('/api/career/cvs/upload', {
        method: 'POST',
        headers,
        body: formData,
      });
    };

    let res = await sendUpload(false);
    if (res.status === 401) {
      res = await sendUpload(true);
    }

    const payload = (await res.json().catch(() => ({}))) as {
      error?: string;
      cv?: CvDocumentSummary;
    };

    if (!res.ok || !payload.cv) {
      throw new Error(payload.error || `Failed to upload CV (${res.status})`);
    }
    return payload.cv;
  }

  // Transitional fallback when Supabase is not configured yet
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Please sign in to upload a CV.');
  }

  const sendExtract = async (forceRefresh = false): Promise<Response> => {
    const headers = await params.getAuthHeaders(forceRefresh);
    const formData = new FormData();
    formData.append('file', params.file);
    if (params.title?.trim()) {
      formData.append('title', params.title.trim());
    }
    if (params.isPrimary !== undefined) {
      formData.append('isPrimary', params.isPrimary ? 'true' : 'false');
    }
    return fetch('/api/career/cvs/extract', {
      method: 'POST',
      headers,
      body: formData,
    });
  };

  let res = await sendExtract(false);
  if (res.status === 401) {
    res = await sendExtract(true);
  }

  const extracted = (await res.json().catch(() => ({}))) as {
    error?: string;
    title?: string;
    fileName?: string;
    mimeType?: string;
    fileSize?: number;
    extractedText?: string;
  };

  if (!res.ok) {
    throw new Error(extracted.error || `Failed to upload CV (${res.status})`);
  }

  return createOrSaveCvDocument({
    fbUser,
    title: params.title?.trim() || extracted.title || params.file.name || 'My CV',
    fileName: extracted.fileName || params.file.name || 'resume.txt',
    mimeType: extracted.mimeType || params.file.type || 'application/octet-stream',
    fileSize: typeof extracted.fileSize === 'number' ? extracted.fileSize : params.file.size,
    extractedText: extracted.extractedText || '',
    isPrimary: params.isPrimary,
  });
}

export async function downloadCvDocument(params: {
  cvId: number;
  fallbackFileName?: string;
  getAuthHeaders: (forceRefresh?: boolean) => Promise<Record<string, string>>;
}): Promise<void> {
  if (isSupabaseConfigured()) {
    const fetchCv = async (forceRefresh = false) => {
      const headers = await params.getAuthHeaders(forceRefresh);
      return fetch(`/api/career/cvs/${params.cvId}/download`, { headers });
    };

    let res = await fetchCv(false);
    if (res.status === 401) {
      res = await fetchCv(true);
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Unable to download CV (${res.status})`);
    }
    const blob = await res.blob();
    const fileName = parseFilenameFromHeader(
      res.headers.get('content-disposition'),
      params.fallbackFileName || `cv-${params.cvId}.pdf`
    );
    triggerBlobDownload(blob, fileName);
    return;
  }

  // Transitional fallback when Supabase is not configured yet
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Please sign in to download this CV.');
  }

  const cv = await getCvDocumentForDownload(fbUser, params.cvId);
  if (!cv) {
    throw new Error('CV document not found');
  }

  const baseName = (cv.fileName || params.fallbackFileName || `cv-${params.cvId}`).replace(
    /\.(pdf|docx?|txt)$/i,
    ''
  );
  const fileName = `${baseName || `cv-${params.cvId}`}.txt`;
  const blob = new Blob([cv.extractedText || ''], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, fileName);
}

export async function downloadCalendarInvite(params: {
  url: string;
  fallbackFileName: string;
  getAuthHeaders: (forceRefresh?: boolean) => Promise<Record<string, string>>;
}): Promise<void> {
  if (isSupabaseConfigured()) {
    const fetchIcs = async (forceRefresh = false) => {
      const headers = await params.getAuthHeaders(forceRefresh);
      return fetch(params.url, { headers });
    };

    let res = await fetchIcs(false);
    if (res.status === 401) {
      res = await fetchIcs(true);
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Unable to download calendar invite (${res.status})`);
    }
    const blob = await res.blob();
    const fileName = parseFilenameFromHeader(
      res.headers.get('content-disposition'),
      params.fallbackFileName
    );
    triggerBlobDownload(blob, fileName);
    return;
  }

  // Transitional fallback when Supabase is not configured yet
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Please sign in to download this calendar invite.');
  }

  const matchId = params.url.match(/\/interviews\/(\d+)\/ics/);
  const interviewId = matchId ? Number(matchId[1]) : NaN;
  if (!Number.isInteger(interviewId) || interviewId <= 0) {
    throw new Error('Invalid interview reference');
  }

  const payload = await getInterviewDataForIcs(fbUser, interviewId);
  if (!payload) {
    throw new Error('Interview not found');
  }

  const sendIcs = async (forceRefresh = false): Promise<Response> => {
    const authHeaders = await params.getAuthHeaders(forceRefresh);
    return fetch('/api/jobs/interviews/ics', {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  };

  let res = await sendIcs(false);
  if (res.status === 401) {
    res = await sendIcs(true);
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Unable to download calendar invite (${res.status})`);
  }

  const blob = await res.blob();
  const fileName = parseFilenameFromHeader(
    res.headers.get('content-disposition'),
    params.fallbackFileName
  );
  triggerBlobDownload(blob, fileName);
}
