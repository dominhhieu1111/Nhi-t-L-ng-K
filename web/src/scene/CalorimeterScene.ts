// Cảnh 3D bình nhiệt lượng kế dạng mặt cắt (Three.js, không dùng mô hình ngoài).
// Đơn vị thế giới: cm. Trục y hướng lên, đáy cốc trong ở y = 0.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export interface SceneState {
  heightCm: number | null; // mực nước h
  distanceCm: number | null; // khoảng cách cảm biến → mặt nước d
  tempC: number | null;
  powerW: number | null;
  sensorOk: boolean;
  capMl: number;
  areaCm2: number;
  dEmptyCm: number;
}

export interface SceneLabels {
  h: HTMLElement;
  d: HTMLElement;
  full: HTMLElement;
}

const CUT = THREE.MathUtils.degToRad(110); // Góc khoét mặt cắt
const CUT_CENTER = THREE.MathUtils.degToRad(35); // Hướng mặt cắt (trùng góc nhìn mặc định)
const BUBBLES = 70;
const DEFAULT_CAMERA = new THREE.Vector3(40, 30, 58);

class Helix extends THREE.Curve<THREE.Vector3> {
  constructor(private radius: number, private y0: number, private y1: number, private turns: number) {
    super();
  }
  getPoint(t: number, target = new THREE.Vector3()) {
    const a = t * this.turns * Math.PI * 2;
    return target.set(this.radius * Math.sin(a), this.y0 + (this.y1 - this.y0) * t, this.radius * Math.cos(a));
  }
}

const COLD = new THREE.Color('#3E8FC9');
const WARM = new THREE.Color('#E9A13B');
const HOT = new THREE.Color('#F26722');

// 20 °C xanh lạnh → ~50 °C hổ phách → ≥ 75 °C cam nóng.
export function waterColor(tempC: number, out = new THREE.Color()) {
  const k = THREE.MathUtils.clamp((tempC - 20) / 55, 0, 1);
  return k < 0.55 ? out.copy(COLD).lerp(WARM, k / 0.55) : out.copy(WARM).lerp(HOT, (k - 0.55) / 0.45);
}

export class CalorimeterScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 1, 400);
  private controls: OrbitControls;
  private clock = new THREE.Clock();
  private raf = 0;
  private running = false;
  private disposed = false;
  private active = true; // false khi trang chứa mô hình đang bị ẩn: dừng vẽ để đỡ tốn GPU
  private resizeObserver: ResizeObserver;

  private root = new THREE.Group();
  private geometry = { R: 4.5, Ro: 6.7, top: 28.5, hFull: 23.6, sensorY: 30 };
  private water!: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshPhysicalMaterial>;
  private waterTop!: THREE.Mesh<THREE.CircleGeometry, THREE.MeshStandardMaterial>;
  private heaterMat!: THREE.MeshStandardMaterial;
  private heaterLight!: THREE.PointLight;
  private bubbles!: THREE.InstancedMesh;
  private bubbleState: { x: number; z: number; y: number; v: number; s: number; phase: number; alive: boolean }[] = [];
  private waves: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[] = [];
  private dimH!: THREE.Line;
  private dimD!: THREE.Line;
  private builtKey = '';

  private target = { h: 15, temp: 25, heat: 0 };
  private view = { h: 15, temp: 25, heat: 0 };
  private state: SceneState | null = null;
  private tmp = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private dummy = new THREE.Object3D();

  constructor(private container: HTMLElement, private labels: SceneLabels) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Neutral giữ đúng sắc độ (ACES làm cam ngả hồng).
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(this.renderer.domElement);

    this.camera.position.copy(DEFAULT_CAMERA);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 14, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 28;
    this.controls.maxDistance = 120;
    this.controls.maxPolarAngle = Math.PI * 0.62;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.6;
    this.controls.update();

    this.setupLights();
    this.scene.add(this.root);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    document.addEventListener('visibilitychange', this.onVisibility);
    this.start();
  }

  // ------------------------------------------------------------ dựng cảnh
  private setupLights() {
    this.scene.add(new THREE.HemisphereLight('#fff6ea', '#2a2420', 1.1));
    const key = new THREE.DirectionalLight('#ffffff', 1.6);
    key.position.set(25, 40, 30);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight('#ffd2b8', 0.7);
    rim.position.set(-30, 20, -25);
    this.scene.add(rim);
  }

  private build(s: SceneState) {
    const key = `${s.capMl}|${s.areaCm2.toFixed(2)}|${s.dEmptyCm.toFixed(1)}`;
    if (key === this.builtKey) return;
    this.builtKey = key;
    this.clearRoot();

    const R = Math.sqrt(s.areaCm2 / Math.PI);
    const hFull = s.capMl / s.areaCm2;
    const sensorY = Math.max(s.dEmptyCm, hFull + 3);
    const top = Math.max(sensorY - 1.6, hFull * 1.06);
    const Ro = R + 2.2;
    this.geometry = { R, Ro, top, hFull, sensorY };
    const thetaStart = CUT_CENTER + CUT / 2;
    const thetaLength = Math.PI * 2 - CUT;
    const g = this.root;

    // Đế
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(Ro + 0.7, Ro + 1, 1.4, 72),
      new THREE.MeshStandardMaterial({ color: '#201c19', roughness: 0.7, metalness: 0.2 }),
    );
    base.position.y = -1.3;
    g.add(base);

    // Vỏ cách nhiệt (tối) + lớp xốp bên trong, khoét mặt cắt
    const shellMat = new THREE.MeshStandardMaterial({ color: '#2b2622', roughness: 0.55, metalness: 0.15, side: THREE.DoubleSide });
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(Ro, Ro, top + 0.6, 72, 1, true, thetaStart, thetaLength), shellMat);
    shell.position.y = (top + 0.6) / 2 - 0.6;
    g.add(shell);
    const foamMat = new THREE.MeshStandardMaterial({ color: '#E7DCC8', roughness: 0.95, side: THREE.DoubleSide });
    const foam = new THREE.Mesh(new THREE.CylinderGeometry(Ro - 0.9, Ro - 0.9, top + 0.6, 72, 1, true, thetaStart, thetaLength), foamMat);
    foam.position.copy(shell.position);
    g.add(foam);
    for (const theta of [thetaStart, thetaStart + thetaLength]) {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(0.9, top + 0.6), new THREE.MeshStandardMaterial({ color: '#D6C7AE', roughness: 1, side: THREE.DoubleSide }));
      const r = Ro - 0.45;
      wall.position.set(r * Math.sin(theta), shell.position.y, r * Math.cos(theta));
      wall.rotation.y = theta + Math.PI / 2;
      g.add(wall);
    }
    const floor = new THREE.Mesh(new THREE.CircleGeometry(Ro, 72), new THREE.MeshStandardMaterial({ color: '#D9CDB8', roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.58;
    g.add(floor);

    // Cốc trong suốt
    const glass = new THREE.MeshPhysicalMaterial({
      color: '#ffffff', roughness: 0.06, metalness: 0, transparent: true, opacity: 0.16,
      side: THREE.DoubleSide, depthWrite: false, clearcoat: 1,
    });
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.15, R + 0.15, top, 72, 1, true), glass);
    cup.position.y = top / 2;
    cup.renderOrder = 3;
    g.add(cup);
    const cupRim = new THREE.Mesh(new THREE.TorusGeometry(R + 0.15, 0.08, 8, 72), new THREE.MeshStandardMaterial({ color: '#f5f1ea', roughness: 0.3 }));
    cupRim.rotation.x = Math.PI / 2;
    cupRim.position.y = top;
    g.add(cupRim);

    // Nước: hình trụ đơn vị, co giãn theo mực nước
    const waterMat = new THREE.MeshPhysicalMaterial({
      color: COLD, emissive: COLD, emissiveIntensity: 0.18, roughness: 0.15, transparent: true, opacity: 0.8, depthWrite: false,
    });
    this.water = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 1, 72, 1, true), waterMat);
    this.water.renderOrder = 2;
    g.add(this.water);
    this.waterTop = new THREE.Mesh(
      new THREE.CircleGeometry(R, 72),
      new THREE.MeshStandardMaterial({ color: COLD, transparent: true, opacity: 0.75, roughness: 0.05, metalness: 0.1, depthWrite: false }),
    );
    this.waterTop.rotation.x = -Math.PI / 2;
    this.waterTop.renderOrder = 2;
    g.add(this.waterTop);

    // Vạch chia mỗi 250 ml, vạch 1,5 L nổi bật
    for (let ml = 250; ml <= s.capMl + 1; ml += 250) {
      const y = ml / s.areaCm2;
      if (y > top) break;
      const full = ml >= s.capMl;
      const span = full ? Math.PI * 2 : 0.5;
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k <= 32; k++) {
        const a = CUT_CENTER - span / 2 + (span * k) / 32;
        pts.push(new THREE.Vector3((R + 0.2) * Math.sin(a), y, (R + 0.2) * Math.cos(a)));
      }
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      const line = full
        ? new THREE.Line(geom, new THREE.LineDashedMaterial({ color: '#F26722', dashSize: 0.6, gapSize: 0.4 }))
        : new THREE.Line(geom, new THREE.LineBasicMaterial({ color: '#E4DED2', transparent: true, opacity: 0.85 }));
      if (full) line.computeLineDistances();
      g.add(line);
    }

    // Dây đốt xoắn + đèn phát sáng
    const coilTop = Math.max(2.6, Math.min(hFull * 0.38, 8.5));
    const helix = new Helix(R * 0.42, 1, coilTop, 6.5);
    this.heaterMat = new THREE.MeshStandardMaterial({ color: '#8b837b', metalness: 0.7, roughness: 0.35, emissive: '#ff5a1f', emissiveIntensity: 0 });
    g.add(new THREE.Mesh(new THREE.TubeGeometry(helix, 360, 0.2, 10, false), this.heaterMat));
    const leadMat = new THREE.MeshStandardMaterial({ color: '#C0442E', roughness: 0.5 });
    const leadMat2 = new THREE.MeshStandardMaterial({ color: '#1f1b18', roughness: 0.5 });
    const start = helix.getPoint(0);
    const end = helix.getPoint(1);
    for (const [p, mat] of [[start, leadMat], [end, leadMat2]] as const) {
      const len = top + 2.2 - p.y;
      const lead = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, len, 8), mat);
      lead.position.set(p.x, p.y + len / 2, p.z);
      g.add(lead);
    }
    this.heaterLight = new THREE.PointLight('#ff7a33', 0, 22, 1.6);
    this.heaterLight.position.set(0, (1 + coilTop) / 2, 0);
    g.add(this.heaterLight);

    // Đầu dò DS18B20 cắm từ nắp
    const probeAngle = CUT_CENTER + 1.9;
    const pr = R * 0.66;
    const probeLen = top + 3 - 1.2;
    const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, probeLen, 16), new THREE.MeshStandardMaterial({ color: '#c9c4bd', metalness: 0.9, roughness: 0.25 }));
    probe.position.set(pr * Math.sin(probeAngle), 1.2 + probeLen / 2, pr * Math.cos(probeAngle));
    g.add(probe);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 8), probe.material);
    tip.position.set(probe.position.x, 1.2, probe.position.z);
    g.add(tip);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 16), new THREE.MeshStandardMaterial({ color: '#1f1b18' }));
    cap.position.set(probe.position.x, top + 3, probe.position.z);
    g.add(cap);

    // Nắp: vành khuyên có khe mặt cắt và lỗ giữa cho sóng siêu âm
    const hole = Math.min(2.9, R * 0.72);
    const shape = new THREE.Shape();
    const a0 = thetaStart - Math.PI / 2;
    const a1 = a0 + thetaLength;
    shape.absarc(0, 0, Ro + 0.3, a0, a1, false);
    shape.absarc(0, 0, hole, a1, a0, true);
    const lid = new THREE.Mesh(
      new THREE.ExtrudeGeometry(shape, { depth: 0.7, bevelEnabled: false, curveSegments: 48 }),
      new THREE.MeshStandardMaterial({ color: '#171513', roughness: 0.45, metalness: 0.2 }),
    );
    lid.rotation.x = -Math.PI / 2;
    lid.position.y = top;
    g.add(lid);

    // Cảm biến siêu âm RCWL-9610A trên giá đỡ
    const pcbY = sensorY + 1.25;
    const bracketMat = new THREE.MeshStandardMaterial({ color: '#6F6A60', metalness: 0.5, roughness: 0.4 });
    for (const x of [-hole - 0.6, hole + 0.6]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, pcbY - top - 0.7, 0.5), bracketMat);
      post.position.set(x, (pcbY + top + 0.7) / 2, 0);
      g.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(2 * hole + 1.7, 0.35, 0.5), bracketMat);
    beam.position.set(0, pcbY, -0.8);
    g.add(beam);
    const pcb = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.18, 2.1), new THREE.MeshStandardMaterial({ color: '#2457A6', roughness: 0.5 }));
    pcb.position.set(0, pcbY + 0.1, 0);
    g.add(pcb);
    const canMat = new THREE.MeshStandardMaterial({ color: '#d9d6d1', metalness: 0.85, roughness: 0.3 });
    const meshMat = new THREE.MeshStandardMaterial({ color: '#2b2622', roughness: 0.9 });
    for (const x of [-1.3, 1.3]) {
      const can = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 1.25, 28), canMat);
      can.position.set(x, sensorY + 0.62, 0);
      g.add(can);
      const face = new THREE.Mesh(new THREE.CircleGeometry(0.72, 28), meshMat);
      face.rotation.x = Math.PI / 2;
      face.position.set(x, sensorY - 0.01, 0);
      g.add(face);
    }

    // Sóng siêu âm: 3 vòng chạy xuống mặt nước và dội lại
    this.waves = [0, 1, 2].map(() => {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.62, 0.8, 48),
        new THREE.MeshBasicMaterial({ color: '#F26722', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = 4;
      g.add(ring);
      return ring;
    });

    // Bọt khí
    this.bubbles = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 10, 8),
      new THREE.MeshStandardMaterial({ color: '#ffffff', transparent: true, opacity: 0.55, roughness: 0.1, depthWrite: false }),
      BUBBLES,
    );
    this.bubbles.renderOrder = 1;
    this.bubbleState = Array.from({ length: BUBBLES }, () => ({ x: 0, z: 0, y: 0, v: 0, s: 0, phase: 0, alive: false }));
    g.add(this.bubbles);

    // Đường kích thước h và d (cập nhật theo hướng camera mỗi khung hình)
    const dimMat = new THREE.LineBasicMaterial({ color: '#F2EFE9', transparent: true, opacity: 0.85 });
    this.dimH = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), dimMat);
    this.dimD = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineDashedMaterial({ color: '#F26722', dashSize: 0.5, gapSize: 0.35 }));
    g.add(this.dimH, this.dimD);

    this.controls.target.set(0, sensorY * 0.48, 0);
    this.controls.update();
  }

  private clearRoot() {
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose?.();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose?.();
    });
    this.root.clear();
  }

  // ------------------------------------------------------------ API
  update(s: SceneState) {
    this.state = s;
    this.build(s);
    const { top } = this.geometry;
    if (s.heightCm !== null) this.target.h = THREE.MathUtils.clamp(s.heightCm, 0, top - 0.2);
    if (s.tempC !== null) this.target.temp = s.tempC;
    this.target.heat = s.powerW !== null ? THREE.MathUtils.clamp(s.powerW / 60, 0, 1) : 0;
  }

  setActive(on: boolean) {
    this.active = on;
    if (on && !document.hidden) {
      this.resize(); // khung có thể đã đổi cỡ trong lúc bị ẩn
      this.start();
    } else {
      this.stop();
    }
  }

  setAutoRotate(on: boolean) {
    this.controls.autoRotate = on;
  }

  resetView() {
    this.camera.position.copy(DEFAULT_CAMERA);
    this.controls.target.set(0, this.geometry.sensorY * 0.48, 0);
    this.controls.update();
  }

  dispose() {
    this.disposed = true;
    this.stop();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.clearRoot();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ------------------------------------------------------------ vòng lặp
  private onVisibility = () => {
    if (document.hidden || !this.active) this.stop();
    else this.start();
  };

  private start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.clock.getDelta();
    const loop = () => {
      if (!this.running) return;
      this.frame(Math.min(0.05, this.clock.getDelta()));
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private frame(dt: number) {
    if (!this.state || !this.water) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    const { R, sensorY } = this.geometry;
    const v = this.view;
    const ease = (rate: number) => Math.min(1, dt * rate);
    v.h += (this.target.h - v.h) * ease(3);
    v.temp += (this.target.temp - v.temp) * ease(2);
    v.heat += (this.target.heat - v.heat) * ease(2);
    const t = this.clock.elapsedTime;

    // Nước
    const h = Math.max(0.02, v.h);
    this.water.scale.y = h;
    this.water.position.y = h / 2;
    this.water.visible = v.h > 0.05;
    this.waterTop.visible = this.water.visible;
    // Đang đổ nước (mực đích cao hơn mực đang vẽ): mặt nước gợn mạnh hơn.
    const rising = THREE.MathUtils.clamp((this.target.h - v.h) * 0.25, 0, 0.18);
    this.waterTop.position.y = h + Math.sin(t * (2.2 + rising * 30)) * (0.03 + rising);
    const color = waterColor(v.temp, this.tmpColor);
    this.water.material.color.copy(color);
    this.water.material.emissive.copy(color);
    this.waterTop.material.color.copy(color).offsetHSL(0, 0, 0.12);

    // Dây đốt phát sáng theo công suất
    this.heaterMat.emissiveIntensity = v.heat * 2.2;
    this.heaterMat.emissive.setHSL(0.05 + v.heat * 0.04, 1, 0.5);
    this.heaterLight.intensity = v.heat * 60;

    this.updateBubbles(dt, h, R);
    this.updateWaves(t, h, sensorY);
    this.updateDimensions(h, sensorY);

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.updateLabels(h, sensorY);
  }

  private updateBubbles(dt: number, h: number, R: number) {
    const heating = this.view.heat > 0.08;
    const spawnRate = heating ? this.view.heat * 40 : 0;
    for (let k = 0; k < BUBBLES; k++) {
      const b = this.bubbleState[k];
      if (!b.alive && Math.random() < (spawnRate * dt) / BUBBLES * 2) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * R * 0.55;
        Object.assign(b, { x: r * Math.sin(a), z: r * Math.cos(a), y: 1 + Math.random() * 3, v: 2.5 + Math.random() * 3, s: 0.08 + Math.random() * 0.14, phase: Math.random() * 6, alive: true });
      }
      if (b.alive) {
        b.y += b.v * dt;
        b.phase += dt * 5;
        if (b.y >= h - 0.15) b.alive = false;
      }
      this.dummy.position.set(b.x + Math.sin(b.phase) * 0.12, b.y, b.z);
      this.dummy.scale.setScalar(b.alive ? b.s : 0.0001);
      this.dummy.updateMatrix();
      this.bubbles.setMatrixAt(k, this.dummy.matrix);
    }
    this.bubbles.instanceMatrix.needsUpdate = true;
  }

  private updateWaves(t: number, h: number, sensorY: number) {
    const active = this.state?.sensorOk && sensorY - h > 0.8;
    this.waves.forEach((ring, k) => {
      if (!active) {
        ring.material.opacity = 0;
        return;
      }
      const ph = (t / 1.4 + k / 3) % 1;
      const down = ph < 0.5;
      const q = down ? ph / 0.5 : (ph - 0.5) / 0.5;
      ring.position.set(down ? -1.3 * (1 - q) : 1.3 * q, down ? sensorY - (sensorY - h) * q : h + (sensorY - h) * q, 0);
      ring.scale.setScalar(down ? 1 + q * 1.8 : 2.8 - q * 1.8);
      ring.material.color.set(down ? '#F26722' : '#F2EFE9');
      ring.material.opacity = (down ? 0.85 : 0.6) * (1 - q * 0.5);
    });
  }

  // Đặt đường kích thước ở bên phải theo hướng nhìn của camera.
  private updateDimensions(h: number, sensorY: number) {
    const right = this.tmp.setFromMatrixColumn(this.camera.matrixWorld, 0).setY(0).normalize().multiplyScalar(this.geometry.Ro + 2.4);
    const setLine = (line: THREE.Line, y0: number, y1: number) => {
      const pos = line.geometry.getAttribute('position') as THREE.BufferAttribute;
      pos.setXYZ(0, right.x, y0, right.z);
      pos.setXYZ(1, right.x, y1, right.z);
      pos.needsUpdate = true;
      line.geometry.computeBoundingSphere();
    };
    setLine(this.dimH, 0, h);
    setLine(this.dimD, h, sensorY);
    this.dimD.computeLineDistances();
    this.dimD.visible = !!this.state?.sensorOk;
  }

  private updateLabels(h: number, sensorY: number) {
    const w = this.container.clientWidth;
    const hh = this.container.clientHeight;
    const right = this.tmp.setFromMatrixColumn(this.camera.matrixWorld, 0).setY(0).normalize();
    const place = (el: HTMLElement, x: number, y: number, z: number, visible = true) => {
      const p = new THREE.Vector3(x, y, z).project(this.camera);
      el.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * hh}px) translate(-50%, -50%)`;
      el.style.opacity = visible && p.z < 1 ? '1' : '0';
    };
    const off = this.geometry.Ro + 2.4;
    place(this.labels.h, right.x * (off + 2.6), h / 2, right.z * (off + 2.6), this.view.h > 0.5);
    place(this.labels.d, right.x * (off + 2.6), (h + sensorY) / 2, right.z * (off + 2.6), !!this.state?.sensorOk);
    const left = -(this.geometry.R + 1.6);
    place(this.labels.full, right.x * left, this.geometry.hFull, right.z * left);
  }
}

export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (canvas.getContext('webgl2') || canvas.getContext('webgl')));
  } catch {
    return false;
  }
}
