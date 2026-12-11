import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatOrb, ChatPanel } from './components/assistant';
import { CommandPalette, type Command } from './components/CommandPalette';
import { ControlCard, StatusCard } from './components/control';
import { LevelCard } from './components/level';
import { RunCard } from './components/run';
import { WifiCard } from './components/wifi';
import { Icon } from './components/Icon';
import { Card, Skeleton, TabBar, Topbar, VIEWS, isViewId, type ViewId } from './components/layout';
import { AnomalyCard, EnergyCard, ForecastCard, HistoryCard, KpiRow } from './components/panels';
import { Splash } from './components/Splash';
import { fmt, isNum } from './format';
import { useChat, useDashboard, useLive } from './hooks';
import { isApp } from './pwa';
import type { SceneState } from './scene/CalorimeterScene';
import type { Dashboard, RangeMinutes } from './types';

const Scene3D = lazy(() => import('./components/Scene3D'));
const VIEW_OUT_MS = 200;

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function SceneCard({ data, autoRotate, onToggleRotate, resetKey, onReset, active }: {
  data: Dashboard; autoRotate: boolean; onToggleRotate: () => void; resetKey: number; onReset: () => void; active: boolean;
}) {
  const live = data.live;
  const vessel = data.device.vessel;
  const state = useMemo<SceneState>(() => ({
    heightCm: live?.h ?? null,
    distanceCm: live?.d ?? null,
    tempC: live?.t ?? null,
    powerW: live?.p ?? null,
    sensorOk: isNum(live?.d),
    capMl: vessel.capMl,
    areaCm2: vessel.areaCm2,
    dEmptyCm: vessel.dEmptyCm,
  }), [live?.h, live?.d, live?.t, live?.p, vessel.capMl, vessel.areaCm2, vessel.dEmptyCm]);

  return (
    <Card id="mo-hinh" title="Mô hình 3D bình nhiệt lượng kế" icon="cube" className="span-8 scene-card" dark
      actions={
        <>
          <button type="button" className="icon-btn icon-btn--on-dark" aria-pressed={autoRotate} onClick={onToggleRotate}
            aria-label={autoRotate ? 'Tắt tự xoay' : 'Bật tự xoay'} title={autoRotate ? 'Tắt tự xoay' : 'Bật tự xoay'}>
            <Icon name="rotate" size={18} />
          </button>
          <button type="button" className="icon-btn icon-btn--on-dark" onClick={onReset} aria-label="Đặt lại góc nhìn" title="Đặt lại góc nhìn">
            <Icon name="reset" size={18} />
          </button>
        </>
      }>
      <div className="scene">
        <Suspense fallback={<Skeleton className="skeleton--scene" />}>
          <Scene3D state={state} autoRotate={autoRotate} resetKey={resetKey} active={active} />
        </Suspense>
        {data.meta.simulation && <span className="scene-badge">MÔ PHỎNG</span>}
        <dl className="scene-readout">
          <div><dt>Nhiệt độ</dt><dd className="mono">{fmt(live?.t, 1)} °C</dd></div>
          <div><dt>Công suất</dt><dd className="mono">{fmt(live?.p, 1)} W</dd></div>
          <div><dt>Nước</dt><dd className="mono">{isNum(live?.v) ? fmt(live!.v, 0) : '--'} ml</dd></div>
        </dl>
        <p className="scene-hint">Kéo để xoay · cuộn để phóng to</p>
      </div>
    </Card>
  );
}

function LoadingGrid() {
  return (
    <div className="grid" aria-busy="true" aria-label="Đang tải dashboard">
      <div className="kpis">{[0, 1, 2, 3].map((k) => <Skeleton key={k} className="skeleton--kpi" />)}</div>
      <Skeleton className="span-8 skeleton--hero" />
      <Skeleton className="span-4 skeleton--hero" />
    </div>
  );
}

function initialView(): ViewId {
  const h = window.location.hash.slice(1);
  return isViewId(h) ? h : 'tong-quan';
}

export default function App() {
  const [range, setRange] = useState<RangeMinutes>(360);
  const { data: dashboard, error, retry } = useDashboard(range);
  const fastLive = useLive(1000);
  // Bản live 1 giây mới hơn thì dùng thay cho bản trong dashboard (3 giây).
  const data = useMemo<Dashboard | null>(() => {
    if (!dashboard || !fastLive || !dashboard.live || fastLive.ts <= dashboard.live.ts) return dashboard;
    return { ...dashboard, live: fastLive };
  }, [dashboard, fastLive]);
  const chat = useChat();
  const [entered, setEntered] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [autoRotate, setAutoRotate] = useState(true);
  const [resetKey, setResetKey] = useState(0);

  // Chuyển trang: thẻ cũ mờ đi trước, rồi thẻ mới hiện dần.
  // Trang đã mở một lần được giữ lại (chỉ ẩn đi) để lần sau chuyển tức thì, mô hình 3D không phải dựng lại.
  const [view, setView] = useState<ViewId>(initialView);
  const [shown, setShown] = useState<ViewId>(view);
  const [visited, setVisited] = useState<ViewId[]>(() => [view]);
  const [leaving, setLeaving] = useState(false);
  const switchTimer = useRef<number | undefined>(undefined);
  const viewRef = useRef(view);
  viewRef.current = view;
  const go = useCallback((next: ViewId) => {
    if (next === viewRef.current) return;
    setView(next);
    setVisited((v) => (v.includes(next) ? v : [...v, next]));
    try {
      history.replaceState(null, '', `#${next}`);
    } catch {
      // Một số khung nhúng chặn đổi URL: bỏ qua.
    }
    window.clearTimeout(switchTimer.current);
    const apply = () => {
      setShown(next);
      setLeaving(false);
      window.scrollTo({ top: 0, behavior: 'auto' });
    };
    if (reducedMotion()) {
      apply();
      return;
    }
    setLeaving(true);
    switchTimer.current = window.setTimeout(apply, VIEW_OUT_MS);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // App đã cài: vuốt ngang để sang trang trước/sau (bỏ qua khi vuốt trên mô hình 3D, biểu đồ, thanh kéo).
  useEffect(() => {
    if (!isApp || !entered) return;
    let start: { x: number; y: number; t: number } | null = null;
    const onStart = (e: TouchEvent) => {
      const target = e.target as HTMLElement;
      start = e.touches.length === 1 && !target.closest('.scene, .chart, input, .level-chart, .chat-panel, .palette')
        ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() }
        : null;
    };
    const onEnd = (e: TouchEvent) => {
      if (!start) return;
      const dx = e.changedTouches[0].clientX - start.x;
      const dy = e.changedTouches[0].clientY - start.y;
      const fast = Date.now() - start.t < 600;
      start = null;
      if (!fast || Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
      const idx = VIEWS.findIndex((v) => v.id === viewRef.current);
      const next = VIEWS[idx + (dx < 0 ? 1 : -1)];
      if (next) go(next.id);
    };
    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchend', onEnd);
    };
  }, [entered, go]);

  const enterApp = useCallback(() => setEntered(true), []);

  const ask = useCallback((q: string) => {
    setChatOpen(true);
    chat.send(q);
  }, [chat]);

  const commands = useMemo<Command[]>(() => [
    ...VIEWS.map((v) => ({ id: `go-${v.id}`, label: `Mở trang: ${v.label}`, hint: v.hint, icon: v.icon, run: () => go(v.id) })),
    { id: 'chat', label: 'Mở trợ lý AI', hint: 'chatbot', icon: 'sparkle', run: () => setChatOpen(true) },
    { id: 'rotate', label: autoRotate ? 'Tắt tự xoay mô hình 3D' : 'Bật tự xoay mô hình 3D', icon: 'rotate', run: () => setAutoRotate((v) => !v) },
    { id: 'reset-view', label: 'Đặt lại góc nhìn 3D', icon: 'reset', run: () => { go('tong-quan'); setResetKey((k) => k + 1); } },
    { id: 'r15', label: 'Xem diễn biến 15 phút', hint: 'thí nghiệm', icon: 'chart', run: () => { setRange(15); go('thi-nghiem'); } },
    { id: 'r60', label: 'Xem diễn biến 1 giờ', hint: 'thí nghiệm', icon: 'chart', run: () => { setRange(60); go('thi-nghiem'); } },
    { id: 'r360', label: 'Xem diễn biến 6 giờ', hint: 'thí nghiệm', icon: 'chart', run: () => { setRange(360); go('thi-nghiem'); } },
    { id: 'q-overview', label: 'Hỏi: Tóm tắt tình hình', icon: 'chat', run: () => ask('Tóm tắt tình hình') },
    { id: 'q-eta', label: 'Hỏi: Khi nào nước đạt 60 °C?', icon: 'chat', run: () => ask('Khi nào nước đạt 60 °C?') },
    { id: 'refresh', label: 'Tải lại số liệu ngay', icon: 'refresh', run: retry },
  ], [autoRotate, ask, retry, go]);

  const alertCount = data?.insights.anomalies.active.length ?? 0;
  const stale = Boolean(error && data);

  function renderView(d: Dashboard, id: ViewId) {
    switch (id) {
      case 'thi-nghiem':
        return (
          <>
            <RunCard data={d} />
            <HistoryCard data={d} range={range} onRange={setRange} />
            <EnergyCard energy={d.insights.energy} />
          </>
        );
      case 'muc-nuoc':
        return <LevelCard data={d} />;
      case 'phan-tich':
        return (
          <>
            <ForecastCard reg={d.insights.regression} />
            <AnomalyCard anomalies={d.insights.anomalies} />
          </>
        );
      default:
        return (
          <>
            <KpiRow data={d} />
            <SceneCard data={d} autoRotate={autoRotate} onToggleRotate={() => setAutoRotate((v) => !v)}
              resetKey={resetKey} onReset={() => setResetKey((k) => k + 1)} active={shown === 'tong-quan'} />
            <div className="stack span-4">
              <ControlCard data={d} refresh={retry} />
              <StatusCard data={d} onAsk={() => setChatOpen(true)} />
              <WifiCard data={d} />
            </div>
          </>
        );
    }
  }

  const current = VIEWS.find((v) => v.id === shown)!;

  return (
    <>
      <div className="backdrop" aria-hidden="true">
        <span className="backdrop__blob backdrop__blob--1" />
        <span className="backdrop__blob backdrop__blob--2" />
        <span className="backdrop__blob backdrop__blob--3" />
        <span className="backdrop__blob backdrop__blob--4" />
      </div>

      {!entered && <Splash data={dashboard} failed={Boolean(error) && !dashboard} onEnter={enterApp} auto={isApp} />}

      {entered && (
        <div className="app app--enter">
          <a className="skip-link" href="#noi-dung">Bỏ qua tới nội dung</a>
          <div className="main">
            <Topbar data={data} stale={stale} onSearch={() => setPaletteOpen(true)} appTitle={isApp ? current.label : undefined} />
            {stale && (
              <div className="banner glass" role="alert">
                <Icon name="wifi" size={18} /> {error!.message} Đang tự thử lại mỗi 3 giây.
                <button type="button" className="btn btn--small" onClick={retry}>Thử lại</button>
              </div>
            )}
            <main id="noi-dung" tabIndex={-1} role="tabpanel" aria-labelledby={`tab-${shown}`}>
              <div className={`view-head ${leaving ? 'is-leaving' : ''}`} key={`head-${shown}`}>
                <h1>{current.label}</h1>
              </div>
              {!data ? (
                error ? (
                  <div className="error-state glass" role="alert">
                    <Icon name="alert" size={28} />
                    <h2>Không tải được dashboard</h2>
                    <p>{error.message}</p>
                    <button type="button" className="btn" onClick={retry}><Icon name="refresh" size={16} /> Thử lại</button>
                  </div>
                ) : (
                  <LoadingGrid />
                )
              ) : (
                visited.map((id) => (
                  <div key={id} className={`grid view ${leaving && id === shown ? 'is-leaving' : ''}`} hidden={id !== shown}>
                    {renderView(data, id)}
                  </div>
                ))
              )}
              <footer className="footer">
                <span>
                  {data?.device.mode === 'live'
                    ? `Thiết bị ${data.device.deviceId ?? 'ESP32'} · ${data.device.sampleCount} mẫu/24h`
                    : data?.device.mode === 'simulation'
                      ? 'Dữ liệu mô phỏng'
                      : ''}
                </span>
              </footer>
            </main>
          </div>
          <TabBar view={view} onChange={go} alertCount={alertCount} />
          <ChatOrb open={chatOpen} onClick={() => setChatOpen((o) => !o)} />
          <ChatPanel open={chatOpen} onClose={() => setChatOpen(false)} chat={chat} data={data} />
          <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} onAsk={ask} />
        </div>
      )}
    </>
  );
}
