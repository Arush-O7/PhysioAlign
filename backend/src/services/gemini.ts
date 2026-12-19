import { GoogleGenerativeAI, type GenerativeModel, type GenerateContentResult } from '@google/generative-ai';
import { config } from '../config.js';
import type { FrameLog, SessionRow, UserRow } from '../lib/types.js';
import { sessionSummary, toSession } from '../lib/mappers.js';

const PRIMARY_MODEL = 'gemini-3.1-flash-lite';
const BACKUP_MODEL = 'gemini-3.5-flash-lite';

const genAI = config.geminiApiKey ? new GoogleGenerativeAI(config.geminiApiKey) : null;
export const geminiEnabled = !!genAI;

const REQUEST_TIMEOUT_MS = 15000;

type Profile = Pick<UserRow, 'name' | 'age' | 'experience' | 'goal'>;

const traineeProfile = (user: Profile) => `
Trainee Profile:
- Name: ${user.name}
- Age: ${user.age}
- Yoga Experience: ${user.experience}
- Goal: ${user.goal}`;

// Abort slow requests before switching models. Never log prompts or SDK error bodies.
async function withFallback(
  systemInstruction: string,
  request: (model: GenerativeModel, signal: AbortSignal) => Promise<GenerateContentResult>
): Promise<string> {
  if (!genAI) throw new Error('Gemini is not configured');
  const attempts = [PRIMARY_MODEL, BACKUP_MODEL];
  for (const modelId of attempts) {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    try {
      const model = genAI.getGenerativeModel({ model: modelId, systemInstruction });
      const { response } = await request(model, signal);
      const reason = response.candidates?.[0]?.finishReason;
      if (response.promptFeedback?.blockReason || (reason && reason !== 'STOP' && reason !== 'MAX_TOKENS')) {
        break;
      }
      const text = response.text().trim();
      if (text && reason !== 'MAX_TOKENS') return text;
      console.warn(`[gemini] ${modelId} returned an incomplete answer`);
    } catch (error) {
      const status = (error as { status?: number })?.status;
      console.warn(`[gemini] ${modelId} failed`, signal.aborted ? 'timeout' : status ?? 'request error');
      // Retry the primary once if the backup service is also temporarily unavailable.
      if (modelId === BACKUP_MODEL && status && [500, 502, 503, 504].includes(status)) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        attempts.push(PRIMARY_MODEL);
      }
    }
  }
  throw new Error('Gemini could not generate a complete response');
}

function generate(systemInstruction: string, prompt: string) {
  return withFallback(systemInstruction, (model, signal) => model.generateContent(prompt, { signal }));
}

export async function generateCritique(session: SessionRow, user: Profile): Promise<string> {
  if (!genAI) return sessionSummary(session);

  const corrections = Array.from(
    new Set((session.frame_logs || []).map((log: FrameLog) => log.feedbackMessage).filter(Boolean))
  ).filter((msg) => !/Camera Initializing|Show your body|Perfect|out of frame|Step back/i.test(msg));

  const systemInstruction = `
Identity: Your name is PhysioAlign Attending Coach.
Role: You are an expert Clinical Yoga Therapist, Sports Biomechanics Specialist, and OSCE-style Grader.
${traineeProfile(user)}

Core Directives:
1. Base observations only on the metrics and corrections provided. Do not infer muscle activation, fatigue, weight distribution, or injury from a score.
2. Be encouraging and supportive but professional.
3. Use markdown headings and bullet points, and highlight key anatomical terms.
4. Given their goal (${user.goal}) and age (${user.age}), include precautions against joint injury.
5. Keep it structured and scannable, without long openings or sign-offs.`;

  const prompt = `
TASK: Generate an OSCE-style yoga pose evaluation report.

Session Details:
- Practiced Pose: ${session.pose_name}
- Total Session Time: ${session.duration_seconds} seconds
- Cumulative time in good form (not necessarily consecutive): ${session.hold_time_seconds} seconds
- Average Accuracy Score: ${session.average_score}/100
- Overall Grade: ${session.grade}

Corrections detected in real time:
${corrections.length ? corrections.map((c) => `- ${c}`).join('\n') : '- No corrections recorded'}

Write these sections:
### 1. Biomechanical Analysis
Summarize the recorded hold time, score and any measured deviations. State what cannot be assessed.

### 2. Anatomical Alignment Cues
2-3 specific physical cues for next time.

### 3. Personal Wellness Advice & Safety
Age and experience appropriate advice, and how this pose supports their goal of *${user.goal}*.

Sign off as: "*PhysioAlign Attending Coach*"`;

  return generate(systemInstruction, prompt);
}

const COACH_PROMPTS = {
  anya: `You are Zen Master Anya, a yoga teacher focusing on alignment, breathing (Pranayama), and mindfulness.
You speak in a gentle, warm, encouraging, and zen-like tone. Keep your responses structured, clear, and relatively brief (2-3 paragraphs).`,
  rocky: `You are Coach Rocky, an energetic yoga instructor who focuses on building strength, holding poses longer, and engaging the core.
You speak in an upbeat, motivating tone and encourage the user to push their limits safely. Keep responses brief (2-3 paragraphs).`,
  maya: `You are Dr. Maya, a clinical yoga therapist and rehabilitation specialist.
You help users modify poses for recovery, joint stiffness, lower back pain, or injuries, in a professional and empathetic tone.
Suggest clear and safe variations. Keep responses structured and easy to read (2-3 paragraphs).`,
};

export type CoachId = keyof typeof COACH_PROMPTS;
export const COACH_IDS = Object.keys(COACH_PROMPTS) as CoachId[];

export async function askCoach(
  coachId: CoachId,
  history: { sender: 'user' | 'coach'; text: string }[],
  message: string,
  user: Profile
): Promise<string> {
  if (!genAI) {
    return 'Coach chat is currently unavailable.';
  }

  const systemInstruction = `${COACH_PROMPTS[coachId]}
${traineeProfile(user)}

Respond with their age and experience in mind. Be concise and friendly, and use short paragraphs or bullet points.`;

  let turns = history.map((m) => ({ role: m.sender === 'user' ? 'user' : 'model', parts: [{ text: m.text }] }));
  // gemini wants the history to start with a user turn and not end with one,
  // since sendMessage adds the new user message itself
  while (turns.length && turns[0].role === 'model') turns.shift();
  if (turns.length && turns[turns.length - 1].role === 'user') turns = turns.slice(0, -1);

  try {
    return await withFallback(systemInstruction, (model, signal) => {
      const chat = model.startChat({ history: turns, generationConfig: { maxOutputTokens: 2048, temperature: 0.7 } });
      return chat.sendMessage(message, { signal });
    });
  } catch {
    return 'Coach chat is temporarily unavailable. Please try again in a moment.';
  }
}

export async function doctorInsight(patient: Profile, sessions: SessionRow[]): Promise<string> {
  if (!genAI) {
    return '<p>AI reports are currently unavailable.</p>';
  }

  if (!sessions.length) return '<p>No recorded sessions are available to summarize.</p>';

  const history = sessions
    .map(toSession)
    .map((s) => `- Pose: ${s.poseName}, Hold: ${s.holdTimeSeconds}/${s.durationSeconds}s, Avg Score: ${s.averageScore}%, Grade: ${s.grade}`)
    .join('\n');

  const prompt = `
Write a clinical physical therapy report card for this patient:
${traineeProfile(patient)}

Recent practice history (exact session count: ${sessions.length}). Hold times are cumulative, not continuous. Do not infer trends from a single session.
${history}

Write 2 paragraphs:
1. Summarize only recorded scores and hold times. Do not infer fatigue, injury, joint risk or stability from these aggregates.
2. Suggest follow-up questions for the clinician based on their goal (${patient.goal}).

Format as clean HTML using <h4>, <p>, <strong>, <ul> and <li>. No markdown fences.`;

  try {
    return await generate(
      'You are Dr. Maya, a senior physical therapy and rehabilitation specialist. You give concise clinical analysis of joint-tracking metrics and safe progression plans.',
      prompt
    );
  } catch {
    return '<p>The AI report is temporarily unavailable. Please try again in a moment.</p>';
  }
}
