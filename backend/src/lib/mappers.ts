import type { SessionRow, UserRow } from './types.js';

// the api speaks camelCase, the database snake_case. password hashes never leave here
export function toUser(row: UserRow) {
  return {
    id: row.user_id,
    name: row.name,
    email: row.email,
    age: row.age,
    experience: row.experience,
    goal: row.goal,
    role: row.role,
    doctorId: row.doctor_id,
    carePlan: row.care_plan ?? [],
    approved: row.approved,
  };
}

export function sessionSummary(row: SessionRow) {
  return `Personalized AI feedback is unavailable.

**${row.pose_name}** · Average score **${row.average_score}%** · Grade **${row.grade}** · Hold time **${row.hold_time_seconds} s**`;
}

export function toSession(row: SessionRow) {
  return {
    id: row.id,
    userId: row.user_id,
    poseId: row.pose_id,
    poseName: row.pose_name,
    date: row.date,
    durationSeconds: row.duration_seconds,
    holdTimeSeconds: row.hold_time_seconds,
    averageScore: row.average_score,
    grade: row.grade,
    // Replace the old canned assessment on read without rewriting patient history.
    aiCritique: row.ai_critique?.includes('Your core engagement was strong, and you maintained good stability in your torso.')
      ? sessionSummary(row)
      : row.ai_critique,
    critiqueStatus: row.critique_status,
    frameLogs: row.frame_logs ?? [],
  };
}
