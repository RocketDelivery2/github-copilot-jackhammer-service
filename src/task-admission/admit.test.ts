import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  admitOffline,
  assessPublisherIssues,
  canonicalFingerprintPreimage,
  compareCoordinationProposals,
  parseAdmissionMarkers,
  renderAdmissionBody,
  resolveReservationManually,
  taskFingerprint,
} from './admit.js';
import { createMemoryLock, createMemoryReservations } from './memory-ports.js';
import type {
  AdmitInput,
  ApprovalArtifact,
  CreateOutcome,
  IssueCreatePort,
  IssueHistoryPort,
  LabelReadPort,
  ListPageQuery,
  ListedIssue,
} from './types.js';

const REPOSITORY_ID = '1236481916';
const SNAPSHOT = 'cb97f9330c4a370630460a6191822fdadb14bc58';
const GOLDEN_PREIMAGE = [
  'v1',
  'repositoryId=1236481916',
  'sourceCommitSha=cb97f9330c4a370630460a6191822fdadb14bc58',
  'title=bind admission fingerprint',
  'target_files=["src/a.ts","src/b.ts"]',
  'acceptance_criteria=["Rejects replay.","Binds the repository snapshot."]',
  'copilot_prompt=Publish nothing live.',
].join('\n');
const GOLDEN_DIGEST = '9b168a172d2518f990c1bf953b22e1805911dc0623a3c3f1f2a9ab9d74ac50f2';

function task(overrides: Partial<AdmitInput['tasks'][number]> = {}) {
  return {
    title: '  Bind Admission Fingerprint  ',
    target_files: ['src/b.ts', 'src/a.ts'],
    acceptance_criteria: ['Rejects replay.', 'Binds the repository snapshot.'],
    copilot_prompt: 'Publish nothing live.',
    ...overrides,
  };
}

function approval(fingerprint: string, overrides: Partial<ApprovalArtifact> = {}): ApprovalArtifact {
  return {
    version: 1,
    repositoryId: REPOSITORY_ID,
    sourceCommitSha: SNAPSHOT,
    taskFingerprint: fingerprint,
    nonce: 'nonce-1',
    approverType: 'operator',
    approverUserId: 'operator-7',
    issuedAt: '2026-12-04T00:00:00.000Z',
    expiresAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

function input(overrides: Partial<AdmitInput> = {}): AdmitInput {
  const current = task();
  const fingerprint = taskFingerprint({
    repositoryId: REPOSITORY_ID,
    sourceCommitSha: SNAPSHOT,
    task: current,
  });
  return {
    mode: 'mock_publish',
    allowMockPublish: true,
    hostId: 'host-a',
    publisherLogin: 'publisher',
    expectedApproverUserId: 'operator-7',
    repositoryId: REPOSITORY_ID,
    snapshotCommitSha: SNAPSHOT,
    tasks: [current],
    approval: approval(fingerprint),
    requiredLabels: ['jackhammer'],
    maxReconcilePages: 2,
    nowIso: '2026-12-04T12:00:00.000Z',
    ...overrides,
  };
}

class FakeHistory implements IssueHistoryPort {
  queries: ListPageQuery[] = [];
  pages: Array<{ issues: ListedIssue[]; hasNext: boolean }> = [{ issues: [], hasNext: false }];

  listPage(query: ListPageQuery) {
    this.queries.push(query);
    return this.pages[query.page - 1] ?? { issues: [], hasNext: false };
  }
}

class FakeCreate implements IssueCreatePort {
  calls: Array<{ title: string; body: string }> = [];
  outcomes: CreateOutcome[] = [{ kind: 'created', number: 50, url: 'https://example.test/50' }];
  throwOnCall = false;

  create(body: { title: string; body: string }): CreateOutcome {
    this.calls.push(body);
    if (this.throwOnCall) throw new Error('socket hang up');
    return this.outcomes.shift() ?? { kind: 'ambiguous', reason: 'missing_outcome' };
  }
}

class FakeLabels implements LabelReadPort {
  absent: string[] = [];
  calls = 0;
  missing(names: readonly string[]) {
    this.calls += 1;
    return names.filter(name => this.absent.includes(name));
  }
}

function ports(): {
  reservations: ReturnType<typeof createMemoryReservations>;
  lock: ReturnType<typeof createMemoryLock>;
  history: FakeHistory;
  create: FakeCreate;
  labels: FakeLabels;
} {
  return {
    reservations: createMemoryReservations(),
    lock: createMemoryLock(),
    history: new FakeHistory(),
    create: new FakeCreate(),
    labels: new FakeLabels(),
  };
}

describe('canonical fingerprint', () => {
  it('binds the full task, repository, and snapshot in a stable preimage', () => {
    const original = task();
    const reordered = task({ title: 'bind admission fingerprint', target_files: ['src/a.ts', 'src/b.ts'] });
    const preimage = canonicalFingerprintPreimage({
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
      task: original,
    });

    assert.equal(preimage, GOLDEN_PREIMAGE);
    assert.equal(Buffer.byteLength(preimage), 263);
    assert.equal(taskFingerprint({
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
      task: original,
    }), GOLDEN_DIGEST);
    assert.equal(taskFingerprint({
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
      task: reordered,
    }), GOLDEN_DIGEST);

    const otherRepo = taskFingerprint({
      repositoryId: '999',
      sourceCommitSha: SNAPSHOT,
      task: original,
    });
    const otherSnapshot = taskFingerprint({
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      task: original,
    });
    const otherPrompt = taskFingerprint({
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
      task: task({ copilot_prompt: 'Publish nothing live.\nextra' }),
    });
    assert.notEqual(otherRepo, GOLDEN_DIGEST);
    assert.notEqual(otherSnapshot, GOLDEN_DIGEST);
    assert.notEqual(otherPrompt, GOLDEN_DIGEST);
  });

  it('rejects a repository or snapshot binding that does not match the approval', () => {
    const bound = ports();
    const otherRepository = admitOffline(input({ repositoryId: '999' }), bound);
    const otherSnapshot = admitOffline(input({ snapshotCommitSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }), ports());

    assert.equal(otherRepository.code, 'BINDING_MISMATCH');
    assert.equal(otherSnapshot.code, 'BINDING_MISMATCH');
    assert.equal(bound.create.calls.length, 0);
    assert.equal(bound.history.queries.length, 0);
    assert.equal(bound.reservations.size(), 0);
  });
});

describe('nonce reservation', () => {
  it('reserves a nonce once and rejects a second publish without another create', () => {
    const fake = ports();
    const first = admitOffline(input(), fake);
    const second = admitOffline(input(), fake);

    assert.equal(first.code, 'PUBLISHED');
    assert.equal(first.issueNumber, 50);
    assert.equal(second.code, 'ALREADY_PUBLISHED');
    assert.equal(fake.create.calls.length, 1);
    assert.equal(fake.reservations.get('nonce-1')?.state, 'published');
  });

  it('rejects reuse of a nonce that is already bound to another fingerprint', () => {
    const fake = ports();
    fake.reservations.insertIfAbsent({
      nonce: 'nonce-1',
      taskFingerprint: 'f'.repeat(64),
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
      hostId: 'host-a',
      state: 'published',
      issueNumber: 9,
    });

    const result = admitOffline(input(), fake);
    assert.equal(result.code, 'APPROVAL_REPLAY');
    assert.equal(fake.create.calls.length, 0);
  });
});

describe('lock contention', () => {
  it('stops before history and create when the same-host lock is held', () => {
    const fake = ports();
    assert.equal(fake.lock.tryAcquire(`admission:${REPOSITORY_ID}`, 'other-host-local').acquired, true);

    const result = admitOffline(input(), fake);
    assert.equal(result.code, 'LOCK_UNAVAILABLE');
    assert.equal(fake.history.queries.length, 0);
    assert.equal(fake.create.calls.length, 0);
    assert.equal(fake.reservations.size(), 0);
  });
});

describe('pagination', () => {
  it('fails closed when another page remains at the page budget', () => {
    const fake = ports();
    fake.history.pages = [
      { issues: [{ number: 1, creatorLogin: 'publisher', body: 'no marker', createdAt: '2026-12-01T00:00:00.000Z' }], hasNext: true },
      { issues: [], hasNext: false },
    ];

    const result = admitOffline(input({ maxReconcilePages: 1 }), fake);
    assert.equal(result.code, 'RECONCILE_INCOMPLETE');
    assert.equal(fake.history.queries.length, 1);
    assert.equal(fake.history.queries[0].perPage, 100);
    assert.equal(Object.hasOwn(fake.history.queries[0], 'since'), false);
    assert.equal(fake.create.calls.length, 0);
  });

  it('reads the later page and treats a publisher match as already published', () => {
    const current = input();
    const body = renderAdmissionBody({
      taskFingerprint: current.approval.taskFingerprint,
      nonce: current.approval.nonce,
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
    });
    const fake = ports();
    fake.history.pages = [
      { issues: [{ number: 1, creatorLogin: 'someone-else', body, createdAt: '2026-12-01T00:00:00.000Z' }], hasNext: true },
      { issues: [{ number: 2, creatorLogin: 'publisher', body, createdAt: '2026-12-02T00:00:00.000Z' }], hasNext: false },
    ];

    const result = admitOffline(current, fake);
    assert.equal(result.code, 'ALREADY_PUBLISHED');
    assert.equal(result.issueNumber, 2);
    assert.equal(fake.history.queries.length, 2);
    assert.equal(fake.create.calls.length, 0);
  });
});

describe('marker binding', () => {
  function conflictingIssue(markers: {
    taskFingerprint: string;
    nonce: string;
    repositoryId: string;
    sourceCommitSha: string;
  }) {
    const fake = ports();
    fake.history.pages = [{
      issues: [{
        number: 11,
        creatorLogin: 'publisher',
        body: renderAdmissionBody(markers),
        createdAt: '2026-12-04T00:00:00.000Z',
      }],
      hasNext: false,
    }];
    return fake;
  }

  it('rejects the same nonce with a different fingerprint', () => {
    const current = input();
    const fake = conflictingIssue({
      taskFingerprint: 'a'.repeat(64),
      nonce: current.approval.nonce,
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
    });
    const result = admitOffline(current, fake);
    assert.equal(result.code, 'BINDING_CONFLICT');
    assert.notEqual(result.code, 'ALREADY_PUBLISHED');
    assert.equal(fake.create.calls.length, 0);
    assert.equal(fake.reservations.size(), 0);
  });

  it('rejects the same fingerprint with a different nonce', () => {
    const current = input();
    const fake = conflictingIssue({
      taskFingerprint: current.approval.taskFingerprint,
      nonce: 'other-nonce',
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
    });
    const result = admitOffline(current, fake);
    assert.equal(result.code, 'BINDING_CONFLICT');
    assert.equal(fake.create.calls.length, 0);
  });

  it('rejects the same nonce or fingerprint when the snapshot marker differs', () => {
    const current = input();
    const otherSnapshot = 'dddddddddddddddddddddddddddddddddddddddd';
    const sameNonce = conflictingIssue({
      taskFingerprint: current.approval.taskFingerprint,
      nonce: current.approval.nonce,
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: otherSnapshot,
    });
    const sameFingerprint = conflictingIssue({
      taskFingerprint: current.approval.taskFingerprint,
      nonce: 'other-nonce',
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: otherSnapshot,
    });

    assert.equal(admitOffline(current, sameNonce).code, 'BINDING_CONFLICT');
    assert.equal(admitOffline(current, sameFingerprint).code, 'BINDING_CONFLICT');
    assert.equal(sameNonce.create.calls.length, 0);
    assert.equal(sameFingerprint.create.calls.length, 0);
    assert.equal(assessPublisherIssues(sameNonce.history.pages[0].issues, 'publisher', {
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
      taskFingerprint: current.approval.taskFingerprint,
      nonce: current.approval.nonce,
    }).kind, 'binding_conflict');
  });

  it('admits a new task when prior publisher history shares only the repository and snapshot', () => {
    const current = input();
    const priorFingerprint = 'b'.repeat(64);
    assert.notEqual(priorFingerprint, current.approval.taskFingerprint);
    const unrelated = renderAdmissionBody({
      taskFingerprint: priorFingerprint,
      nonce: 'prior-nonce',
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
    });
    const planted = renderAdmissionBody({
      taskFingerprint: current.approval.taskFingerprint,
      nonce: current.approval.nonce,
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
    });
    const fake = ports();
    fake.history.pages = [{
      issues: [
        {
          number: 1,
          creatorLogin: 'someone-else',
          body: planted,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          number: 2,
          creatorLogin: 'publisher',
          body: 'ordinary publisher issue without admission markers',
          createdAt: '2026-12-02T00:00:00.000Z',
        },
        {
          number: 3,
          creatorLogin: 'publisher',
          body: unrelated,
          createdAt: '2026-12-03T00:00:00.000Z',
        },
      ],
      hasNext: false,
    }];

    const expected = {
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
      taskFingerprint: current.approval.taskFingerprint,
      nonce: current.approval.nonce,
    };
    assert.equal(assessPublisherIssues(fake.history.pages[0].issues, 'publisher', expected).kind, 'clear');
    assert.equal(assessPublisherIssues([{
      number: 8,
      creatorLogin: 'publisher',
      body: renderAdmissionBody({
        taskFingerprint: priorFingerprint,
        nonce: 'prior-nonce',
        repositoryId: REPOSITORY_ID,
        sourceCommitSha: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      }),
      createdAt: '2026-12-03T00:00:00.000Z',
    }], 'publisher', expected).kind, 'clear');

    const result = admitOffline(current, fake);
    assert.equal(result.code, 'PUBLISHED');
    assert.equal(result.issueNumber, 50);
    assert.equal(fake.create.calls.length, 1);
    assert.equal(fake.reservations.get('nonce-1')?.state, 'published');
  });

  it('rejects a matching nonce or fingerprint when the repository marker differs', () => {
    const current = input();
    const otherRepository = '999';
    const sameNonce = conflictingIssue({
      taskFingerprint: 'c'.repeat(64),
      nonce: current.approval.nonce,
      repositoryId: otherRepository,
      sourceCommitSha: 'dddddddddddddddddddddddddddddddddddddddd',
    });
    const sameFingerprint = conflictingIssue({
      taskFingerprint: current.approval.taskFingerprint,
      nonce: 'other-nonce',
      repositoryId: otherRepository,
      sourceCommitSha: SNAPSHOT,
    });

    assert.equal(admitOffline(current, sameNonce).code, 'BINDING_CONFLICT');
    assert.equal(admitOffline(current, sameFingerprint).code, 'BINDING_CONFLICT');
    assert.equal(sameNonce.create.calls.length, 0);
    assert.equal(sameFingerprint.create.calls.length, 0);
  });
});

describe('create outcomes', () => {
  it('records a definite 422 failure and does not retry it', () => {
    const fake = ports();
    fake.create.outcomes = [{ kind: 'definite_failure', status: 422 }];

    const first = admitOffline(input(), fake);
    const second = admitOffline(input(), fake);

    assert.equal(first.code, 'DEFINITE_CREATE_FAILURE');
    assert.equal(second.code, 'DEFINITE_CREATE_FAILURE');
    assert.equal(second.detail, 'no_blind_retry');
    assert.equal(fake.create.calls.length, 1);
    assert.equal(fake.reservations.get('nonce-1')?.state, 'definite_failure');
  });

  it('treats an ambiguous response as manual work and does not create again', () => {
    const fake = ports();
    fake.create.outcomes = [{ kind: 'ambiguous', reason: 'timeout' }];

    const first = admitOffline(input(), fake);
    const second = admitOffline(input(), fake);

    assert.equal(first.code, 'AMBIGUOUS_CREATE');
    assert.equal(second.code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(fake.create.calls.length, 1);
  });

  it('does not trust a non-definite status that a port labeled as definite', () => {
    const fake = ports();
    fake.create.outcomes = [{ kind: 'definite_failure', status: 500 }];

    const result = admitOffline(input(), fake);
    assert.equal(result.code, 'AMBIGUOUS_CREATE');
    assert.equal(fake.reservations.get('nonce-1')?.state, 'ambiguous');
    assert.equal(admitOffline(input(), fake).code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(fake.create.calls.length, 1);
  });
});

describe('crash after create', () => {
  it('requires manual resolution and never retries from a leftover reservation', () => {
    const fake = ports();
    fake.reservations.insertIfAbsent({
      nonce: 'nonce-1',
      taskFingerprint: input().approval.taskFingerprint,
      repositoryId: REPOSITORY_ID,
      sourceCommitSha: SNAPSHOT,
      hostId: 'host-a',
      state: 'reserved',
    });

    const crashed = admitOffline(input(), fake);
    const resolved = resolveReservationManually(fake.reservations, 'nonce-1', { kind: 'found_issue', issueNumber: 77 });
    const after = admitOffline(input(), fake);

    assert.equal(crashed.code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(crashed.detail, 'reserved');
    assert.equal(resolved.detail, 'found_issue');
    assert.equal(resolved.issueNumber, 77);
    assert.equal(after.code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(after.detail, 'manual_hold');
    assert.equal(fake.create.calls.length, 0);
    assert.equal(fake.reservations.get('nonce-1')?.issueNumber, 77);
  });

  it('keeps a post-create incomplete scan unresolved and does not create again', () => {
    let reads = 0;
    const history: IssueHistoryPort = {
      listPage() {
        reads += 1;
        if (reads === 2 || reads === 3) return { issues: [], hasNext: true };
        return { issues: [], hasNext: false };
      },
    };
    const fake = ports();
    const first = admitOffline(input(), { ...fake, history });
    const second = admitOffline(input(), { ...fake, history });

    assert.equal(first.code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(first.detail, 'post_create_history_incomplete');
    assert.equal(fake.reservations.get('nonce-1')?.state, 'ambiguous');
    assert.equal(second.code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(second.detail, 'ambiguous');
    assert.equal(fake.create.calls.length, 1);
  });

  it('keeps a post-create ambiguous scan unresolved and does not create again', () => {
    let reads = 0;
    const history: IssueHistoryPort = {
      listPage() {
        reads += 1;
        if (reads === 2) {
          return {
            issues: [{
              number: 9,
              creatorLogin: 'publisher',
              body: '<!-- jackhammer-admission:v1\nQueue fingerprint: abc\nQueue fingerprint: def\n-->',
              createdAt: '2026-12-04T00:00:00.000Z',
            }],
            hasNext: false,
          };
        }
        return { issues: [], hasNext: false };
      },
    };
    const fake = ports();
    const first = admitOffline(input(), { ...fake, history });
    const second = admitOffline(input(), { ...fake, history });

    assert.equal(first.code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(first.detail, 'post_create_history_ambiguous');
    assert.equal(fake.reservations.get('nonce-1')?.state, 'ambiguous');
    assert.equal(second.code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(fake.create.calls.length, 1);
  });

  it('keeps a thrown create on the ambiguous hold', () => {
    const fake = ports();
    fake.create.throwOnCall = true;
    const result = admitOffline(input(), fake);
    assert.equal(result.code, 'AMBIGUOUS_CREATE');
    assert.equal(admitOffline(input(), fake).code, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(fake.create.calls.length, 1);
  });
});

describe('multi-host fork', () => {
  it('detects two publishes that passed separate locks and separate reservations', () => {
    const history = new FakeHistory();
    const hidden: ListedIssue[] = [];
    const visible: ListedIssue[] = [];
    let creates = 0;
    const sharedHistory: IssueHistoryPort = {
      listPage(query) {
        history.queries.push(query);
        return { issues: visible.filter(issue => issue.creatorLogin === query.creatorLogin), hasNext: false };
      },
    };
    const sharedCreate: IssueCreatePort = {
      create(request) {
        creates += 1;
        const number = hidden.length + 1;
        hidden.push({
          number,
          creatorLogin: 'publisher',
          body: request.body,
          createdAt: '2026-12-04T00:00:00.000Z',
        });
        return { kind: 'created', number, url: `https://example.test/${number}` };
      },
    };

    const hostA = admitOffline(input({ hostId: 'host-a' }), {
      ...ports(),
      history: sharedHistory,
      create: sharedCreate,
    });
    const hostB = admitOffline(input({ hostId: 'host-b' }), {
      ...ports(),
      history: sharedHistory,
      create: sharedCreate,
    });
    visible.push(...hidden);

    const detected = admitOffline(input({ hostId: 'host-c' }), {
      ...ports(),
      history: sharedHistory,
      create: sharedCreate,
    });

    assert.equal(hostA.code, 'PUBLISHED');
    assert.equal(hostB.code, 'PUBLISHED');
    assert.equal(detected.code, 'APPROVAL_FORKED');
    assert.equal(creates, 2);
    assert.equal(parseAdmissionMarkers(hidden[0].body).kind, 'ok');
  });

  it('lets a shared reservation stop the second host before create', () => {
    const shared = createMemoryReservations();
    let creates = 0;
    const create: IssueCreatePort = {
      create() {
        creates += 1;
        return { kind: 'created', number: 8, url: 'https://example.test/8' };
      },
    };
    const history = new FakeHistory();
    const first = admitOffline(input({ hostId: 'host-a' }), { ...ports(), reservations: shared, history, create });
    const second = admitOffline(input({ hostId: 'host-b' }), {
      ...ports(),
      reservations: shared,
      lock: createMemoryLock(),
      history,
      create,
    });

    assert.equal(first.code, 'PUBLISHED');
    assert.equal(second.code, 'ALREADY_PUBLISHED');
    assert.equal(creates, 1);
  });
});

describe('coordination comparison', () => {
  it('compares both proposals without approving either', () => {
    const comparison = compareCoordinationProposals();
    assert.equal(comparison.proposals.length, 2);
    assert.equal(comparison.q2LiveIssueCreationAuthorized, false);
    for (const proposal of comparison.proposals) {
      assert.equal(proposal.approvedPolicy, false);
      assert.equal(proposal.settlesAmbiguousCreate, false);
    }
    assert.equal(comparison.proposals[0].crossHostExclusion, 'no');
    assert.equal(comparison.proposals[1].crossHostExclusion, 'only_when_store_is_shared_and_atomic');
    assert.match(comparison.q3q4Requirement, /shared atomic reservation/);
  });
});

describe('fail closed before publish', () => {
  it('stays on dry-run with no reservation and no create', () => {
    const fake = ports();
    const result = admitOffline(input({ mode: 'dry_run', allowMockPublish: false }), fake);
    assert.equal(result.code, 'DRY_RUN');
    assert.equal(fake.create.calls.length, 0);
    assert.equal(fake.reservations.size(), 0);
  });

  it('refuses mock publish unless the test seam is explicit', () => {
    const fake = ports();
    const result = admitOffline(input({ allowMockPublish: false }), fake);
    assert.equal(result.code, 'CONFIG_INVALID');
    assert.equal(fake.create.calls.length, 0);
    assert.equal(fake.labels.calls, 0);
  });

  it('denies a batch that is not exactly one approved task', () => {
    const fake = ports();
    const result = admitOffline(input({ tasks: [task(), task({ title: 'Second task title' })] }), fake);
    assert.equal(result.code, 'BATCH_DENIED');
    assert.equal(fake.create.calls.length, 0);
  });

  it('denies an unverified label before taking the lock', () => {
    const fake = ports();
    fake.labels.absent = ['jackhammer'];
    const result = admitOffline(input(), fake);
    assert.equal(result.code, 'LABEL_UNVERIFIED');
    assert.equal(fake.create.calls.length, 0);
    assert.equal(fake.history.queries.length, 0);
  });

  it('fails closed on ambiguous publisher markers', () => {
    const fake = ports();
    fake.history.pages = [{
      issues: [{
        number: 4,
        creatorLogin: 'publisher',
        body: '<!-- jackhammer-admission:v1\nQueue fingerprint: abc\nQueue fingerprint: def\n-->',
        createdAt: '2026-12-04T00:00:00.000Z',
      }],
      hasNext: false,
    }];
    const result = admitOffline(input(), fake);
    assert.equal(result.code, 'RECONCILE_AMBIGUOUS');
    assert.equal(fake.create.calls.length, 0);
  });
});
