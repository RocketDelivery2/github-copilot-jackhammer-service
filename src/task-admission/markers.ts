const BLOCK_START = '<!-- jackhammer-admission:v1';
const BLOCK_END = '-->';

export type AdmissionMarkers = {
  taskFingerprint: string;
  nonce: string;
  repositoryId: string;
  sourceCommitSha: string;
};

export type MarkerParse =
  | { kind: 'absent' }
  | { kind: 'ambiguous' }
  | { kind: 'ok'; markers: AdmissionMarkers };

const KEYS = {
  'Queue fingerprint': 'taskFingerprint',
  'Approval nonce': 'nonce',
  'Repository-Id': 'repositoryId',
  'Source-Commit': 'sourceCommitSha',
} as const;

export function renderAdmissionBody(markers: AdmissionMarkers): string {
  return [
    BLOCK_START,
    `Queue fingerprint: ${markers.taskFingerprint}`,
    `Approval nonce: ${markers.nonce}`,
    `Repository-Id: ${markers.repositoryId}`,
    `Source-Commit: ${markers.sourceCommitSha}`,
    BLOCK_END,
    '',
    'Offline admission preview. This body is not a live publish authorization.',
  ].join('\n');
}

export function parseAdmissionMarkers(body: string): MarkerParse {
  const blocks: string[] = [];
  let cursor = 0;
  while (cursor < body.length) {
    const start = body.indexOf(BLOCK_START, cursor);
    if (start === -1) break;
    const end = body.indexOf(BLOCK_END, start + BLOCK_START.length);
    if (end === -1) return { kind: 'ambiguous' };
    blocks.push(body.slice(start + BLOCK_START.length, end));
    cursor = end + BLOCK_END.length;
  }
  if (blocks.length === 0) return { kind: 'absent' };
  if (blocks.length > 1) return { kind: 'ambiguous' };

  const found = new Map<string, string>();
  for (const rawLine of blocks[0].split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const separator = line.indexOf(':');
    if (separator === -1) return { kind: 'ambiguous' };
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!(key in KEYS) || value.length === 0 || found.has(key)) return { kind: 'ambiguous' };
    found.set(key, value);
  }
  if (found.size !== Object.keys(KEYS).length) return { kind: 'ambiguous' };
  return {
    kind: 'ok',
    markers: {
      taskFingerprint: found.get('Queue fingerprint') ?? '',
      nonce: found.get('Approval nonce') ?? '',
      repositoryId: found.get('Repository-Id') ?? '',
      sourceCommitSha: found.get('Source-Commit') ?? '',
    },
  };
}
