import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('firestore.rules enforces Eight Pillars structural invariants', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');

  assert.match(rules, /rules_version\s*=\s*'2';/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /function isValidId\(id\)/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rules, /request\.time/);

  const collections = [
    'users',
    'profiles',
    'organizations',
    'orgMembers',
    'posts',
    'postReactions',
    'savedPosts',
    'comments',
    'commentReactions',
    'connections',
    'follows',
    'blocks',
    'jobs',
    'savedJobs',
    'jobApplications',
    'interviews',
    'talentPools',
    'talentPoolMembers',
    'cvDocuments',
    'cvVersions',
    'cvAnalyses',
    'aiDocuments',
    'coachThreads',
    'coachMessages',
    'aiInterviewSessions',
    'conversations',
    'messages',
    'notifications',
    'reports',
    'trendingKeywords',
    'emailLookup',
  ];

  for (const col of collections) {
    assert.ok(
      rules.includes(`match /${col}/`),
      `firestore.rules missing match block for collection /${col}`
    );
  }
});
