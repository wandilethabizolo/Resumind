import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { resolveSafeDiskPath } from '../src/server/services/fileStore.ts';
import { USER_LIMITS } from '../src/server/services/limits.ts';
import { buildInterviewIcs } from '../src/server/services/notificationsDispatch.ts';

test('resolveSafeDiskPath confines filenames strictly inside baseDir', () => {
  const baseDir = path.resolve('/tmp/resumind-test-uploads');
  assert.equal(resolveSafeDiskPath(baseDir, ''), null);
  assert.equal(resolveSafeDiskPath(baseDir, '.'), null);
  assert.equal(resolveSafeDiskPath(baseDir, '..'), null);

  const traversed = resolveSafeDiskPath(baseDir, '../../etc/passwd');
  assert.ok(traversed);
  assert.equal(traversed, path.resolve(baseDir, 'passwd'));
  assert.ok(traversed.startsWith(baseDir + path.sep));

  const normal = resolveSafeDiskPath(baseDir, 'cv-document-123.pdf');
  assert.equal(normal, path.resolve(baseDir, 'cv-document-123.pdf'));
});

test('buildInterviewIcs emits valid RFC-5545 VCALENDAR with escaped values', () => {
  const scheduledAt = new Date('2026-06-15T14:30:00.000Z');
  const ics = buildInterviewIcs({
    interviewId: 42,
    jobTitle: 'Staff Engineer, Core',
    organizationName: 'Acme; Labs',
    candidateName: 'Jane Doe',
    interviewType: 'video',
    scheduledAt,
    durationMinutes: 45,
    locationOrLink: 'https://meet.example.com/room-42',
    notes: 'Bring system design notes\nSecond line',
  });

  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('END:VCALENDAR'));
  assert.ok(ics.includes('BEGIN:VEVENT'));
  assert.ok(ics.includes('UID:resumind-interview-42@resumind.app'));
  assert.ok(ics.includes('DTSTART:20260615T143000Z'));
  assert.ok(ics.includes('DTEND:20260615T151500Z'));
  assert.ok(ics.includes('SUMMARY:Interview: Staff Engineer\\, Core — Acme\\; Labs'));
  assert.ok(ics.includes('Notes: Bring system design notes\\nSecond line'));
  assert.ok(ics.includes('LOCATION:https://meet.example.com/room-42'));
});

test('USER_LIMITS enforces remaining bounds without limiting posts or job applications', () => {
  assert.ok(USER_LIMITS.MAX_CVS_PER_USER >= 1 && USER_LIMITS.MAX_CVS_PER_USER <= 50);
  assert.ok(USER_LIMITS.MAX_CV_TOTAL_BYTES > 0);
  assert.ok(USER_LIMITS.MAX_CONNECTION_INVITES_PER_DAY > 0);
  assert.ok(USER_LIMITS.MAX_ACTIVE_SESSIONS_PER_USER >= 1);
  assert.equal('MAX_POSTS_PER_DAY' in USER_LIMITS, false);
  assert.equal('MAX_JOB_APPLICATIONS_PER_DAY' in USER_LIMITS, false);
});
