// Cảnh Three.js của bình nhiệt lượng kế. Đơn vị: cm, đáy cốc ở y = 0.
// Mọi object/material/vector được tạo MỘT lần trong constructor; vòng lặp khung hình chỉ
// cập nhật giá trị (không cấp phát mới → không tạo rác cho GC).
import * as THREE from '/vendor/three/three.module.min.js';

const R = 4.5; // bán kính lòng cốc (Ø 9 cm)
const H_FULL = 23.6; // chiều cao cột nước ứng với 100 %
const H_CUP = 26;
const FPS_LIMIT = 30;
const BUBBLES = 48;

// 20 °C xanh → ~45 °C hổ phách → ~65 °C cam → ≥ 85 °C đỏ. Điểm hổ phách tránh màu hồng
// xám khi nội suy RGB thẳng từ xanh sang cam.
const STOPS = [
  [20, new THREE.Color('#3E8FC9')],
  [45, new THREE.Color('#E9A13B')],
  [65, new THREE.Color('#F26722')],
  [85, new THREE.Color('#C0352B')],
];
const COLD = STOPS[0][1];

export function temperatureColor(tempC, out) {
  if (!(tempC > STOPS[0][0])) return out.copy(STOPS[0][1]);
  for (let k = 1; k < STOPS.length; k++) {
    const [t1, c1] = STOPS[k];
    if (tempC <= t1) {
      const [t0, c0] = STOPS[k - 1];
      return out.copy(c0).lerp(c1, (tempC - t0) / (t1 - t0));
    }
  }
  return out.copy(STOPS[STOPS.length - 1][1]);
}

class Helix extends THREE.Curve {
  constructor(radius, y0, y1, turns) {
    super();
    Object.assign(this, { radius, y0, y1, turns });
  }
  getPoint(t, target = new THREE.Vector3()) {
    const a = t * this.turns * Math.PI * 2;
    return target.set(this.radius * Math.sin(a), this.y0 + (this.y1 - this.y0) * t, this.radius * Math.cos(a));
  }
}

export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
}

export class CalorimeterScene {
  constructor(container, labelEl) {
    this.container = container;
    this.labelEl = labelEl;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, 1, 1, 300);
    this.target = new THREE.Vector3(0, 13, 0);
    this.orbit = { yaw: 0.5, pitch: 0.32, dist: 58, dragging: false, lastX: 0, lastY: 0, idleSince: 0, phase: 1.1 };

    // Giá trị đích (từ dữ liệu) và giá trị đang hiển thị (nội suy mượt).
    this.goal = { temp: 25, power: 0, level: 0.75, heater: false };
    this.view = { temp: 25, power: 0, level: 0.75 };

    this._tmpColor = new THREE.Color();
    this._tmpVec = new THREE.Vector3();
    this._dummy = new THREE.Object3D();
    this._lastFrame = 0;
    this._labelDirty = true;
    this._raf = 0;
    this._running = false;

    this.build();
    this.bindInput();

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(container);
    this._onVisibility = () => (document.hidden ? this.stop() : this.start());
    document.addEventListener('visibilitychange', this._onVisibility);
    this.resize();
    this.start();
  }

  build() {
    const s = this.scene;
    s.add(new THREE.HemisphereLight('#fff7ec', '#2a2420', 1.15));
    const key = new THREE.DirectionalLight('#ffffff', 1.5);
    key.position.set(25, 40, 30);
    s.add(key);

    const dark = new THREE.MeshStandardMaterial({ color: '#221e1b', roughness: 0.6, metalness: 0.2 });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(R + 3.2, R + 3.5, 1.2, 64), dark);
    base.position.y = -0.9;
    s.add(base);

    // Vỏ cách nhiệt khoét 1/4 để nhìn thấy bên trong.
    const shell = new THREE.Mesh(
      new THREE.CylinderGeometry(R + 2.4, R + 2.4, H_CUP + 0.4, 64, 1, true, Math.PI * 0.25, Math.PI * 1.5),
      new THREE.MeshStandardMaterial({ color: '#2b2622', roughness: 0.55, side: THREE.DoubleSide }),
    );
    shell.position.y = (H_CUP + 0.4) / 2 - 0.3;
    s.add(shell);
    const foam = new THREE.Mesh(
      new THREE.CylinderGeometry(R + 1.5, R + 1.5, H_CUP + 0.4, 64, 1, true, Math.PI * 0.25, Math.PI * 1.5),
      new THREE.MeshStandardMaterial({ color: '#E7DCC8', roughness: 1, side: THREE.DoubleSide }),
    );
    foam.position.copy(shell.position);
    s.add(foam);

    const glass = new THREE.Mesh(
      new THREE.CylinderGeometry(R + 0.15, R + 0.15, H_CUP, 64, 1, true),
      new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.05, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide }),
    );
    glass.position.y = H_CUP / 2;
    glass.renderOrder = 3;
    s.add(glass);

    // Nước: hình trụ cao 1 đơn vị, co giãn theo mức nước.
    this.waterMat = new THREE.MeshStandardMaterial({ color: COLD, emissive: COLD, emissiveIntensity: 0.15, roughness: 0.2, transparent: true, opacity: 0.82, depthWrite: false });
    this.water = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 1, 64), this.waterMat);
    this.water.renderOrder = 2;
    s.add(this.water);

    // Vạch chia 25 % một.
    const tickMat = new THREE.LineBasicMaterial({ color: '#efe8dc', transparent: true, opacity: 0.8 });
    for (let k = 1; k <= 4; k++) {
      const y = (H_FULL * k) / 4;
      const pts = [];
      for (let a = 0; a <= 16; a++) {
        const ang = Math.PI * 1.85 + (a / 16) * 0.5;
        pts.push(new THREE.Vector3((R + 0.2) * Math.sin(ang), y, (R + 0.2) * Math.cos(ang)));
      }
      s.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), tickMat));
    }

    // Dây đốt PTC dạng xoắn: phát sáng theo công suất.
    this.coilMat = new THREE.MeshStandardMaterial({ color: '#8b837b', metalness: 0.7, roughness: 0.35, emissive: '#ff5a1f', emissiveIntensity: 0 });
    s.add(new THREE.Mesh(new THREE.TubeGeometry(new Helix(R * 0.45, 1, 6.5, 6), 300, 0.22, 10, false), this.coilMat));
    this.heatLight = new THREE.PointLight('#ff7a33', 0, 24, 1.6);
    this.heatLight.position.set(0, 3.5, 0);
    s.add(this.heatLight);

    // Đầu dò DS18B20.
    const steel = new THREE.MeshStandardMaterial({ color: '#c9c4bd', metalness: 0.9, roughness: 0.25 });
    const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, H_CUP + 1, 16), steel);
    probe.position.set(-R * 0.6, (H_CUP + 1) / 2 + 1, -R * 0.3);
    s.add(probe);

    // Nắp + cảm biến siêu âm HC-SR04.
    const lid = new THREE.Mesh(new THREE.CylinderGeometry(R + 2.7, R + 2.7, 0.8, 64), dark);
    lid.position.y = H_CUP + 0.4;
    s.add(lid);
    const pcb = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.2, 2.2), new THREE.MeshStandardMaterial({ color: '#2457A6', roughness: 0.5 }));
    pcb.position.set(0, H_CUP + 2.1, 0);
    s.add(pcb);
    const canGeo = new THREE.CylinderGeometry(0.8, 0.8, 1.2, 24);
    for (const x of [-1.3, 1.3]) {
      const can = new THREE.Mesh(canGeo, steel);
      can.position.set(x, H_CUP + 1.4, 0);
      s.add(can);
    }

    // Bọt khí khi đang đun (InstancedMesh: 1 draw call, cấp phát sẵn).
    this.bubbles = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 8, 6),
      new THREE.MeshStandardMaterial({ color: '#ffffff', transparent: true, opacity: 0.55, depthWrite: false }),
      BUBBLES,
    );
    this.bubbles.renderOrder = 1;
    this.bubbleState = Array.from({ length: BUBBLES }, () => ({ x: 0, y: 0, z: 0, v: 0, s: 0, alive: false }));
    s.add(this.bubbles);
  }

  // Xoay bằng kéo chuột/chạm, thu phóng bằng con lăn. Không cần OrbitControls.
  bindInput() {
    const el = this.renderer.domElement;
    const o = this.orbit;
    this._onPointerDown = (e) => {
      o.dragging = true;
      o.lastX = e.clientX;
      o.lastY = e.clientY;
      el.setPointerCapture(e.pointerId);
    };
    this._onPointerMove = (e) => {
      if (!o.dragging) return;
      o.yaw -= (e.clientX - o.lastX) * 0.008;
      o.pitch = THREE.MathUtils.clamp(o.pitch + (e.clientY - o.lastY) * 0.006, -0.1, 1.1);
      o.lastX = e.clientX;
      o.lastY = e.clientY;
      o.idleSince = performance.now();
      this._labelDirty = true;
    };
    this._onPointerUp = () => {
      o.dragging = false;
      o.idleSince = performance.now();
    };
    this._onWheel = (e) => {
      e.preventDefault();
      o.dist = THREE.MathUtils.clamp(o.dist * (e.deltaY > 0 ? 1.08 : 0.92), 35, 110);
      this._labelDirty = true;
    };
    el.addEventListener('pointerdown', this._onPointerDown);
    el.addEventListener('pointermove', this._onPointerMove);
    el.addEventListener('pointerup', this._onPointerUp);
    el.addEventListener('pointercancel', this._onPointerUp);
    el.addEventListener('wheel', this._onWheel, { passive: false });
  }

  // Nhận số liệu mới; chỉ đặt giá trị đích, khung hình sẽ nội suy tới.
  update(data) {
    if (typeof data.temperature_c === 'number') this.goal.temp = data.temperature_c;
    this.goal.power = typeof data.power_w === 'number' ? Math.max(0, data.power_w) : 0;
    if (typeof data.level_pct === 'number') this.goal.level = THREE.MathUtils.clamp(data.level_pct / 100, 0, 1);
    this.goal.heater = Boolean(data.heater_on);
  }

  start() {
    if (this._running || this._disposed) return;
    this._running = true;
    const loop = (t) => {
      if (!this._running) return;
      this._raf = requestAnimationFrame(loop);
      if (t - this._lastFrame < 1000 / FPS_LIMIT) return; // throttle 30 fps
      const dt = Math.min(0.1, (t - this._lastFrame) / 1000);
      this._lastFrame = t;
      this.frame(dt, t);
    };
    this._raf = requestAnimationFrame(loop);
  }

  stop() {
    this._running = false;
    cancelAnimationFrame(this._raf);
  }

  resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._labelDirty = true;
  }

  frame(dt, t) {
    const v = this.view;
    const g = this.goal;
    const ease = Math.min(1, dt * 2.5);
    v.temp += (g.temp - v.temp) * ease;
    v.power += (g.power - v.power) * ease;
    const prevLevel = v.level;
    v.level += (g.level - v.level) * ease;
    if (Math.abs(prevLevel - v.level) > 1e-4) this._labelDirty = true;

    // Camera: không thao tác 4 s → lắc nhẹ quanh mặt cắt (yaw ≈ 0) để luôn thấy bên trong.
    const o = this.orbit;
    if (!o.dragging && t - o.idleSince > 4000) {
      o.phase = (o.phase ?? 0) + (this.reducedMotion ? 0 : dt * 0.25);
      const wanted = 0.55 * Math.sin(o.phase);
      const delta = Math.atan2(Math.sin(wanted - o.yaw), Math.cos(wanted - o.yaw));
      if (Math.abs(delta) > 1e-4) {
        o.yaw += delta * Math.min(1, dt * 0.8);
        this._labelDirty = true;
      }
    }
    const cp = Math.cos(o.pitch);
    this.camera.position.set(o.dist * cp * Math.sin(o.yaw), this.target.y + o.dist * Math.sin(o.pitch), o.dist * cp * Math.cos(o.yaw));
    this.camera.lookAt(this.target);

    // Nước: chiều cao + màu theo nhiệt độ.
    const h = Math.max(0.05, v.level * H_FULL);
    this.water.scale.y = h;
    this.water.position.y = h / 2;
    temperatureColor(v.temp, this._tmpColor);
    this.waterMat.color.copy(this._tmpColor);
    this.waterMat.emissive.copy(this._tmpColor);
    this.waterMat.emissiveIntensity = 0.12 + 0.4 * THREE.MathUtils.clamp((v.temp - 20) / 65, 0, 1);

    // Dây đốt: độ sáng theo công suất (thang 0–50 W).
    const heat = THREE.MathUtils.clamp(v.power / 50, 0, 1);
    this.coilMat.emissiveIntensity = heat * 2.4;
    this.heatLight.intensity = heat * 70;

    this.updateBubbles(dt, h, g.heater ? heat : 0);
    this.renderer.render(this.scene, this.camera);
    if (this._labelDirty) this.placeLabel(h);
  }

  updateBubbles(dt, h, heat) {
    const spawn = this.reducedMotion ? 0 : heat * 0.9;
    for (let k = 0; k < BUBBLES; k++) {
      const b = this.bubbleState[k];
      if (!b.alive && Math.random() < spawn * dt * 2) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * R * 0.55;
        b.x = r * Math.sin(a);
        b.z = r * Math.cos(a);
        b.y = 1 + Math.random() * 4;
        b.v = 3 + Math.random() * 3;
        b.s = 0.08 + Math.random() * 0.14;
        b.alive = true;
      }
      if (b.alive) {
        b.y += b.v * dt;
        if (b.y >= h - 0.2) b.alive = false;
      }
      this._dummy.position.set(b.x, b.y, b.z);
      this._dummy.scale.setScalar(b.alive ? b.s : 0.0001);
      this._dummy.updateMatrix();
      this.bubbles.setMatrixAt(k, this._dummy.matrix);
    }
    this.bubbles.instanceMatrix.needsUpdate = true;
  }

  // Nhãn HTML bám theo mặt nước; chỉ tính lại khi camera hoặc mức nước đổi.
  placeLabel(h) {
    this._labelDirty = false;
    if (!this.labelEl) return;
    const p = this._tmpVec.set(0, h + 1.5, 0).project(this.camera);
    const w = this.container.clientWidth;
    const hh = this.container.clientHeight;
    this.labelEl.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * hh}px) translate(-50%, -100%)`;
  }

  dispose() {
    this._disposed = true;
    this.stop();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this._resizeObserver.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this._onPointerDown);
    el.removeEventListener('pointermove', this._onPointerMove);
    el.removeEventListener('pointerup', this._onPointerUp);
    el.removeEventListener('pointercancel', this._onPointerUp);
    el.removeEventListener('wheel', this._onWheel);
    this.scene.traverse((obj) => {
      obj.geometry?.dispose?.();
      const m = obj.material;
      if (Array.isArray(m)) m.forEach((x) => x.dispose());
      else m?.dispose?.();
    });
    this.renderer.dispose();
    el.remove();
  }
}
