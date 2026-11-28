import { CvDocumentSummary } from '../types';

export async function uploadCvDocument(params: {
  file: File;
  title?: string;
  isPrimary?: boolean;
  getAuthHeaders: (forceRefresh?: boolean) => Promise<Record<string, string>>;
}): Promise<CvDocumentSummary> {
  const headers = await params.getAuthHeaders();
  const formData = new FormData();
  formData.append('file', params.file);
  if (params.title?.trim()) {
    formData.append('title', params.title.trim());
  }
  if (params.isPrimary !== undefined) {
    formData.append('isPrimary', params.isPrimary ? 'true' : 'false');
  }

  const res = await fetch('/api/career/cvs/upload', {
    method: 'POST',
    headers,
    body: formData,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to upload CV (${res.status})`);
  }
  return data.cv as CvDocumentSummary;
}

export async function downloadCvDocument(params: {
  cvId: number;
  fallbackFileName?: string;
  getAuthHeaders: (forceRefresh?: boolean) => Promise<Record<string, string>>;
}): Promise<void> {
  const headers = await params.getAuthHeaders();
  const res = await fetch(`/api/career/cvs/${params.cvId}/download`, {
    method: 'GET',
    headers,
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Unable to download CV (${res.status})`);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const fileName = match?.[1] || params.fallbackFileName || `cv-${params.cvId}.pdf`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function downloadCalendarInvite(params: {
  url: string;
  fallbackFileName: string;
  getAuthHeaders: (forceRefresh?: boolean) => Promise<Record<string, string>>;
}): Promise<void> {
  const headers = await params.getAuthHeaders();
  const res = await fetch(params.url, {
    method: 'GET',
    headers,
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Unable to download calendar invite (${res.status})`);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const fileName = match?.[1] || params.fallbackFileName;

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}
