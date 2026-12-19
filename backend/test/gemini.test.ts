import { afterEach, expect, it, vi } from 'vitest';
import { askCoach, doctorInsight, generateCritique } from '../src/services/gemini.js';
import type { SessionRow } from '../src/lib/types.js';

vi.mock('../src/config.js', () => ({ config: { geminiApiKey: 'test-only' } }));

const profile = { name: 'Demo', age: 32, experience: 'beginner', goal: 'balance' };
const session: SessionRow = {
  id: 'demo', user_id: 'test', pose_id: 'tree-pose', pose_name: 'Tree Pose', date: 1,
  duration_seconds: 1, hold_time_seconds: 1, average_score: 90, grade: 'A',
  ai_critique: null, critique_status: 'pending', critique_attempts: 0, frame_logs: [],
};
const reply = (text: string, finishReason = 'STOP') =>
  Response.json({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason }] });

function mockRequests() {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it('retries coach chat on the backup model after an outage and preserves context', async () => {
  const fetch = mockRequests()
    .mockResolvedValueOnce(Response.json({ error: { message: 'busy' } }, { status: 503 }))
    .mockResolvedValueOnce(reply('Second model answered'));
  const history = [{ sender: 'user' as const, text: 'Tree pose' }, { sender: 'coach' as const, text: 'Hello' }];
  expect(await askCoach('maya', history, 'Any tips?', profile)).toBe('Second model answered');
  expect(fetch.mock.calls[0][0]).toContain('gemini-3.1-flash-lite');
  expect(fetch.mock.calls[1][0]).toContain('gemini-3.5-flash-lite');
  expect(fetch.mock.calls[1][1].body).toContain('Tree pose');
  expect(fetch.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal);
});

it.each([['', 'STOP'], ['partial report', 'MAX_TOKENS']])('replaces incomplete critiques (%s)', async (text, reason) => {
  mockRequests().mockResolvedValueOnce(reply(text, reason)).mockResolvedValueOnce(reply('Full report'));
  expect(await generateCritique(session, profile)).toBe('Full report');
});

it('does not retry a safety block on another model', async () => {
  const fetch = mockRequests().mockResolvedValueOnce(Response.json({ promptFeedback: { blockReason: 'SAFETY' } }));
  expect(await askCoach('anya', [], 'Test', profile)).toContain('unavailable');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps critiques retryable and shows no invented advice when both models fail', async () => {
  mockRequests().mockRejectedValue(new Error('Network failure'));
  await expect(generateCritique(session, profile)).rejects.toThrow('Gemini');
  expect(await doctorInsight(profile, [session])).toBe('<p>The AI report is temporarily unavailable. Please try again in a moment.</p>');
  expect(await askCoach('rocky', [], 'Test', profile)).toContain('unavailable');
});

it('does not generate clinical observations without sessions', async () => {
  const fetch = mockRequests();
  expect(await doctorInsight(profile, [])).toContain('No recorded sessions');
  expect(fetch).not.toHaveBeenCalled();
});

it('includes the actual number of sessions in the clinician prompt', async () => {
  const fetch = mockRequests().mockResolvedValueOnce(reply('<p>Summary</p>'));
  await doctorInsight(profile, [session]);
  expect(fetch.mock.calls[0][1].body).toContain('exact session count: 1');
});

it('retries the primary once when the backup also returns a temporary server error', async () => {
  const outage = () => Response.json({ error: { message: 'busy' } }, { status: 503 });
  const fetch = mockRequests().mockResolvedValueOnce(outage()).mockResolvedValueOnce(outage())
    .mockResolvedValueOnce(reply('Recovered'));
  expect(await askCoach('maya', [], 'Test', profile)).toBe('Recovered');
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[2][0]).toBe(fetch.mock.calls[0][0]);
});
