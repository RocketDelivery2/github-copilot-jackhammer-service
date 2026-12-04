import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

describe('config', () => {
  const gitExecutable = path.resolve('test-git');

  it('defaults safe-mode and adaptive preview settings safely', async () => {
    const previousOpenAiKey = process.env.OPENAI_API_KEY;
    const previousGithubToken = process.env.GITHUB_TOKEN;
    const previousGitExecutable = process.env.GIT_EXECUTABLE_PATH;

    try {
      process.env.OPENAI_API_KEY = 'test-openai-key';
      process.env.GITHUB_TOKEN = 'test-github-token';
      process.env.GIT_EXECUTABLE_PATH = gitExecutable;
      const { parseConfig } = await import('../config.js');

      const parsed = parseConfig({
        OPENAI_API_KEY: 'test-openai-key',
        GITHUB_TOKEN: 'test-github-token',
        GIT_EXECUTABLE_PATH: gitExecutable,
      });
      const enabled = parseConfig({
        OPENAI_API_KEY: 'test-openai-key',
        GITHUB_TOKEN: 'test-github-token',
        GIT_EXECUTABLE_PATH: gitExecutable,
        ADAPTIVE_QUEUE_ENABLED: 'true',
      });

      assert.equal(parsed.ADAPTIVE_QUEUE_ENABLED, false);
      assert.equal(parsed.DRY_RUN, true);
      assert.equal(parsed.BRAIN_FALLBACK_ENABLED, true);
      assert.equal(parseConfig({
        OPENAI_API_KEY: 'test-openai-key',
        GITHUB_TOKEN: 'test-github-token',
        GIT_EXECUTABLE_PATH: gitExecutable,
        DRY_RUN: 'false',
      }).DRY_RUN, false);
      assert.equal(parseConfig({
        OPENAI_API_KEY: 'test-openai-key',
        GITHUB_TOKEN: 'test-github-token',
        GIT_EXECUTABLE_PATH: gitExecutable,
        DRY_RUN: 'true',
      }).DRY_RUN, true);
      assert.equal(parsed.GITHUB_REPO, 'github-copilot-jackhammer-service');
      assert.equal(parsed.REPO_URL, 'https://github.com/RocketDelivery2/github-copilot-jackhammer-service.git');
      assert.equal(parsed.GIT_EXECUTABLE_PATH, gitExecutable);
      assert.equal(parsed.ADAPTIVE_EVENT_JOURNAL_PATH, '.ai/adaptive-preview-event-journal.json');
      assert.equal(parsed.ADAPTIVE_EVENT_JOURNAL_RETENTION, 200);
      assert.equal(parsed.ADAPTIVE_PREVIEW_CAPTURE_SOURCE, 'recent-results');
      assert.equal(parsed.ADAPTIVE_PREVIEW_CAPTURE_LIMIT, 3);
      assert.equal(parsed.ADAPTIVE_PREVIEW_VALIDATION_PROBES, '');
      assert.equal(parsed.ADAPTIVE_PREVIEW_DECISION_INPUTS_FILE, '');
      assert.equal(parsed.ADAPTIVE_PREVIEW_APPROVAL_STATE_FILE, '');
      assert.equal(enabled.ADAPTIVE_QUEUE_ENABLED, true);
    } finally {
      restoreEnv('OPENAI_API_KEY', previousOpenAiKey);
      restoreEnv('GITHUB_TOKEN', previousGithubToken);
      restoreEnv('GIT_EXECUTABLE_PATH', previousGitExecutable);
    }
  });

  it('rejects invalid ADAPTIVE_PREVIEW_CAPTURE_SOURCE', async () => {
    const { parseConfig } = await import('../config.js');

    assert.throws(() => parseConfig({
      OPENAI_API_KEY: 'test-openai-key',
      GITHUB_TOKEN: 'test-github-token',
      GIT_EXECUTABLE_PATH: gitExecutable,
      ADAPTIVE_PREVIEW_CAPTURE_SOURCE: 'unknown-source',
    }));
  });

  it('supports documented close-issue alias and merge method settings', async () => {
    const { parseConfig } = await import('../config.js');

    const parsed = parseConfig({
      OPENAI_API_KEY: 'test-openai-key',
      GITHUB_TOKEN: 'test-github-token',
      GIT_EXECUTABLE_PATH: gitExecutable,
      CLOSE_ISSUE_AFTER_MERGE: 'true',
      MERGE_METHOD: 'rebase',
    });

    assert.equal(parsed.CLOSE_ISSUE_AFTER_MERGE, true);
    assert.equal(parsed.AUTO_CLOSE_ISSUE, true);
    assert.equal(parsed.MERGE_METHOD, 'rebase');
  });

  it('requires an absolute Git executable and an HTTPS repository URL', async () => {
    const { parseConfig } = await import('../config.js');
    const baseConfig = {
      OPENAI_API_KEY: 'test-openai-key',
      GITHUB_TOKEN: 'test-github-token',
      GIT_EXECUTABLE_PATH: gitExecutable,
    };

    assert.throws(() => parseConfig({ ...baseConfig, GIT_EXECUTABLE_PATH: 'git' }));
    assert.throws(() => parseConfig({ ...baseConfig, REPO_URL: 'ssh://git@example.invalid/repo.git' }));
    assert.throws(() => parseConfig({
      ...baseConfig,
      REPO_URL: 'https://test-user:test-password@example.invalid/repo.git',
    }));
  });
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
    return;
  }

  process.env[key] = value;
}
