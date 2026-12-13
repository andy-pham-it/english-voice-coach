import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { clearAuthCookie, checkAccessCode, hasValidSession, isAuthConfigured, requireAuth, setAuthCookie } from './auth.js';
import { env } from './env.js';
import { getDb } from './db/index.js';
import { spikeRuns } from './db/schema.js';
import { extractAndStore } from './extract/run.js';
import { answerDrill, DRILL_LIMIT_DEFAULT, DRILL_LIMIT_MAX, listDrill } from './review/drill.js';
import { getSessionDetail, listSessions } from './session/history.js';
import {
  appendEvents,
  deactivateMistake,
  endSession,
  getContext,
  rebrief,
  saveProfile,
  startSession,
  type SessionMode,
} from './session/service.js';
import type { CoachMode } from './db/schema.js';
import { COACH_MODES } from './db/schema.js';

export const eventsSchema = z.object({
  turns: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().min(1).max(8_000),
        audioMs: z.number().int().min(0).max(3_600_000).optional(),
        createdAt: z.string().datetime().optional(),
        // Thiếu field này thì zod lặng lẽ bỏ nó đi và cả chỉ số độ trễ không
        // bao giờ được lưu — không lỗi, không cảnh báo.
        firstWordMs: z.number().int().min(0).max(600_000).optional(),
        // Không khai báo thì zod bỏ field này âm thầm, idempotency mất tác dụng.
        key: z.string().min(1).max(120).optional(),
      }),
    )
    .max(200)
    .optional(),
  usage: z
    .object({
      audioSec: z.number().min(0).max(86_400).optional(),
      tokens: z.number().min(0).max(10_000_000).optional(),
    })
    .optional(),
});

const profileSchema = z.object({
  contentMd: z.string().min(1).max(8_000),
});

const authSchema = z.object({
  code: z.string().min(1).max(200),
});

/** Drill tự chấm: client chỉ được gửi hai kết quả, không gửi mốc thời gian. */
const drillAnswerSchema = z.object({
  kind: z.enum(['vocab', 'mistake']),
  id: z.number().int().positive(),
  outcome: z.enum(['again', 'correct']),
});

/** Spike gửi nguyên object kết quả đo; chỉ ràng buộc hai field cần để tra cứu. */
const spikeRunSchema = z.looseObject({
  run_id: z.string().min(1).max(100),
  test: z.string().min(1).max(200),
});

function fail(c: any, error: unknown) {
  const status = typeof (error as { status?: number })?.status === 'number' ? (error as { status: number }).status : 500;
  const message = error instanceof Error ? error.message : String(error);
  return c.json({ error: status === 500 ? 'internal_error' : 'request_failed', message }, status);
}

export function createApp() {
  const app = new Hono();

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      service: 'english-voice-coach',
      authConfigured: isAuthConfigured(),
      gemini: Boolean(env().GEMINI_API_KEY),
      groq: Boolean(env().GROQ_API_KEY),
      time: new Date().toISOString(),
    }),
  );

  app.post('/api/auth', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = authSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    const e = env();
    if (!e.ACCESS_CODE || !e.AUTH_SECRET) {
      // Dev không cấu hình auth: coi như đã đăng nhập để UI chạy được.
      return c.json({ ok: true, auth: 'disabled' });
    }
    if (!checkAccessCode(parsed.data.code, e.ACCESS_CODE)) {
      return c.json({ error: 'invalid_code' }, 401);
    }
    setAuthCookie(c);
    return c.json({ ok: true, auth: 'cookie' });
  });

  app.get('/api/auth/status', (c) => {
    const e = env();
    if (!isAuthConfigured()) return c.json({ auth: 'disabled', authenticated: e.NODE_ENV !== 'production' });
    return c.json({ auth: 'cookie', authenticated: hasValidSession(c) });
  });

  app.post('/api/auth/logout', (c) => {
    clearAuthCookie(c);
    return c.json({ ok: true });
  });

  // Nhận log của spike. Khác origin (spike deploy riêng) nên cần CORS; xác thực
  // bằng key riêng chứ không dùng cookie — spike không có phiên đăng nhập.
  app.use(
    '/api/spike-log',
    cors({
      origin: '*',
      allowMethods: ['POST', 'OPTIONS'],
      allowHeaders: ['content-type', 'x-spike-key'],
      maxAge: 86_400,
    }),
  );

  app.post('/api/spike-log', async (c) => {
    const e = env();
    if (e.SPIKE_LOG_KEY) {
      if (!checkAccessCode(c.req.header('x-spike-key') ?? '', e.SPIKE_LOG_KEY)) {
        return c.json({ error: 'invalid_key' }, 401);
      }
    } else if (e.NODE_ENV === 'production') {
      // Không có key thì không mở endpoint ghi DB cho bất kỳ ai.
      return c.json({ error: 'spike_log_disabled' }, 503);
    }

    const parsed = spikeRunSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);

    await getDb()
      .insert(spikeRuns)
      .values({ runId: parsed.data.run_id, payload: parsed.data })
      .onConflictDoNothing();
    return c.json({ ok: true });
  });

  app.use('/api/session/*', requireAuth);
  app.use('/api/context', requireAuth);
  app.use('/api/context/*', requireAuth);
  app.use('/api/sessions', requireAuth);
  app.use('/api/sessions/*', requireAuth);
  app.use('/api/mistakes/*', requireAuth);
  app.use('/api/drill', requireAuth);
  app.use('/api/drill/*', requireAuth);

  app.post('/api/session/start', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const mode = (body?.mode === 'ptt' ? 'ptt' : 'duplex') as SessionMode;
    // Chủ đề người dùng tự đặt. Cắt xuống một dòng, ≤120 ký tự: nó đi thẳng
    // vào systemInstruction nên không để xuống dòng lạ hay chuỗi quá dài.
    const rawTopic = typeof body?.topic === 'string' ? body.topic.replace(/\s+/g, ' ').trim() : '';
    const topic = rawTopic ? rawTopic.slice(0, 120) : undefined;
    // Vai AI: 'coach' (sửa lỗi từng lượt), 'interview' (giữ vai, không sửa),
    // 'reflex' (câu ngắn, cắt khi quá 20 giây). Giá trị lạ rơi về 'coach'.
    const coach: CoachMode = COACH_MODES.includes(body?.coach) ? (body.coach as CoachMode) : 'coach';
    try {
      const result = await startSession(getDb(), { mode, topic, coach });
      return c.json({
        session_id: result.session.id,
        resumed: result.resumed,
        started_at: result.session.startedAt.toISOString(),
        topic: result.session.topic,
        brief: result.brief,
        brief_tokens: result.briefTokens,
        recap: result.recap,
        model: result.model,
        live: result.live,
      });
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post('/api/session/:id/events', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_session_id' }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = eventsSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
    try {
      return c.json(await appendEvents(getDb(), id, parsed.data));
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post('/api/session/:id/rebrief', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_session_id' }, 400);
    try {
      const body = (await c.req.json().catch(() => null)) as { fallbackFrom?: unknown } | null;
      const fallbackFrom = typeof body?.fallbackFrom === 'string' ? body.fallbackFrom : undefined;
      const result = await rebrief(getDb(), id, { fallbackFrom });
      return c.json({
        brief: result.brief,
        brief_tokens: result.briefTokens,
        model: result.model,
        live: result.live,
      });
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post('/api/session/:id/end', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_session_id' }, 400);
    const body = await c.req.json().catch(() => ({}));
    const durationSec =
      typeof body?.durationSec === 'number' && body.durationSec >= 0 ? Math.round(body.durationSec) : undefined;
    try {
      return c.json(await endSession(getDb(), id, { durationSec }));
    } catch (error) {
      return fail(c, error);
    }
  });

  // Chạy lại bước trích xuất khi lần end trước timeout/fail.
  app.post('/api/session/:id/extract', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_session_id' }, 400);
    try {
      const result = await extractAndStore(getDb(), id);
      return c.json({
        topic: result.extraction.topic,
        summary: result.extraction.summary,
        corrections: result.corrections,
        items: result.extraction.corrections,
        phrases: result.extraction.new_phrases.map((p) => p.en),
        tomorrow: result.extraction.tomorrow,
        scores: result.extraction.rubric.length
          ? { rubric: result.extraction.rubric, modelAnswer: result.extraction.model_answer }
          : null,
      });
    } catch (error) {
      return fail(c, error);
    }
  });

  // History: chỉ đọc dữ liệu đã lưu, không tốn request LLM.
  app.get('/api/sessions', async (c) => {
    const raw = Number(c.req.query('limit'));
    const limit = Number.isInteger(raw) && raw > 0 && raw <= 100 ? raw : 20;
    try {
      return c.json({ sessions: await listSessions(getDb(), limit) });
    } catch (error) {
      return fail(c, error);
    }
  });

  app.get('/api/sessions/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_session_id' }, 400);
    try {
      const detail = await getSessionDetail(getDb(), id);
      return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404);
    } catch (error) {
      return fail(c, error);
    }
  });

  app.get('/api/context', async (c) => {
    try {
      return c.json(await getContext(getDb()));
    } catch (error) {
      return fail(c, error);
    }
  });

  app.put('/api/context/profile', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = profileSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    try {
      await saveProfile(getDb(), parsed.data.contentMd);
      return c.json({ ok: true });
    } catch (error) {
      return fail(c, error);
    }
  });

  app.delete('/api/mistakes/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_mistake_id' }, 400);
    try {
      const removed = await deactivateMistake(getDb(), id);
      return removed ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
    } catch (error) {
      return fail(c, error);
    }
  });

  app.get('/api/drill/due', async (c) => {
    const raw = Number(c.req.query('limit') ?? DRILL_LIMIT_DEFAULT);
    const limit = Number.isFinite(raw)
      ? Math.min(Math.max(Math.trunc(raw), 1), DRILL_LIMIT_MAX)
      : DRILL_LIMIT_DEFAULT;
    try {
      return c.json(await listDrill(getDb(), limit));
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post('/api/drill/answer', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = drillAnswerSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    try {
      const { kind, id, outcome } = parsed.data;
      return c.json(await answerDrill(getDb(), kind, id, outcome));
    } catch (error) {
      return fail(c, error);
    }
  });

  app.notFound((c) => c.json({ error: 'not_found', path: c.req.path }, 404));
  app.onError((error, c) => fail(c, error));

  return app;
}
