import { describe, expect, it } from 'vitest';
import { profileFromApi, screenForProfile, store } from './store';

describe('screenForProfile', () => {
  const base = profileFromApi({ name: 'A', age: 30, experience: 'beginner', goal: 'balance', role: 'patient' });

  it('routes each role to its home screen', () => {
    expect(screenForProfile(base)).toBe('dashboard');
    expect(screenForProfile({ ...base, role: 'admin' })).toBe('admin');
    expect(screenForProfile({ ...base, role: 'doctor', approved: true })).toBe('doctor');
  });

  it('holds unapproved doctors and sends incomplete patients to onboarding', () => {
    expect(screenForProfile({ ...base, role: 'doctor', approved: false })).toBe('pending');
    expect(screenForProfile({ ...base, age: null as unknown as number })).toBe('onboarding');
  });

  it('defaults a missing care plan to an empty list', () => {
    expect(base.carePlan).toEqual([]);
  });
});

it('skips missing measurements but counts a measured zero score', async () => {
  store.startSession('tree', 'Tree Pose');
  const frame = { timestamp: 1, score: 0, angles: {}, feedbackMessage: '' };
  store.updateSessionLogs(frame);
  await store.completeActiveSession();
  expect(store.getState().activeSession).toMatchObject({ durationSeconds: 0, frameLogs: [] });
  expect(store.getState().screen).not.toBe('debrief');
  store.updateSessionLogs({ ...frame, angles: { leftKnee: 90 } });
  expect(store.getState().activeSession?.durationSeconds).toBe(1);
});
