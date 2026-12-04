import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeReportUtf8,
  historyReportPath,
  parseAgentReport,
  redactUntrustedText,
  renderAgentReport,
  ReportDocumentError,
  type AgentReportFields,
} from './report-document.js';

const SHA = 'cb97f9330c4a370630460a6191822fdadb14bc58';

function fields(overrides: Partial<AgentReportFields> = {}): AgentReportFields {
  return {
    AGENT: 'grok',
    TASK_ID: 'JH-R018-GROK-AGENT-REPORTING',
    UTC: '2026-12-04T06:21:00Z',
    REPOSITORY: 'RocketDelivery2/github-copilot-jackhammer-service',
    OBSERVED_MAIN_SHA: SHA,
    SOURCE_REFS: 'issue 297',
    WORK_COMPLETED: 'Designed the report publisher.',
    TESTS: 'Offline git tests.',
    CI: 'Not published yet.',
    CODE_CHANGES: 'Reporting utility only.',
    GITHUB_MUTATIONS: 'None yet.',
    VERDICT: 'DESIGN_SOUND',
    BLOCKERS: 'None for Q1.',
    UNKNOWNS: 'Host count.',
    NEXT_ACTION: 'Review the draft PR.',
    EVIDENCE_LINKS: 'https://github.com/RocketDelivery2/github-copilot-jackhammer-service/issues/297',
    ...overrides,
  };
}

test('renders and parses a sanitized report', () => {
  const document = renderAgentReport(fields());
  const parsed = parseAgentReport(document, 'grok');
  assert.equal(parsed.AGENT, 'grok');
  assert.equal(parsed.OBSERVED_MAIN_SHA, SHA);
});

test('rejects another agent and unsafe task ids', () => {
  assert.throws(() => renderAgentReport(fields({ AGENT: 'unknown' })), ReportDocumentError);
  assert.throws(() => historyReportPath('grok', '20261204T062100Z', '../claude'), ReportDocumentError);
  assert.throws(() => historyReportPath('grok', '20261204T062100Z', 'a/b'), ReportDocumentError);
});

test('rejects credentials and home paths without echoing them', () => {
  const secret = 'ghp_exampletokenvalue';
  assert.throws(() => parseAgentReport(renderUnsafe(secret), 'grok'), (error: unknown) => {
    assert.ok(error instanceof ReportDocumentError);
    assert.equal(error.code, 'SANITIZATION_REJECTED');
    assert.equal(error.message.includes(secret), false);
    return true;
  });
  assert.throws(() => parseAgentReport(renderUnsafe('see /home/alice/notes'), 'grok'), ReportDocumentError);
});

test('rejects invalid UTF-8 and redacts remote userinfo', () => {
  assert.throws(() => decodeReportUtf8(Uint8Array.from([0xff, 0xfe, 0xfd])), ReportDocumentError);
  const redacted = redactUntrustedText('https://x-access-token:supersecret@github.com/a/b.git');
  assert.equal(redacted.includes('supersecret'), false);
});

// Token-shaped fixtures are assembled at runtime so no literal token appears in source.
const GITHUB_TOKEN_PREFIXES = ['ghp', 'gho', 'ghu', 'ghs', 'ghr', 'github_pat'] as const;

function fakeGithubToken(prefix: string): string {
  return `${prefix}_${'Ab1'.repeat(12)}`;
}

test('rejects every GitHub token family in parse and render without echoing it', () => {
  for (const prefix of GITHUB_TOKEN_PREFIXES) {
    const token = fakeGithubToken(prefix);
    for (const embedded of [`_${token}`, `letter${token}`]) {
      assert.throws(() => parseAgentReport(renderUnsafe(`token ${embedded} here`), 'grok'), (error: unknown) => {
        assert.ok(error instanceof ReportDocumentError, prefix);
        assert.equal(error.code, 'SANITIZATION_REJECTED', prefix);
        assert.equal(error.message.includes(token), false, prefix);
        return true;
      });
      assert.throws(() => renderAgentReport(fields({ SOURCE_REFS: embedded })), (error: unknown) => {
        assert.ok(error instanceof ReportDocumentError, prefix);
        assert.equal(error.code, 'SANITIZATION_REJECTED', prefix);
        assert.equal(error.message.includes(token), false, prefix);
        return true;
      });
    }
  }
});

test('redacts every GitHub token family from untrusted text', () => {
  for (const prefix of GITHUB_TOKEN_PREFIXES) {
    const token = fakeGithubToken(prefix);
    for (const embedded of [`_${token}`, `letter${token}`]) {
      const redacted = redactUntrustedText(`fatal: could not use ${embedded} for push`);
      assert.equal(redacted.includes(token), false, prefix);
      assert.equal(redacted.includes('[REDACTED]'), true, prefix);
    }
  }
});

test('keeps existing credential canaries rejected', () => {
  for (const canary of ['x-access-token', 'ghp_exampletokenvalue', `github_pat_${'A1'.repeat(6)}`]) {
    assert.throws(() => parseAgentReport(renderUnsafe(canary), 'grok'), ReportDocumentError);
  }
});

function renderUnsafe(value: string): string {
  return renderAgentReport(fields()).replace('issue 297', value);
}
