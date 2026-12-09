import { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { nextNumericId, numericIdFromUid } from '../shared/ids';
import {
  AccountType,
  AiInterviewSessionSummary,
  CoachActionStep,
  CoachMessageItem,
  CoachThreadSummary,
  CvDocumentSummary,
  CvMatchAnalysis,
  FairUseQuota,
  OrganizationSummary,
  UserAccount,
  UserProfile,
} from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';

const BOOTSTRAPPED_ADMIN_EMAIL = 'wandilethabizolo@gmail.com';
const uidByNumericId = new Map<number, string>();
const postViewMemory = new Map<string, number>();

export function isBootstrappedAdminEmail(email?: string | null, emailVerified?: boolean | null): boolean {
  return Boolean(
    emailVerified &&
      email &&
      email.toLowerCase().trim() === BOOTSTRAPPED_ADMIN_EMAIL
  );
}

function toIso(value: unknown): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object' && 'seconds' in value) {
    return new Date(Number((value as { seconds: number }).seconds) * 1000).toISOString();
  }
  return new Date().toISOString();
}

function toMs(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' && value) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? 0 : t;
  }
  if (value && typeof value === 'object' && 'seconds' in value) {
    return Number((value as { seconds: number }).seconds) * 1000;
  }
  return 0;
}

export async function sha256EmailHash(email: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const data = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function sanitizeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'doc').slice(0, 120);
}

function isApiError(err: unknown): err is Error & { status?: number } {
  return err instanceof Error && typeof (err as { status?: number }).status === 'number';
}

function apiError(message: string, status = 400): Error & { status: number } {
  const e = new Error(message) as Error & { status: number };
  e.status = status;
  return e;
}

async function serverFetch<T>(
  path: string,
  fbUser: FirebaseUser,
  options: RequestInit = {},
  sessionKey?: string | null
): Promise<T> {
  const token = await fbUser.getIdToken(false);
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (sessionKey) headers.set('x-session-key', sessionKey);
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    const freshToken = await fbUser.getIdToken(true);
    headers.set('Authorization', `Bearer ${freshToken}`);
    res = await fetch(path, { ...options, headers });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw apiError(json.error || `Request failed (${res.status})`, res.status);
  }
  return json as T;
}

async function resolveUidByNumericId(numericUserId: number): Promise<string | null> {
  const cached = uidByNumericId.get(numericUserId);
  if (cached) return cached;

  try {
    const q = query(
      collection(db, 'profiles'),
      where('visibility', '==', 'public'),
      where('userId', '==', numericUserId),
      limit(1)
    );
    const snap = await getDocs(q);
    if (!snap.empty) {
      const uid = String(snap.docs[0].data().uid || snap.docs[0].id);
      uidByNumericId.set(numericUserId, uid);
      return uid;
    }
  } catch {
    // ignore public search miss
  }

  try {
    const connSnap = await getDocs(
      query(collection(db, 'connections'), where('requesterId', '==', numericUserId), limit(1))
    );
    if (!connSnap.empty) {
      const uid = String(connSnap.docs[0].data().requesterUid);
      uidByNumericId.set(numericUserId, uid);
      return uid;
    }
  } catch {
    // ignore
  }
  return null;
}

async function resolveProfileSnapshot(uid: string): Promise<Record<string, unknown> | null> {
  try {
    const snap = await getDoc(doc(db, 'profiles', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    if (typeof d.userId === 'number') uidByNumericId.set(d.userId, uid);
    return d;
  } catch {
    return null;
  }
}

async function getAcceptedConnectionPeerUids(uid: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  try {
    const snap = await getDocs(
      query(collection(db, 'connections'), where('participantUids', 'array-contains', uid))
    );
    for (const d of snap.docs) {
      const row = d.data();
      if (row.status === 'accepted') {
        const peerUid = row.requesterUid === uid ? String(row.recipientUid) : String(row.requesterUid);
        const peerId = row.requesterUid === uid ? Number(row.recipientId) : Number(row.requesterId);
        uidByNumericId.set(peerId, peerUid);
        map.set(peerUid, peerId);
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'connections');
  }
  return map;
}

async function getBlockedPeerUids(uid: string): Promise<Set<string>> {
  const blocked = new Set<string>();
  try {
    const [byMe, againstMe] = await Promise.all([
      getDocs(query(collection(db, 'blocks'), where('blockerUid', '==', uid))),
      getDocs(query(collection(db, 'blocks'), where('blockedUid', '==', uid))),
    ]);
    for (const d of byMe.docs) {
      const row = d.data();
      blocked.add(String(row.blockedUid));
      if (typeof row.blockedId === 'number') uidByNumericId.set(row.blockedId, String(row.blockedUid));
    }
    for (const d of againstMe.docs) {
      const row = d.data();
      blocked.add(String(row.blockerUid));
      if (typeof row.blockerId === 'number') uidByNumericId.set(row.blockerId, String(row.blockerUid));
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'blocks');
  }
  return blocked;
}

async function createFirestoreNotification(params: {
  recipientId: number;
  recipientUid: string;
  actorId: number;
  actorUid: string;
  type: string;
  title: string;
  body?: string;
  linkTab?: string;
  entityId?: number | null;
}): Promise<void> {
  if (!params.recipientUid || params.recipientUid === params.actorUid) return;
  const id = nextNumericId();
  try {
    await setDoc(doc(db, 'notifications', String(id)), {
      id,
      userId: params.recipientId,
      recipientUid: params.recipientUid,
      actorId: params.actorId,
      actorUid: params.actorUid,
      type: params.type.slice(0, 60),
      title: params.title.slice(0, 200),
      body: (params.body || '').slice(0, 1000),
      linkTab: (params.linkTab || 'home').slice(0, 40),
      ...(typeof params.entityId === 'number' ? { entityId: params.entityId } : {}),
      read: false,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking notification failure should not break primary flow
  }
}

export interface BootstrappedSessionData {
  user: UserAccount;
  profile: UserProfile;
  organizations: OrganizationSummary[];
  unreadNotifications: number;
  unreadMessages: number;
}

function normalizeAccountTypeValue(raw: unknown): AccountType {
  if (raw === 'student' || raw === 'recruiter' || raw === 'company_admin') return raw;
  return 'professional';
}

export async function bootstrapFirestoreSession(
  fbUser: FirebaseUser,
  initialAccountType?: AccountType
): Promise<BootstrappedSessionData> {
  const uid = fbUser.uid;
  const numericId = numericIdFromUid(uid);
  uidByNumericId.set(numericId, uid);

  const email = (fbUser.email || `${uid}@resumind.local`).toLowerCase().trim();
  const derivedName =
    (fbUser.displayName && fbUser.displayName.trim()) ||
    email.split('@')[0] ||
    'ResuMind Member';
  const safeName = derivedName.slice(0, 120);
  const emailVerified = Boolean(fbUser.emailVerified);
  const effectiveAdmin = isBootstrappedAdminEmail(email, emailVerified);

  const userRef = doc(db, 'users', uid);
  let userDocData: Record<string, unknown>;

  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      const safeAccountType = normalizeAccountTypeValue(initialAccountType);
      const payload = {
        uid,
        numericId,
        email: email.slice(0, 254),
        fullName: safeName,
        role: 'user' as const,
        accountType: safeAccountType,
        status: 'active' as const,
        mfaEnabled: false,
        emailVerified,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(userRef, payload);
      userDocData = {
        ...payload,
        role: effectiveAdmin ? 'superadmin' : 'user',
      };
    } else {
      const existing = userSnap.data();
      const defaultPrefix = String(existing.email || email).split('@')[0];
      const nextName =
        fbUser.displayName?.trim() &&
        (existing.fullName === defaultPrefix || existing.fullName === 'ResuMind Member')
          ? fbUser.displayName.trim().slice(0, 120)
          : String(existing.fullName || safeName).slice(0, 120);
      const resolvedAccountType = existing.accountType
        ? normalizeAccountTypeValue(existing.accountType)
        : normalizeAccountTypeValue(initialAccountType);

      if (
        nextName !== existing.fullName ||
        Boolean(existing.emailVerified) !== emailVerified ||
        (!existing.accountType && initialAccountType)
      ) {
        await updateDoc(userRef, {
          fullName: nextName,
          emailVerified,
          ...(!existing.accountType && initialAccountType ? { accountType: resolvedAccountType } : {}),
          updatedAt: serverTimestamp(),
        });
      }
      userDocData = {
        ...existing,
        fullName: nextName,
        emailVerified,
        accountType: resolvedAccountType,
        role: effectiveAdmin ? 'superadmin' : existing.role || 'user',
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }

  // Upsert zero-PII emailLookup for org member invitations
  if (email.includes('@')) {
    try {
      const emailHash = await sha256EmailHash(email);
      const lookupRef = doc(db, 'emailLookup', emailHash);
      const lookupSnap = await getDoc(lookupRef);
      const effectiveNumId = Number(userDocData.numericId || numericId);
      const currentName = String(userDocData.fullName || safeName);
      if (!lookupSnap.exists()) {
        await setDoc(lookupRef, {
          uid,
          userId: effectiveNumId,
          fullName: currentName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else if (lookupSnap.data().fullName !== currentName && lookupSnap.data().uid === uid) {
        await updateDoc(lookupRef, {
          fullName: currentName,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Non-fatal lookup sync
    }
  }

  // Ensure profile exists
  const profileRef = doc(db, 'profiles', uid);
  let profileData: Record<string, unknown>;
  try {
    const profileSnap = await getDoc(profileRef);
    const effectiveNumId = Number(userDocData.numericId || numericId);
    const currentName = String(userDocData.fullName || safeName);
    if (!profileSnap.exists()) {
      const initialProfile = {
        id: effectiveNumId,
        uid,
        userId: effectiveNumId,
        fullName: currentName,
        headline: 'Professional Member',
        about: '',
        location: 'Mbabane',
        country: 'Eswatini',
        currentPosition: '',
        avatarUrl: '',
        coverUrl: '',
        website: '',
        linkedinUrl: '',
        githubUrl: '',
        visibility: 'public' as const,
        showEmail: false,
        contactEmail: '',
        openToWork: false,
        readReceiptsEnabled: true,
        experiences: [],
        education: [],
        skills: [],
        certificates: [],
        projects: [],
        achievements: [],
        languages: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(profileRef, initialProfile);
      profileData = initialProfile;
    } else {
      profileData = profileSnap.data();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `profiles/${uid}`);
  }

  // Load user's active organizations
  const organizations: OrganizationSummary[] = [];
  try {
    const orgSnap = await getDocs(
      query(collection(db, 'organizations'), where('memberUids', 'array-contains', uid))
    );
    for (const d of orgSnap.docs) {
      const o = d.data();
      let memberRole: OrganizationSummary['memberRole'] =
        o.createdByUid === uid ? 'owner' : 'viewer';
      let active = true;
      try {
        const mSnap = await getDoc(doc(db, 'orgMembers', `${o.id}__${uid}`));
        if (mSnap.exists()) {
          const md = mSnap.data();
          if (md.status !== 'active') active = false;
          memberRole = (md.role as OrganizationSummary['memberRole']) || memberRole;
        }
      } catch {
        // ignore missing member doc
      }
      if (active) {
        organizations.push({
          id: Number(o.id),
          name: String(o.name),
          slug: String(o.slug),
          industry: String(o.industry || ''),
          location: String(o.location || ''),
          country: String(o.country || ''),
          website: String(o.website || ''),
          description: String(o.description || ''),
          logoUrl: String(o.logoUrl || ''),
          coverUrl: String(o.coverUrl || ''),
          size: String(o.size || ''),
          verified: Boolean(o.verified),
          verificationStatus: (o.verificationStatus as OrganizationSummary['verificationStatus']) || 'pending',
          status: (o.status as OrganizationSummary['status']) || 'active',
          memberRole,
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'organizations');
  }

  // Load unread notifications & unread messages counts
  let unreadNotifications = 0;
  let unreadMessages = 0;
  try {
    const [notifSnap, convSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'notifications'),
          where('recipientUid', '==', uid),
          where('read', '==', false)
        )
      ),
      getDocs(query(collection(db, 'conversations'), where('participantUids', 'array-contains', uid))),
    ]);
    unreadNotifications = notifSnap.size;
    if (!convSnap.empty) {
      const msgSnap = await getDocs(
        query(collection(db, 'messages'), where('participantUids', 'array-contains', uid))
      );
      const readAtByConvId = new Map<number, number>();
      for (const cd of convSnap.docs) {
        const c = cd.data();
        const readAtIso = c.readBy && typeof c.readBy === 'object' ? c.readBy[uid] : null;
        readAtByConvId.set(Number(c.id), readAtIso ? toMs(readAtIso) : 0);
      }
      for (const md of msgSnap.docs) {
        const m = md.data();
        if (m.senderUid !== uid && toMs(m.createdAt) > (readAtByConvId.get(Number(m.conversationId)) ?? 0)) {
          unreadMessages += 1;
        }
      }
    }
  } catch {
    // Counts default cleanly on transient error
  }

  const userAccount: UserAccount = {
    id: Number(userDocData.numericId || numericId),
    uid,
    email: String(userDocData.email || email),
    fullName: String(userDocData.fullName || safeName),
    role: (userDocData.role as UserAccount['role']) || 'user',
    accountType: normalizeAccountTypeValue(userDocData.accountType),
    status: (userDocData.status as UserAccount['status']) || 'active',
    mfaEnabled: Boolean(userDocData.mfaEnabled),
    emailVerified: Boolean(userDocData.emailVerified),
  };

  const userProfile: UserProfile = {
    id: Number(profileData.id || userAccount.id),
    userId: Number(profileData.userId || userAccount.id),
    headline: String(profileData.headline || ''),
    about: String(profileData.about || ''),
    location: String(profileData.location || ''),
    country: String(profileData.country || ''),
    currentPosition: String(profileData.currentPosition || ''),
    avatarUrl: String(profileData.avatarUrl || ''),
    coverUrl: String(profileData.coverUrl || ''),
    website: String(profileData.website || ''),
    linkedinUrl: String(profileData.linkedinUrl || ''),
    githubUrl: String(profileData.githubUrl || ''),
    visibility: (profileData.visibility as UserProfile['visibility']) || 'public',
    showEmail: Boolean(profileData.showEmail),
    openToWork: Boolean(profileData.openToWork),
    readReceiptsEnabled: profileData.readReceiptsEnabled !== false,
    experiences: Array.isArray(profileData.experiences) ? profileData.experiences : [],
    education: Array.isArray(profileData.education) ? profileData.education : [],
    skills: Array.isArray(profileData.skills) ? profileData.skills : [],
    certificates: Array.isArray(profileData.certificates) ? profileData.certificates : [],
    projects: Array.isArray(profileData.projects) ? profileData.projects : [],
    achievements: Array.isArray(profileData.achievements) ? profileData.achievements : [],
    languages: Array.isArray(profileData.languages) ? profileData.languages : [],
  };

  return {
    user: userAccount,
    profile: userProfile,
    organizations,
    unreadNotifications,
    unreadMessages,
  };
}

function mapProfileDoc(d: Record<string, unknown>): UserProfile & { fullName: string; email?: string; uid: string; visibility: string } {
  if (typeof d.userId === 'number' && typeof d.uid === 'string') {
    uidByNumericId.set(d.userId, d.uid);
  }
  return {
    id: Number(d.id),
    userId: Number(d.userId),
    uid: String(d.uid),
    fullName: String(d.fullName || 'ResuMind Member'),
    email: d.showEmail && d.contactEmail ? String(d.contactEmail) : undefined,
    headline: String(d.headline || ''),
    about: String(d.about || ''),
    location: String(d.location || ''),
    country: String(d.country || ''),
    currentPosition: String(d.currentPosition || ''),
    avatarUrl: String(d.avatarUrl || ''),
    coverUrl: String(d.coverUrl || ''),
    website: String(d.website || ''),
    linkedinUrl: String(d.linkedinUrl || ''),
    githubUrl: String(d.githubUrl || ''),
    visibility: ((d.visibility as UserProfile['visibility']) || 'public'),
    showEmail: Boolean(d.showEmail),
    openToWork: Boolean(d.openToWork),
    readReceiptsEnabled: d.readReceiptsEnabled !== false,
    experiences: Array.isArray(d.experiences) ? d.experiences : [],
    education: Array.isArray(d.education) ? d.education : [],
    skills: Array.isArray(d.skills) ? d.skills : [],
    certificates: Array.isArray(d.certificates) ? d.certificates : [],
    projects: Array.isArray(d.projects) ? d.projects : [],
    achievements: Array.isArray(d.achievements) ? d.achievements : [],
    languages: Array.isArray(d.languages) ? d.languages : [],
  };
}

export async function createOrSaveCvDocument(params: {
  fbUser: FirebaseUser;
  title: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  extractedText: string;
  isPrimary?: boolean;
}): Promise<CvDocumentSummary> {
  const uid = params.fbUser.uid;
  const userId = numericIdFromUid(uid);

  const existingSnap = await getDocs(
    query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid))
  );
  if (existingSnap.size >= 10) {
    throw apiError('CV Vault limit reached (10 CVs maximum). Delete an older CV first.', 400);
  }

  const totalSize = existingSnap.docs.reduce(
    (sum, d) => sum + Number(d.data().fileSize || 0),
    0
  );
  if (totalSize + params.fileSize > 50 * 1024 * 1024) {
    throw apiError('CV Vault storage quota (50 MB) would be exceeded by this upload.', 400);
  }

  const makePrimary = existingSnap.empty || Boolean(params.isPrimary);
  if (makePrimary && !existingSnap.empty) {
    await Promise.all(
      existingSnap.docs
        .filter((d) => d.data().isPrimary === true)
        .map((d) =>
          updateDoc(d.ref, { isPrimary: false, updatedAt: serverTimestamp() }).catch(() => {})
        )
    );
  }

  const id = nextNumericId();
  const safeDoc = {
    id,
    ownerUid: uid,
    userId,
    title: (params.title || 'My CV').trim().slice(0, 160),
    fileName: (params.fileName || 'resume.txt').trim().slice(0, 240),
    mimeType: (params.mimeType || 'text/plain').slice(0, 120),
    fileSize: Math.max(0, Math.min(20_000_000, Math.round(params.fileSize || 0))),
    extractedText: (params.extractedText || '').slice(0, 75000),
    isPrimary: makePrimary,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'cvDocuments', String(id)), safeDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `cvDocuments/${id}`);
  }

  return {
    id,
    userId,
    title: safeDoc.title,
    fileName: safeDoc.fileName,
    mimeType: safeDoc.mimeType,
    fileSize: safeDoc.fileSize,
    extractedText: safeDoc.extractedText,
    isPrimary: safeDoc.isPrimary,
    hasFile: true,
    createdAt: new Date().toISOString(),
  };
}

export async function getCvDocumentForDownload(
  fbUser: FirebaseUser,
  cvId: number
): Promise<CvDocumentSummary | null> {
  const snap = await getDoc(doc(db, 'cvDocuments', String(cvId)));
  if (snap.exists()) {
    const d = snap.data();
    return {
      id: Number(d.id),
      userId: Number(d.userId),
      title: String(d.title),
      fileName: String(d.fileName),
      mimeType: String(d.mimeType),
      fileSize: Number(d.fileSize),
      extractedText: String(d.extractedText || ''),
      isPrimary: Boolean(d.isPrimary),
      hasFile: true,
      createdAt: toIso(d.createdAt),
    };
  }
  // Fallback for employer viewing snapshotted CV from application in their org
  const appSnap = await getDocs(
    query(
      collection(db, 'jobApplications'),
      where('orgCreatorUid', '==', fbUser.uid),
      where('cvDocumentId', '==', cvId),
      limit(1)
    )
  );
  if (!appSnap.empty) {
    const a = appSnap.docs[0].data();
    return {
      id: cvId,
      userId: Number(a.applicantId),
      title: String(a.cvTitle || 'Candidate CV'),
      fileName: `${String(a.applicantName || 'Candidate').replace(/[^a-zA-Z0-9_-]+/g, '_')}_CV.txt`,
      mimeType: 'text/plain',
      fileSize: String(a.cvExtractedText || '').length,
      extractedText: String(a.cvExtractedText || ''),
      isPrimary: true,
      hasFile: false,
      createdAt: toIso(a.createdAt),
    };
  }
  return null;
}

export async function getInterviewDataForIcs(
  fbUser: FirebaseUser,
  interviewId: number
): Promise<{
  interviewId: number;
  jobTitle: string;
  organizationName: string;
  candidateName: string;
  interviewType: string;
  scheduledAt: string;
  locationOrLink: string;
  notes: string;
} | null> {
  const ivSnap = await getDoc(doc(db, 'interviews', String(interviewId)));
  if (!ivSnap.exists()) return null;
  const iv = ivSnap.data();

  const [orgSnap, appSnap] = await Promise.all([
    getDoc(doc(db, 'organizations', String(iv.organizationId))).catch(() => null),
    getDoc(doc(db, 'jobApplications', String(iv.applicationId))).catch(() => null),
  ]);

  let jobTitle = 'Interview';
  if (appSnap?.exists()) {
    const jSnap = await getDoc(doc(db, 'jobs', String(appSnap.data().jobId))).catch(() => null);
    if (jSnap?.exists()) jobTitle = String(jSnap.data().title);
  }

  return {
    interviewId,
    jobTitle,
    organizationName: orgSnap?.exists() ? String(orgSnap.data().name) : 'ResuMind Employer',
    candidateName:
      (appSnap?.exists() ? String(appSnap.data().applicantName) : '') ||
      fbUser.displayName ||
      'Candidate',
    interviewType: String(iv.interviewType || 'video'),
    scheduledAt: String(iv.scheduledAt),
    locationOrLink: String(iv.locationOrLink || ''),
    notes: String(iv.notes || ''),
  };
}

export async function handleFirestoreApiRequest<T = unknown>(
  rawPath: string,
  options: RequestInit,
  fbUser: FirebaseUser,
  sessionKey?: string | null
): Promise<T> {
  const url = new URL(rawPath, 'http://local.app');
  const pathname = url.pathname;
  const method = (options.method || 'GET').toUpperCase();
  const body =
    typeof options.body === 'string' && options.body.trim()
      ? (JSON.parse(options.body) as Record<string, unknown>)
      : {};

  const uid = fbUser.uid;
  const userId = numericIdFromUid(uid);
  const myEmail = (fbUser.email || '').toLowerCase();
  const isAdminUser = isBootstrappedAdminEmail(myEmail, fbUser.emailVerified);
  const myName =
    (fbUser.displayName && fbUser.displayName.trim()) ||
    myEmail.split('@')[0] ||
    'ResuMind Member';

  // =========================================================================
  // AUTH / SESSION / MFA / ACCOUNT PASS-THROUGH + FIRESTORE EXPORT/DELETE
  // =========================================================================
  if (pathname === '/api/auth/export' && method === 'GET') {
    const [uSnap, pSnap, postsSnap, appsSnap, cvsSnap] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      getDoc(doc(db, 'profiles', uid)),
      getDocs(query(collection(db, 'posts'), where('authorUid', '==', uid))),
      getDocs(query(collection(db, 'jobApplications'), where('applicantUid', '==', uid))),
      getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid))),
    ]);
    return {
      exportedAt: new Date().toISOString(),
      account: uSnap.exists() ? uSnap.data() : { uid, numericId: userId, email: myEmail, fullName: myName },
      profile: pSnap.exists() ? pSnap.data() : null,
      posts: postsSnap.docs.map((d) => ({ ...d.data(), createdAt: toIso(d.data().createdAt) })),
      applications: appsSnap.docs.map((d) => ({ ...d.data(), createdAt: toIso(d.data().createdAt) })),
      cvDocuments: cvsSnap.docs.map((d) => ({ ...d.data(), createdAt: toIso(d.data().createdAt) })),
    } as T;
  }

  if (pathname === '/api/auth/mfa/verify' && method === 'POST') {
    const res = await serverFetch<{ mfaEnabled: boolean }>(rawPath, fbUser, options, sessionKey);
    await updateDoc(doc(db, 'users', uid), {
      mfaEnabled: true,
      updatedAt: serverTimestamp(),
    });
    return res as T;
  }

  if (pathname === '/api/auth/mfa/disable' && method === 'POST') {
    const res = await serverFetch<{ mfaEnabled: boolean }>(rawPath, fbUser, options, sessionKey);
    await updateDoc(doc(db, 'users', uid), {
      mfaEnabled: false,
      updatedAt: serverTimestamp(),
    });
    return res as T;
  }

  if (pathname === '/api/auth/account' && method === 'DELETE') {
    await serverFetch(rawPath, fbUser, options, sessionKey).catch(() => ({}));
    try {
      const emailHash = myEmail ? await sha256EmailHash(myEmail) : null;
      await Promise.all([
        deleteDoc(doc(db, 'users', uid)).catch(() => {}),
        deleteDoc(doc(db, 'profiles', uid)).catch(() => {}),
        emailHash ? deleteDoc(doc(db, 'emailLookup', emailHash)).catch(() => {}) : Promise.resolve(),
      ]);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `users/${uid}`);
    }
    return { deleted: true } as T;
  }

  if (pathname === '/api/auth/account-type' && method === 'PATCH') {
    const rawType = body.accountType;
    if (
      rawType !== 'professional' &&
      rawType !== 'student' &&
      rawType !== 'recruiter' &&
      rawType !== 'company_admin'
    ) {
      throw apiError('Select a valid account type.', 400);
    }
    await updateDoc(doc(db, 'users', uid), {
      accountType: rawType,
      updatedAt: serverTimestamp(),
    });
    await serverFetch(rawPath, fbUser, options, sessionKey).catch(() => ({}));
    return { accountType: rawType } as T;
  }

  if (pathname.startsWith('/api/auth/') || pathname === '/api/health') {
    return serverFetch<T>(rawPath, fbUser, options, sessionKey);
  }

  // =========================================================================
  // PROFILES & TRENDING KEYWORDS
  // =========================================================================
  if (pathname === '/api/profiles' && method === 'GET') {
    const qStr = (url.searchParams.get('q') || '').trim().toLowerCase();
    const country = (url.searchParams.get('country') || '').trim();
    const openToWork = url.searchParams.get('openToWork') === 'true';

    const [blockedUids, pubSnap] = await Promise.all([
      getBlockedPeerUids(uid),
      getDocs(query(collection(db, 'profiles'), where('visibility', '==', 'public'), limit(60))),
    ]);

    const profiles = pubSnap.docs
      .map((d) => mapProfileDoc(d.data()))
      .filter((p) => {
        if (blockedUids.has(p.uid)) return false;
        if (country && p.country !== country) return false;
        if (openToWork && !p.openToWork) return false;
        if (qStr) {
          const hay = `${p.fullName} ${p.headline} ${p.location} ${p.currentPosition} ${(p.skills || []).join(' ')}`.toLowerCase();
          if (!hay.includes(qStr)) return false;
        }
        return true;
      })
      .slice(0, 40)
      .map((p) => ({
        userId: p.userId,
        fullName: p.fullName,
        email: p.email,
        headline: p.headline,
        location: p.location,
        country: p.country,
        currentPosition: p.currentPosition,
        avatarUrl: p.avatarUrl,
        openToWork: p.openToWork,
        skills: p.skills,
      }));

    return { profiles } as T;
  }

  if (pathname === '/api/profiles/trending' && method === 'GET') {
    const [kwSnap, postsSnap, jobsSnap, orgsSnap, profSnap] = await Promise.all([
      getDocs(query(collection(db, 'trendingKeywords'), limit(60))).catch(() => null),
      getDocs(query(collection(db, 'posts'), where('moderationStatus', '==', 'approved'), limit(60))).catch(() => null),
      getDocs(query(collection(db, 'jobs'), where('status', '==', 'published'), limit(40))).catch(() => null),
      getDocs(query(collection(db, 'organizations'), where('status', '==', 'active'), limit(40))).catch(() => null),
      getDocs(query(collection(db, 'profiles'), where('visibility', '==', 'public'), limit(40))).catch(() => null),
    ]);

    const tally = new Map<string, { keyword: string; count: number; score: number; category: string }>();
    const addKw = (raw: string, weight: number, category: string, explicitCount = 0) => {
      const cleaned = raw.trim();
      if (cleaned.length < 2 || cleaned.length > 60) return;
      const k = cleaned.toLowerCase();
      const ex = tally.get(k);
      if (ex) {
        ex.score += weight;
        if (category === 'Searched') {
          ex.count += explicitCount || 1;
          ex.category = 'Searched';
        }
      } else {
        tally.set(k, {
          keyword: cleaned,
          count: category === 'Searched' ? explicitCount || 1 : 0,
          score: weight,
          category,
        });
      }
    };

    kwSnap?.docs.forEach((d) => {
      const data = d.data();
      addKw(String(data.keyword || ''), Number(data.count || 1) * 3, String(data.category || 'Searched'), Number(data.count || 1));
    });
    postsSnap?.docs.forEach((d) => {
      const t = String(d.data().topic || '');
      if (t && t.toLowerCase() !== 'general') addKw(t, 1.5, 'Topic');
    });
    jobsSnap?.docs.forEach((d) => addKw(String(d.data().title || ''), 1.5, 'Job'));
    orgsSnap?.docs.forEach((d) => addKw(String(d.data().industry || ''), 1.2, 'Industry'));
    profSnap?.docs.forEach((d) => {
      const skills = Array.isArray(d.data().skills) ? d.data().skills : [];
      skills.forEach((s: string) => addKw(String(s), 1, 'Skill'));
    });

    const keywords = Array.from(tally.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(({ keyword, count, category }) => ({ keyword, count, category }));

    return { keywords } as T;
  }

  if (pathname === '/api/profiles/trending' && method === 'POST') {
    const rawQ = String(body.query || '').trim();
    if (rawQ.length >= 2 && rawQ.length <= 80) {
      const kwDocId = sanitizeDocId(rawQ.toLowerCase());
      const ref = doc(db, 'trendingKeywords', kwDocId);
      try {
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          await setDoc(ref, {
            keyword: rawQ,
            category: 'Searched',
            count: 1,
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(ref, {
            count: Number(snap.data().count || 0) + 1,
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // ignore keyword counter race
      }
    }
    return { recorded: true } as T;
  }

  if (pathname === '/api/profiles/me' && method === 'PUT') {
    const userRef = doc(db, 'users', uid);
    const profRef = doc(db, 'profiles', uid);
    const [uSnap, pSnap] = await Promise.all([getDoc(userRef), getDoc(profRef)]);
    if (!pSnap.exists()) throw apiError('Profile not found', 404);
    const existingProf = pSnap.data();

    const nextFullName =
      typeof body.fullName === 'string' && body.fullName.trim().length >= 2
        ? body.fullName.trim().slice(0, 120)
        : String(existingProf.fullName || myName);

    if (uSnap.exists() && nextFullName !== uSnap.data().fullName) {
      await updateDoc(userRef, {
        fullName: nextFullName,
        updatedAt: serverTimestamp(),
      });
      if (myEmail.includes('@')) {
        const eh = await sha256EmailHash(myEmail);
        await updateDoc(doc(db, 'emailLookup', eh), {
          fullName: nextFullName,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }

    const nextShowEmail =
      typeof body.showEmail === 'boolean' ? body.showEmail : Boolean(existingProf.showEmail);
    const updatePayload = {
      fullName: nextFullName,
      headline: (typeof body.headline === 'string' ? body.headline : String(existingProf.headline || '')).slice(0, 220),
      about: (typeof body.about === 'string' ? body.about : String(existingProf.about || '')).slice(0, 4000),
      location: (typeof body.location === 'string' ? body.location : String(existingProf.location || '')).slice(0, 120),
      country: (typeof body.country === 'string' ? body.country : String(existingProf.country || '')).slice(0, 80),
      currentPosition: (typeof body.currentPosition === 'string' ? body.currentPosition : String(existingProf.currentPosition || '')).slice(0, 160),
      avatarUrl: (typeof body.avatarUrl === 'string' ? body.avatarUrl : String(existingProf.avatarUrl || '')).slice(0, 250000),
      coverUrl: (typeof body.coverUrl === 'string' ? body.coverUrl : String(existingProf.coverUrl || '')).slice(0, 350000),
      website: (typeof body.website === 'string' ? body.website : String(existingProf.website || '')).slice(0, 300),
      linkedinUrl: (typeof body.linkedinUrl === 'string' ? body.linkedinUrl : String(existingProf.linkedinUrl || '')).slice(0, 300),
      githubUrl: (typeof body.githubUrl === 'string' ? body.githubUrl : String(existingProf.githubUrl || '')).slice(0, 300),
      visibility: (body.visibility as UserProfile['visibility']) ?? existingProf.visibility ?? 'public',
      showEmail: nextShowEmail,
      contactEmail: nextShowEmail ? myEmail.slice(0, 254) : '',
      openToWork:
        typeof body.openToWork === 'boolean' ? body.openToWork : Boolean(existingProf.openToWork),
      readReceiptsEnabled:
        typeof body.readReceiptsEnabled === 'boolean'
          ? body.readReceiptsEnabled
          : existingProf.readReceiptsEnabled !== false,
      experiences: Array.isArray(body.experiences)
        ? body.experiences.slice(0, 40)
        : existingProf.experiences || [],
      education: Array.isArray(body.education)
        ? body.education.slice(0, 20)
        : existingProf.education || [],
      skills: Array.isArray(body.skills)
        ? body.skills.map(String).slice(0, 50)
        : existingProf.skills || [],
      certificates: Array.isArray(body.certificates)
        ? body.certificates.slice(0, 30)
        : existingProf.certificates || [],
      projects: Array.isArray(body.projects)
        ? body.projects.slice(0, 30)
        : existingProf.projects || [],
      achievements: Array.isArray(body.achievements)
        ? body.achievements.map(String).slice(0, 30)
        : existingProf.achievements || [],
      languages: Array.isArray(body.languages)
        ? body.languages.map(String).slice(0, 20)
        : existingProf.languages || [],
      updatedAt: serverTimestamp(),
    };

    try {
      await updateDoc(profRef, updatePayload);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `profiles/${uid}`);
    }

    return {
      profile: {
        ...existingProf,
        ...updatePayload,
        updatedAt: new Date().toISOString(),
      },
      fullName: nextFullName,
    } as T;
  }

  const profileGetMatch = pathname.match(/^\/api\/profiles\/(\d+)$/);
  if (profileGetMatch && method === 'GET') {
    const targetUserId = Number(profileGetMatch[1]);
    const isSelf = targetUserId === userId;
    const targetUid = isSelf ? uid : await resolveUidByNumericId(targetUserId);
    if (!targetUid) throw apiError('Profile not found', 404);

    if (!isSelf) {
      const blocked = await getBlockedPeerUids(uid);
      if (blocked.has(targetUid)) throw apiError('Profile not found', 404);
    }

    const profSnap = await getDoc(doc(db, 'profiles', targetUid)).catch(() => null);
    if (!profSnap || !profSnap.exists()) {
      throw apiError('This profile is private or unavailable', 403);
    }
    const p = mapProfileDoc(profSnap.data());

    const [connsSnap, followSnap] = await Promise.all([
      getDocs(query(collection(db, 'connections'), where('participantUids', 'array-contains', targetUid))).catch(() => null),
      !isSelf ? getDoc(doc(db, 'follows', `${uid}__${targetUid}`)).catch(() => null) : Promise.resolve(null),
    ]);

    let connectionsCount = 0;
    let connectionStatus: 'none' | 'pending_sent' | 'pending_received' | 'connected' = 'none';
    let connectionId: number | null = null;

    for (const d of connsSnap?.docs || []) {
      const c = d.data();
      if (c.status === 'accepted') connectionsCount += 1;
      if (!isSelf && (c.requesterUid === uid || c.recipientUid === uid)) {
        if (c.status === 'accepted') {
          connectionStatus = 'connected';
          connectionId = Number(c.id);
        } else if (c.status === 'pending') {
          connectionStatus = c.requesterUid === uid ? 'pending_sent' : 'pending_received';
          connectionId = Number(c.id);
        }
      }
    }

    if (p.visibility === 'private' && !isSelf && !isAdminUser) {
      throw apiError('This profile is set to private', 403);
    }
    if (p.visibility === 'connections' && !isSelf && !isAdminUser && connectionStatus !== 'connected') {
      throw apiError('Profile is visible to connections only', 403);
    }

    return {
      profile: p,
      meta: {
        isSelf,
        connectionsCount,
        connectionStatus,
        connectionId,
        isFollowing: Boolean(followSnap?.exists()),
      },
    } as T;
  }

  // =========================================================================
  // NETWORKING: CONNECTIONS, FOLLOWS, BLOCKS
  // =========================================================================
  if (pathname === '/api/network/overview' && method === 'GET') {
    const [connsSnap, followsSnap, blocksByMeSnap, blocksAgainstMeSnap, pubSnap] = await Promise.all([
      getDocs(query(collection(db, 'connections'), where('participantUids', 'array-contains', uid))),
      getDocs(query(collection(db, 'follows'), where('followerUid', '==', uid))),
      getDocs(query(collection(db, 'blocks'), where('blockerUid', '==', uid))),
      getDocs(query(collection(db, 'blocks'), where('blockedUid', '==', uid))),
      getDocs(query(collection(db, 'profiles'), where('visibility', '==', 'public'), limit(60))),
    ]);

    const blockedSet = new Set<string>();
    const blockedUsers: Array<{ userId: number; fullName: string; reason: string | null }> = [];
    for (const d of blocksByMeSnap.docs) {
      const b = d.data();
      blockedSet.add(String(b.blockedUid));
      uidByNumericId.set(Number(b.blockedId), String(b.blockedUid));
      blockedUsers.push({
        userId: Number(b.blockedId),
        fullName: `Member #${b.blockedId}`,
        reason: b.reason ? String(b.reason) : null,
      });
    }
    for (const d of blocksAgainstMeSnap.docs) {
      blockedSet.add(String(d.data().blockerUid));
    }

    const followingIds = followsSnap.docs.map((d) => Number(d.data().followingId));
    const followingSet = new Set(followingIds);

    const peopleByUid = new Map<string, ReturnType<typeof mapProfileDoc>>();
    for (const d of pubSnap.docs) {
      const p = mapProfileDoc(d.data());
      if (p.uid !== uid) peopleByUid.set(p.uid, p);
    }

    // Ensure connected / pending peers' profiles are also loaded via getDoc
    const extraPeerUids = new Set<string>();
    for (const d of connsSnap.docs) {
      const c = d.data();
      const otherUid = c.requesterUid === uid ? String(c.recipientUid) : String(c.requesterUid);
      if (!blockedSet.has(otherUid) && !peopleByUid.has(otherUid)) {
        extraPeerUids.add(otherUid);
      }
    }
    await Promise.all(
      Array.from(extraPeerUids).map(async (pUid) => {
        const p = await resolveProfileSnapshot(pUid);
        if (p) peopleByUid.set(pUid, mapProfileDoc(p));
      })
    );

    const toPersonSummary = (p: ReturnType<typeof mapProfileDoc>) => ({
      id: p.userId,
      fullName: p.fullName,
      headline: p.headline,
      location: p.location,
      country: p.country,
      currentPosition: p.currentPosition,
      avatarUrl: p.avatarUrl,
      skills: p.skills,
      visibility: p.visibility,
      isFollowing: followingSet.has(p.userId),
    });

    const acceptedIds = new Set<string>();
    const incomingRequests: Array<{ connectionId: number; user: ReturnType<typeof toPersonSummary>; createdAt: string }> = [];
    const outgoingRequests: Array<{ connectionId: number; user: ReturnType<typeof toPersonSummary>; createdAt: string }> = [];

    for (const d of connsSnap.docs) {
      const c = d.data();
      const otherUid = c.requesterUid === uid ? String(c.recipientUid) : String(c.requesterUid);
      if (blockedSet.has(otherUid)) continue;
      const otherProf = peopleByUid.get(otherUid);
      if (!otherProf) continue;

      if (c.status === 'accepted') {
        acceptedIds.add(otherUid);
      } else if (c.status === 'pending') {
        const entry = {
          connectionId: Number(c.id),
          user: toPersonSummary(otherProf),
          createdAt: toIso(c.createdAt),
        };
        if (c.recipientUid === uid) incomingRequests.push(entry);
        else outgoingRequests.push(entry);
      }
    }

    const connections = Array.from(acceptedIds)
      .map((pUid) => peopleByUid.get(pUid))
      .filter((p): p is ReturnType<typeof mapProfileDoc> => Boolean(p))
      .map(toPersonSummary);

    const excludedUids = new Set<string>([
      ...acceptedIds,
      ...connsSnap.docs
        .filter((d) => d.data().status === 'pending')
        .map((d) =>
          d.data().requesterUid === uid ? String(d.data().recipientUid) : String(d.data().requesterUid)
        ),
    ]);

    const suggestions = Array.from(peopleByUid.values())
      .filter((p) => !blockedSet.has(p.uid) && !excludedUids.has(p.uid))
      .map(toPersonSummary);

    for (const bu of blockedUsers) {
      const bUid = uidByNumericId.get(bu.userId);
      if (bUid && peopleByUid.has(bUid)) {
        bu.fullName = peopleByUid.get(bUid)!.fullName;
      }
    }

    return {
      connections,
      incomingRequests,
      outgoingRequests,
      suggestions,
      blockedUsers,
      followingIds,
    } as T;
  }

  if (pathname === '/api/network/connect' && method === 'POST') {
    const recipientId = Number(body.recipientId);
    if (!Number.isInteger(recipientId) || recipientId <= 0) throw apiError('Invalid recipientId');
    if (recipientId === userId) throw apiError('Cannot connect with yourself');

    const recipientUid = await resolveUidByNumericId(recipientId);
    if (!recipientUid) throw apiError('User not found', 404);

    const blocked = await getBlockedPeerUids(uid);
    if (blocked.has(recipientUid)) throw apiError('Cannot send request to this user', 403);

    const myConnsSnap = await getDocs(
      query(collection(db, 'connections'), where('participantUids', 'array-contains', uid))
    );
    const existingDoc = myConnsSnap.docs.find((d) =>
      (d.data().participantUids as string[]).includes(recipientUid)
    );
    if (existingDoc) {
      const ex = existingDoc.data();
      if (ex.status === 'rejected') {
        await deleteDoc(existingDoc.ref);
      } else {
        throw apiError(`Connection already ${ex.status}`, 409);
      }
    }

    const id = nextNumericId();
    const docId = `${uid}__${recipientUid}`;
    const connDoc = {
      id,
      requesterId: userId,
      requesterUid: uid,
      recipientId,
      recipientUid,
      participantUids: [uid, recipientUid],
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'connections', docId), connDoc);

    await createFirestoreNotification({
      recipientId,
      recipientUid,
      actorId: userId,
      actorUid: uid,
      type: 'connection_request',
      title: `${myName} sent you a connection invitation`,
      linkTab: 'network',
      entityId: id,
    });

    return { connection: { ...connDoc, createdAt: new Date().toISOString() } } as T;
  }

  const respondMatch = pathname.match(/^\/api\/network\/requests\/(\d+)\/respond$/);
  if (respondMatch && method === 'POST') {
    const connectionId = Number(respondMatch[1]);
    const action = body.action === 'accept' ? 'accepted' : 'rejected';
    const myConnsSnap = await getDocs(
      query(collection(db, 'connections'), where('participantUids', 'array-contains', uid))
    );
    const targetDoc = myConnsSnap.docs.find((d) => Number(d.data().id) === connectionId);
    if (!targetDoc || targetDoc.data().recipientUid !== uid) {
      throw apiError('Connection request not found', 404);
    }
    const c = targetDoc.data();
    await updateDoc(targetDoc.ref, {
      status: action,
      updatedAt: serverTimestamp(),
    });

    if (action === 'accepted') {
      await setDoc(doc(db, 'follows', `${uid}__${c.requesterUid}`), {
        followerUid: uid,
        followerId: userId,
        followingUid: String(c.requesterUid),
        followingId: Number(c.requesterId),
        createdAt: serverTimestamp(),
      }).catch(() => {});

      await createFirestoreNotification({
        recipientId: Number(c.requesterId),
        recipientUid: String(c.requesterUid),
        actorId: userId,
        actorUid: uid,
        type: 'connection_accepted',
        title: `${myName} accepted your connection invitation`,
        linkTab: 'network',
        entityId: connectionId,
      });
    }

    return { connection: { ...c, status: action } } as T;
  }

  const disconnectMatch = pathname.match(/^\/api\/network\/connections\/(\d+)$/);
  if (disconnectMatch && method === 'DELETE') {
    const targetId = Number(disconnectMatch[1]);
    const myConnsSnap = await getDocs(
      query(collection(db, 'connections'), where('participantUids', 'array-contains', uid))
    );
    const matching = myConnsSnap.docs.filter(
      (d) => Number(d.data().requesterId) === targetId || Number(d.data().recipientId) === targetId
    );
    await Promise.all(matching.map((d) => deleteDoc(d.ref)));
    return { removed: true } as T;
  }

  const followMatch = pathname.match(/^\/api\/network\/follow\/(\d+)$/);
  if (followMatch && method === 'POST') {
    const targetId = Number(followMatch[1]);
    const targetUid = await resolveUidByNumericId(targetId);
    if (!targetUid || targetUid === uid) throw apiError('Invalid user ID');
    const followRef = doc(db, 'follows', `${uid}__${targetUid}`);
    const existing = await getDoc(followRef);
    if (existing.exists()) {
      await deleteDoc(followRef);
      return { following: false } as T;
    }
    await setDoc(followRef, {
      followerUid: uid,
      followerId: userId,
      followingUid: targetUid,
      followingId: targetId,
      createdAt: serverTimestamp(),
    });
    return { following: true } as T;
  }

  const blockPostMatch = pathname.match(/^\/api\/network\/block\/(\d+)$/);
  if (blockPostMatch && method === 'POST') {
    const targetId = Number(blockPostMatch[1]);
    const targetUid = await resolveUidByNumericId(targetId);
    if (!targetUid || targetUid === uid) throw apiError('Invalid user ID');

    await setDoc(doc(db, 'blocks', `${uid}__${targetUid}`), {
      blockerUid: uid,
      blockerId: userId,
      blockedUid: targetUid,
      blockedId: targetId,
      reason: typeof body.reason === 'string' ? body.reason.slice(0, 500) : '',
      createdAt: serverTimestamp(),
    });

    // Clean up connections & follows between users
    const [myConns, myFollows] = await Promise.all([
      getDocs(query(collection(db, 'connections'), where('participantUids', 'array-contains', uid))),
      getDocs(query(collection(db, 'follows'), where('followerUid', '==', uid))),
    ]);
    await Promise.all([
      ...myConns.docs
        .filter((d) => (d.data().participantUids as string[]).includes(targetUid))
        .map((d) => deleteDoc(d.ref)),
      ...myFollows.docs
        .filter((d) => d.data().followingUid === targetUid)
        .map((d) => deleteDoc(d.ref)),
    ]);

    return { blocked: true } as T;
  }

  if (blockPostMatch && method === 'DELETE') {
    const targetId = Number(blockPostMatch[1]);
    const myBlocks = await getDocs(query(collection(db, 'blocks'), where('blockerUid', '==', uid)));
    const matching = myBlocks.docs.filter((d) => Number(d.data().blockedId) === targetId);
    await Promise.all(matching.map((d) => deleteDoc(d.ref)));
    return { unblocked: true } as T;
  }

  // =========================================================================
  // COMMUNITY FEED POSTS, REACTIONS, SAVES, COMMENTS & ANALYTICS
  // =========================================================================
  if (pathname === '/api/feed' && method === 'GET') {
    const topicFilter = (url.searchParams.get('topic') || '').trim();
    const savedOnly = url.searchParams.get('saved') === 'true';
    const scope = url.searchParams.get('scope') === 'connections' ? 'connections' : 'all';
    const limitParam = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
    const offsetParam = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const authorFilter = url.searchParams.get('authorId') ? Number(url.searchParams.get('authorId')) : null;
    const postFilter = url.searchParams.get('postId') ? Number(url.searchParams.get('postId')) : null;

    const [blockedUids, acceptedConns, postsSnap, reactionsSnap, savedSnap, orgsSnap] =
      await Promise.all([
        getBlockedPeerUids(uid),
        getAcceptedConnectionPeerUids(uid),
        getDocs(query(collection(db, 'posts'), where('moderationStatus', '==', 'approved'), limit(120))),
        getDocs(collection(db, 'postReactions')).catch(() => null),
        getDocs(query(collection(db, 'savedPosts'), where('uid', '==', uid))).catch(() => null),
        getDocs(query(collection(db, 'organizations'), where('status', '==', 'active'), limit(10))).catch(() => null),
      ]);

    const orgLookup = new Map<number, { id: number; name: string; verified: boolean }>();
    const suggestedOrganizations: Array<{
      id: number;
      name: string;
      industry: string;
      location: string;
      country: string;
      verified: boolean;
    }> = [];
    orgsSnap?.docs.forEach((d) => {
      const o = d.data();
      orgLookup.set(Number(o.id), { id: Number(o.id), name: String(o.name), verified: Boolean(o.verified) });
      if (suggestedOrganizations.length < 4) {
        suggestedOrganizations.push({
          id: Number(o.id),
          name: String(o.name),
          industry: String(o.industry || ''),
          location: String(o.location || ''),
          country: String(o.country || ''),
          verified: Boolean(o.verified),
        });
      }
    });

    const reactionCountMap = new Map<number, number>();
    const reactionBreakdownMap = new Map<number, Record<string, number>>();
    const userReactionMap = new Map<number, string>();
    reactionsSnap?.docs.forEach((d) => {
      const r = d.data();
      const pid = Number(r.postId);
      reactionCountMap.set(pid, (reactionCountMap.get(pid) ?? 0) + 1);
      const b = reactionBreakdownMap.get(pid) ?? {};
      b[String(r.type)] = (b[String(r.type)] ?? 0) + 1;
      reactionBreakdownMap.set(pid, b);
      if (r.uid === uid) userReactionMap.set(pid, String(r.type));
    });

    const savedSet = new Set<number>(savedSnap?.docs.map((d) => Number(d.data().postId)) || []);
    const topicCounts = new Map<string, number>();

    const allPosts = postsSnap.docs
      .map((d) => d.data())
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));

    for (const p of allPosts) {
      const t = String(p.topic || 'General');
      topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1);
    }

    const visiblePosts = allPosts.filter((p) => {
      const authorUid = String(p.authorUid);
      if (typeof p.authorId === 'number') uidByNumericId.set(p.authorId, authorUid);
      if (blockedUids.has(authorUid)) return false;
      if (postFilter && Number(p.id) !== postFilter) return false;
      if (authorFilter && Number(p.authorId) !== authorFilter) return false;
      if (p.visibility === 'connections' || scope === 'connections') {
        if (authorUid !== uid && !acceptedConns.has(authorUid)) return false;
      }
      if (topicFilter && String(p.topic || '').toLowerCase() !== topicFilter.toLowerCase()) {
        return false;
      }
      if (savedOnly && !savedSet.has(Number(p.id))) return false;
      return true;
    });

    const paged = visiblePosts.slice(offsetParam, offsetParam + limitParam);
    const hasMore = visiblePosts.length > offsetParam + limitParam;
    const trendingTopics = Array.from(topicCounts.entries())
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    const formatted = paged.map((p) => ({
      id: Number(p.id),
      authorId: Number(p.authorId),
      authorName: String(p.authorName),
      authorHeadline: String(p.authorHeadline || ''),
      authorAvatar: String(p.authorAvatar || ''),
      authorLocation: String(p.authorLocation || ''),
      organizationId: p.organizationId ? Number(p.organizationId) : null,
      organization: p.organizationId ? orgLookup.get(Number(p.organizationId)) || null : null,
      content: String(p.content),
      imageUrl: p.imageUrl ? String(p.imageUrl) : null,
      videoUrl: p.videoUrl ? String(p.videoUrl) : null,
      videoDurationSeconds: p.videoDurationSeconds ? Number(p.videoDurationSeconds) : null,
      topic: String(p.topic || 'General'),
      postType: String(p.postType || 'update'),
      repostOfId: p.repostOfId ? Number(p.repostOfId) : null,
      visibility: String(p.visibility || 'public'),
      viewsCount: Number(p.viewsCount || 0),
      clicksCount: Number(p.clicksCount || 0),
      commentCount: Number(p.commentCount || 0),
      reactionCount: reactionCountMap.get(Number(p.id)) ?? 0,
      reactionBreakdown: reactionBreakdownMap.get(Number(p.id)) ?? {},
      userReaction: userReactionMap.get(Number(p.id)) ?? null,
      isSaved: savedSet.has(Number(p.id)),
      createdAt: toIso(p.createdAt),
    }));

    return {
      posts: formatted,
      hasMore,
      totalMatching: visiblePosts.length,
      trendingTopics,
      suggestedOrganizations,
    } as T;
  }

  if (pathname === '/api/feed' && method === 'POST') {
    const content = String(body.content || '').trim();
    if (!content) throw apiError('Post content cannot be empty');

    const myProf = (await resolveProfileSnapshot(uid)) || {};
    const id = nextNumericId();
    const newPost = {
      id,
      authorId: userId,
      authorUid: uid,
      authorName: String(myProf.fullName || myName).slice(0, 120),
      authorHeadline: String(myProf.headline || '').slice(0, 220),
      authorAvatar: String(myProf.avatarUrl || '').slice(0, 250000),
      authorLocation: `${myProf.location || 'Mbabane'}, ${myProf.country || 'Eswatini'}`.slice(0, 120),
      organizationId: typeof body.organizationId === 'number' ? body.organizationId : null,
      content: content.slice(0, 5000),
      imageUrl: typeof body.imageUrl === 'string' && body.imageUrl ? body.imageUrl.slice(0, 600000) : null,
      videoUrl: typeof body.videoUrl === 'string' && body.videoUrl ? body.videoUrl.slice(0, 1000) : null,
      videoDurationSeconds:
        body.videoUrl && typeof body.videoDurationSeconds === 'number'
          ? body.videoDurationSeconds
          : null,
      topic: String(body.topic || 'General').trim().slice(0, 80) || 'General',
      postType: (body.postType as string) || 'update',
      repostOfId: typeof body.repostOfId === 'number' ? body.repostOfId : null,
      visibility: body.visibility === 'connections' ? 'connections' : 'public',
      moderationStatus: 'approved',
      viewsCount: 0,
      clicksCount: 0,
      commentCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'posts', String(id)), newPost);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `posts/${id}`);
    }

    if (newPost.visibility === 'public') {
      void serverFetch('/api/feed/notify-new-post', fbUser, {
        method: 'POST',
        body: JSON.stringify({ postId: id }),
      }).catch(() => {});
    }

    return { post: { ...newPost, createdAt: new Date().toISOString() } } as T;
  }

  const postPatchMatch = pathname.match(/^\/api\/feed\/(\d+)$/);
  if (postPatchMatch && method === 'PATCH') {
    const postId = Number(postPatchMatch[1]);
    const ref = doc(db, 'posts', String(postId));
    const snap = await getDoc(ref);
    if (!snap.exists()) throw apiError('Post not found', 404);
    const existing = snap.data();
    if (existing.authorUid !== uid) throw apiError('You can only edit your own posts', 403);

    const nextVideoUrl =
      body.videoUrl !== undefined ? (body.videoUrl ? String(body.videoUrl).slice(0, 1000) : null) : existing.videoUrl ?? null;
    await updateDoc(ref, {
      content: String(body.content || existing.content).trim().slice(0, 5000),
      topic: typeof body.topic === 'string' ? body.topic.trim().slice(0, 80) : existing.topic,
      postType: typeof body.postType === 'string' ? body.postType : existing.postType,
      visibility: typeof body.visibility === 'string' ? body.visibility : existing.visibility,
      imageUrl:
        body.imageUrl !== undefined ? (body.imageUrl ? String(body.imageUrl).slice(0, 600000) : null) : existing.imageUrl ?? null,
      videoUrl: nextVideoUrl,
      videoDurationSeconds: nextVideoUrl
        ? body.videoDurationSeconds !== undefined
          ? (body.videoDurationSeconds as number | null)
          : existing.videoDurationSeconds ?? null
        : null,
      updatedAt: serverTimestamp(),
    });
    return { post: { ...existing, id: postId, content: body.content || existing.content } } as T;
  }

  if (postPatchMatch && method === 'DELETE') {
    const postId = Number(postPatchMatch[1]);
    await deleteDoc(doc(db, 'posts', String(postId)));
    return { deleted: true } as T;
  }

  const postReactMatch = pathname.match(/^\/api\/feed\/(\d+)\/react$/);
  if (postReactMatch && method === 'POST') {
    const postId = Number(postReactMatch[1]);
    const postDocId = String(postId);
    const type = String(body.type || 'like');
    const postSnap = await getDoc(doc(db, 'posts', postDocId));
    if (!postSnap.exists()) throw apiError('Post not found', 404);
    const post = postSnap.data();

    const reactRef = doc(db, 'postReactions', `${postDocId}__${uid}`);
    const existingReact = await getDoc(reactRef);
    let reacted = false;
    let activeType: string | null = null;

    if (existingReact.exists()) {
      if (existingReact.data().type === type) {
        await deleteDoc(reactRef);
      } else {
        await updateDoc(reactRef, { type, createdAt: serverTimestamp() });
        reacted = true;
        activeType = type;
      }
    } else {
      await setDoc(reactRef, {
        postId,
        postDocId,
        uid,
        userId,
        type,
        createdAt: serverTimestamp(),
      });
      reacted = true;
      activeType = type;

      await createFirestoreNotification({
        recipientId: Number(post.authorId),
        recipientUid: String(post.authorUid),
        actorId: userId,
        actorUid: uid,
        type: 'post_reaction',
        title: `${myName} reacted (${type}) to your update`,
        linkTab: 'home',
        entityId: postId,
      });
    }

    const allReacts = await getDocs(
      query(collection(db, 'postReactions'), where('postId', '==', postId))
    );
    const reactionBreakdown: Record<string, number> = {};
    allReacts.docs.forEach((d) => {
      const t = String(d.data().type);
      reactionBreakdown[t] = (reactionBreakdown[t] ?? 0) + 1;
    });

    return {
      reacted,
      type: activeType,
      reactionCount: allReacts.size,
      reactionBreakdown,
    } as T;
  }

  const postSaveMatch = pathname.match(/^\/api\/feed\/(\d+)\/save$/);
  if (postSaveMatch && method === 'POST') {
    const postId = Number(postSaveMatch[1]);
    const postDocId = String(postId);
    const ref = doc(db, 'savedPosts', `${postDocId}__${uid}`);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await deleteDoc(ref);
      return { saved: false } as T;
    }
    await setDoc(ref, {
      postId,
      postDocId,
      uid,
      userId,
      createdAt: serverTimestamp(),
    });
    return { saved: true } as T;
  }

  const postTrackMatch = pathname.match(/^\/api\/feed\/(\d+)\/track$/);
  if (postTrackMatch && method === 'POST') {
    const postId = Number(postTrackMatch[1]);
    const eventType = body.event === 'click' ? 'click' : 'view';
    const ref = doc(db, 'posts', String(postId));
    const snap = await getDoc(ref);
    if (!snap.exists()) return { tracked: false, viewsCount: 0, clicksCount: 0 } as T;
    const p = snap.data();

    const dedupeKey = `${uid}:${postId}:${eventType}`;
    const lastTracked = postViewMemory.get(dedupeKey) || 0;
    if (eventType === 'view' && Date.now() - lastTracked < 15 * 60 * 1000) {
      return {
        tracked: false,
        viewsCount: Number(p.viewsCount || 0),
        clicksCount: Number(p.clicksCount || 0),
      } as T;
    }
    postViewMemory.set(dedupeKey, Date.now());

    const nextViews = eventType === 'view' ? Number(p.viewsCount || 0) + 1 : Number(p.viewsCount || 0);
    const nextClicks = eventType === 'click' ? Number(p.clicksCount || 0) + 1 : Number(p.clicksCount || 0);
    await updateDoc(ref, {
      viewsCount: nextViews,
      clicksCount: nextClicks,
      updatedAt: serverTimestamp(),
    }).catch(() => {});

    return { tracked: true, viewsCount: nextViews, clicksCount: nextClicks } as T;
  }

  const postAnalyticsMatch = pathname.match(/^\/api\/feed\/(\d+)\/analytics$/);
  if (postAnalyticsMatch && method === 'GET') {
    const postId = Number(postAnalyticsMatch[1]);
    const postSnap = await getDoc(doc(db, 'posts', String(postId)));
    if (!postSnap.exists()) throw apiError('Post not found', 404);
    const post = postSnap.data();
    if (post.authorUid !== uid && !isAdminUser) {
      throw apiError('You can only view analytics for your own posts', 403);
    }

    const [reactSnap, commentSnap] = await Promise.all([
      getDocs(query(collection(db, 'postReactions'), where('postId', '==', postId))),
      getDocs(query(collection(db, 'comments'), where('postId', '==', postId))),
    ]);
    const reactionBreakdown: Record<string, number> = {};
    reactSnap.docs.forEach((d) => {
      const t = String(d.data().type);
      reactionBreakdown[t] = (reactionBreakdown[t] ?? 0) + 1;
    });
    const reactionsCount = reactSnap.size;
    const commentsCount = Math.max(commentSnap.size, Number(post.commentCount || 0));
    const viewsCount = Number(post.viewsCount || 0);
    const clicksCount = Number(post.clicksCount || 0);
    const totalEngagements = reactionsCount + commentsCount;

    return {
      analytics: {
        postId,
        contentPreview:
          String(post.content).length > 140
            ? `${String(post.content).slice(0, 140).trim()}...`
            : String(post.content),
        topic: String(post.topic || 'General'),
        visibility: String(post.visibility || 'public'),
        createdAt: toIso(post.createdAt),
        viewsCount,
        uniqueViewers: viewsCount,
        clicksCount,
        reactionsCount,
        reactionBreakdown,
        commentsCount,
        savesCount: 0,
        repostsCount: 0,
        totalEngagements,
        ctr: viewsCount > 0 ? Number(((clicksCount / viewsCount) * 100).toFixed(1)) : 0,
        engagementRate:
          viewsCount > 0
            ? Number((((totalEngagements + clicksCount) / viewsCount) * 100).toFixed(1))
            : 0,
      },
    } as T;
  }

  const postCommentsMatch = pathname.match(/^\/api\/feed\/(\d+)\/comments$/);
  if (postCommentsMatch && method === 'GET') {
    const postId = Number(postCommentsMatch[1]);
    const snap = await getDocs(query(collection(db, 'comments'), where('postId', '==', postId)));
    const commentsList = snap.docs
      .map((d) => d.data())
      .sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));

    const myLikeChecks = await Promise.all(
      commentsList.map((c) => getDoc(doc(db, 'commentReactions', `${c.id}__${uid}`)).catch(() => null))
    );

    return {
      comments: commentsList.map((c, idx) => ({
        id: Number(c.id),
        postId: Number(c.postId),
        authorId: Number(c.authorId),
        authorName: String(c.authorName),
        authorHeadline: String(c.authorHeadline || ''),
        authorAvatar: String(c.authorAvatar || ''),
        content: String(c.content),
        parentId: null,
        likesCount: Number(c.likesCount || 0),
        likedByMe: Boolean(myLikeChecks[idx]?.exists()),
        createdAt: toIso(c.createdAt),
      })),
    } as T;
  }

  if (postCommentsMatch && method === 'POST') {
    const postId = Number(postCommentsMatch[1]);
    const postDocId = String(postId);
    const postSnap = await getDoc(doc(db, 'posts', postDocId));
    if (!postSnap.exists()) throw apiError('Post not found', 404);
    const post = postSnap.data();

    const content = String(body.content || '').trim();
    if (!content) throw apiError('Invalid comment payload');
    const myProf = (await resolveProfileSnapshot(uid)) || {};
    const id = nextNumericId();
    const commentDoc = {
      id,
      postId,
      postDocId,
      authorId: userId,
      authorUid: uid,
      authorName: String(myProf.fullName || myName).slice(0, 120),
      authorHeadline: String(myProf.headline || '').slice(0, 220),
      authorAvatar: String(myProf.avatarUrl || '').slice(0, 250000),
      content: content.slice(0, 2000),
      likesCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'comments', String(id)), commentDoc);
    await updateDoc(doc(db, 'posts', postDocId), {
      commentCount: Number(post.commentCount || 0) + 1,
      updatedAt: serverTimestamp(),
    }).catch(() => {});

    await createFirestoreNotification({
      recipientId: Number(post.authorId),
      recipientUid: String(post.authorUid),
      actorId: userId,
      actorUid: uid,
      type: 'post_comment',
      title: `${myName} commented on your post`,
      body: content.slice(0, 100),
      linkTab: 'home',
      entityId: postId,
    });

    return { comment: { ...commentDoc, createdAt: new Date().toISOString() } } as T;
  }

  const commentLikeMatch = pathname.match(/^\/api\/feed\/comments\/(\d+)\/like$/);
  if (commentLikeMatch && method === 'POST') {
    const commentId = Number(commentLikeMatch[1]);
    const commentDocId = String(commentId);
    const commentSnap = await getDoc(doc(db, 'comments', commentDocId));
    if (!commentSnap.exists()) throw apiError('Comment not found', 404);
    const comment = commentSnap.data();

    const reactRef = doc(db, 'commentReactions', `${commentDocId}__${uid}`);
    const existing = await getDoc(reactRef);
    let liked = false;
    let nextLikes = Number(comment.likesCount || 0);

    if (existing.exists()) {
      await deleteDoc(reactRef);
      nextLikes = Math.max(0, nextLikes - 1);
    } else {
      await setDoc(reactRef, {
        commentId,
        commentDocId,
        uid,
        userId,
        createdAt: serverTimestamp(),
      });
      liked = true;
      nextLikes += 1;

      await createFirestoreNotification({
        recipientId: Number(comment.authorId),
        recipientUid: String(comment.authorUid),
        actorId: userId,
        actorUid: uid,
        type: 'comment_like',
        title: `${myName} liked your comment`,
        body: String(comment.content).slice(0, 100),
        linkTab: 'home',
        entityId: Number(comment.postId),
      });
    }

    await updateDoc(doc(db, 'comments', commentDocId), {
      likesCount: nextLikes,
      updatedAt: serverTimestamp(),
    }).catch(() => {});

    return { liked, likesCount: nextLikes } as T;
  }

  const commentDelMatch = pathname.match(/^\/api\/feed\/comments\/(\d+)$/);
  if (commentDelMatch && method === 'DELETE') {
    const commentId = Number(commentDelMatch[1]);
    const ref = doc(db, 'comments', String(commentId));
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const postId = Number(snap.data().postId);
      await deleteDoc(ref);
      const postSnap = await getDoc(doc(db, 'posts', String(postId))).catch(() => null);
      if (postSnap?.exists()) {
        await updateDoc(postSnap.ref, {
          commentCount: Math.max(0, Number(postSnap.data().commentCount || 1) - 1),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }
    return { deleted: true } as T;
  }

  // =========================================================================
  // JOBS & APPLICATIONS
  // =========================================================================
  if (pathname === '/api/jobs' && method === 'GET') {
    const qStr = (url.searchParams.get('q') || '').trim().toLowerCase();
    const country = (url.searchParams.get('country') || '').trim();
    const location = (url.searchParams.get('location') || '').trim().toLowerCase();
    const workArrangement = (url.searchParams.get('workArrangement') || '').trim();
    const employmentType = (url.searchParams.get('employmentType') || '').trim();
    const experienceLevel = (url.searchParams.get('experienceLevel') || '').trim();
    const verifiedOnly = url.searchParams.get('verifiedOnly') === 'true';
    const postedWithin = (url.searchParams.get('postedWithin') || '').trim();
    const cutoffMs =
      postedWithin === '7d'
        ? Date.now() - 7 * 86400_000
        : postedWithin === '30d'
          ? Date.now() - 30 * 86400_000
          : 0;

    const [jobsSnap, orgsSnap, savedSnap, appsSnap] = await Promise.all([
      getDocs(query(collection(db, 'jobs'), where('status', '==', 'published'), limit(80))),
      getDocs(query(collection(db, 'organizations'), where('status', '==', 'active'))),
      getDocs(query(collection(db, 'savedJobs'), where('uid', '==', uid))).catch(() => null),
      getDocs(query(collection(db, 'jobApplications'), where('applicantUid', '==', uid))).catch(() => null),
    ]);

    const orgMap = new Map<number, Record<string, unknown>>();
    orgsSnap.docs.forEach((d) => orgMap.set(Number(d.data().id), d.data()));
    const savedSet = new Set<number>(savedSnap?.docs.map((d) => Number(d.data().jobId)) || []);
    const appliedMap = new Map<number, string>();
    appsSnap?.docs.forEach((d) => appliedMap.set(Number(d.data().jobId), String(d.data().stage)));

    const filtered = jobsSnap.docs
      .map((d) => d.data())
      .filter((j) => {
        const org = orgMap.get(Number(j.organizationId));
        if (!org) return false;
        if (country && j.country !== country) return false;
        if (location && !String(j.location || '').toLowerCase().includes(location)) return false;
        if (workArrangement && j.workArrangement !== workArrangement) return false;
        if (employmentType && j.employmentType !== employmentType) return false;
        if (experienceLevel && j.experienceLevel !== experienceLevel) return false;
        if (verifiedOnly && !org.verified) return false;
        if (cutoffMs && toMs(j.createdAt) < cutoffMs) return false;
        if (qStr) {
          const hay = `${j.title} ${j.description} ${j.requirements} ${org.name}`.toLowerCase();
          if (!hay.includes(qStr)) return false;
        }
        return true;
      })
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
      .slice(0, 60)
      .map((j) => {
        const org = orgMap.get(Number(j.organizationId))!;
        return {
          id: Number(j.id),
          organizationId: Number(j.organizationId),
          title: String(j.title),
          department: String(j.department || ''),
          description: String(j.description),
          requirements: String(j.requirements || ''),
          location: String(j.location),
          country: String(j.country),
          workArrangement: String(j.workArrangement),
          employmentType: String(j.employmentType),
          experienceLevel: String(j.experienceLevel),
          salaryRange: String(j.salaryRange || ''),
          status: String(j.status),
          expiresAt: j.expiresAt ? String(j.expiresAt) : null,
          createdAt: toIso(j.createdAt),
          organization: {
            id: Number(org.id),
            name: String(org.name),
            slug: String(org.slug),
            industry: String(org.industry || ''),
            verified: Boolean(org.verified),
            location: String(org.location || ''),
            country: String(org.country || ''),
          },
          isSaved: savedSet.has(Number(j.id)),
          applicationStage: appliedMap.get(Number(j.id)) ?? null,
        };
      });

    return { jobs: filtered } as T;
  }

  if (pathname === '/api/jobs/applications/me' && method === 'GET') {
    const [appsSnap, interviewsSnap] = await Promise.all([
      getDocs(query(collection(db, 'jobApplications'), where('applicantUid', '==', uid))),
      getDocs(query(collection(db, 'interviews'), where('applicantUid', '==', uid))).catch(() => null),
    ]);

    const interviewsByApp = new Map<number, Array<Record<string, unknown>>>();
    interviewsSnap?.docs.forEach((d) => {
      const iv = d.data();
      const aid = Number(iv.applicationId);
      const list = interviewsByApp.get(aid) || [];
      list.push({
        id: Number(iv.id),
        applicationId: aid,
        interviewType: String(iv.interviewType),
        scheduledAt: String(iv.scheduledAt),
        locationOrLink: String(iv.locationOrLink || ''),
        notes: String(iv.notes || ''),
        status: String(iv.status),
      });
      interviewsByApp.set(aid, list);
    });

    const apps = appsSnap.docs
      .map((d) => d.data())
      .sort((a, b) => toMs(b.updatedAt) - toMs(a.updatedAt));

    const results = await Promise.all(
      apps.map(async (a) => {
        const [jobSnap, orgSnap] = await Promise.all([
          getDoc(doc(db, 'jobs', String(a.jobId))).catch(() => null),
          getDoc(doc(db, 'organizations', String(a.organizationId))).catch(() => null),
        ]);
        const j = jobSnap?.exists() ? jobSnap.data() : { id: a.jobId, title: 'Vacancy', location: '', country: '' };
        const o = orgSnap?.exists()
          ? orgSnap.data()
          : { id: a.organizationId, name: 'Organization', verified: false, location: '', country: '' };

        return {
          id: Number(a.id),
          jobId: Number(a.jobId),
          cvDocumentId: a.cvDocumentId ?? null,
          coverLetter: String(a.coverLetter || ''),
          stage: String(a.stage),
          createdAt: toIso(a.createdAt),
          updatedAt: toIso(a.updatedAt),
          job: {
            ...j,
            id: Number(j.id),
            createdAt: toIso(j.createdAt),
          },
          organization: {
            id: Number(o.id),
            name: String(o.name),
            verified: Boolean(o.verified),
            location: String(o.location || ''),
            country: String(o.country || ''),
          },
          history: Array.isArray(a.history) ? a.history : [],
          interviews: (interviewsByApp.get(Number(a.id)) || []).sort(
            (x, y) => toMs(y.scheduledAt) - toMs(x.scheduledAt)
          ),
        };
      })
    );

    return { applications: results } as T;
  }

  const saveJobMatch = pathname.match(/^\/api\/jobs\/(\d+)\/save$/);
  if (saveJobMatch && method === 'POST') {
    const jobId = Number(saveJobMatch[1]);
    const jobDocId = String(jobId);
    const ref = doc(db, 'savedJobs', `${jobDocId}__${uid}`);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await deleteDoc(ref);
      return { saved: false } as T;
    }
    await setDoc(ref, {
      jobId,
      jobDocId,
      uid,
      userId,
      createdAt: serverTimestamp(),
    });
    return { saved: true } as T;
  }

  const applyJobMatch = pathname.match(/^\/api\/jobs\/(\d+)\/apply$/);
  if (applyJobMatch && method === 'POST') {
    const jobId = Number(applyJobMatch[1]);
    const jobDocId = String(jobId);
    const jobSnap = await getDoc(doc(db, 'jobs', jobDocId));
    if (!jobSnap.exists() || jobSnap.data().status !== 'published') {
      throw apiError('Job vacancy is not open for applications', 404);
    }
    const job = jobSnap.data();

    const orgSnap = await getDoc(doc(db, 'organizations', String(job.organizationId)));
    const orgCreatorUid = orgSnap.exists()
      ? String(orgSnap.data().createdByUid)
      : String(job.postedByUid);

    let cvData: { id: number; title: string; extractedText: string } | null = null;
    if (typeof body.cvDocumentId === 'number' && body.cvDocumentId > 0) {
      const cvSnap = await getDoc(doc(db, 'cvDocuments', String(body.cvDocumentId)));
      if (!cvSnap.exists() || cvSnap.data().ownerUid !== uid) {
        throw apiError('Selected CV document does not belong to you', 403);
      }
      cvData = {
        id: Number(cvSnap.data().id),
        title: String(cvSnap.data().title),
        extractedText: String(cvSnap.data().extractedText || '').slice(0, 45000),
      };
    }

    const myAppsSnap = await getDocs(
      query(
        collection(db, 'jobApplications'),
        where('applicantUid', '==', uid),
        where('jobId', '==', jobId),
        limit(1)
      )
    );
    if (!myAppsSnap.empty) {
      const existingDoc = myAppsSnap.docs[0];
      const ex = existingDoc.data();
      if (ex.stage !== 'withdrawn') {
        throw apiError('You have already applied for this vacancy', 409);
      }
      const nextHistory = [
        ...(Array.isArray(ex.history) ? ex.history : []),
        {
          id: nextNumericId(),
          fromStage: 'withdrawn',
          toStage: 'submitted',
          note: 'Candidate re-submitted application',
          createdAt: new Date().toISOString(),
        },
      ];
      await updateDoc(existingDoc.ref, {
        stage: 'submitted',
        coverLetter: String(body.coverLetter || '').trim().slice(0, 10000),
        cvDocumentId: cvData?.id ?? null,
        cvTitle: cvData?.title ?? null,
        cvExtractedText: cvData?.extractedText ?? null,
        history: nextHistory,
        updatedAt: serverTimestamp(),
      });
      return { application: { ...ex, stage: 'submitted' } } as T;
    }

    const myProf = (await resolveProfileSnapshot(uid)) || {};
    const appId = nextNumericId();
    const history = [
      {
        id: nextNumericId(),
        fromStage: '',
        toStage: 'submitted',
        note: 'Application submitted',
        createdAt: new Date().toISOString(),
      },
    ];

    const appDoc = {
      id: appId,
      jobId,
      jobDocId,
      organizationId: Number(job.organizationId),
      organizationDocId: String(job.organizationDocId || job.organizationId),
      orgCreatorUid,
      applicantId: userId,
      applicantUid: uid,
      applicantName: String(myProf.fullName || myName).slice(0, 120),
      applicantHeadline: String(myProf.headline || '').slice(0, 220),
      ...(cvData
        ? {
            cvDocumentId: cvData.id,
            cvTitle: cvData.title.slice(0, 160),
            cvExtractedText: cvData.extractedText.slice(0, 45000),
          }
        : {}),
      coverLetter: String(body.coverLetter || '').trim().slice(0, 10000),
      stage: 'submitted',
      employerNotes: '',
      history,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'jobApplications', String(appId)), appDoc);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `jobApplications/${appId}`);
    }

    await createFirestoreNotification({
      recipientId: numericIdFromUid(orgCreatorUid),
      recipientUid: orgCreatorUid,
      actorId: userId,
      actorUid: uid,
      type: 'job_application',
      title: `New application for ${job.title}`,
      body: `${appDoc.applicantName} submitted an application.`,
      linkTab: 'employers',
      entityId: jobId,
    });

    return { application: { ...appDoc, createdAt: new Date().toISOString() } } as T;
  }

  const withdrawMatch = pathname.match(/^\/api\/jobs\/applications\/(\d+)\/withdraw$/);
  if (withdrawMatch && method === 'POST') {
    const appId = Number(withdrawMatch[1]);
    const ref = doc(db, 'jobApplications', String(appId));
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().applicantUid !== uid) {
      throw apiError('Application not found', 404);
    }
    const ex = snap.data();
    if (['offer', 'hired', 'rejected', 'withdrawn'].includes(String(ex.stage))) {
      throw apiError(`Cannot withdraw application in '${ex.stage}' stage`, 400);
    }
    const nextHistory = [
      ...(Array.isArray(ex.history) ? ex.history : []),
      {
        id: nextNumericId(),
        fromStage: String(ex.stage),
        toStage: 'withdrawn',
        note: 'Withdrawn by candidate',
        createdAt: new Date().toISOString(),
      },
    ];
    await updateDoc(ref, {
      stage: 'withdrawn',
      history: nextHistory,
      updatedAt: serverTimestamp(),
    });
    return { application: { ...ex, stage: 'withdrawn' } } as T;
  }

  // =========================================================================
  // CAREER COACH STUDIO: CVS, ANALYSES, DOCUMENTS, CHAT THREADS, INTERVIEWS
  // =========================================================================
  if (pathname === '/api/career/cvs' && method === 'GET') {
    const snap = await getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid)));
    const cvs = snap.docs
      .map((d) => d.data())
      .sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)) || toMs(b.createdAt) - toMs(a.createdAt))
      .map((c) => ({
        id: Number(c.id),
        userId: Number(c.userId),
        title: String(c.title),
        fileName: String(c.fileName),
        mimeType: String(c.mimeType),
        fileSize: Number(c.fileSize),
        extractedText: String(c.extractedText || ''),
        isPrimary: Boolean(c.isPrimary),
        hasFile: true,
        createdAt: toIso(c.createdAt),
      }));
    return { cvs } as T;
  }

  const cvPrimaryMatch = pathname.match(/^\/api\/career\/cvs\/(\d+)\/primary$/);
  if (cvPrimaryMatch && method === 'PATCH') {
    const cvId = Number(cvPrimaryMatch[1]);
    const snap = await getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid)));
    const target = snap.docs.find((d) => Number(d.data().id) === cvId);
    if (!target) throw apiError('CV document not found', 404);
    await Promise.all(
      snap.docs.map((d) =>
        updateDoc(d.ref, {
          isPrimary: Number(d.data().id) === cvId,
          updatedAt: serverTimestamp(),
        })
      )
    );
    return { cv: { ...target.data(), isPrimary: true } } as T;
  }

  const cvDelMatch = pathname.match(/^\/api\/career\/cvs\/(\d+)$/);
  if (cvDelMatch && method === 'DELETE') {
    const cvId = Number(cvDelMatch[1]);
    await deleteDoc(doc(db, 'cvDocuments', String(cvId)));
    return { deleted: true } as T;
  }

  if (pathname === '/api/career/coach/overview' && method === 'GET') {
    const [fairRes, cvsSnap, analysesSnap, docsSnap, interviewsSnap, threadsSnap] =
      await Promise.all([
        serverFetch<{ fairUse: FairUseQuota }>('/api/career/fair-use', fbUser, {}, sessionKey).catch(() => ({
          fairUse: { used: 0, limit: 40, remaining: 40, dailyUsed: 0, dailyLimit: 120, dailyRemaining: 120 },
        })),
        getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid))),
        getDocs(query(collection(db, 'cvAnalyses'), where('ownerUid', '==', uid))),
        getDocs(query(collection(db, 'aiDocuments'), where('ownerUid', '==', uid))),
        getDocs(query(collection(db, 'aiInterviewSessions'), where('ownerUid', '==', uid))),
        getDocs(query(collection(db, 'coachThreads'), where('ownerUid', '==', uid))),
      ]);

    const cvs = cvsSnap.docs
      .map((d) => d.data())
      .sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)) || toMs(b.createdAt) - toMs(a.createdAt))
      .map((c) => ({ ...c, createdAt: toIso(c.createdAt), hasFile: true }));

    const analyses = analysesSnap.docs
      .map((d) => ({ ...d.data(), createdAt: toIso(d.data().createdAt) }))
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
      .slice(0, 20);

    const documents = docsSnap.docs
      .map((d) => ({ ...d.data(), createdAt: toIso(d.data().createdAt), updatedAt: toIso(d.data().updatedAt) }))
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
      .slice(0, 20);

    const interviews = interviewsSnap.docs
      .map((d) => ({ ...d.data(), createdAt: toIso(d.data().createdAt), updatedAt: toIso(d.data().updatedAt) }))
      .sort((a, b) => toMs(b.updatedAt) - toMs(a.updatedAt))
      .slice(0, 15);

    const coachThreads: CoachThreadSummary[] = threadsSnap.docs
      .map((d) => {
        const t = d.data();
        return {
          id: Number(t.id),
          title: String(t.title),
          focusArea: String(t.focusArea),
          jobId: t.jobId ? Number(t.jobId) : null,
          cvDocumentId: t.cvDocumentId ? Number(t.cvDocumentId) : null,
          createdAt: toIso(t.createdAt),
          updatedAt: toIso(t.updatedAt),
        };
      })
      .sort((a, b) => toMs(b.updatedAt) - toMs(a.updatedAt))
      .slice(0, 15);

    let activeThreadMessages: CoachMessageItem[] = [];
    if (coachThreads.length > 0) {
      const msgSnap = await getDocs(
        query(
          collection(db, 'coachMessages'),
          where('ownerUid', '==', uid),
          where('threadId', '==', coachThreads[0].id)
        )
      );
      activeThreadMessages = msgSnap.docs
        .map((d) => {
          const m = d.data();
          return {
            id: Number(m.id),
            threadId: Number(m.threadId),
            role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
            text: String(m.text),
            actionSteps: Array.isArray(m.actionSteps) ? (m.actionSteps as CoachActionStep[]) : [],
            suggestedPrompts: Array.isArray(m.suggestedPrompts) ? m.suggestedPrompts.map(String) : [],
            createdAt: toIso(m.createdAt),
          };
        })
        .sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
    }

    return {
      fairUse: fairRes.fairUse,
      cvs,
      analyses,
      documents,
      interviews,
      coachThreads,
      activeThreadMessages,
    } as T;
  }

  if (pathname === '/api/career/match-job' && method === 'POST') {
    let targetJobTitle = String(body.targetJobTitle || '').trim();
    let jobDescription = String(body.jobDescription || '').trim();
    let jobRequirements = '';
    const resolvedJobId = typeof body.jobId === 'number' && body.jobId > 0 ? body.jobId : null;

    if (resolvedJobId) {
      const jSnap = await getDoc(doc(db, 'jobs', String(resolvedJobId)));
      if (!jSnap.exists()) throw apiError('Selected job vacancy was not found', 404);
      const j = jSnap.data();
      const orgSnap = await getDoc(doc(db, 'organizations', String(j.organizationId))).catch(() => null);
      const orgName = orgSnap?.exists() ? String(orgSnap.data().name) : 'Employer';
      targetJobTitle = `${j.title} — ${orgName}`;
      jobDescription = String(j.description);
      jobRequirements = String(j.requirements || '');
    }

    if (!targetJobTitle || !jobDescription) {
      throw apiError('Please select an open vacancy or provide a target job title and description.');
    }

    const [cvsSnap, myProf] = await Promise.all([
      getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid))),
      resolveProfileSnapshot(uid),
    ]);
    const cvs = cvsSnap.docs.map((d) => d.data());
    const chosenCv = body.cvDocumentId
      ? cvs.find((c) => Number(c.id) === Number(body.cvDocumentId)) || null
      : cvs.sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)))[0] || null;

    if (body.cvDocumentId && !chosenCv) {
      throw apiError('Selected CV document was not found', 404);
    }

    const skills = Array.isArray(myProf?.skills) ? myProf!.skills.map(String) : [];
    if (!chosenCv && (!myProf || (!myProf.about && skills.length === 0))) {
      throw apiError(
        'Please upload a CV or complete your profile skills/summary before running Job Match.'
      );
    }

    const aiRes = await serverFetch<{
      analysis: {
        matchScore: number;
        summary: string;
        strengths: string[];
        weaknesses: string[];
        recommendations: string[];
        tailoredBullets: string[];
        matchNotes: string;
      };
      fairUse: FairUseQuota;
    }>(
      '/api/career/analyze-ai',
      fbUser,
      {
        method: 'POST',
        body: JSON.stringify({
          targetJobTitle,
          jobDescription,
          jobRequirements,
          cvText: String(chosenCv?.extractedText || ''),
          candidateHeadline: String(myProf?.headline || ''),
          candidateSkills: skills,
          candidateAbout: String(myProf?.about || ''),
        }),
      },
      sessionKey
    );

    const id = nextNumericId();
    const savedDoc = {
      id,
      ownerUid: uid,
      userId,
      cvDocumentId: chosenCv ? Number(chosenCv.id) : null,
      jobId: resolvedJobId,
      matchScore: Math.max(0, Math.min(100, Math.round(aiRes.analysis.matchScore))),
      targetJobTitle: targetJobTitle.slice(0, 200),
      jobDescription: jobDescription.slice(0, 12000),
      summary: aiRes.analysis.summary.slice(0, 4000),
      strengths: aiRes.analysis.strengths.slice(0, 20),
      weaknesses: aiRes.analysis.weaknesses.slice(0, 20),
      recommendations: aiRes.analysis.recommendations.slice(0, 20),
      tailoredBullets: aiRes.analysis.tailoredBullets.slice(0, 20),
      matchNotes: aiRes.analysis.matchNotes.slice(0, 4000),
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'cvAnalyses', String(id)), savedDoc);

    return {
      analysis: { ...savedDoc, createdAt: new Date().toISOString() } as unknown as CvMatchAnalysis,
      fairUse: aiRes.fairUse,
    } as T;
  }

  if (pathname === '/api/career/cover-letter' && method === 'POST') {
    const jobId = Number(body.jobId);
    if (!Number.isInteger(jobId) || jobId <= 0) throw apiError('Invalid cover note request');
    const jSnap = await getDoc(doc(db, 'jobs', String(jobId)));
    if (!jSnap.exists()) throw apiError('Job vacancy not found', 404);
    const job = jSnap.data();
    const orgSnap = await getDoc(doc(db, 'organizations', String(job.organizationId))).catch(() => null);
    const orgName = orgSnap?.exists() ? String(orgSnap.data().name) : 'Employer';

    const [cvsSnap, myProf] = await Promise.all([
      getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid))),
      resolveProfileSnapshot(uid),
    ]);
    const cvs = cvsSnap.docs.map((d) => d.data());
    const chosenCv = body.cvDocumentId
      ? cvs.find((c) => Number(c.id) === Number(body.cvDocumentId)) || null
      : cvs.sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)))[0] || null;

    const aiRes = await serverFetch<{ coverNote: string; fairUse: FairUseQuota }>(
      '/api/career/cover-letter-ai',
      fbUser,
      {
        method: 'POST',
        body: JSON.stringify({
          candidateName: String(myProf?.fullName || myName),
          candidateHeadline: String(myProf?.headline || ''),
          candidateSkills: Array.isArray(myProf?.skills) ? myProf!.skills : [],
          cvText: String(chosenCv?.extractedText || ''),
          jobTitle: String(job.title),
          organizationName: orgName,
          jobDescription: String(job.description),
          jobRequirements: String(job.requirements || ''),
        }),
      },
      sessionKey
    );

    const docId = nextNumericId();
    const savedDoc = {
      id: docId,
      ownerUid: uid,
      userId,
      docType: 'cover_letter',
      title: `Cover Note: ${job.title} (${orgName})`.slice(0, 180),
      targetRole: String(job.title).slice(0, 160),
      content: aiRes.coverNote.slice(0, 20000),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'aiDocuments', String(docId)), savedDoc);

    return {
      coverNote: aiRes.coverNote,
      document: { ...savedDoc, createdAt: new Date().toISOString() },
      fairUse: aiRes.fairUse,
    } as T;
  }

  const coachThreadMsgsMatch = pathname.match(/^\/api\/career\/coach\/threads\/(\d+)\/messages$/);
  if (coachThreadMsgsMatch && method === 'GET') {
    const threadId = Number(coachThreadMsgsMatch[1]);
    const tSnap = await getDoc(doc(db, 'coachThreads', String(threadId)));
    if (!tSnap.exists() || tSnap.data().ownerUid !== uid) {
      throw apiError('Coaching thread not found', 404);
    }
    const msgsSnap = await getDocs(
      query(collection(db, 'coachMessages'), where('ownerUid', '==', uid), where('threadId', '==', threadId))
    );
    const messages = msgsSnap.docs
      .map((d) => ({ ...d.data(), createdAt: toIso(d.data().createdAt) }))
      .sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));

    return {
      thread: { ...tSnap.data(), createdAt: toIso(tSnap.data().createdAt), updatedAt: toIso(tSnap.data().updatedAt) },
      messages,
    } as T;
  }

  const coachThreadDelMatch = pathname.match(/^\/api\/career\/coach\/threads\/(\d+)$/);
  if (coachThreadDelMatch && method === 'DELETE') {
    const threadId = Number(coachThreadDelMatch[1]);
    await deleteDoc(doc(db, 'coachThreads', String(threadId)));
    const msgsSnap = await getDocs(
      query(collection(db, 'coachMessages'), where('ownerUid', '==', uid), where('threadId', '==', threadId))
    );
    await Promise.all(msgsSnap.docs.map((d) => deleteDoc(d.ref)));
    return { deleted: true } as T;
  }

  const coachStepMatch = pathname.match(/^\/api\/career\/coach\/messages\/(\d+)\/steps\/(.+)$/);
  if (coachStepMatch && method === 'PATCH') {
    const msgId = Number(coachStepMatch[1]);
    const stepId = decodeURIComponent(coachStepMatch[2]);
    const ref = doc(db, 'coachMessages', String(msgId));
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerUid !== uid) {
      throw apiError('Coaching message not found', 404);
    }
    const existing = snap.data();
    const updatedSteps = (Array.isArray(existing.actionSteps) ? existing.actionSteps : []).map(
      (s: CoachActionStep) => (s.id === stepId ? { ...s, done: Boolean(body.done) } : s)
    );
    await updateDoc(ref, { actionSteps: updatedSteps });
    return { message: { ...existing, actionSteps: updatedSteps } } as T;
  }

  if (pathname === '/api/career/coach/chat' && method === 'POST') {
    const message = String(body.message || '').trim();
    if (message.length < 2) throw apiError('Please enter a valid coaching question.');

    const [cvsSnap, myProf, matchesSnap, interviewsSnap] = await Promise.all([
      getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid))),
      resolveProfileSnapshot(uid),
      getDocs(query(collection(db, 'cvAnalyses'), where('ownerUid', '==', uid))),
      getDocs(query(collection(db, 'aiInterviewSessions'), where('ownerUid', '==', uid))),
    ]);
    const cvs = cvsSnap.docs.map((d) => d.data());
    const chosenCv = body.cvDocumentId
      ? cvs.find((c) => Number(c.id) === Number(body.cvDocumentId)) || null
      : cvs.sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)))[0] || null;

    let targetJob: { title: string; organizationName: string; description: string; requirements: string } | null = null;
    if (typeof body.jobId === 'number' && body.jobId > 0) {
      const jSnap = await getDoc(doc(db, 'jobs', String(body.jobId))).catch(() => null);
      if (jSnap?.exists()) {
        const j = jSnap.data();
        const orgSnap = await getDoc(doc(db, 'organizations', String(j.organizationId))).catch(() => null);
        targetJob = {
          title: String(j.title),
          organizationName: orgSnap?.exists() ? String(orgSnap.data().name) : 'Employer',
          description: String(j.description),
          requirements: String(j.requirements || ''),
        };
      }
    }

    let threadId = typeof body.threadId === 'number' && body.threadId > 0 ? body.threadId : null;
    let existingThreadData: Record<string, unknown> | null = null;
    let storedHistory: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    const completedSteps: string[] = [];
    const pendingSteps: string[] = [];

    if (threadId) {
      const tSnap = await getDoc(doc(db, 'coachThreads', String(threadId))).catch(() => null);
      if (tSnap?.exists() && tSnap.data().ownerUid === uid) {
        existingThreadData = tSnap.data();
        const msgsSnap = await getDocs(
          query(collection(db, 'coachMessages'), where('ownerUid', '==', uid), where('threadId', '==', threadId))
        );
        const sorted = msgsSnap.docs
          .map((d) => d.data())
          .sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
        storedHistory = sorted.slice(-10).map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          text: String(m.text),
        }));
        sorted.forEach((m) => {
          (Array.isArray(m.actionSteps) ? m.actionSteps : []).forEach((s: CoachActionStep) => {
            if (s.done) completedSteps.push(s.text);
            else pendingSteps.push(s.text);
          });
        });
      } else {
        threadId = null;
      }
    }

    const experiencesSummary = (Array.isArray(myProf?.experiences) ? myProf!.experiences : [])
      .slice(0, 5)
      .map((e: Record<string, unknown>) => `${e.title} at ${e.company} (${e.startDate} - ${e.current ? 'Present' : e.endDate})`)
      .join('; ');
    const educationSummary = (Array.isArray(myProf?.education) ? myProf!.education : [])
      .slice(0, 3)
      .map((ed: Record<string, unknown>) => `${ed.degree} ${ed.field ? `in ${ed.field} ` : ''}at ${ed.institution}`)
      .join('; ');
    const recentMatchSummary = matchesSnap.docs
      .slice(0, 3)
      .map((d) => {
        const m = d.data();
        return `${m.targetJobTitle}: ${m.matchScore}% match; gaps: ${(Array.isArray(m.weaknesses) ? m.weaknesses : []).slice(0, 3).join(', ')}`;
      })
      .join('\n');
    const recentInterviewSummary = interviewsSnap.docs
      .slice(0, 3)
      .map((d) => {
        const s = d.data();
        return `${s.targetRole} (${s.experienceLevel})`;
      })
      .join('; ');

    const aiRes = await serverFetch<{
      threadTitle: string;
      reply: string;
      actionSteps: string[];
      suggestedPrompts: string[];
      fairUse: FairUseQuota;
    }>(
      '/api/career/coach-chat-ai',
      fbUser,
      {
        method: 'POST',
        body: JSON.stringify({
          message,
          history: storedHistory.length > 0 ? storedHistory : body.history || [],
          focusArea: body.focusArea,
          candidateName: String(myProf?.fullName || myName),
          candidateHeadline: String(myProf?.headline || ''),
          candidateLocation: myProf ? `${myProf.location}, ${myProf.country}` : undefined,
          candidateSkills: Array.isArray(myProf?.skills) ? myProf!.skills : [],
          experiencesSummary,
          educationSummary,
          recentMatchSummary,
          recentInterviewSummary,
          pendingActionSteps: pendingSteps.slice(-6),
          completedActionSteps: completedSteps.slice(-6),
          cvText: String(chosenCv?.extractedText || ''),
          targetJob,
        }),
      },
      sessionKey
    );

    if (!threadId) {
      threadId = nextNumericId();
      const newThread = {
        id: threadId,
        ownerUid: uid,
        userId,
        title: (aiRes.threadTitle || 'Career Coaching Session').slice(0, 160),
        focusArea: String(body.focusArea || 'CV & Positioning').slice(0, 120),
        jobId: typeof body.jobId === 'number' ? body.jobId : null,
        cvDocumentId: chosenCv ? Number(chosenCv.id) : null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, 'coachThreads', String(threadId)), newThread);
      existingThreadData = newThread;
    } else {
      await updateDoc(doc(db, 'coachThreads', String(threadId)), {
        focusArea: String(body.focusArea || existingThreadData?.focusArea || 'CV & Positioning').slice(0, 120),
        jobId: typeof body.jobId === 'number' ? body.jobId : existingThreadData?.jobId ?? null,
        cvDocumentId: chosenCv ? Number(chosenCv.id) : existingThreadData?.cvDocumentId ?? null,
        updatedAt: serverTimestamp(),
      });
    }

    const threadDocId = String(threadId);
    const userMsgId = nextNumericId();
    const userMsg = {
      id: userMsgId,
      threadId,
      threadDocId,
      ownerUid: uid,
      userId,
      role: 'user',
      text: message.slice(0, 15000),
      actionSteps: [],
      suggestedPrompts: [],
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'coachMessages', String(userMsgId)), userMsg);

    const structuredSteps: CoachActionStep[] = (aiRes.actionSteps || []).slice(0, 20).map((txt, idx) => ({
      id: `step-${Date.now()}-${idx}`,
      text: String(txt),
      done: false,
    }));

    const assistantMsgId = nextNumericId();
    const assistantMsg = {
      id: assistantMsgId,
      threadId,
      threadDocId,
      ownerUid: uid,
      userId,
      role: 'assistant',
      text: aiRes.reply.slice(0, 15000),
      actionSteps: structuredSteps,
      suggestedPrompts: (aiRes.suggestedPrompts || []).slice(0, 10),
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'coachMessages', String(assistantMsgId)), assistantMsg);

    return {
      thread: {
        ...existingThreadData,
        id: threadId,
        createdAt: toIso(existingThreadData?.createdAt),
        updatedAt: new Date().toISOString(),
      },
      userMessage: { ...userMsg, createdAt: new Date().toISOString() },
      assistantMessage: { ...assistantMsg, createdAt: new Date().toISOString() },
      reply: aiRes.reply,
      actionSteps: structuredSteps,
      suggestedPrompts: aiRes.suggestedPrompts,
      fairUse: aiRes.fairUse,
    } as T;
  }

  if (pathname === '/api/career/interviews' && method === 'POST') {
    const targetRole = String(body.targetRole || '').trim();
    const experienceLevel = String(body.experienceLevel || 'mid');
    if (targetRole.length < 2) throw apiError('Please provide a valid target role for interview prep.');

    const [cvsSnap, myProf] = await Promise.all([
      getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid))),
      resolveProfileSnapshot(uid),
    ]);
    const cvs = cvsSnap.docs.map((d) => d.data());
    const chosenCv = body.cvDocumentId
      ? cvs.find((c) => Number(c.id) === Number(body.cvDocumentId)) || null
      : cvs.sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)))[0] || null;

    let jobContext = '';
    if (typeof body.jobId === 'number' && body.jobId > 0) {
      const jSnap = await getDoc(doc(db, 'jobs', String(body.jobId))).catch(() => null);
      if (jSnap?.exists()) {
        const j = jSnap.data();
        jobContext = `Target Vacancy Requirements:\n${j.requirements}\n${String(j.description).slice(0, 1200)}`;
      }
    }

    const background = [
      myProf?.headline ? `Headline: ${myProf.headline}` : '',
      Array.isArray(myProf?.skills) && myProf!.skills.length ? `Skills: ${myProf!.skills.join(', ')}` : '',
      chosenCv?.extractedText ? `CV Extract:\n${String(chosenCv.extractedText).slice(0, 3000)}` : '',
      jobContext,
    ]
      .filter(Boolean)
      .join('\n\n');

    const aiRes = await serverFetch<{ questions: Array<{ id: string; category: string; question: string }>; fairUse: FairUseQuota }>(
      '/api/career/interviews/start-ai',
      fbUser,
      {
        method: 'POST',
        body: JSON.stringify({ targetRole, experienceLevel, background }),
      },
      sessionKey
    );

    const id = nextNumericId();
    const sessionDoc = {
      id,
      ownerUid: uid,
      userId,
      targetRole: targetRole.slice(0, 160),
      experienceLevel,
      questions: aiRes.questions.slice(0, 20),
      overallFeedback: '',
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'aiInterviewSessions', String(id)), sessionDoc);

    return {
      session: {
        ...sessionDoc,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as unknown as AiInterviewSessionSummary,
      fairUse: aiRes.fairUse,
    } as T;
  }

  const interviewAnsMatch = pathname.match(/^\/api\/career\/interviews\/(\d+)\/answer$/);
  if (interviewAnsMatch && method === 'POST') {
    const sessionId = Number(interviewAnsMatch[1]);
    const ref = doc(db, 'aiInterviewSessions', String(sessionId));
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerUid !== uid) {
      throw apiError('Practice interview session not found', 404);
    }
    const session = snap.data();
    const questions = Array.isArray(session.questions) ? session.questions : [];
    const qItem = questions.find((q: { id: string }) => q.id === String(body.questionId));
    if (!qItem) throw apiError('Question not found in this interview session', 404);

    const cvsSnap = await getDocs(query(collection(db, 'cvDocuments'), where('ownerUid', '==', uid)));
    const primaryCv = cvsSnap.docs
      .map((d) => d.data())
      .sort((a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary)))[0];

    const aiRes = await serverFetch<{
      feedback: { score: number; evaluation: string; improvements: string[]; followUpQuestion?: string };
      fairUse: FairUseQuota;
    }>(
      '/api/career/interviews/evaluate-ai',
      fbUser,
      {
        method: 'POST',
        body: JSON.stringify({
          targetRole: session.targetRole,
          experienceLevel: session.experienceLevel,
          category: qItem.category,
          question: qItem.question,
          answer: String(body.answer || '').trim(),
          cvText: String(primaryCv?.extractedText || '').slice(0, 8000),
        }),
      },
      sessionKey
    );

    const updatedQuestions = questions.map((q: Record<string, unknown>) =>
      q.id === String(body.questionId)
        ? {
            ...q,
            answer: String(body.answer || '').trim(),
            evaluation: aiRes.feedback.evaluation,
            improvements: aiRes.feedback.improvements,
            score: aiRes.feedback.score,
            ...(aiRes.feedback.followUpQuestion
              ? { followUpQuestion: aiRes.feedback.followUpQuestion }
              : {}),
          }
        : q
    );
    const allAnswered = updatedQuestions.every(
      (q: Record<string, unknown>) => Boolean(q.answer && q.evaluation)
    );
    const overallFeedback = allAnswered
      ? `Completed all ${updatedQuestions.length} questions for ${session.targetRole}. Review each answer's STAR refinements before your real interview.`
      : String(session.overallFeedback || '');

    await updateDoc(ref, {
      questions: updatedQuestions,
      status: allAnswered ? 'completed' : 'active',
      overallFeedback,
      updatedAt: serverTimestamp(),
    });

    return {
      session: {
        ...session,
        questions: updatedQuestions,
        status: allAnswered ? 'completed' : 'active',
        overallFeedback,
        createdAt: toIso(session.createdAt),
        updatedAt: new Date().toISOString(),
      },
      feedback: aiRes.feedback,
      fairUse: aiRes.fairUse,
    } as T;
  }

  const interviewFollowMatch = pathname.match(/^\/api\/career\/interviews\/(\d+)\/followup$/);
  if (interviewFollowMatch && method === 'POST') {
    const sessionId = Number(interviewFollowMatch[1]);
    const ref = doc(db, 'aiInterviewSessions', String(sessionId));
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerUid !== uid) {
      throw apiError('Practice interview session not found', 404);
    }
    const session = snap.data();
    const questions = Array.isArray(session.questions) ? session.questions : [];
    const qItem = questions.find((q: { id: string }) => q.id === String(body.questionId));
    if (!qItem || !qItem.followUpQuestion) {
      throw apiError('Follow-up prompt not found for this question', 404);
    }

    const aiRes = await serverFetch<{
      feedback: { updatedScore: number; followUpFeedback: string };
      fairUse: FairUseQuota;
    }>(
      '/api/career/interviews/followup-ai',
      fbUser,
      {
        method: 'POST',
        body: JSON.stringify({
          targetRole: session.targetRole,
          experienceLevel: session.experienceLevel,
          originalQuestion: qItem.question,
          originalAnswer: String(qItem.answer || ''),
          followUpQuestion: qItem.followUpQuestion,
          followUpAnswer: String(body.followUpAnswer || '').trim(),
        }),
      },
      sessionKey
    );

    const updatedQuestions = questions.map((q: Record<string, unknown>) =>
      q.id === String(body.questionId)
        ? {
            ...q,
            score: aiRes.feedback.updatedScore,
            followUpAnswer: String(body.followUpAnswer || '').trim(),
            followUpFeedback: aiRes.feedback.followUpFeedback,
          }
        : q
    );

    await updateDoc(ref, {
      questions: updatedQuestions,
      updatedAt: serverTimestamp(),
    });

    return {
      session: {
        ...session,
        questions: updatedQuestions,
        createdAt: toIso(session.createdAt),
        updatedAt: new Date().toISOString(),
      },
      feedback: aiRes.feedback,
      fairUse: aiRes.fairUse,
    } as T;
  }

  // =========================================================================
  // ORGANIZATIONS & EMPLOYER WORKSPACE
  // =========================================================================
  if (pathname === '/api/organizations' && method === 'GET') {
    const qStr = (url.searchParams.get('q') || '').trim().toLowerCase();
    const orgsSnap = await getDocs(
      query(collection(db, 'organizations'), where('status', '==', 'active'), limit(40))
    );
    const results = await Promise.all(
      orgsSnap.docs
        .map((d) => d.data())
        .filter((o) => {
          if (!qStr) return true;
          return `${o.name} ${o.industry} ${o.location} ${o.country}`.toLowerCase().includes(qStr);
        })
        .map(async (o) => {
          let memberRole: OrganizationSummary['memberRole'] = null;
          if (Array.isArray(o.memberUids) && o.memberUids.includes(uid)) {
            const mSnap = await getDoc(doc(db, 'orgMembers', `${o.id}__${uid}`)).catch(() => null);
            if (mSnap?.exists() && mSnap.data().status === 'active') {
              memberRole = (mSnap.data().role as OrganizationSummary['memberRole']) || 'viewer';
            }
          }
          return {
            id: Number(o.id),
            name: String(o.name),
            slug: String(o.slug),
            industry: String(o.industry || ''),
            location: String(o.location || ''),
            country: String(o.country || ''),
            website: String(o.website || ''),
            description: String(o.description || ''),
            logoUrl: String(o.logoUrl || ''),
            coverUrl: String(o.coverUrl || ''),
            size: String(o.size || ''),
            verified: Boolean(o.verified),
            verificationStatus: String(o.verificationStatus || 'pending'),
            status: String(o.status || 'active'),
            memberRole,
          };
        })
    );
    return { organizations: results } as T;
  }

  if (pathname === '/api/organizations' && method === 'POST') {
    const name = String(body.name || '').trim();
    if (name.length < 2) throw apiError('Organization name must be at least 2 characters');
    const orgId = nextNumericId();
    const orgDocId = String(orgId);
    const slugBase = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50);
    const slug = `${slugBase || 'org'}-${Date.now().toString(36)}`;

    const orgDoc = {
      id: orgId,
      name: name.slice(0, 160),
      slug: slug.slice(0, 180),
      industry: String(body.industry || 'Technology').trim().slice(0, 120),
      location: String(body.location || 'Mbabane').trim().slice(0, 120),
      country: String(body.country || 'Eswatini').trim().slice(0, 120),
      website: String(body.website || '').trim().slice(0, 400),
      description: String(body.description || '').trim().slice(0, 4000),
      logoUrl: '',
      coverUrl: '',
      size: String(body.size || '11-50 employees').trim().slice(0, 80),
      verified: false,
      verificationStatus: 'pending',
      status: 'active',
      createdByUid: uid,
      createdById: userId,
      memberUids: [uid],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'organizations', orgDocId), orgDoc);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `organizations/${orgDocId}`);
    }

    const myProf = (await resolveProfileSnapshot(uid)) || {};
    const memberId = nextNumericId();
    await setDoc(doc(db, 'orgMembers', `${orgDocId}__${uid}`), {
      id: memberId,
      organizationId: orgId,
      organizationDocId: orgDocId,
      orgCreatorUid: uid,
      userId,
      uid,
      fullName: String(myProf.fullName || myName).slice(0, 120),
      headline: String(myProf.headline || '').slice(0, 220),
      role: 'owner',
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return {
      organization: {
        ...orgDoc,
        memberRole: 'owner',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    } as T;
  }

  const orgPatchMatch = pathname.match(/^\/api\/organizations\/(\d+)$/);
  if (orgPatchMatch && method === 'PATCH') {
    const orgId = Number(orgPatchMatch[1]);
    const ref = doc(db, 'organizations', String(orgId));
    const snap = await getDoc(ref);
    if (!snap.exists()) throw apiError('Organization not found', 404);
    const o = snap.data();

    await updateDoc(ref, {
      name: typeof body.name === 'string' ? body.name.trim().slice(0, 160) : o.name,
      industry: typeof body.industry === 'string' ? body.industry.trim().slice(0, 120) : o.industry,
      location: typeof body.location === 'string' ? body.location.trim().slice(0, 120) : o.location,
      country: typeof body.country === 'string' ? body.country.trim().slice(0, 120) : o.country,
      website: typeof body.website === 'string' ? body.website.trim().slice(0, 400) : o.website,
      description:
        typeof body.description === 'string' ? body.description.trim().slice(0, 4000) : o.description,
      size: typeof body.size === 'string' ? body.size.trim().slice(0, 80) : o.size,
      updatedAt: serverTimestamp(),
    });
    return { organization: { ...o, ...body, id: orgId } } as T;
  }

  const orgVerifyMatch = pathname.match(/^\/api\/organizations\/(\d+)\/verify-request$/);
  if (orgVerifyMatch && method === 'POST') {
    const orgId = Number(orgVerifyMatch[1]);
    const ref = doc(db, 'organizations', String(orgId));
    const snap = await getDoc(ref);
    if (!snap.exists()) throw apiError('Organization not found', 404);
    await updateDoc(ref, { verificationStatus: 'pending', updatedAt: serverTimestamp() });
    return { organization: { ...snap.data(), verificationStatus: 'pending' } } as T;
  }

  const orgVerificationReviewMatch = pathname.match(/^\/api\/organizations\/(\d+)\/verification$/);
  if (orgVerificationReviewMatch && method === 'PATCH') {
    if (!isAdminUser) throw apiError('Insufficient platform permissions', 403);
    const orgId = Number(orgVerificationReviewMatch[1]);
    const nextStatus = String(body.verificationStatus || '');
    if (nextStatus !== 'verified' && nextStatus !== 'rejected' && nextStatus !== 'pending') {
      throw apiError('Invalid verification status', 400);
    }
    const ref = doc(db, 'organizations', String(orgId));
    const snap = await getDoc(ref);
    if (!snap.exists()) throw apiError('Organization not found', 404);
    await updateDoc(ref, {
      verified: nextStatus === 'verified',
      verificationStatus: nextStatus,
      updatedAt: serverTimestamp(),
    });
    return {
      organization: {
        ...snap.data(),
        verified: nextStatus === 'verified',
        verificationStatus: nextStatus,
      },
    } as T;
  }

  const orgMembersMatch = pathname.match(/^\/api\/organizations\/(\d+)\/members$/);
  if (orgMembersMatch && method === 'GET') {
    const orgId = Number(orgMembersMatch[1]);
    const orgSnap = await getDoc(doc(db, 'organizations', String(orgId)));
    if (!orgSnap.exists()) throw apiError('Organization not found', 404);
    const memberUids: string[] = Array.isArray(orgSnap.data().memberUids)
      ? orgSnap.data().memberUids.map(String)
      : [];

    const memberSnaps = await Promise.all(
      memberUids.map((mUid: string) =>
        getDoc(doc(db, 'orgMembers', `${orgId}__${mUid}`)).catch(() => null)
      )
    );
    const members = memberSnaps
      .map((s) => (s && s.exists() ? s.data() : null))
      .filter((m): m is Record<string, unknown> =>
        Boolean(m && (m.status === 'active' || m.status === 'suspended'))
      )
      .map((m) => ({
        id: Number(m.id),
        organizationId: Number(m.organizationId),
        userId: Number(m.userId),
        fullName: String(m.fullName || 'Member'),
        email: '',
        headline: String(m.headline || ''),
        role: String(m.role),
        status: String(m.status),
        createdAt: toIso(m.createdAt),
      }));

    return { members } as T;
  }

  if (orgMembersMatch && method === 'POST') {
    const orgId = Number(orgMembersMatch[1]);
    const orgDocId = String(orgId);
    const orgSnap = await getDoc(doc(db, 'organizations', orgDocId));
    if (!orgSnap.exists()) throw apiError('Organization not found', 404);
    const org = orgSnap.data();

    const targetEmail = String(body.email || '').trim().toLowerCase();
    const role = String(body.role || 'recruiter');
    if (!targetEmail.includes('@')) throw apiError('Valid email required');

    const emailHash = await sha256EmailHash(targetEmail);
    const lookupSnap = await getDoc(doc(db, 'emailLookup', emailHash));
    if (!lookupSnap.exists()) {
      throw apiError('No registered ResuMind user found with that email', 404);
    }
    const target = lookupSnap.data();
    const targetUid = String(target.uid);
    const targetUserId = Number(target.userId);
    const targetName = String(target.fullName || 'Member');
    const targetProf = await resolveProfileSnapshot(targetUid);

    const memberRef = doc(db, 'orgMembers', `${orgDocId}__${targetUid}`);
    const existingMember = await getDoc(memberRef);
    if (existingMember.exists() && existingMember.data().role === 'owner') {
      throw apiError('Cannot reassign organization owner role', 400);
    }

    const memberUids = Array.from(
      new Set([...(Array.isArray(org.memberUids) ? org.memberUids.map(String) : []), targetUid])
    );
    await updateDoc(doc(db, 'organizations', orgDocId), {
      memberUids,
      updatedAt: serverTimestamp(),
    });

    const memberId = existingMember.exists() ? Number(existingMember.data().id) : nextNumericId();
    if (existingMember.exists()) {
      await updateDoc(memberRef, {
        role,
        status: 'active',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(memberRef, {
        id: memberId,
        organizationId: orgId,
        organizationDocId: orgDocId,
        orgCreatorUid: String(org.createdByUid),
        userId: targetUserId,
        uid: targetUid,
        fullName: targetName.slice(0, 120),
        headline: String(targetProf?.headline || '').slice(0, 220),
        role,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await createFirestoreNotification({
      recipientId: targetUserId,
      recipientUid: targetUid,
      actorId: userId,
      actorUid: uid,
      type: 'organization_invite',
      title: `You were added as ${role.replace('_', ' ')} to ${org.name}`,
      linkTab: 'employers',
      entityId: orgId,
    });

    return {
      member: {
        id: memberId,
        organizationId: orgId,
        userId: targetUserId,
        fullName: targetName,
        role,
        status: 'active',
      },
    } as T;
  }

  const orgMemberItemMatch = pathname.match(/^\/api\/organizations\/(\d+)\/members\/(\d+)$/);
  if (orgMemberItemMatch && (method === 'PATCH' || method === 'DELETE')) {
    const orgId = Number(orgMemberItemMatch[1]);
    const memberId = Number(orgMemberItemMatch[2]);
    const orgSnap = await getDoc(doc(db, 'organizations', String(orgId)));
    if (!orgSnap.exists()) throw apiError('Organization not found', 404);
    const org = orgSnap.data();
    const memberUids = Array.isArray(org.memberUids) ? org.memberUids.map(String) : [];

    const snaps = await Promise.all(
      memberUids.map((mUid) => getDoc(doc(db, 'orgMembers', `${orgId}__${mUid}`)).catch(() => null))
    );
    const targetSnap = snaps.find((s) => s?.exists() && Number(s.data().id) === memberId);
    if (!targetSnap || !targetSnap.exists()) throw apiError('Team member not found', 404);
    const mData = targetSnap.data();
    if (mData.role === 'owner') {
      throw apiError('Cannot modify or remove organization owner', 400);
    }

    if (method === 'DELETE') {
      await updateDoc(targetSnap.ref, { status: 'removed', updatedAt: serverTimestamp() });
      return { removed: true } as T;
    }

    await updateDoc(targetSnap.ref, {
      role: typeof body.role === 'string' ? body.role : mData.role,
      status: typeof body.status === 'string' ? body.status : mData.status,
      updatedAt: serverTimestamp(),
    });
    return { member: { ...mData, ...body } } as T;
  }

  const orgJobsMatch = pathname.match(/^\/api\/organizations\/(\d+)\/jobs$/);
  if (orgJobsMatch && method === 'GET') {
    const orgId = Number(orgJobsMatch[1]);
    const [pubSnap, myPostedSnap, appsSnap] = await Promise.all([
      getDocs(
        query(collection(db, 'jobs'), where('organizationId', '==', orgId), where('status', '==', 'published'))
      ).catch(() => null),
      getDocs(
        query(collection(db, 'jobs'), where('organizationId', '==', orgId), where('postedByUid', '==', uid))
      ).catch(() => null),
      getDocs(
        query(collection(db, 'jobApplications'), where('organizationId', '==', orgId), where('orgCreatorUid', '==', uid))
      ).catch(() => null),
    ]);

    const appCounts = new Map<number, number>();
    appsSnap?.docs.forEach((d) => {
      const jid = Number(d.data().jobId);
      appCounts.set(jid, (appCounts.get(jid) ?? 0) + 1);
    });

    const jobMap = new Map<number, Record<string, unknown>>();
    for (const snap of [pubSnap, myPostedSnap]) {
      snap?.docs.forEach((d) => {
        const j = d.data();
        jobMap.set(Number(j.id), j);
      });
    }

    const jobsList = Array.from(jobMap.values())
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
      .map((j) => ({
        ...j,
        id: Number(j.id),
        organizationId: Number(j.organizationId),
        createdAt: toIso(j.createdAt),
        updatedAt: toIso(j.updatedAt),
        applicantCount: appCounts.get(Number(j.id)) ?? 0,
      }));

    return { jobs: jobsList } as T;
  }

  if (orgJobsMatch && method === 'POST') {
    const orgId = Number(orgJobsMatch[1]);
    const orgDocId = String(orgId);
    const orgSnap = await getDoc(doc(db, 'organizations', orgDocId));
    if (!orgSnap.exists() || orgSnap.data().status === 'suspended') {
      throw apiError('Organization not found or suspended', 403);
    }

    const id = nextNumericId();
    const jobDoc = {
      id,
      organizationId: orgId,
      organizationDocId: orgDocId,
      postedByUid: uid,
      postedById: userId,
      title: String(body.title || '').trim().slice(0, 160),
      department: String(body.department || 'General').trim().slice(0, 120),
      description: String(body.description || '').trim().slice(0, 12000),
      requirements: String(body.requirements || '').trim().slice(0, 8000),
      location: String(body.location || 'Mbabane').trim().slice(0, 120),
      country: String(body.country || 'Eswatini').trim().slice(0, 120),
      workArrangement: String(body.workArrangement || 'hybrid'),
      employmentType: String(body.employmentType || 'full-time'),
      experienceLevel: String(body.experienceLevel || 'mid'),
      salaryRange: String(body.salaryRange || '').slice(0, 120),
      status: String(body.status || 'published'),
      expiresAt: body.expiresAt ? String(body.expiresAt).slice(0, 64) : null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'jobs', String(id)), jobDoc);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `jobs/${id}`);
    }

    return {
      job: {
        ...jobDoc,
        applicantCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    } as T;
  }

  const orgJobPatchMatch = pathname.match(/^\/api\/organizations\/(\d+)\/jobs\/(\d+)$/);
  if (orgJobPatchMatch && method === 'PATCH') {
    const orgId = Number(orgJobPatchMatch[1]);
    const jobId = Number(orgJobPatchMatch[2]);
    const ref = doc(db, 'jobs', String(jobId));
    const snap = await getDoc(ref);
    if (!snap.exists() || Number(snap.data().organizationId) !== orgId) {
      throw apiError('Job not found in this organization', 404);
    }
    const existing = snap.data();

    await updateDoc(ref, {
      title: typeof body.title === 'string' ? body.title.trim().slice(0, 160) : existing.title,
      department:
        typeof body.department === 'string' ? body.department.trim().slice(0, 120) : existing.department,
      description:
        typeof body.description === 'string' ? body.description.trim().slice(0, 12000) : existing.description,
      requirements:
        typeof body.requirements === 'string' ? body.requirements.trim().slice(0, 8000) : existing.requirements,
      location: typeof body.location === 'string' ? body.location.trim().slice(0, 120) : existing.location,
      country: typeof body.country === 'string' ? body.country.trim().slice(0, 120) : existing.country,
      workArrangement:
        typeof body.workArrangement === 'string' ? body.workArrangement : existing.workArrangement,
      employmentType:
        typeof body.employmentType === 'string' ? body.employmentType : existing.employmentType,
      experienceLevel:
        typeof body.experienceLevel === 'string' ? body.experienceLevel : existing.experienceLevel,
      salaryRange:
        typeof body.salaryRange === 'string' ? body.salaryRange.slice(0, 120) : existing.salaryRange,
      status: typeof body.status === 'string' ? body.status : existing.status,
      expiresAt: body.expiresAt !== undefined ? (body.expiresAt ? String(body.expiresAt).slice(0, 64) : null) : existing.expiresAt ?? null,
      updatedAt: serverTimestamp(),
    });

    return { job: { ...existing, ...body, id: jobId } } as T;
  }

  const orgAppsMatch = pathname.match(/^\/api\/organizations\/(\d+)\/applications$/);
  if (orgAppsMatch && method === 'GET') {
    const orgId = Number(orgAppsMatch[1]);
    const appsSnap = await getDocs(
      isAdminUser
        ? query(collection(db, 'jobApplications'), where('organizationId', '==', orgId))
        : query(
            collection(db, 'jobApplications'),
            where('organizationId', '==', orgId),
            where('orgCreatorUid', '==', uid)
          )
    ).catch(() => null);

    const rows = (appsSnap?.docs || [])
      .map((d) => d.data())
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));

    const results = await Promise.all(
      rows.map(async (a) => {
        const [jobSnap, profSnap] = await Promise.all([
          getDoc(doc(db, 'jobs', String(a.jobId))).catch(() => null),
          resolveProfileSnapshot(String(a.applicantUid)),
        ]);
        const j = jobSnap?.exists() ? jobSnap.data() : { title: 'Vacancy', description: '', requirements: '' };

        return {
          id: Number(a.id),
          jobId: Number(a.jobId),
          applicantId: Number(a.applicantId),
          cvDocumentId: a.cvDocumentId ?? null,
          coverLetter: String(a.coverLetter || ''),
          stage: String(a.stage),
          employerNotes: String(a.employerNotes || ''),
          createdAt: toIso(a.createdAt),
          updatedAt: toIso(a.updatedAt),
          jobTitle: String(j.title || 'Vacancy'),
          jobDescription: String(j.description || ''),
          jobRequirements: String(j.requirements || ''),
          applicant: {
            id: Number(a.applicantId),
            fullName: String(a.applicantName || profSnap?.fullName || 'Applicant'),
            email: '',
          },
          profile: {
            headline: String(profSnap?.headline || a.applicantHeadline || ''),
            location: String(profSnap?.location || ''),
            country: String(profSnap?.country || ''),
            skills: Array.isArray(profSnap?.skills) ? profSnap!.skills : [],
            avatarUrl: String(profSnap?.avatarUrl || ''),
          },
          cvDocument: a.cvDocumentId
            ? {
                id: Number(a.cvDocumentId),
                title: String(a.cvTitle || 'Submitted CV'),
                fileName: `${String(a.applicantName || 'Candidate').replace(/[^a-zA-Z0-9_-]+/g, '_')}_CV.txt`,
                extractedText: String(a.cvExtractedText || ''),
                hasFile: Boolean(a.cvExtractedText),
              }
            : null,
          history: Array.isArray(a.history) ? a.history : [],
        };
      })
    );

    return { applications: results } as T;
  }

  const orgAppStageMatch = pathname.match(/^\/api\/organizations\/(\d+)\/applications\/(\d+)\/stage$/);
  if (orgAppStageMatch && method === 'PATCH') {
    const orgId = Number(orgAppStageMatch[1]);
    const appId = Number(orgAppStageMatch[2]);
    const ref = doc(db, 'jobApplications', String(appId));
    const snap = await getDoc(ref);
    if (!snap.exists() || Number(snap.data().organizationId) !== orgId) {
      throw apiError('Application not found for this organization', 404);
    }
    const app = snap.data();
    const prevStage = String(app.stage);
    const nextStage = String(body.stage || prevStage);
    const nextHistory =
      prevStage !== nextStage || body.note
        ? [
            ...(Array.isArray(app.history) ? app.history : []),
            {
              id: nextNumericId(),
              fromStage: prevStage,
              toStage: nextStage,
              note: String(body.note || ''),
              createdAt: new Date().toISOString(),
            },
          ]
        : Array.isArray(app.history)
          ? app.history
          : [];

    await updateDoc(ref, {
      stage: nextStage,
      employerNotes:
        body.employerNotes !== undefined
          ? String(body.employerNotes).slice(0, 4000)
          : String(app.employerNotes || ''),
      history: nextHistory,
      updatedAt: serverTimestamp(),
    });

    if (prevStage !== nextStage) {
      const jobSnap = await getDoc(doc(db, 'jobs', String(app.jobId))).catch(() => null);
      const jobTitle = jobSnap?.exists() ? String(jobSnap.data().title) : 'your application';
      await createFirestoreNotification({
        recipientId: Number(app.applicantId),
        recipientUid: String(app.applicantUid),
        actorId: userId,
        actorUid: uid,
        type: 'application_stage',
        title: `Application update: ${jobTitle}`,
        body: `Your application moved to "${nextStage}" stage.`,
        linkTab: 'jobs',
        entityId: Number(app.jobId),
      });
    }

    return { application: { ...app, stage: nextStage, history: nextHistory } } as T;
  }

  const orgAppNotesMatch = pathname.match(/^\/api\/organizations\/(\d+)\/applications\/(\d+)\/notes$/);
  if (orgAppNotesMatch && method === 'PATCH') {
    const orgId = Number(orgAppNotesMatch[1]);
    const appId = Number(orgAppNotesMatch[2]);
    const ref = doc(db, 'jobApplications', String(appId));
    const snap = await getDoc(ref);
    if (!snap.exists() || Number(snap.data().organizationId) !== orgId) {
      throw apiError('Application not found for this organization', 404);
    }
    await updateDoc(ref, {
      employerNotes: String(body.employerNotes || '').slice(0, 4000),
      updatedAt: serverTimestamp(),
    });
    return { application: { ...snap.data(), employerNotes: body.employerNotes } } as T;
  }

  const orgTalentMatch = pathname.match(/^\/api\/organizations\/(\d+)\/talent$/);
  if (orgTalentMatch && method === 'GET') {
    const qStr = (url.searchParams.get('q') || '').trim().toLowerCase();
    const locStr = (url.searchParams.get('location') || '').trim().toLowerCase();
    const skillStr = (url.searchParams.get('skill') || '').trim().toLowerCase();
    const openOnly = url.searchParams.get('openToWork') === 'true';
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const limitNum = Math.min(25, Math.max(1, Number(url.searchParams.get('limit')) || 10));

    const snap = await getDocs(
      query(collection(db, 'profiles'), where('visibility', '==', 'public'), limit(120))
    );
    const filtered = snap.docs
      .map((d) => mapProfileDoc(d.data()))
      .filter((r) => {
        if (openOnly && !r.openToWork) return false;
        if (qStr) {
          const hay = `${r.fullName} ${r.headline} ${r.about} ${(r.skills || []).join(' ')}`.toLowerCase();
          if (!hay.includes(qStr)) return false;
        }
        if (locStr && !`${r.location} ${r.country}`.toLowerCase().includes(locStr)) return false;
        if (skillStr && !(r.skills || []).some((s) => s.toLowerCase().includes(skillStr))) return false;
        return true;
      });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limitNum));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * limitNum;

    return {
      candidates: filtered.slice(start, start + limitNum),
      total,
      page: safePage,
      totalPages,
    } as T;
  }

  const orgTalentInviteMatch = pathname.match(/^\/api\/organizations\/(\d+)\/talent\/(\d+)\/invite$/);
  if (orgTalentInviteMatch && method === 'POST') {
    const orgId = Number(orgTalentInviteMatch[1]);
    const candidateId = Number(orgTalentInviteMatch[2]);
    const jobId = Number(body.jobId);
    const [orgSnap, jobSnap] = await Promise.all([
      getDoc(doc(db, 'organizations', String(orgId))),
      getDoc(doc(db, 'jobs', String(jobId))),
    ]);
    if (!jobSnap.exists() || jobSnap.data().status !== 'published') {
      throw apiError('Select a published vacancy from this organization', 404);
    }
    const candidateUid = await resolveUidByNumericId(candidateId);
    if (!candidateUid) throw apiError('Candidate profile is not open for discovery', 404);

    const orgName = orgSnap.exists() ? String(orgSnap.data().name) : 'An employer on ResuMind';
    await createFirestoreNotification({
      recipientId: candidateId,
      recipientUid: candidateUid,
      actorId: userId,
      actorUid: uid,
      type: 'job_invitation',
      title: `Invitation to apply: ${jobSnap.data().title}`,
      body:
        (typeof body.message === 'string' && body.message.trim()) ||
        `${orgName} invited you to review and apply for "${jobSnap.data().title}".`,
      linkTab: 'jobs',
      entityId: jobId,
    });
    return { invited: true } as T;
  }

  const orgPoolsMatch = pathname.match(/^\/api\/organizations\/(\d+)\/talent-pools$/);
  if (orgPoolsMatch && method === 'GET') {
    const orgId = Number(orgPoolsMatch[1]);
    const [poolsSnap, poolMembersSnap] = await Promise.all([
      getDocs(
        isAdminUser
          ? query(collection(db, 'talentPools'), where('organizationId', '==', orgId))
          : query(
              collection(db, 'talentPools'),
              where('organizationId', '==', orgId),
              where('orgCreatorUid', '==', uid)
            )
      ).catch(() => null),
      getDocs(
        isAdminUser
          ? query(collection(db, 'talentPoolMembers'), where('organizationId', '==', orgId))
          : query(
              collection(db, 'talentPoolMembers'),
              where('organizationId', '==', orgId),
              where('orgCreatorUid', '==', uid)
            )
      ).catch(() => null),
    ]);

    const memberRows = poolMembersSnap?.docs.map((d) => d.data()) || [];
    const hydratedMembers = await Promise.all(
      memberRows.map(async (m) => {
        const p = await resolveProfileSnapshot(String(m.userUid));
        return {
          id: Number(m.id),
          poolId: Number(m.poolId),
          userId: Number(m.userId),
          fullName: String(p?.fullName || `Candidate #${m.userId}`),
          headline: String(p?.headline || ''),
          location: String(p?.location || ''),
          skills: Array.isArray(p?.skills) ? p!.skills : [],
          notes: String(m.notes || ''),
        };
      })
    );

    const pools = (poolsSnap?.docs || [])
      .map((d) => d.data())
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
      .map((p) => ({
        ...p,
        id: Number(p.id),
        createdAt: toIso(p.createdAt),
        members: hydratedMembers.filter((m) => m.poolId === Number(p.id)),
      }));

    return { pools } as T;
  }

  if (orgPoolsMatch && method === 'POST') {
    const orgId = Number(orgPoolsMatch[1]);
    const orgDocId = String(orgId);
    const orgSnap = await getDoc(doc(db, 'organizations', orgDocId));
    if (!orgSnap.exists()) throw apiError('Organization not found', 404);
    const id = nextNumericId();
    const poolDoc = {
      id,
      organizationId: orgId,
      organizationDocId: orgDocId,
      orgCreatorUid: String(orgSnap.data().createdByUid),
      name: String(body.name || '').trim().slice(0, 120),
      description: String(body.description || '').trim().slice(0, 1000),
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'talentPools', String(id)), poolDoc);
    return { pool: { ...poolDoc, createdAt: new Date().toISOString(), members: [] } } as T;
  }

  const orgPoolMembersMatch = pathname.match(/^\/api\/organizations\/(\d+)\/talent-pools\/(\d+)\/members$/);
  if (orgPoolMembersMatch && method === 'POST') {
    const orgId = Number(orgPoolMembersMatch[1]);
    const poolId = Number(orgPoolMembersMatch[2]);
    const poolSnap = await getDoc(doc(db, 'talentPools', String(poolId)));
    if (!poolSnap.exists() || Number(poolSnap.data().organizationId) !== orgId) {
      throw apiError('Talent pool not found', 404);
    }
    const targetUserId = Number(body.userId);
    const targetUid = await resolveUidByNumericId(targetUserId);
    if (!targetUid) throw apiError('Candidate not found', 404);
    const id = nextNumericId();
    const memberDoc = {
      id,
      poolId,
      poolDocId: String(poolId),
      organizationId: orgId,
      organizationDocId: String(orgId),
      orgCreatorUid: String(poolSnap.data().orgCreatorUid),
      userId: targetUserId,
      userUid: targetUid,
      notes: String(body.notes || '').trim().slice(0, 1000),
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'talentPoolMembers', String(id)), memberDoc);
    return { member: { ...memberDoc, createdAt: new Date().toISOString() } } as T;
  }

  const orgPoolMemberDelMatch = pathname.match(
    /^\/api\/organizations\/(\d+)\/talent-pools\/(\d+)\/members\/(\d+)$/
  );
  if (orgPoolMemberDelMatch && method === 'DELETE') {
    await deleteDoc(doc(db, 'talentPoolMembers', String(Number(orgPoolMemberDelMatch[3]))));
    return { removed: true } as T;
  }

  const orgInterviewsMatch = pathname.match(/^\/api\/organizations\/(\d+)\/interviews$/);
  if (orgInterviewsMatch && method === 'GET') {
    const orgId = Number(orgInterviewsMatch[1]);
    const snap = await getDocs(
      isAdminUser
        ? query(collection(db, 'interviews'), where('organizationId', '==', orgId))
        : query(
            collection(db, 'interviews'),
            where('organizationId', '==', orgId),
            where('orgCreatorUid', '==', uid)
          )
    ).catch(() => null);

    const rows = (snap?.docs || [])
      .map((d) => d.data())
      .sort((a, b) => toMs(b.scheduledAt) - toMs(a.scheduledAt));

    const interviews = await Promise.all(
      rows.map(async (iv) => {
        const appSnap = await getDoc(doc(db, 'jobApplications', String(iv.applicationId))).catch(() => null);
        const app = appSnap?.exists() ? appSnap.data() : null;
        const jobSnap = app ? await getDoc(doc(db, 'jobs', String(app.jobId))).catch(() => null) : null;
        return {
          ...iv,
          id: Number(iv.id),
          createdAt: toIso(iv.createdAt),
          updatedAt: toIso(iv.updatedAt),
          jobTitle: jobSnap?.exists() ? String(jobSnap.data().title) : 'Vacancy',
          candidateName: app ? String(app.applicantName) : 'Candidate',
          candidateId: Number(iv.applicantId),
        };
      })
    );

    return { interviews } as T;
  }

  if (orgInterviewsMatch && method === 'POST') {
    const orgId = Number(orgInterviewsMatch[1]);
    const appId = Number(body.applicationId);
    const appSnap = await getDoc(doc(db, 'jobApplications', String(appId)));
    if (!appSnap.exists() || Number(appSnap.data().organizationId) !== orgId) {
      throw apiError('Application not found for this organization', 404);
    }
    const app = appSnap.data();
    const jobSnap = await getDoc(doc(db, 'jobs', String(app.jobId))).catch(() => null);
    const jobTitle = jobSnap?.exists() ? String(jobSnap.data().title) : 'Role';

    const scheduledAtStr = String(body.scheduledAt || '');
    const dt = new Date(scheduledAtStr);
    if (Number.isNaN(dt.getTime())) throw apiError('Invalid interview date/time');

    const id = nextNumericId();
    const ivDoc = {
      id,
      organizationId: orgId,
      organizationDocId: String(orgId),
      applicationId: appId,
      applicationDocId: String(appId),
      applicantId: Number(app.applicantId),
      applicantUid: String(app.applicantUid),
      orgCreatorUid: String(app.orgCreatorUid),
      scheduledByUid: uid,
      interviewType: String(body.interviewType || 'video'),
      scheduledAt: dt.toISOString(),
      locationOrLink: String(body.locationOrLink || '').trim().slice(0, 500),
      notes: String(body.notes || '').trim().slice(0, 2000),
      status: 'scheduled',
      feedback: '',
      outcome: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'interviews', String(id)), ivDoc);

    if (['submitted', 'screening', 'shortlisted'].includes(String(app.stage))) {
      const nextHistory = [
        ...(Array.isArray(app.history) ? app.history : []),
        {
          id: nextNumericId(),
          fromStage: String(app.stage),
          toStage: 'interview',
          note: `Interview scheduled (${ivDoc.interviewType})`,
          createdAt: new Date().toISOString(),
        },
      ];
      await updateDoc(appSnap.ref, {
        stage: 'interview',
        history: nextHistory,
        updatedAt: serverTimestamp(),
      });
    }

    await createFirestoreNotification({
      recipientId: Number(app.applicantId),
      recipientUid: String(app.applicantUid),
      actorId: userId,
      actorUid: uid,
      type: 'interview_scheduled',
      title: `Interview invitation: ${jobTitle}`,
      body: `Scheduled for ${dt.toLocaleString()} (${ivDoc.interviewType.replace('_', ' ')}).`,
      linkTab: 'jobs',
      entityId: Number(app.jobId),
    });

    return { interview: { ...ivDoc, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } } as T;
  }

  const orgInterviewPatchMatch = pathname.match(/^\/api\/organizations\/(\d+)\/interviews\/(\d+)$/);
  if (orgInterviewPatchMatch && method === 'PATCH') {
    const orgId = Number(orgInterviewPatchMatch[1]);
    const interviewId = Number(orgInterviewPatchMatch[2]);
    const ref = doc(db, 'interviews', String(interviewId));
    const snap = await getDoc(ref);
    if (!snap.exists() || Number(snap.data().organizationId) !== orgId) {
      throw apiError('Interview not found', 404);
    }
    const existing = snap.data();

    await updateDoc(ref, {
      status: typeof body.status === 'string' ? body.status : existing.status,
      feedback: typeof body.feedback === 'string' ? body.feedback.slice(0, 3000) : existing.feedback,
      outcome: typeof body.outcome === 'string' ? body.outcome : existing.outcome,
      scheduledAt: typeof body.scheduledAt === 'string' ? new Date(body.scheduledAt).toISOString() : existing.scheduledAt,
      locationOrLink:
        typeof body.locationOrLink === 'string' ? body.locationOrLink.slice(0, 500) : existing.locationOrLink,
      notes: typeof body.notes === 'string' ? body.notes.slice(0, 2000) : existing.notes,
      updatedAt: serverTimestamp(),
    });

    return { interview: { ...existing, ...body, id: interviewId } } as T;
  }

  // Employer AI Recruitment Helpers -> load context from Firestore, call Express Gemini endpoint
  const orgAiMatchCandidate = pathname.match(/^\/api\/organizations\/(\d+)\/ai\/match-candidate$/);
  if (orgAiMatchCandidate && method === 'POST') {
    const appId = Number(body.applicationId);
    const appSnap = await getDoc(doc(db, 'jobApplications', String(appId)));
    if (!appSnap.exists()) throw apiError('Application not found', 404);
    const app = appSnap.data();
    const [jobSnap, profSnap] = await Promise.all([
      getDoc(doc(db, 'jobs', String(app.jobId))).catch(() => null),
      resolveProfileSnapshot(String(app.applicantUid)),
    ]);
    const job = jobSnap?.exists() ? jobSnap.data() : { title: 'Role', description: '', requirements: '' };

    return serverFetch<T>(
      pathname,
      fbUser,
      {
        method: 'POST',
        body: JSON.stringify({
          applicationId: appId,
          jobTitle: String(job.title || 'Role'),
          jobDescription: String(job.description || ''),
          jobRequirements: String(job.requirements || ''),
          candidateHeadline: String(profSnap?.headline || app.applicantHeadline || ''),
          candidateSkills: Array.isArray(profSnap?.skills) ? profSnap!.skills : [],
          cvText: String(app.cvExtractedText || ''),
        }),
      },
      sessionKey
    );
  }

  const orgAiQuestions = pathname.match(/^\/api\/organizations\/(\d+)\/ai\/interview-questions$/);
  if (orgAiQuestions && method === 'POST') {
    const appId = Number(body.applicationId);
    const appSnap = await getDoc(doc(db, 'jobApplications', String(appId)));
    if (!appSnap.exists()) throw apiError('Application not found', 404);
    const app = appSnap.data();
    const [jobSnap, profSnap] = await Promise.all([
      getDoc(doc(db, 'jobs', String(app.jobId))).catch(() => null),
      resolveProfileSnapshot(String(app.applicantUid)),
    ]);
    const job = jobSnap?.exists() ? jobSnap.data() : { title: 'Role', experienceLevel: 'mid', requirements: '' };
    const skills = Array.isArray(profSnap?.skills) ? profSnap!.skills.join(', ') : '';

    return serverFetch<T>(
      pathname,
      fbUser,
      {
        method: 'POST',
        body: JSON.stringify({
          applicationId: appId,
          targetRole: String(job.title || 'Role'),
          experienceLevel: String(job.experienceLevel || 'mid'),
          background: `Headline: ${profSnap?.headline || app.applicantHeadline || ''}\nSkills: ${skills}\nRequirements: ${job.requirements || ''}`,
        }),
      },
      sessionKey
    );
  }

  const orgAiJobDraft = pathname.match(/^\/api\/organizations\/(\d+)\/ai\/job-draft$/);
  if (orgAiJobDraft && method === 'POST') {
    return serverFetch<T>(rawPath, fbUser, options, sessionKey);
  }

  const orgAnalyticsMatch = pathname.match(/^\/api\/organizations\/(\d+)\/analytics$/);
  if (orgAnalyticsMatch && method === 'GET') {
    const orgId = Number(orgAnalyticsMatch[1]);
    const range = url.searchParams.get('range') || 'all';
    const filterJobId = url.searchParams.get('jobId') ? Number(url.searchParams.get('jobId')) : null;
    const filterDepartment = (url.searchParams.get('department') || '').trim();
    const sinceMs =
      range === '7d'
        ? Date.now() - 7 * 86400_000
        : range === '30d'
          ? Date.now() - 30 * 86400_000
          : range === '90d'
            ? Date.now() - 90 * 86400_000
            : 0;

    const [pubJobsSnap, myJobsSnap, appsSnap, ivSnap, talentSnap] = await Promise.all([
      getDocs(query(collection(db, 'jobs'), where('organizationId', '==', orgId), where('status', '==', 'published'))).catch(() => null),
      getDocs(query(collection(db, 'jobs'), where('organizationId', '==', orgId), where('postedByUid', '==', uid))).catch(() => null),
      getDocs(
        isAdminUser
          ? query(collection(db, 'jobApplications'), where('organizationId', '==', orgId))
          : query(collection(db, 'jobApplications'), where('organizationId', '==', orgId), where('orgCreatorUid', '==', uid))
      ).catch(() => null),
      getDocs(
        isAdminUser
          ? query(collection(db, 'interviews'), where('organizationId', '==', orgId))
          : query(collection(db, 'interviews'), where('organizationId', '==', orgId), where('orgCreatorUid', '==', uid))
      ).catch(() => null),
      getDocs(query(collection(db, 'profiles'), where('visibility', '==', 'public'), where('openToWork', '==', true), limit(6))).catch(() => null),
    ]);

    const jobMap = new Map<number, Record<string, unknown>>();
    for (const snap of [pubJobsSnap, myJobsSnap]) {
      snap?.docs.forEach((d) => jobMap.set(Number(d.data().id), d.data()));
    }
    const matchingJobs = Array.from(jobMap.values()).filter((j) => {
      if (filterJobId && Number(j.id) !== filterJobId) return false;
      if (filterDepartment && String(j.department || '') !== filterDepartment) return false;
      return true;
    });
    const matchingJobIds = new Set(matchingJobs.map((j) => Number(j.id)));

    const filteredApps = (appsSnap?.docs || [])
      .map((d) => d.data())
      .filter((a) => {
        if (!matchingJobIds.has(Number(a.jobId))) return false;
        if (sinceMs && toMs(a.createdAt) < sinceMs) return false;
        return true;
      });
    const filteredAppIds = new Set(filteredApps.map((a) => Number(a.id)));

    const filteredInterviews = (ivSnap?.docs || [])
      .map((d) => d.data())
      .filter((iv) => {
        if ((filterJobId || filterDepartment) && !filteredAppIds.has(Number(iv.applicationId))) return false;
        if (sinceMs && toMs(iv.createdAt) < sinceMs) return false;
        return true;
      });

    const byStage: Record<string, number> = {};
    filteredApps.forEach((a) => {
      const s = String(a.stage);
      byStage[s] = (byStage[s] ?? 0) + 1;
    });

    const byDepartmentMap = new Map<string, { department: string; jobs: number; applicants: number }>();
    matchingJobs.forEach((j) => {
      const dept = String(j.department || 'General');
      const e = byDepartmentMap.get(dept) || { department: dept, jobs: 0, applicants: 0 };
      e.jobs += 1;
      byDepartmentMap.set(dept, e);
    });
    const jobDeptLookup = new Map(matchingJobs.map((j) => [Number(j.id), String(j.department || 'General')]));
    filteredApps.forEach((a) => {
      const dept = jobDeptLookup.get(Number(a.jobId)) || 'General';
      const e = byDepartmentMap.get(dept);
      if (e) e.applicants += 1;
    });

    const appsByJobMap = new Map<number, { total: number; shortlisted: number; hired: number }>();
    filteredApps.forEach((a) => {
      const jid = Number(a.jobId);
      const c = appsByJobMap.get(jid) || { total: 0, shortlisted: 0, hired: 0 };
      c.total += 1;
      if (['shortlisted', 'interview', 'offer', 'hired'].includes(String(a.stage))) c.shortlisted += 1;
      if (a.stage === 'hired') c.hired += 1;
      appsByJobMap.set(jid, c);
    });

    const nowMs = Date.now();
    const totalAppsCount = filteredApps.length;
    const progressedCount = filteredApps.filter((a) =>
      ['shortlisted', 'interview', 'offer', 'hired'].includes(String(a.stage))
    ).length;
    const interviewedCount = filteredApps.filter((a) =>
      ['interview', 'offer', 'hired'].includes(String(a.stage))
    ).length;
    const hiredCount = byStage.hired || 0;

    return {
      totalJobs: matchingJobs.length,
      publishedJobs: matchingJobs.filter((j) => j.status === 'published').length,
      totalApplications: totalAppsCount,
      upcomingInterviews: filteredInterviews.filter(
        (i) => i.status === 'scheduled' && toMs(i.scheduledAt) >= nowMs
      ).length,
      completedInterviews: filteredInterviews.filter((i) => i.status === 'completed').length,
      byStage,
      byDepartment: Array.from(byDepartmentMap.values()),
      byJob: matchingJobs.map((j) => ({
        id: Number(j.id),
        title: String(j.title),
        department: String(j.department || 'General'),
        status: String(j.status),
        totalApplicants: appsByJobMap.get(Number(j.id))?.total ?? 0,
        shortlistedCount: appsByJobMap.get(Number(j.id))?.shortlisted ?? 0,
        hiredCount: appsByJobMap.get(Number(j.id))?.hired ?? 0,
      })),
      conversionRates: {
        shortlistRate: totalAppsCount > 0 ? Math.round((progressedCount / totalAppsCount) * 100) : 0,
        interviewRate: totalAppsCount > 0 ? Math.round((interviewedCount / totalAppsCount) * 100) : 0,
        hireRate: totalAppsCount > 0 ? Math.round((hiredCount / totalAppsCount) * 100) : 0,
      },
      suggestedCandidates: (talentSnap?.docs || []).map((d) => mapProfileDoc(d.data())),
      recentActivity: [],
    } as T;
  }

  // =========================================================================
  // DIRECT MESSAGING & CONVERSATIONS
  // =========================================================================
  if (pathname === '/api/conversations' && method === 'GET') {
    const [convSnap, msgSnap, myProf, blockedUids, acceptedConns] = await Promise.all([
      getDocs(query(collection(db, 'conversations'), where('participantUids', 'array-contains', uid))),
      getDocs(query(collection(db, 'messages'), where('participantUids', 'array-contains', uid))).catch(() => null),
      resolveProfileSnapshot(uid),
      getBlockedPeerUids(uid),
      getAcceptedConnectionPeerUids(uid),
    ]);

    const myReadReceiptsEnabled = myProf?.readReceiptsEnabled !== false;
    const convDocs = convSnap.docs
      .map((d) => d.data())
      .sort((a, b) => toMs(b.updatedAt) - toMs(a.updatedAt));

    const peerUids = Array.from(
      new Set(
        convDocs.map((c) => {
          const pUids = Array.isArray(c.participantUids) ? c.participantUids.map(String) : [];
          return pUids.find((p) => p !== uid) || '';
        })
      )
    ).filter(Boolean);

    const peerProfileMap = new Map<string, Record<string, unknown>>();
    await Promise.all(
      peerUids.map(async (pUid) => {
        const p = await resolveProfileSnapshot(pUid);
        if (p) peerProfileMap.set(pUid, p);
      })
    );

    const msgsByConv = new Map<number, Array<Record<string, unknown>>>();
    msgSnap?.docs.forEach((d) => {
      const m = d.data();
      const cid = Number(m.conversationId);
      const list = msgsByConv.get(cid) || [];
      list.push(m);
      msgsByConv.set(cid, list);
    });

    let totalUnreadMessages = 0;
    const conversations = convDocs
      .filter((c) => {
        const pUids = Array.isArray(c.participantUids) ? c.participantUids.map(String) : [];
        const peerUid = pUids.find((p) => p !== uid) || '';
        return !peerUid || !blockedUids.has(peerUid);
      })
      .map((c) => {
        const cid = Number(c.id);
        const pUids = Array.isArray(c.participantUids) ? c.participantUids.map(String) : [];
        const peerUid = pUids.find((p) => p !== uid) || '';
        const peerProf = peerUid ? peerProfileMap.get(peerUid) : null;
        const acceptedBy = Array.isArray(c.acceptedByUids) ? c.acceptedByUids.map(String) : [];
        const readBy = (c.readBy && typeof c.readBy === 'object' ? c.readBy : {}) as Record<string, string>;
        const myLastReadMs = readBy[uid] ? toMs(readBy[uid]) : 0;
        const peerLastReadIso = readBy[peerUid] || null;

        const convMsgs = (msgsByConv.get(cid) || []).sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
        const lastMsg = convMsgs[0]
          ? {
              id: Number(convMsgs[0].id),
              conversationId: cid,
              senderId: Number(convMsgs[0].senderId),
              content: String(convMsgs[0].content),
              createdAt: toIso(convMsgs[0].createdAt),
            }
          : null;

        const unreadCount = convMsgs.filter(
          (m) => m.senderUid !== uid && toMs(m.createdAt) > myLastReadMs
        ).length;
        totalUnreadMessages += unreadCount;

        const peerReadReceiptsEnabled = peerProf ? peerProf.readReceiptsEnabled !== false : true;
        const canShareReadReceipts = Boolean(myReadReceiptsEnabled && peerReadReceiptsEnabled);

        return {
          id: cid,
          isRequest: !acceptedBy.includes(uid),
          peerAccepted: peerUid ? acceptedBy.includes(peerUid) : true,
          isConnected: peerUid ? acceptedConns.has(peerUid) : false,
          unreadCount,
          updatedAt: toIso(c.updatedAt),
          peer: peerUid
            ? {
                userId: Number(peerProf?.userId || numericIdFromUid(peerUid)),
                fullName: String(peerProf?.fullName || 'Member'),
                headline: String(peerProf?.headline || ''),
                avatarUrl: String(peerProf?.avatarUrl || ''),
                lastReadAt: canShareReadReceipts ? peerLastReadIso : null,
                readReceiptsEnabled: peerReadReceiptsEnabled,
              }
            : null,
          lastMessage: lastMsg,
        };
      });

    return {
      conversations,
      totalUnreadMessages,
      readReceiptsEnabled: myReadReceiptsEnabled,
    } as T;
  }

  if (pathname === '/api/conversations' && method === 'POST') {
    const recipientId = Number(body.recipientId);
    if (!Number.isInteger(recipientId) || recipientId <= 0 || recipientId === userId) {
      throw apiError('Invalid recipientId');
    }
    const recipientUid = await resolveUidByNumericId(recipientId);
    if (!recipientUid) throw apiError('Recipient not found', 404);

    const [blocked, acceptedConns, myConvs] = await Promise.all([
      getBlockedPeerUids(uid),
      getAcceptedConnectionPeerUids(uid),
      getDocs(query(collection(db, 'conversations'), where('participantUids', 'array-contains', uid))),
    ]);
    if (blocked.has(recipientUid)) throw apiError('Messaging is unavailable with this user', 403);
    if (!acceptedConns.has(recipientUid)) {
      throw apiError(
        'You can only message users you are connected with. Send a connection invitation first.',
        403
      );
    }

    const existing = myConvs.docs.find((d) =>
      (d.data().participantUids as string[]).includes(recipientUid)
    );
    if (existing) {
      return { conversationId: Number(existing.data().id), isRequest: false } as T;
    }

    const convId = nextNumericId();
    const nowIso = new Date().toISOString();
    await setDoc(doc(db, 'conversations', String(convId)), {
      id: convId,
      participantUids: [uid, recipientUid],
      participantIds: [userId, recipientId],
      acceptedByUids: [uid, recipientUid],
      isRequest: false,
      readBy: { [uid]: nowIso },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return { conversationId: convId, isRequest: false } as T;
  }

  const convMessagesMatch = pathname.match(/^\/api\/conversations\/(\d+)\/messages$/);
  if (convMessagesMatch && method === 'GET') {
    const convId = Number(convMessagesMatch[1]);
    const beforeId = url.searchParams.get('before') ? Number(url.searchParams.get('before')) : null;
    const limitNum = Math.min(100, Math.max(10, Number(url.searchParams.get('limit')) || 50));

    const convSnap = await getDoc(doc(db, 'conversations', String(convId)));
    if (!convSnap.exists() || !(convSnap.data().participantUids as string[]).includes(uid)) {
      throw apiError('Not authorized to access this conversation', 403);
    }
    const conv = convSnap.data();

    const msgSnap = await getDocs(
      query(
        collection(db, 'messages'),
        where('participantUids', 'array-contains', uid),
        where('conversationId', '==', convId)
      )
    );
    const allSorted = msgSnap.docs
      .map((d) => d.data())
      .filter((m) => (!beforeId ? true : Number(m.id) < beforeId))
      .sort((a, b) => Number(a.id) - Number(b.id));

    const sliceStart = Math.max(0, allSorted.length - limitNum);
    const hasMore = sliceStart > 0;
    const chronological = allSorted.slice(sliceStart).map((m) => ({
      id: Number(m.id),
      conversationId: convId,
      senderId: Number(m.senderId),
      content: String(m.content),
      createdAt: toIso(m.createdAt),
    }));

    if (!beforeId) {
      const readAt = new Date().toISOString();
      const nextReadBy = { ...(conv.readBy || {}), [uid]: readAt };
      await updateDoc(convSnap.ref, {
        readBy: nextReadBy,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }

    return { messages: chronological, hasMore } as T;
  }

  if (convMessagesMatch && method === 'POST') {
    const convId = Number(convMessagesMatch[1]);
    const convDocId = String(convId);
    const content = String(body.content || '').trim();
    if (!content) throw apiError('Invalid message payload');

    const convSnap = await getDoc(doc(db, 'conversations', convDocId));
    if (!convSnap.exists() || !(convSnap.data().participantUids as string[]).includes(uid)) {
      throw apiError('Not authorized to send messages in this conversation', 403);
    }
    const conv = convSnap.data();
    const pUids = (conv.participantUids as string[]).map(String);
    const peerUid = pUids.find((p) => p !== uid);
    if (!peerUid) throw apiError('The other participant is no longer in this conversation.', 403);

    const [blocked, acceptedConns] = await Promise.all([
      getBlockedPeerUids(uid),
      getAcceptedConnectionPeerUids(uid),
    ]);
    if (blocked.has(peerUid)) throw apiError('Cannot message a blocked user', 403);
    if (!acceptedConns.has(peerUid)) throw apiError('You can only message users you are connected with.', 403);

    const msgId = nextNumericId();
    const msgDoc = {
      id: msgId,
      conversationId: convId,
      conversationDocId: convDocId,
      participantUids: pUids,
      senderId: userId,
      senderUid: uid,
      content: content.slice(0, 4000),
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'messages', String(msgId)), msgDoc);

    const nextReadBy = { ...(conv.readBy || {}), [uid]: new Date().toISOString() };
    await updateDoc(convSnap.ref, { readBy: nextReadBy, updatedAt: serverTimestamp() }).catch(() => {});

    const peerNumericId = numericIdFromUid(peerUid);
    const responseMessage = {
      id: msgId,
      conversationId: convId,
      senderId: userId,
      content: msgDoc.content,
      createdAt: new Date().toISOString(),
    };

    void serverFetch(`/api/conversations/${convId}/notify-socket`, fbUser, {
      method: 'POST',
      body: JSON.stringify({ peerUserId: peerNumericId, message: responseMessage }),
    }).catch(() => {});

    await createFirestoreNotification({
      recipientId: peerNumericId,
      recipientUid: peerUid,
      actorId: userId,
      actorUid: uid,
      type: 'message',
      title: `New message from ${myName}`,
      body: content.slice(0, 100),
      linkTab: 'messages',
      entityId: convId,
    });

    return { message: responseMessage } as T;
  }

  const convAcceptMatch = pathname.match(/^\/api\/conversations\/(\d+)\/accept$/);
  if (convAcceptMatch && method === 'POST') {
    const convId = Number(convAcceptMatch[1]);
    const ref = doc(db, 'conversations', String(convId));
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const acceptedBy = Array.from(
        new Set([...(Array.isArray(snap.data().acceptedByUids) ? snap.data().acceptedByUids : []), uid])
      );
      await updateDoc(ref, {
        acceptedByUids: acceptedBy,
        isRequest: acceptedBy.length < 2,
        updatedAt: serverTimestamp(),
      });
    }
    return { accepted: true } as T;
  }

  const convReadMatch = pathname.match(/^\/api\/conversations\/(\d+)\/read$/);
  if (convReadMatch && method === 'POST') {
    const convId = Number(convReadMatch[1]);
    const ref = doc(db, 'conversations', String(convId));
    const snap = await getDoc(ref);
    if (!snap.exists()) throw apiError('Conversation not found', 404);
    const readAt = new Date().toISOString();
    const nextReadBy = { ...(snap.data().readBy || {}), [uid]: readAt };
    await updateDoc(ref, { readBy: nextReadBy, updatedAt: serverTimestamp() }).catch(() => {});
    return { read: true, readAt, readReceiptsEnabled: true } as T;
  }

  const convMsgDelMatch = pathname.match(/^\/api\/conversations\/(\d+)\/messages\/(\d+)$/);
  if (convMsgDelMatch && method === 'DELETE') {
    const messageId = Number(convMsgDelMatch[2]);
    await deleteDoc(doc(db, 'messages', String(messageId)));
    return { deleted: true, messageId } as T;
  }

  const convDelMatch = pathname.match(/^\/api\/conversations\/(\d+)$/);
  if (convDelMatch && method === 'DELETE') {
    const convId = Number(convDelMatch[1]);
    await deleteDoc(doc(db, 'conversations', String(convId)));
    return { deleted: true, dismissed: true } as T;
  }

  // =========================================================================
  // NOTIFICATIONS
  // =========================================================================
  if (pathname === '/api/notifications' && method === 'GET') {
    const snap = await getDocs(
      query(collection(db, 'notifications'), where('recipientUid', '==', uid), limit(60))
    );
    const list = snap.docs
      .map((d) => {
        const n = d.data();
        return {
          id: Number(n.id),
          userId: Number(n.userId),
          actorId: Number(n.actorId),
          type: String(n.type),
          title: String(n.title),
          body: String(n.body || ''),
          linkTab: String(n.linkTab || 'home'),
          entityId: n.entityId ? Number(n.entityId) : null,
          read: Boolean(n.read),
          createdAt: toIso(n.createdAt),
        };
      })
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));

    return { notifications: list } as T;
  }

  const notifReadMatch = pathname.match(/^\/api\/notifications\/(\d+)\/read$/);
  if (notifReadMatch && method === 'POST') {
    await updateDoc(doc(db, 'notifications', notifReadMatch[1]), { read: true });
    return { read: true } as T;
  }

  if (pathname === '/api/notifications/read-all' && method === 'POST') {
    const snap = await getDocs(
      query(collection(db, 'notifications'), where('recipientUid', '==', uid), where('read', '==', false))
    );
    await Promise.all(snap.docs.map((d) => updateDoc(d.ref, { read: true })));
    return { readAll: true } as T;
  }

  // =========================================================================
  // MODERATION REPORTS
  // =========================================================================
  if (pathname === '/api/reports' && method === 'GET') {
    if (!isAdminUser) throw apiError('Insufficient platform permissions', 403);
    const snap = await getDocs(query(collection(db, 'reports'), limit(100)));
    const reports = snap.docs
      .map((d) => {
        const r = d.data();
        return {
          id: Number(r.id),
          reporterId: Number(r.reporterId),
          targetType: String(r.targetType),
          targetId: Number(r.targetId),
          reason: String(r.reason),
          details: String(r.details || ''),
          status: String(r.status),
          resolutionNotes: '',
          reporterName: `Member #${r.reporterId}`,
          reporterEmail: '',
          createdAt: toIso(r.createdAt),
        };
      })
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));

    return { reports } as T;
  }

  if (pathname === '/api/reports' && method === 'POST') {
    const id = nextNumericId();
    const reportDoc = {
      id,
      reporterId: userId,
      reporterUid: uid,
      targetType: String(body.targetType || 'post'),
      targetId: Number(body.targetId),
      reason: String(body.reason || '').trim().slice(0, 200),
      details: String(body.details || '').trim().slice(0, 2000),
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'reports', String(id)), reportDoc);
    return { report: { ...reportDoc, createdAt: new Date().toISOString() } } as T;
  }

  const reportPatchMatch = pathname.match(/^\/api\/reports\/(\d+)$/);
  if (reportPatchMatch && method === 'PATCH') {
    if (!isAdminUser) throw apiError('Insufficient platform permissions', 403);
    const reportId = Number(reportPatchMatch[1]);
    const ref = doc(db, 'reports', String(reportId));
    const snap = await getDoc(ref);
    if (!snap.exists()) throw apiError('Report not found', 404);
    const existing = snap.data();

    if (body.hideContent && body.status === 'resolved') {
      if (existing.targetType === 'post') {
        await updateDoc(doc(db, 'posts', String(existing.targetId)), {
          moderationStatus: 'removed',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      } else if (existing.targetType === 'job') {
        await updateDoc(doc(db, 'jobs', String(existing.targetId)), {
          status: 'moderated',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }

    await updateDoc(ref, {
      status: String(body.status || 'resolved'),
      updatedAt: serverTimestamp(),
    });
    return { report: { ...existing, status: body.status } } as T;
  }

  // Fallback to Express for any other unhandled endpoint
  return serverFetch<T>(rawPath, fbUser, options, sessionKey);
}

export { isApiError };
