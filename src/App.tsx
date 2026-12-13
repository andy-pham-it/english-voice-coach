import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, isCoachMode, type CoachMode, type ContextResult, type DrillItem, type EndResult, type SessionDetail, type SessionListItem, type StartResult, type TurnEvent } from './api';
import { LiveSession, type LiveStatus } from './live';
import { probeMicrophone, type MicProbe } from './mic';
import {
  appendLine,
  closeLastLine,
  selectFlushable,
  takePendingFirstWord,
  turnKey,
  type Line,
} from './sessionFlush';
import { createUsageTracker } from './usageDelta';

type View = 'home' | 'session' | 'summary' | 'context' | 'history' | 'drill';

const TAB_LABEL = { home: 'Home', drill: 'Drill', history: 'History', context: 'Context' } as const;

const fmtTime = (sec: number): string =>
  `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

const STATUS_LABEL: Record<LiveStatus, string> = {
  connecting: 'đang kết nối',
  ready: 'sẵn sàng',
  listening: 'đang nghe bạn',
  'ai-speaking': 'AI đang nói',
  error: 'lỗi',
  closed: 'đã đóng',
};

export default function App() {
  const [view, setView] = useState<View>('home');
  const [ctx, setCtx] = useState<ContextResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(false);

  const loadContext = useCallback(async () => {
    try {
      setCtx(await api.context());
      setLoadError(null);
      setNeedsAuth(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setNeedsAuth(true);
      else setLoadError(e instanceof Error ? e.message : 'không tải được dữ liệu');
    }
  }, []);

  useEffect(() => {
    void loadContext();
  }, [loadContext]);

  if (needsAuth) return <Login onDone={loadContext} />;

  return (
    <div className="app">
      <nav className="tabs">
        {(['home', 'drill', 'history', 'context'] as const).map((v) => (
          <button key={v} className={view === v ? 'tab on' : 'tab'} onClick={() => setView(v)}>
            {TAB_LABEL[v]}
          </button>
        ))}
        {view === 'session' && <span className="tab on">Session</span>}
        {view === 'summary' && <span className="tab on">Summary</span>}
      </nav>

      {loadError && <p className="error">{loadError}</p>}

      {view === 'home' && ctx && (
        <Home
          ctx={ctx}
          onStart={(mode, topic, coach) => {
            sessionStorage.setItem('mode', mode);
            sessionStorage.setItem('topic', topic ?? '');
            sessionStorage.setItem('coach', coach ?? 'coach');
            setView('session');
          }}
        />
      )}

      {view === 'session' && <Session onFinished={() => { setView('summary'); void loadContext(); }} />}

      {view === 'summary' && <Summary onContext={() => setView('context')} onHome={() => setView('home')} />}

      {view === 'history' && <History />}

      {view === 'drill' && <Drill />}

      {view === 'context' && ctx && (
        <Context ctx={ctx} reload={loadContext} />
      )}

      {!ctx && view !== 'session' && !loadError && <p className="hint">đang tải…</p>}
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="app narrow"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api.login(code);
          onDone();
        } catch {
          setError('sai access code');
        }
      }}
    >
      <h1>English Voice Coach</h1>
      <label htmlFor="code">Access code</label>
      <input id="code" type="password" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
      {error && <p className="error">{error}</p>}
      <button type="submit">Vào</button>
    </form>
  );
}

function Home({
  ctx,
  onStart,
}: {
  ctx: ContextResult;
  onStart: (mode: 'duplex' | 'ptt', topic?: string, coach?: CoachMode) => void;
}) {
  const [topic, setTopic] = useState('');
  const [coach, setCoach] = useState<CoachMode>('coach');
  const [mic, setMic] = useState<{ busy: boolean; result: MicProbe | null }>({ busy: false, result: null });

  const chips = ['daily standup', 'code review', 'technical disagreement', 'job interview'];

  const checkMic = async () => {
    setMic({ busy: true, result: null });
    try {
      setMic({ busy: false, result: await probeMicrophone() });
    } catch (e) {
      setMic({
        busy: false,
        result: { ok: false, level: 0, devices: 0, detail: e instanceof Error ? e.message : 'kiểm tra micro lỗi' },
      });
    }
  };

  return (
    <main className="stack">
      <section className="card">
        <h1>Hôm nay nói gì?</h1>
        <p className="hint">
          Tuần này: {ctx.week.minutes} phút · {ctx.week.sessions} phiên · hôm nay {Math.round(ctx.today.audioSec / 60)} phút
        </p>
        <label htmlFor="topic">Chủ đề (để trống thì app tự chọn)</label>
        <input
          id="topic"
          value={topic}
          maxLength={120}
          placeholder="ví dụ: explaining a database migration to my manager"
          onChange={(e) => setTopic(e.target.value)}
        />
        <div className="chips">
          {chips.map((c) => (
            <button key={c} type="button" className="chip" onClick={() => setTopic(c)}>
              {c}
            </button>
          ))}
        </div>
        <div className="row" role="group" aria-label="Vai của AI">
          <button
            type="button"
            className={coach === 'coach' ? 'primary' : 'chip'}
            aria-pressed={coach === 'coach'}
            onClick={() => setCoach('coach')}
          >
            Coach (sửa lỗi)
          </button>
          <button
            type="button"
            className={coach === 'interview' ? 'primary' : 'chip'}
            aria-pressed={coach === 'interview'}
            onClick={() => setCoach('interview')}
          >
            Phỏng vấn (không sửa)
          </button>
          <button
            type="button"
            className={coach === 'reflex' ? 'primary' : 'chip'}
            aria-pressed={coach === 'reflex'}
            onClick={() => setCoach('reflex')}
          >
            Phản xạ (20 giây)
          </button>
          <button
            type="button"
            className={coach === 'reason' ? 'primary' : 'chip'}
            aria-pressed={coach === 'reason'}
            onClick={() => setCoach('reason')}
          >
            Reason
          </button>
        </div>
        <p className="hint">
          {coach === 'reason'
            ? 'Structure: frame your point, support it, keep the conversation going.'
            : coach === 'interview'
              ? 'AI giữ vai người phỏng vấn: không sửa lỗi, hỏi tiếp, phản hồi gom ở phút thứ 8.'
              : coach === 'reflex'
                ? 'Hỏi nhanh, đáp trong 20 giây; AI cắt lời nếu bạn kể chuyện. Cuối buổi trả 3 câu dở nhất.'
                : 'AI sửa tối đa 2 lỗi mỗi lượt, đúng định dạng sai → đúng → lý do.'}
        </p>
        <div className="row">
          <button className="primary" onClick={() => onStart('duplex', topic.trim() || undefined, coach)}>
            Bắt đầu 10 phút
          </button>
          <button onClick={() => onStart('ptt', topic.trim() || undefined, coach)}>Push-to-talk</button>
        </div>
        <div className="row">
          <button className="link" onClick={checkMic} disabled={mic.busy}>
            {mic.busy ? 'đang kiểm tra micro…' : 'Kiểm tra micro'}
          </button>
          {mic.result && (
            <span className={mic.result.ok ? 'hint ok' : 'error'}>
              {mic.result.detail}
              {mic.result.devices > 1 ? ` (${mic.result.devices} micro)` : ''}
            </span>
          )}
        </div>
      </section>

      <section className="card">
        <h2>Phiên trước sẽ được nhắc</h2>
        {ctx.mistakes.length === 0 && <p className="hint">chưa có lỗi nào được ghi</p>}
        <ul className="list">
          {ctx.mistakes.slice(0, 5).map((m) => (
            <li key={m.id}>
              <code>{m.pattern}</code> ×{m.count}
              <div>
                <s>{m.wrong}</s> → <b>{m.right}</b>
              </div>
            </li>
          ))}
        </ul>
        {ctx.dueVocab.length > 0 && (
          <p className="hint">Đến hạn ôn: {ctx.dueVocab.map((v) => v.phrase).join(' · ')}</p>
        )}
      </section>
    </main>
  );
}

/** Live API cắt socket sau khoảng 10-15 phút; cho phép cứu phiên 2 lần là đủ. */
const MAX_AUTO_RECONNECT = 2;

function Session({ onFinished }: { onFinished: () => void }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [detail, setDetail] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [duplex, setDuplex] = useState(sessionStorage.getItem('mode') !== 'ptt');
  const [rebriefing, setRebriefing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resumed, setResumed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [typed, setTyped] = useState('');

  const liveRef = useRef<LiveSession | null>(null);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedRef = useRef<{ id: number; model: string } | null>(null);
  const startRef = useRef<Promise<StartResult> | null>(null);
  const sentRef = useRef(0);
  const linesRef = useRef<Line[]>([]);
  const seqRef = useRef(1);
  /** Số lần tự nối lại socket, số đang nối, và cờ "đã kết thúc" để không nối lại. */
  const autoRef = useRef({ count: 0, busy: false, ended: false });
  const fallbackAttemptedRef = useRef<Set<string>>(new Set());
  /** Độ trễ của tiếng đầu tiên gần nhất, chờ gắn vào lượt người học mới kế tiếp. */
  const pendingFirstWordRef = useRef<{ ms: number; at: number } | null>(null);
  /** Flush đang chạy; các flush khác chờ/chia sẻ thay vì gửi trùng snapshot. */
  const flushInFlightRef = useRef<Promise<boolean> | null>(null);
  /** Delta usage chưa commit; generation tăng mỗi lần nối socket mới. */
  const usageTrackerRef = useRef(createUsageTracker());
  const usageGenRef = useRef(0);
  /** Random per-mount token for turn idempotency keys (line ids restart per mount). */
  const mountTokenRef = useRef('');
  const mountedRef = useRef(true);

  linesRef.current = lines;

  const append = useCallback((role: Line['role'], text: string) => {
    // Độ trễ đo bằng năng lượng gắn vào lượt người học MỚI được tạo (không gắn
    // vào chunk gộp tiếp theo của cùng lượt) và chỉ khi còn tươi trong 60s.
    const last = linesRef.current[linesRef.current.length - 1];
    const willMerge = !!last && last.role === role && !last.closed;
    let firstWordMs: number | undefined;
    if (role === 'user' && !willMerge) {
      const taken = takePendingFirstWord(pendingFirstWordRef.current, Date.now());
      pendingFirstWordRef.current = null;
      if (taken !== null) firstWordMs = taken;
    }
    const line: Line = {
      id: seqRef.current++,
      role,
      text,
      createdAt: new Date().toISOString(),
      closed: false,
      ...(firstWordMs !== undefined ? { firstWordMs } : {}),
    };
    setLines((prev) => appendLine(prev, line));
  }, []);

  /**
   * Gửi các lượt đã đóng. Đuôi đang lớn chỉ được gửi khi `final` (kết thúc
   * phiên). Cursor chỉ tiến sau khi server nhận thành công; khi hỏng thì giữ
   * nguyên để lần sau gửi lại đúng snapshot đó. Trả false khi gửi hỏng để
   * `end()` quyết định thử lại thay vì âm thầm mất đoạn cuối.
   */
  const flush = useCallback((opts?: { final?: boolean }): Promise<boolean> => {
    const inFlight = flushInFlightRef.current;
    if (inFlight) {
      // Một flush thường đang chạy mà caller cần flush cuối: chờ nó xong rồi
      // chạy tiếp flush final, thay vì dùng chung kết quả của snapshot thường.
      if (!opts?.final) return inFlight;
      return inFlight.then(() => flush(opts));
    }
    const run = (async (): Promise<boolean> => {
      const started = startedRef.current;
      if (!started) return true;
      const all = linesRef.current;
      const flushableCount = selectFlushable(all, { final: opts?.final ?? false }).length;
      const from = sentRef.current;
      const pending = all.slice(from, flushableCount);
      const usage = usageTrackerRef.current.takeDelta();
      const hasUsage = usage.audioSec > 0 || usage.tokens > 0;
      if (pending.length === 0 && !hasUsage) return true;
      if (!mountTokenRef.current) mountTokenRef.current = Math.random().toString(36).slice(2, 10);
      const turns: TurnEvent[] = pending.map((l) => ({
        role: l.role,
        text: l.text,
        createdAt: l.createdAt,
        key: turnKey(started.id, mountTokenRef.current, l.id),
        ...(l.role === 'user' && l.firstWordMs !== undefined ? { firstWordMs: l.firstWordMs } : {}),
      }));
      try {
        await api.events(started.id, {
          ...(pending.length ? { turns } : {}),
          ...(hasUsage ? { usage } : {}),
        });
      } catch {
        return false;
      }
      sentRef.current = from + pending.length;
      if (hasUsage) usageTrackerRef.current.commitDelta(usage);
      return true;
    })();
    flushInFlightRef.current = run;
    void run.then(() => {
      if (flushInFlightRef.current === run) flushInFlightRef.current = null;
    });
    return run;
  }, []);

  /** Nối lại Live socket sau khi bị cắt: đẩy nốt turn đang chờ rồi xin token mới. */
  const resumeLive = useCallback(
    async (live: LiveSession) => {
      const id = startedRef.current?.id;
      if (!id || autoRef.current.busy) return;
      autoRef.current.busy = true;
      try {
        await flush();
        usageGenRef.current += 1;
        usageTrackerRef.current.reset();
        const { live: fresh, model } = await api.rebrief(id);
        if (!mountedRef.current) return;
        startedRef.current!.model = model;
        live.reconnect(fresh.socket, model);
        setNotice('đã nối lại — cứ nói tiếp');
        setError(null);
      } catch (e) {
        setNotice(null);
        setError(e instanceof Error ? e.message : 'không nối lại được');
      } finally {
        autoRef.current.busy = false;
      }
    },
    [flush],
  );

  const connect = useCallback(
    (started: StartResult) => {
      // StrictMode remount trong grace 300ms: socket cũ còn sống thì giữ nguyên
      // instance — token là single-use, gọi connect() lại bằng token đã dùng sẽ fail.
      const existing = liveRef.current;
      if (existing && (existing.connected || existing.connecting)) return;
      const live = new LiveSession({
        onStatus: (s, d) => {
          setStatus(s);
          setDetail(d ?? null);
        },
        onUserText: (t) => append('user', t),
        onAiText: (t) => append('assistant', t),
        onFirstWord: (ms) => {
          pendingFirstWordRef.current = { ms, at: Date.now() };
        },
        onTurnComplete: () => setLines((prev) => closeLastLine(prev)),
        onInterrupted: () => setLines((prev) => prev),
        onUsage: (u) => usageTrackerRef.current.onUsage(u, live.audioSeconds, usageGenRef.current),
        onClose: (intentional) => {
          if (intentional || autoRef.current.ended) return;
          // Model chết trước setupComplete (vd 503 high demand): thử model
          // kế tiếp đúng 1 lần cho mỗi model đã thử, thay vì đốt lượt reconnect
          // thường vốn luôn xin lại cùng một model.
          const currentModel = startedRef.current?.model;
          if (
            !live.setupCompleteReceived &&
            currentModel &&
            !fallbackAttemptedRef.current.has(currentModel)
          ) {
            fallbackAttemptedRef.current.add(currentModel);
            void (async () => {
              const id = startedRef.current?.id;
              if (!id) return;
              try {
                await flush();
                usageGenRef.current += 1;
                usageTrackerRef.current.reset();
                const result = await api.rebrief(id, currentModel);
                if (!mountedRef.current) return;
                startedRef.current!.model = result.model;
                setNotice('đang chuyển sang model dự phòng…');
                live.reconnect(result.live.socket, result.model);
              } catch (e) {
                if (e instanceof ApiError && e.status === 503) {
                  setError('AI đang quá tải ở mọi model — bấm “Kết thúc” để lưu phiên này rồi thử lại sau.');
                } else {
                  setError(e instanceof Error ? e.message : 'không nối lại được');
                }
              }
            })();
            return;
          }
          // Google cắt socket giữa phiên (thường sau ~10-15 phút hoặc khi mạng
          // đổi Wi-Fi ↔ 4G). Transcript trên server vẫn còn: nối lại bằng token
          // mới + brief mới, giới hạn 2 lần để không lặp vô hạn.
          if (autoRef.current.count >= MAX_AUTO_RECONNECT) {
            setError('Mất kết nối với AI và đã thử nối lại 2 lần. Bấm “Kết thúc” để lưu phiên này rồi bắt đầu phiên mới.');
            return;
          }
          if (autoRef.current.busy) return;
          autoRef.current.count += 1;
          setNotice('mất kết nối — đang nối lại…');
          void resumeLive(live);
        },
      });
      liveRef.current = live;
      live.setDuplex(duplex);
      live.connect(started.live.socket, started.model);
    },
    [append, duplex, resumeLive],
  );

  useEffect(() => {
    mountedRef.current = true;
    if (disconnectTimerRef.current) {
      clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
    let cancelled = false;
    (async () => {
      // StrictMode ở dev mount effect hai lần; nếu gọi api.start hai lần thì
      // tạo hai row session (đã gặp: id 25 và 26). Giữ một promise dùng chung.
      const storedCoach = sessionStorage.getItem('coach');
      startRef.current ??= api.start(
        duplex ? 'duplex' : 'ptt',
        sessionStorage.getItem('topic') || undefined,
        isCoachMode(storedCoach) ? storedCoach : 'coach',
      );
      const started = await startRef.current;
      if (cancelled) return;
      const sessionId = started.session_id;
      if (!Number.isInteger(sessionId)) throw new Error('server không trả session_id');
      // Nối lại phiên cũ: đồng hồ trên máy bắt đầu từ 0, nhưng phiên đã chạy
      // được một lúc rồi. Lấy started_at để hiển thị và để `end` ghi đúng
      // durationSec, không ghi 0 giây cho một phiên 20 phút.
      const elapsed = started.started_at ? Math.round((Date.now() - Date.parse(started.started_at)) / 1000) : 0;
      if (Number.isFinite(elapsed) && elapsed > 0) setSeconds(elapsed);
      startedRef.current = { id: sessionId, model: started.model };
      sessionStorage.setItem('session_id', String(sessionId));
      setResumed(started.resumed);
      connect(started);
    })().catch((e) => setError(e instanceof Error ? e.message : 'không kết nối được'));

    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    const flusher = setInterval(() => void flush(), 15_000);
    return () => {
      cancelled = true;
      mountedRef.current = false;
      clearInterval(timer);
      clearInterval(flusher);
      // Rời màn Session (đổi tab): đóng mic/socket sau 300ms grace. Remount
      // trong grace (StrictMode) huỷ timer này ở đầu effect và tái dùng instance.
      if (disconnectTimerRef.current) clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = setTimeout(() => liveRef.current?.disconnect(), 300);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Giữ màn hình sáng: Android tắt màn hình là Chrome treo mic và phiên chết.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let released = false;

    const acquire = async () => {
      if (released || document.visibilityState !== 'visible') return;
      try {
        lock = await navigator.wakeLock?.request('screen') ?? null;
      } catch { /* pin yếu hoặc trình duyệt từ chối — không chặn phiên */ }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void acquire();
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisibility);
      void lock?.release().catch(() => {});
    };
  }, []);

  useEffect(() => {
    liveRef.current?.setDuplex(duplex);
    sessionStorage.setItem('mode', duplex ? 'duplex' : 'ptt');
  }, [duplex]);

  const end = async () => {
    if (ending) return;
    setEnding(true);
    autoRef.current.ended = true;
    // Đóng băng lượt đang mở rồi disconnect TRƯỚC khi flush cuối: chunk đến
    // muộn trong lúc POST không còn nối vào dòng đã gửi. Đoạn cuối phải tới
    // server trước khi api.end; gửi hỏng thì thử lại đúng một lần, và nếu
    // trong lúc chờ có dòng mới thì gửi tiếp cho tới khi ổn định.
    linesRef.current = closeLastLine(linesRef.current);
    setLines(linesRef.current);
    liveRef.current?.disconnect();
    let flushed = await flush({ final: true });
    if (!flushed) flushed = await flush({ final: true });
    let guard = 0;
    while (flushed && linesRef.current.length > sentRef.current && guard++ < 5) {
      flushed = await flush({ final: true });
    }
    if (flushed && linesRef.current.length > sentRef.current) flushed = false;
    if (!flushed) {
      autoRef.current.ended = false;
      setEnding(false);
      setError('Chưa gửi được đoạn cuối — bấm “Kết thúc” để thử lại.');
      return;
    }
    const id = startedRef.current?.id;
    if (id) {
      try {
        const result = await api.end(id, seconds);
        sessionStorage.setItem('summary', result.summary ?? '');
        sessionStorage.setItem('summary_extract', result.extract);
        sessionStorage.setItem('summary_data', JSON.stringify(result));
        sessionStorage.setItem('summary_session', String(id));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'không kết thúc được phiên');
        setEnding(false);
        return;
      }
    }
    onFinished();
  };

  const rebrief = async () => {
    const id = startedRef.current?.id;
    if (!id || rebriefing) return;
    setRebriefing(true);
    try {
      await flush();
      usageGenRef.current += 1;
      usageTrackerRef.current.reset();
      const { live, model } = await api.rebrief(id);
      if (!mountedRef.current) return;
      startedRef.current!.model = model;
      liveRef.current?.reconnect(live.socket, model);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'không nạp lại được ngữ cảnh');
    } finally {
      setRebriefing(false);
    }
  };

  return (
    <main className="stack session">
      <div className="session-head">
        <span className={status === 'error' ? 'dot error' : 'dot'} />
        <b>{fmtTime(seconds)}</b>
        <span className="hint">
          {STATUS_LABEL[status]}
          {/* Lý do phải hiện ở mọi trạng thái lỗi: ẩn đi thì người dùng chỉ thấy
              "lỗi" mà không biết mic bị chặn quyền hay mạng hỏng. */}
          {detail && status !== 'connecting' ? ` (${detail})` : ''}
        </span>
        {notice && <span className="hint ok">{notice}</span>}
      </div>

      <div className="transcript" aria-live="polite">
        {lines.map((l) => (
          <p key={l.id} className={l.role === 'user' ? 'bubble user' : 'bubble ai'}>
            {l.text}
          </p>
        ))}
        {lines.length === 0 && (
          <p className="hint">
            {resumed
              ? 'Đang nối lại phiên trước (trong vòng 15 phút). Cứ nói tiếp, transcript cũ vẫn được giữ.'
              : 'Bắt đầu nói khi trạng thái là “sẵn sàng”.'}
          </p>
        )}
      </div>

      <label className="switch">
        <input type="checkbox" checked={duplex} onChange={(e) => setDuplex(e.target.checked)} />
        Luôn mở mic (cần tai nghe)
      </label>

      {duplex ? (
        <p className="hint center">Đang full-duplex — cứ nói, AI sẽ tự nhường lượt.</p>
      ) : (
        <button
          className="talk"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            liveRef.current?.startTalking();
          }}
          onPointerUp={() => liveRef.current?.stopTalking()}
          onPointerLeave={() => liveRef.current?.stopTalking()}
        >
          Giữ để nói
        </button>
      )}

      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          const text = typed.trim();
          if (!text) return;
          liveRef.current?.sendText(text);
          setTyped('');
        }}
      >
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="Không tiện nói? Gõ câu tiếng Anh…"
          disabled={status === 'connecting' || status === 'closed'}
        />
        <button type="submit" disabled={!typed.trim() || status === 'connecting' || status === 'closed'}>
          Gửi
        </button>
      </form>

      <div className="row">
        <button onClick={() => void rebrief()} disabled={rebriefing || status === 'closed'}>
          {rebriefing ? 'đang nạp lại…' : 'Nhắc AI'}
        </button>
        <button className="danger" onClick={() => void end()} disabled={ending}>
          {ending ? 'đang xử lý…' : 'End'}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </main>
  );
}

function speak(text: string) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US';
  u.rate = 0.85;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

function Summary({ onContext, onHome }: { onContext: () => void; onHome: () => void }) {
  const [data, setData] = useState<EndResult | null>(() => {
    try {
      return JSON.parse(sessionStorage.getItem('summary_data') || 'null') as EndResult | null;
    } catch {
      return null;
    }
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const id = Number(sessionStorage.getItem('summary_session') || 0) || data?.sessionId || 0;
  const minutes = data?.durationSec ? Math.max(1, Math.round(data.durationSec / 60)) : 0;

  const retry = async () => {
    if (!id || busy) return;
    setBusy(true);
    setErr('');
    try {
      const result = await api.extract(id);
      const next: EndResult = {
        ...(data ?? { sessionId: id, status: 'ended', durationSec: minutes * 60, alreadyEnded: true, corrections: 0 }),
        summary: result.summary,
        topic: result.topic ?? data?.topic ?? null,
        extract: 'done',
        items: result.items,
        phrases: result.phrases,
        tomorrow: result.tomorrow,
        scores: result.scores,
      };
      setData(next);
      sessionStorage.setItem('summary', next.summary ?? '');
      sessionStorage.setItem('summary_extract', 'done');
      sessionStorage.setItem('summary_data', JSON.stringify(next));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'chạy lại không được');
    } finally {
      setBusy(false);
    }
  };

  const pending = data ? data.extract !== 'done' && data.extract !== 'skipped' : false;

  // Tự chạy lại một lần khi lần end trước timeout/fail, để người dùng không
  // phải bấm "Phân tích lại". Chỉ một lần: không đốt request LLM lặp lại.
  const autoRan = useRef(false);
  useEffect(() => {
    if (autoRan.current || !id || !pending) return;
    autoRan.current = true;
    void retry();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="stack">
      <section className="card">
        <h1>Xong phiên</h1>
        <p className="hint">
          {data?.topic ? data.topic : 'chưa rõ chủ đề'}
          {minutes ? ` · ${minutes} phút` : ''}
        </p>
        {data?.summary ? <p>{data.summary}</p> : <p className="hint">Chưa phân tích xong — nội dung phiên vẫn đã được lưu.</p>}

        {data?.latency && (
          <p className="hint">
            Độ trễ điển hình: <b>{(data.latency.medianMs / 1000).toFixed(1)}s</b> từ lúc AI nói xong tới tiếng
            đầu tiên ({data.latency.count} lượt). Mục tiêu: dưới 3 giây.
          </p>
        )}

        {data?.scores && data.scores.rubric.length > 0 && (
          <>
            <h2>Điểm theo tiêu chí</h2>
            <ul className="list">
              {data.scores.rubric.map((r, i) => (
                <li key={i}>
                  <b>{r.criterion}</b>: {r.score}/5
                  {r.evidence ? <div className="hint">{r.evidence}</div> : null}
                </li>
              ))}
            </ul>
            {data.scores.modelAnswer && (
              <>
                <h2>Câu trả lời mẫu</h2>
                <p>
                  {data.scores.modelAnswer}{' '}
                  <button className="say" onClick={() => speak(data.scores!.modelAnswer)}>
                    Đọc
                  </button>
                </p>
              </>
            )}
          </>
        )}

        {pending && (
          <div className="row">
            <button onClick={retry} disabled={busy}>
              {busy ? 'đang phân tích…' : 'Phân tích lại'}
            </button>
            {err && <span className="error">{err}</span>}
          </div>
        )}

        {(data?.tomorrow?.length ?? 0) > 0 && (
          <>
            <h2>3 câu dùng ngay mai</h2>
            <ul className="list">
              {data!.tomorrow!.map((t, i) => (
                <li key={i}>
                  {i + 1}. “{t.en}”{' '}
                  <button className="say" onClick={() => speak(t.en)}>
                    Đọc
                  </button>
                  <div className="hint">
                    {t.vi} · {t.tag}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}

        {(data?.items?.length ?? 0) > 0 && (
          <>
            <h2>Lỗi đã sửa</h2>
            <ul className="list">
              {data!.items!.map((c, i) => (
                <li key={i}>
                  <s>{c.wrong}</s> → {c.right}
                  <div className="hint">
                    {c.pattern}
                    {c.note ? ` · ${c.note}` : ''}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}

        {(data?.phrases?.length ?? 0) > 0 && (
          <>
            <h2>Cụm từ đáng nhớ</h2>
            <p>{data!.phrases!.join(' · ')}</p>
          </>
        )}

        <div className="row">
          <button onClick={onContext}>Xem Context</button>
          <button className="primary" onClick={onHome}>
            Về Home
          </button>
        </div>
      </section>
    </main>
  );
}

function Context({ ctx, reload }: { ctx: ContextResult; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState(ctx.profile);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => setDraft(ctx.profile), [ctx.profile]);

  const tokenLine = useMemo(
    () => `Brief hiện tại: ${ctx.briefTokens ?? 0} tokens${ctx.briefSessionId ? ` (phiên #${ctx.briefSessionId})` : ''}`,
    [ctx.briefTokens, ctx.briefSessionId],
  );

  return (
    <main className="stack">
      <section className="card">
        <h2>Profile</h2>
        <p className="hint">Markdown. Càng cụ thể càng tốt — đây là thứ AI đọc mỗi phiên.</p>
        <textarea rows={12} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div className="row">
          <button
            className="primary"
            disabled={saving || draft === ctx.profile}
            onClick={async () => {
              setSaving(true);
              try {
                await api.saveProfile(draft);
                await reload();
                setSaved(true);
                setTimeout(() => setSaved(false), 1500);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? 'đang lưu…' : 'Lưu profile'}
          </button>
          {saved && <span className="hint">đã lưu</span>}
        </div>
      </section>

      <section className="card">
        <h2>Brief đã nạp</h2>
        <p className="hint">{tokenLine}</p>
        <pre className="brief">{ctx.brief ?? '(chưa có phiên nào)'}</pre>
      </section>

      <section className="card">
        <h2>Lỗi đang lặp</h2>
        {ctx.mistakes.length === 0 && <p className="hint">chưa có</p>}
        <ul className="list">
          {ctx.mistakes.map((m) => (
            <li key={m.id}>
              <code>{m.pattern}</code> ×{m.count}
              <div>
                <s>{m.wrong}</s> → <b>{m.right}</b>
              </div>
              <button
                className="link"
                onClick={async () => {
                  await api.removeMistake(m.id);
                  await reload();
                }}
              >
                xoá
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Cụm từ</h2>
        {ctx.dueVocab.length === 0 && <p className="hint">chưa có</p>}
        <ul className="list">
          {ctx.dueVocab.map((v) => (
            <li key={v.id}>
              <b>{v.phrase}</b> <span className="hint">×{v.count}</span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

const fmtDate = (iso: string): string =>
  new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const fmtMinutes = (sec: number | null): string => (sec ? `${Math.max(1, Math.round(sec / 60))} phút` : '');

function History() {
  const [items, setItems] = useState<SessionListItem[] | null>(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .listSessions(30)
      .then((r) => {
        if (!cancelled) setItems(r.sessions);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'không tải được lịch sử');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const open = async (id: number) => {
    if (openId === id) {
      setOpenId(null);
      setDetail(null);
      return;
    }
    setOpenId(id);
    setDetail(null);
    setError('');
    setLoading(true);
    try {
      setDetail(await api.sessionDetail(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'không tải được phiên');
    } finally {
      setLoading(false);
    }
  };

  const corrections = detail?.turns.flatMap((t) => t.corrections ?? []) ?? [];

  return (
    <main className="stack">
      <section className="card">
        <h1>Lịch sử</h1>
        {error && <p className="error">{error}</p>}
        {items === null && !error && <p className="hint">đang tải…</p>}
        {items?.length === 0 && <p className="hint">chưa có phiên nào</p>}

        <ul className="list">
          {items?.map((s) => (
            <li key={s.id}>
              <button className="link" onClick={() => void open(s.id)}>
                {openId === s.id ? '▾' : '▸'} {fmtDate(s.startedAt)}
                {s.topic ? ` · ${s.topic}` : ' · chưa rõ chủ đề'}
              </button>
              <div className="hint">
                {fmtMinutes(s.durationSec)}
                {fmtMinutes(s.durationSec) ? ' · ' : ''}
                {s.corrections} lỗi
                {s.status === 'active' ? ' · đang mở' : ''}
              </div>
              {s.summary && openId !== s.id && <div className="hint">{s.summary}</div>}

              {openId === s.id && (
                <div>
                  {loading && <p className="hint">đang tải phiên…</p>}
                  {detail?.id === s.id && (
                    <>
                      {detail.summary && <p>{detail.summary}</p>}
                      {corrections.length > 0 && (
                        <>
                          <h2>Lỗi đã sửa</h2>
                          <ul className="list">
                            {corrections.map((c, i) => (
                              <li key={i}>
                                <s>{c.wrong}</s> → {c.right}
                                <div className="hint">
                                  {c.pattern}
                                  {c.note ? ` · ${c.note}` : ''}
                                </div>
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                      <h2>Transcript</h2>
                      <div className="transcript">
                        {detail.turns.map((t) => (
                          <p key={t.id} className={t.role === 'user' ? 'bubble user' : 'bubble ai'}>
                            {t.text}
                          </p>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

/**
 * Ôn nhanh, không dùng Live API: chỉ đọc item đã đến hạn và ghi kết quả tự chấm.
 * Lịch do server quyết định (server/review/schedule.ts); client không gửi mốc thời gian.
 */
function Drill() {
  const [items, setItems] = useState<DrillItem[] | null>(null);
  const [error, setError] = useState('');
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tally, setTally] = useState({ correct: 0, again: 0 });
  const [toast, setToast] = useState('');

  const load = useCallback(async () => {
    setItems(null);
    setError('');
    setIndex(0);
    setRevealed(false);
    setTally({ correct: 0, again: 0 });
    setToast('');
    try {
      setItems((await api.drillDue(12)).items);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'không tải được danh sách ôn');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const current = items?.[index];

  const grade = useCallback(
    async (outcome: 'again' | 'correct') => {
      if (!current || busy) return;
      setBusy(true);
      try {
        const res = await api.drillAnswer(current.kind, current.id, outcome);
        const days = Math.max(1, Math.round((Date.parse(res.nextReview) - Date.now()) / 86_400_000));
        setToast(`${outcome === 'correct' ? 'đúng' : 'sai'} → ôn lại sau ${days} ngày`);
        setTally((t) => ({ ...t, [outcome]: t[outcome] + 1 }));
        setRevealed(false);
        setIndex((i) => i + 1);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'không ghi được kết quả');
      } finally {
        setBusy(false);
      }
    },
    [current, busy],
  );

  // Space/Enter hiện đáp án, ← sai, → đúng. Trên điện thoại vẫn dùng nút.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!current) return;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (!revealed) setRevealed(true);
        return;
      }
      if (!revealed) return;
      if (e.key === 'ArrowLeft' || e.key === '1') void grade('again');
      if (e.key === 'ArrowRight' || e.key === '2') void grade('correct');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, revealed, grade]);

  if (error) return <p className="error">{error}</p>;
  if (!items) return <p className="hint">đang tải…</p>;

  if (items.length === 0) {
    return (
      <main className="stack">
        <section className="card">
          <h2>Không có gì đến hạn</h2>
          <p className="hint">
            Drill chỉ hiện cụm và lỗi đã tới hạn ôn. Chạy một phiên nói để sinh dữ liệu, hoặc quay lại sau — lịch ôn
            giãn dần 3 → 7 → 14 → 30 ngày.
          </p>
          <div className="row">
            <button className="primary" onClick={() => void load()}>
              Tải lại
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (!current) {
    return (
      <main className="stack">
        <section className="card">
          <h2>Xong {items.length} thẻ</h2>
          <p className="hint">
            đúng {tally.correct} · sai {tally.again}
          </p>
          <div className="row">
            <button className="primary" onClick={() => void load()}>
              Ôn tiếp
            </button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="stack">
      <p className="hint">
        {index + 1}/{items.length} · đúng {tally.correct} · sai {tally.again}
      </p>
      {toast && <p className="hint">{toast}</p>}

      <section className="card drill">
        {current.kind === 'mistake' ? (
          <>
            <p className="hint">Bạn đã nói</p>
            <p className="drill-front">
              <s>{current.wrong}</s>
            </p>
            {revealed && (
              <div className="drill-back">
                <p className="hint">Nên nói</p>
                <p>
                  <b>{current.right}</b>
                </p>
                {current.note && <p className="hint">{current.note}</p>}
                <p className="hint">
                  pattern: {current.pattern} · đã sai {current.count} lần
                </p>
              </div>
            )}
          </>
        ) : current.example ? (
          <>
            <p className="hint">Nói lại bằng tiếng Anh</p>
            <p className="drill-front">{current.example}</p>
            {revealed && (
              <div className="drill-back">
                <p>
                  <b>{current.phrase}</b>
                </p>
                <p className="hint">đã gặp {current.count} lần</p>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="hint">Cụm này còn nhớ không?</p>
            <p className="drill-front">{current.phrase}</p>
            {revealed && <p className="hint">tự chấm ở hai nút bên dưới</p>}
          </>
        )}
      </section>

      <div className="row drill-actions">
        {!revealed ? (
          <button className="primary" onClick={() => setRevealed(true)}>
            Hiện đáp án
          </button>
        ) : (
          <>
            <button disabled={busy} onClick={() => void grade('again')}>
              Sai (←)
            </button>
            <button className="primary" disabled={busy} onClick={() => void grade('correct')}>
              Đúng (→)
            </button>
          </>
        )}
      </div>
    </main>
  );
}
