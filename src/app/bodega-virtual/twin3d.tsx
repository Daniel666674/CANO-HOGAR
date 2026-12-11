"use client";
// Bodega virtual in real 3D (three.js): racks with uprights, beams and shelves, boxes on each level from the
// stock, work zones on the floor, and Sofía and the team as figures that walk to where they are working.
// Drag to turn, scroll or pinch to zoom, right-drag (or two fingers) to move. Click a section to see what it holds.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Actor, TwinItem } from "@/lib/twin";
import { horizontal, spotPoint, type Layout, type Rack, type Spot, type Zone, type ZoneRole } from "@/lib/twin-shape";

export interface Twin3DProps {
  plan: Layout;
  cells: Record<string, TwinItem[]>;
  actors: Actor[];
  picked: string | null;
  /** Sections that hold what the person searched for (null = no search). */
  hits: Set<string> | null;
  /** A section or zone to bring into view ("rackId:module" or "z:role"). */
  focus: string;
  onPick: (key: string | null) => void;
  onFail: () => void;
}

const ZONE_COLOR: Record<ZoneRole, string> = { recepcion: "#3f9d6b", despacho: "#b8862e", devoluciones: "#8a63c9", oficina: "#7d8796", otro: "#9aa3ad" };
const ZONE_ICON: Record<ZoneRole, string> = { recepcion: "📥", despacho: "🚚", devoluciones: "↩️", oficina: "💻", otro: "▫️" };
const STEEL = "#2f5d8a", BEAM = "#e07b1a", DECK = "#c3c9d1", BOX = "#c8a27a", LOW = "#e2a23b", HIT = "#d89a1e";
const PERSON = "#3d6fb6", SOFIA = "#b8862e";
const spotKey = (s: Spot | null | undefined) => (s?.rackId ? `${s.rackId}:${s.module ?? 1}` : s?.zone ? "z:" + s.zone : "");

/** A CSS custom property resolved to a color three.js understands (works with color-mix and dark mode). */
function cssColor(el: HTMLElement, name: string, fallback: string) {
  const probe = document.createElement("i");
  probe.style.cssText = `position:absolute;visibility:hidden;background:var(${name}, ${fallback})`;
  el.appendChild(probe);
  const c = getComputedStyle(probe).backgroundColor;
  probe.remove();
  try { return new THREE.Color(c && c !== "rgba(0, 0, 0, 0)" ? c : fallback); } catch { return new THREE.Color(fallback); }
}

/** A text label that always faces the camera. */
function label(lines: string[], opt: { size?: number; bg?: string; fg?: string; bold?: boolean } = {}) {
  const px = 64, pad = 22;
  const c = document.createElement("canvas");
  const g = c.getContext("2d")!;
  const font = (i: number) => `${i === 0 && opt.bold !== false ? 700 : 500} ${i === 0 ? px : px * 0.72}px system-ui, -apple-system, Segoe UI, sans-serif`;
  let w = 0;
  lines.forEach((t, i) => { g.font = font(i); w = Math.max(w, g.measureText(t).width); });
  const lh = lines.map((_, i) => (i === 0 ? px : px * 0.72) * 1.25);
  c.width = Math.ceil(w + pad * 2); c.height = Math.ceil(lh.reduce((a, b) => a + b, 0) + pad * 1.4);
  if (opt.bg) {
    g.fillStyle = opt.bg;
    const r = 26;
    g.beginPath(); g.roundRect(0, 0, c.width, c.height, r); g.fill();
  }
  g.textAlign = "center"; g.textBaseline = "top";
  let y = pad * 0.7;
  lines.forEach((t, i) => { g.font = font(i); g.fillStyle = i === 0 ? opt.fg ?? "#1d2430" : "#5b6573"; g.fillText(t, c.width / 2, y); y += lh[i]; });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, sizeAttenuation: false }));
  // Same size on screen whatever the distance (size = share of the view height per line of text).
  const h = (opt.size ?? 0.03) * (c.height / px);
  s.scale.set(h * (c.width / c.height), h, 1);
  s.renderOrder = 10;
  return s;
}

function dispose(o: THREE.Object3D) {
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    m.geometry?.dispose();
    const mats = (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) as THREE.Material[];
    for (const mat of mats) { (mat as THREE.SpriteMaterial).map?.dispose(); mat.dispose(); }
  });
}

/** Instanced boxes: many parts with one draw call. */
class Boxes {
  m: THREE.Matrix4[] = []; c: THREE.Color[] = [];
  add(x: number, y: number, z: number, w: number, h: number, d: number, color: THREE.Color | string) {
    this.m.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(w, h, d)));
    this.c.push(color instanceof THREE.Color ? color : new THREE.Color(color));
  }
  mesh(mat: THREE.Material) {
    const n = Math.max(1, this.m.length);
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, n);
    this.m.forEach((m, i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, this.c[i]); });
    mesh.count = this.m.length;
    mesh.castShadow = true; mesh.receiveShadow = true;
    return mesh;
  }
}

/** Level heights of a rack: shelf k (1 = floor level) sits at y. */
const levelY = (r: Rack, k: number) => (k === 1 ? 0.12 : ((k - 1) * r.heightM) / r.levels);

/** The rack's local frame: x along its length, z across its depth. Vertical racks are turned 90°. */
function rackFrame(r: Rack) {
  const g = new THREE.Group();
  if (horizontal(r)) { g.position.set(r.x, 0, r.y); return { g, len: r.w, dep: r.h }; }
  g.position.set(r.x + r.w, 0, r.y);
  g.rotation.y = -Math.PI / 2;
  return { g, len: r.h, dep: r.w };
}

function hashTint(id: number) {
  const t = ((id * 2654435761) >>> 0) / 4294967296;
  return new THREE.Color(BOX).offsetHSL((t - 0.5) * 0.04, (t - 0.5) * 0.15, (t - 0.5) * 0.12);
}

export function Twin3D(p: Twin3DProps) {
  const box = useRef<HTMLDivElement>(null);
  const api = useRef<{
    scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; renderer: THREE.WebGLRenderer;
    world: THREE.Group; people: THREE.Group; hover: THREE.LineSegments; pickBoxes: THREE.Mesh[];
    fly: { t0: number; from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3] } | null;
    figures: Map<string, { g: THREE.Group; target: THREE.Vector3; ring: THREE.Mesh; label: THREE.Sprite; text: string; active: boolean }>;
  } | null>(null);
  const [spin, setSpin] = useState(false);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const pickRef = useRef(p.onPick); pickRef.current = p.onPick;
  const cellsRef = useRef(p.cells); cellsRef.current = p.cells;
  const planRef = useRef(p.plan); planRef.current = p.plan;

  /* ── Renderer, camera, lights, controls: once ── */
  useEffect(() => {
    const host = box.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch { p.onFail(); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 2000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2.08;
    controls.minDistance = 3;
    controls.screenSpacePanning = false;

    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7f70, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    scene.add(sun, sun.target);

    const world = new THREE.Group(), people = new THREE.Group();
    scene.add(world, people);
    const hover = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: SOFIA }));
    hover.visible = false;
    scene.add(hover);

    api.current = { scene, camera, controls, renderer, world, people, hover, pickBoxes: [], fly: null, figures: new Map() };

    const size = () => {
      const w = host.clientWidth;
      const h = Math.max(380, Math.min(760, Math.round(w * 0.64)));
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(host);

    /* Pointer: hover shows the section and what it holds; a click (not a drag) picks it. */
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    let down: { x: number; y: number } | null = null;
    const hitAt = (e: PointerEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      return ray.intersectObjects(api.current?.pickBoxes ?? [], false)[0]?.object as THREE.Mesh | undefined;
    };
    const move = (e: PointerEvent) => {
      if (e.buttons) { setTip(null); return; }
      const o = hitAt(e);
      renderer.domElement.style.cursor = o ? "pointer" : "grab";
      if (!o) { hover.visible = false; setTip(null); return; }
      hover.visible = true;
      o.updateWorldMatrix(true, false);
      hover.matrix.copy(o.matrixWorld); hover.matrixAutoUpdate = false;
      const key = o.userData.key as string;
      const items = cellsRef.current[key] ?? [];
      const r = renderer.domElement.getBoundingClientRect();
      const nf = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
      setTip({
        x: e.clientX - r.left, y: e.clientY - r.top,
        text: `${o.userData.code}: ${items.length ? items.slice(0, 4).map((x) => `${x.name} · ${nf.format(x.qty)} ${x.unit}`).join("\n") + (items.length > 4 ? `\n+${items.length - 4} más` : "") : "vacío"}`,
      });
    };
    const pdown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const pup = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }
      down = null;
      const o = hitAt(e);
      pickRef.current(o ? (o.userData.key as string) : null);
    };
    const leave = () => { hover.visible = false; setTip(null); };
    const el = renderer.domElement;
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", pdown);
    el.addEventListener("pointerup", pup);
    el.addEventListener("pointerleave", leave);

    /* Loop: camera flights, people walking, pulses. Pauses when the tab is hidden. */
    let raf = 0;
    const clock = new THREE.Clock();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      const a = api.current!;
      const t = clock.getElapsedTime();
      if (a.fly) {
        const k = Math.min(1, (performance.now() - a.fly.t0) / 900);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        camera.position.lerpVectors(a.fly.from[0], a.fly.to[0], e);
        controls.target.lerpVectors(a.fly.from[1], a.fly.to[1], e);
        if (k >= 1) a.fly = null;
      }
      for (const f of a.figures.values()) {
        f.g.position.lerp(f.target, 0.06);
        const s = f.active ? 1 + 0.35 * (0.5 + 0.5 * Math.sin(t * 3.2)) : 1;
        f.ring.scale.set(s, s, 1);
        (f.ring.material as THREE.MeshBasicMaterial).opacity = f.active ? 0.55 - 0.3 * (s - 1) : 0.25;
      }
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerdown", pdown);
      el.removeEventListener("pointerup", pup);
      el.removeEventListener("pointerleave", leave);
      controls.dispose();
      dispose(scene);
      renderer.dispose();
      el.remove();
      api.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Camera views ── */
  const viewAll = (top = false, instant = false) => {
    const a = api.current;
    if (!a) return;
    const { widthM: W, depthM: D } = planRef.current;
    const c = new THREE.Vector3(W / 2, 0, D / 2);
    // Distance that fits the whole floor in view, for wide screens and phones alike.
    const radius = Math.hypot(W, D) / 2;
    const vf = THREE.MathUtils.degToRad(a.camera.fov), hf = 2 * Math.atan(Math.tan(vf / 2) * a.camera.aspect);
    const dist = (radius / Math.sin(Math.min(vf, hf) / 2)) * (top ? 0.82 : a.camera.aspect > 1.2 ? 0.6 : 0.74);
    const dir = top ? new THREE.Vector3(0, 1, 0.001) : new THREE.Vector3(-0.42, 0.62, 0.66).normalize();
    const pos = c.clone().add(dir.multiplyScalar(dist));
    if (instant) { a.camera.position.copy(pos); a.controls.target.copy(c); a.controls.update(); return; }
    a.fly = { t0: performance.now(), from: [a.camera.position.clone(), a.controls.target.clone()], to: [pos, c] };
  };
  const focusOn = (key: string) => {
    const a = api.current;
    if (!a || !key) return;
    const plan = planRef.current;
    let target: THREE.Vector3 | null = null;
    if (key.startsWith("z:")) {
      const pt = spotPoint(plan, { zone: key.slice(2) as ZoneRole });
      target = new THREE.Vector3(pt.x, 0.5, pt.y);
    } else {
      const o = a.pickBoxes.find((b) => b.userData.key === key);
      if (o) { o.updateWorldMatrix(true, false); target = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld); }
    }
    if (!target) return;
    const dir = a.camera.position.clone().sub(a.controls.target).normalize();
    const pos = target.clone().add(dir.multiplyScalar(13)).setY(Math.max(5, target.y + 6));
    a.fly = { t0: performance.now(), from: [a.camera.position.clone(), a.controls.target.clone()], to: [pos, target] };
  };

  /* ── The warehouse itself: rebuilt when the plan, the stock, the search or the selection change ── */
  const first = useRef(true);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const host = box.current!;
    const { plan, cells, hits, picked } = p;
    dispose(a.world);
    a.world.clear();
    a.pickBoxes = [];
    const W = plan.widthM, D = plan.depthM;
    const floorCol = cssColor(host, "--surface", "#ffffff");
    const lineCol = cssColor(host, "--line", "#e3ded6");
    const dark = floorCol.getHSL({ h: 0, s: 0, l: 0 }).l < 0.4;
    a.scene.background = null;

    // Floor, 1 m grid, knee-high walls.
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ color: floorCol.clone().offsetHSL(0, 0, dark ? 0.04 : -0.035), roughness: 0.95 }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(W / 2, 0, D / 2); floor.receiveShadow = true;
    a.world.add(floor);
    const grid: number[] = [];
    for (let x = 0; x <= W + 1e-6; x += 1) grid.push(x, 0.004, 0, x, 0.004, D);
    for (let z = 0; z <= D + 1e-6; z += 1) grid.push(0, 0.004, z, W, 0.004, z);
    const gg = new THREE.BufferGeometry(); gg.setAttribute("position", new THREE.Float32BufferAttribute(grid, 3));
    a.world.add(new THREE.LineSegments(gg, new THREE.LineBasicMaterial({ color: lineCol, transparent: true, opacity: dark ? 0.35 : 0.8 })));
    const walls = new Boxes();
    const wc = floorCol.clone().offsetHSL(0, 0, dark ? 0.12 : -0.14), t = 0.18, wh = 0.7;
    walls.add(W / 2, wh / 2, -t / 2, W + t * 2, wh, t, wc); walls.add(W / 2, wh / 2, D + t / 2, W + t * 2, wh, t, wc);
    walls.add(-t / 2, wh / 2, D / 2, t, wh, D, wc); walls.add(W + t / 2, wh / 2, D / 2, t, wh, D, wc);
    a.world.add(walls.mesh(new THREE.MeshStandardMaterial({ roughness: 0.9 })));

    // Work zones: tinted floor areas with a border and a floating name.
    for (const z of plan.elements.filter((e): e is Zone => e.kind === "zona")) {
      const col = new THREE.Color(ZONE_COLOR[z.role]);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(z.w, z.h), new THREE.MeshStandardMaterial({ color: col, transparent: true, opacity: dark ? 0.32 : 0.22, roughness: 1 }));
      m.rotation.x = -Math.PI / 2; m.position.set(z.x + z.w / 2, 0.01, z.y + z.h / 2); m.receiveShadow = true;
      a.world.add(m);
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(z.w, z.h)), new THREE.LineBasicMaterial({ color: col }));
      edge.rotation.x = -Math.PI / 2; edge.position.set(z.x + z.w / 2, 0.015, z.y + z.h / 2);
      a.world.add(edge);
      const l = label([`${ZONE_ICON[z.role]} ${z.label}`], { size: 0.026, bg: "rgba(255,255,255,.9)" });
      l.position.set(z.x + z.w / 2, 0.55, z.y + z.h / 2);
      a.world.add(l);
    }

    // Racks: steel uprights at each section, orange beams and grey decks on every level, boxes on the shelves.
    const hitCol = new THREE.Color(HIT);
    const pickMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    const selMat = new THREE.MeshBasicMaterial({ color: SOFIA, transparent: true, opacity: 0.16, depthWrite: false });
    for (const r of plan.elements.filter((e): e is Rack => e.kind === "rack")) {
      const { g, len, dep } = rackFrame(r);
      const s = len / r.modules, H = r.heightM;
      const post = Math.min(0.09, s * 0.12);
      const sb = new Boxes(), bb = new Boxes(), db = new Boxes(), gb = new Boxes(), fb = new Boxes();
      for (let i = 0; i <= r.modules; i++) {
        const x = Math.min(Math.max(i * s, post / 2), len - post / 2);
        sb.add(x, H / 2, post / 2, post, H, post, STEEL);
        sb.add(x, H / 2, dep - post / 2, post, H, post, STEEL);
        // Diagonal bracing on the end frames reads as a real pallet rack.
        if (i === 0 || i === r.modules) for (let k = 0; k < 3; k++) sb.add(x, H * (0.2 + k * 0.3), dep / 2, post * 0.5, 0.04, dep - post, STEEL);
      }
      for (let i = 0; i < r.modules; i++) {
        const x0 = i * s, cx = x0 + s / 2;
        for (let k = 1; k <= r.levels; k++) {
          const y = levelY(r, k);
          bb.add(cx, y, post / 2, s - post, 0.1, 0.05, BEAM);
          bb.add(cx, y, dep - post / 2, s - post, 0.1, 0.05, BEAM);
          db.add(cx, y + 0.06, dep / 2, s - post, 0.025, dep - post, DECK);
        }
        // Goods: each product on its level (or spread across levels when the bin has no level).
        const key = `${r.id}:${i + 1}`;
        const items = cells[key] ?? [];
        const byLevel = new Map<number, TwinItem[]>();
        let next = 1;
        for (const it of items) {
          const k = it.level && it.level <= r.levels ? it.level : ((next++ - 1) % r.levels) + 1;
          byLevel.set(k, [...(byLevel.get(k) ?? []), it]);
        }
        const isHit = hits?.has(key) ?? false;
        const fade = hits != null && !isHit;
        for (const [k, list] of byLevel) {
          const gap = (k < r.levels ? levelY(r, k + 1) : H + 0.2) - levelY(r, k) - 0.12;
          const shown = list.slice(0, 6);
          const bw = (s - post - 0.08) / shown.length;
          shown.forEach((it, j) => {
            // Stacks of cartons: more stock fills more of the slot (bottom layer first). Purely visual.
            const slotX = x0 + post / 2 + 0.04 + bw * j, slotD = (dep - post) * 0.86, z0 = (dep - slotD) / 2;
            const cs = 0.4, nx = Math.max(1, Math.floor(bw / cs)), nz = Math.max(1, Math.floor(slotD / cs)), ny = Math.max(1, Math.floor((Math.min(gap, 1.6) * 0.9) / 0.34));
            const cw = bw / nx, cd = slotD / nz, ch = Math.min(0.34, (Math.min(gap, 1.6) * 0.9) / ny);
            const cap = nx * ny * nz;
            const n = Math.max(1, Math.min(cap, Math.round(cap * Math.min(1, 0.2 + Math.log10(1 + it.qty) / 2.6))));
            const base = isHit ? hitCol : it.low ? new THREE.Color(LOW) : hashTint(it.id);
            for (let c = 0; c < n; c++) {
              const ix = c % nx, iz = Math.floor(c / nx) % nz, iy = Math.floor(c / (nx * nz));
              const col = base.clone().offsetHSL(0, 0, (((c * 7919) % 11) - 5) * 0.008);
              (fade ? fb : gb).add(slotX + cw * (ix + 0.5), levelY(r, k) + 0.075 + ch * (iy + 0.5), z0 + cd * (iz + 0.5), cw - 0.035, ch - 0.025, cd - 0.035, col);
            }
          });
        }
        // Invisible box over the whole section: what the pointer hits.
        const pick = new THREE.Mesh(new THREE.BoxGeometry(s, H + 0.1, dep + 0.1), picked === key ? selMat : pickMat);
        pick.position.set(cx, (H + 0.1) / 2, dep / 2);
        pick.userData = { key, code: `${r.code}-${i + 1}` };
        g.add(pick);
        a.pickBoxes.push(pick);
        if (picked === key) {
          const e = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(s, H + 0.1, dep + 0.1)), new THREE.LineBasicMaterial({ color: SOFIA }));
          e.position.copy(pick.position);
          g.add(e);
        }
      }
      g.add(sb.mesh(new THREE.MeshStandardMaterial({ metalness: 0.55, roughness: 0.45 })));
      g.add(bb.mesh(new THREE.MeshStandardMaterial({ metalness: 0.3, roughness: 0.5 })));
      g.add(db.mesh(new THREE.MeshStandardMaterial({ metalness: 0.4, roughness: 0.6 })));
      if (gb.m.length) g.add(gb.mesh(new THREE.MeshStandardMaterial({ roughness: 0.85, emissive: hits ? HIT : "#000000", emissiveIntensity: hits ? 0.25 : 0 })));
      if (fb.m.length) {
        const fm = fb.mesh(new THREE.MeshStandardMaterial({ roughness: 0.9, transparent: true, opacity: 0.18, depthWrite: false }));
        fm.castShadow = false; g.add(fm);
      }
      const code = label([r.code], { size: 0.034, bg: "rgba(29,36,48,.9)", fg: "#ffffff" });
      code.position.set(-0.55, H + 0.45, dep / 2);
      g.add(code);
      a.world.add(g);
    }

    // Sun and shadows sized to the warehouse.
    const sun = a.scene.children.find((c): c is THREE.DirectionalLight => (c as THREE.DirectionalLight).isDirectionalLight)!;
    const span = Math.max(W, D);
    sun.position.set(W * 0.2, span * 1.2, -D * 0.3);
    sun.target.position.set(W / 2, 0, D / 2);
    const sc = sun.shadow.camera;
    sc.left = -span; sc.right = span; sc.top = span; sc.bottom = -span; sc.near = 1; sc.far = span * 4;
    sc.updateProjectionMatrix();
    a.controls.maxDistance = span * 3;

    if (first.current) { first.current = false; viewAll(false, true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.plan, p.cells, p.hits, p.picked]);

  /* ── People and Sofía ── */
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const seen = new Set<string>();
    for (const act of p.actors) {
      seen.add(act.key);
      const same = p.actors.filter((b) => spotKey(b.spot) === spotKey(act.spot));
      const off = (same.indexOf(act) - (same.length - 1) / 2) * 0.8;
      const pt = spotPoint(p.plan, act.spot);
      const target = new THREE.Vector3(pt.x + off, 0, pt.y);
      const text = act.kind === "sofia" || act.active ? act.text : "";
      let f = a.figures.get(act.key);
      if (!f) {
        const g = new THREE.Group();
        const col = act.kind === "sofia" ? SOFIA : PERSON;
        const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.5, emissive: act.kind === "sofia" ? SOFIA : "#000000", emissiveIntensity: act.kind === "sofia" ? 0.35 : 0, transparent: true });
        const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.75, 6, 16), mat);
        body.position.y = 0.6; body.castShadow = true;
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 20, 16), mat);
        head.position.y = 1.32; head.castShadow = true;
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.38, 0.5, 40), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false }));
        ring.rotation.x = -Math.PI / 2; ring.position.y = 0.02;
        g.add(body, head, ring);
        g.position.copy(target);
        a.people.add(g);
        f = { g, target, ring, label: new THREE.Sprite(), text: "\u0000", active: act.active };
        a.figures.set(act.key, f);
      }
      f.target.copy(target);
      f.active = act.active;
      (f.g.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material.opacity = act.kind === "persona" && !act.active ? 0.5 : 1;
      const want = `${act.name}|${text}`;
      if (f.text !== want) {
        f.g.remove(f.label); dispose(f.label);
        f.label = label(text ? [act.name, text.length > 42 ? text.slice(0, 41) + "…" : text] : [act.name], { size: 0.024, bg: "rgba(255,255,255,.95)" });
        f.label.position.y = 2.05;
        f.g.add(f.label);
        f.text = want;
      }
    }
    for (const [k, f] of a.figures) if (!seen.has(k)) { a.people.remove(f.g); dispose(f.g); a.figures.delete(k); }
  }, [p.actors, p.plan]);

  useEffect(() => { if (p.focus) focusOn(p.focus); }, [p.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const a = api.current; if (a) { a.controls.autoRotate = spin; a.controls.autoRotateSpeed = 0.6; } }, [spin]);

  return (
    <div className="twin3d">
      <div ref={box} className="twin3d-canvas" />
      <div className="twin3d-tools">
        <button type="button" className="btn sm ghost" onClick={() => viewAll(false)}>Vista general</button>
        <button type="button" className="btn sm ghost" onClick={() => viewAll(true)}>Desde arriba</button>
        <button type="button" className={"btn sm ghost" + (spin ? " on" : "")} onClick={() => setSpin((v) => !v)} aria-pressed={spin}>{spin ? "Detener giro" : "Girar"}</button>
      </div>
      <p className="twin3d-help">Arrastra para girar · rueda o pellizco para acercar · clic derecho o dos dedos para mover · toca un módulo para ver qué guarda</p>
      {tip && <div className="twin3d-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>}
    </div>
  );
}
