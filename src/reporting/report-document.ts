export const REPORT_AGENTS = ['claude', 'codex', 'grok', 'copilot'] as const;

export type ReportAgent = (typeof REPORT_AGENTS)[number];

export const REQUIRED_REPORT_FIELDS = [
  'AGENT',
  'TASK_ID',
  'UTC',
  'REPOSITORY',
  'OBSERVED_MAIN_SHA',
  'SOURCE_REFS',
  'WORK_COMPLETED',
  'TESTS',
  'CI',
  'CODE_CHANGES',
  'GITHUB_MUTATIONS',
  'VERDICT',
  'BLOCKERS',
  'UNKNOWNS',
  'NEXT_ACTION',
  'EVIDENCE_LINKS',
] as const;

export type RequiredReportField = (typeof REQUIRED_REPORT_FIELDS)[number];

export type AgentReportFields = Record<RequiredReportField, string>;

const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const SECRET_PATTERNS: readonly RegExp[] = [
  /x-access-token/i,
  /\bghp_[A-Za-z0-9]{8,}\b/,
  // GitHub OAuth (gho_), user-to-server (ghu_), server-to-server / Actions
  // GITHUB_TOKEN (ghs_), and refresh (ghr_) token families.
  /\bgh[ousr]_[A-Za-z0-9]{8,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/,
  /\bsk-[A-Za-z0-9]{8,}\b/,
  /\bsk-ant-[A-Za-z0-9]/,
  /\bAIza[0-9A-Za-z_-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{8,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}/,
];

const SENSITIVE_PATH_PATTERNS: readonly RegExp[] = [
  /\/home\/[A-Za-z0-9._-]+/,
  /\/Users\/[A-Za-z0-9._-]+/,
  /[A-Za-z]:\\Users\\/i,
  /\/opt\/cursor\b/,
  /(^|[\s"'`=])\.env\b/,
];

export type ReportDocumentErrorCode =
  | 'AGENT_NOT_ALLOWED'
  | 'TASK_ID_INVALID'
  | 'REPORT_INVALID'
  | 'SANITIZATION_REJECTED'
  | 'UTF8_INVALID';

export class ReportDocumentError extends Error {
  readonly code: ReportDocumentErrorCode;

  constructor(code: ReportDocumentErrorCode, message: string) {
    super(message);
    this.name = 'ReportDocumentError';
    this.code = code;
  }
}

export function isReportAgent(value: string): value is ReportAgent {
  return (REPORT_AGENTS as readonly string[]).includes(value);
}

export function reportBranchName(agent: ReportAgent): string {
  return `jh-agent-report-${agent}`;
}

export function latestReportPath(agent: ReportAgent): string {
  return `agent-reports/${agent}/latest.md`;
}

export function formatReportUtc(date: Date): { iso: string; compact: string } {
  if (Number.isNaN(date.getTime())) {
    throw new ReportDocumentError('REPORT_INVALID', 'UTC timestamp is not a valid date.');
  }
  const iso = date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const compact = iso.replace(/[-:]/g, '');
  return { iso, compact };
}

export function historyReportPath(agent: ReportAgent, compactUtc: string, taskId: string): string {
  assertTaskId(taskId);
  if (!/^\d{8}T\d{6}Z$/.test(compactUtc)) {
    throw new ReportDocumentError('REPORT_INVALID', 'Archive timestamp is not a UTC compact stamp.');
  }
  return `agent-reports/${agent}/history/${compactUtc}-${taskId}.md`;
}

export function assertTaskId(taskId: string): void {
  if (!TASK_ID_PATTERN.test(taskId) || taskId.includes('..')) {
    throw new ReportDocumentError(
      'TASK_ID_INVALID',
      'TASK_ID must be 1-120 characters from [A-Za-z0-9._-] and must not contain a path.',
    );
  }
}

export function decodeReportUtf8(bytes: Uint8Array): string {
  if (bytes.includes(0)) {
    throw new ReportDocumentError('UTF8_INVALID', 'Report contains a NUL byte.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ReportDocumentError('UTF8_INVALID', 'Report is not valid UTF-8.');
  }
}

export function renderAgentReport(fields: AgentReportFields, notes?: string): string {
  validateReportFields(fields);
  const header = REQUIRED_REPORT_FIELDS.map(field => `${field}: ${fields[field]}`).join('\n');
  const extra = notes?.trim() ? `\n\n${notes.trim()}\n` : '\n';
  const document = `${header}${extra.startsWith('\n\n') ? extra : `\n${extra}`}`;
  assertSanitized(document);
  return document.endsWith('\n') ? document : `${document}\n`;
}

export function parseAgentReport(document: string, expectedAgent: ReportAgent): AgentReportFields {
  if (document.includes('\0')) {
    throw new ReportDocumentError('UTF8_INVALID', 'Report contains a NUL byte.');
  }
  assertSanitized(document);
  const fields = {} as AgentReportFields;
  for (const field of REQUIRED_REPORT_FIELDS) {
    const matches = document.match(new RegExp(`^${field}: (.+)$`, 'gm'));
    if (!matches || matches.length !== 1) {
      throw new ReportDocumentError('REPORT_INVALID', `Report must contain exactly one ${field} line.`);
    }
    const value = matches[0].slice(field.length + 2).trim();
    if (!value) {
      throw new ReportDocumentError('REPORT_INVALID', `${field} must be non-empty.`);
    }
    fields[field] = value;
  }
  if (!isReportAgent(fields.AGENT) || fields.AGENT !== expectedAgent) {
    throw new ReportDocumentError('AGENT_NOT_ALLOWED', 'Report AGENT does not match the publishing agent.');
  }
  assertTaskId(fields.TASK_ID);
  if (!UTC_PATTERN.test(fields.UTC)) {
    throw new ReportDocumentError('REPORT_INVALID', 'UTC must be YYYY-MM-DDTHH:MM:SSZ.');
  }
  if (!SHA_PATTERN.test(fields.OBSERVED_MAIN_SHA)) {
    throw new ReportDocumentError('REPORT_INVALID', 'OBSERVED_MAIN_SHA must be 40 lowercase hex characters.');
  }
  if (!/^[^/\s]+\/[^/\s]+$/.test(fields.REPOSITORY)) {
    throw new ReportDocumentError('REPORT_INVALID', 'REPOSITORY must be owner/name.');
  }
  return fields;
}

export function assertSanitized(document: string): void {
  if (SECRET_PATTERNS.some(pattern => pattern.test(document))) {
    throw new ReportDocumentError('SANITIZATION_REJECTED', 'Report matched a credential pattern.');
  }
  if (SENSITIVE_PATH_PATTERNS.some(pattern => pattern.test(document))) {
    throw new ReportDocumentError('SANITIZATION_REJECTED', 'Report matched a sensitive local path pattern.');
  }
}

export function redactUntrustedText(text: string): string {
  return text
    .replace(/x-access-token:[^@\s]+/gi, 'x-access-token:[REDACTED]')
    .replace(/https?:\/\/[^/\s:@]+:[^@\s]+@/gi, 'https://[REDACTED]@')
    .replace(/\bgh[pousr]_[A-Za-z0-9]+\b/g, '[REDACTED]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, '[REDACTED]');
}

function validateReportFields(fields: AgentReportFields): void {
  for (const field of REQUIRED_REPORT_FIELDS) {
    const value = fields[field];
    if (typeof value !== 'string' || value.trim() === '' || value.includes('\n') || value.includes('\r')) {
      throw new ReportDocumentError('REPORT_INVALID', `${field} must be a single non-empty line.`);
    }
  }
  if (!isReportAgent(fields.AGENT)) {
    throw new ReportDocumentError('AGENT_NOT_ALLOWED', 'AGENT is not in the allowlist.');
  }
  assertTaskId(fields.TASK_ID);
  if (!UTC_PATTERN.test(fields.UTC)) {
    throw new ReportDocumentError('REPORT_INVALID', 'UTC must be YYYY-MM-DDTHH:MM:SSZ.');
  }
  if (!SHA_PATTERN.test(fields.OBSERVED_MAIN_SHA)) {
    throw new ReportDocumentError('REPORT_INVALID', 'OBSERVED_MAIN_SHA must be 40 lowercase hex characters.');
  }
}
