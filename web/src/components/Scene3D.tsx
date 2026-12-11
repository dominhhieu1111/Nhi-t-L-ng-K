import { useEffect, useRef, useState } from 'react';
import { fmt } from '../format';
import { CalorimeterScene, webglAvailable, type SceneState } from '../scene/CalorimeterScene';
import { Fallback3D } from './Fallback3D';

interface Props {
  state: SceneState;
  autoRotate: boolean;
  resetKey: number;
  active?: boolean;
}

// Được tải lười (React.lazy) để Three.js nằm ở chunk riêng, trang đầu tải nhanh hơn.
export default function Scene3D({ state, autoRotate, resetKey, active = true }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const hRef = useRef<HTMLSpanElement>(null);
  const dRef = useRef<HTMLSpanElement>(null);
  const fullRef = useRef<HTMLSpanElement>(null);
  const sceneRef = useRef<CalorimeterScene | null>(null);
  const [supported] = useState(webglAvailable);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!supported || !hostRef.current || !hRef.current || !dRef.current || !fullRef.current) return;
    try {
      sceneRef.current = new CalorimeterScene(hostRef.current, { h: hRef.current, d: dRef.current, full: fullRef.current });
    } catch {
      setFailed(true);
    }
    return () => {
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [supported]);

  useEffect(() => {
    sceneRef.current?.update(state);
  }, [state]);

  useEffect(() => {
    sceneRef.current?.setAutoRotate(autoRotate);
  }, [autoRotate]);

  useEffect(() => {
    sceneRef.current?.setActive(active);
  }, [active]);

  useEffect(() => {
    if (resetKey) sceneRef.current?.resetView();
  }, [resetKey]);

  if (!supported || failed) return <Fallback3D state={state} />;

  return (
    <div className="scene-host" ref={hostRef}>
      <span className="scene-label" ref={hRef}>
        <b>h</b> {fmt(state.heightCm, 1)} cm
      </span>
      <span className="scene-label scene-label--accent" ref={dRef}>
        <b>d</b> {fmt(state.distanceCm, 1)} cm
      </span>
      <span className="scene-label scene-label--mark" ref={fullRef}>
        1,5 L
      </span>
    </div>
  );
}
