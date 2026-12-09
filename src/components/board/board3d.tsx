"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { BoardItem, PitchKind } from "@/lib/types";
import { TEAM_COLOR, easeInOut } from "./geometry";
import { PITCHES, THEMES } from "./pitch";

type Pt = [number, number];
export type CameraPreset = "tv" | "top";

export type Board3DProps = {
  pitch: PitchKind;
  /** Players, balls, cones and goals at the positions to show (already interpolated while a play runs). */
  solids: BoardItem[];
  selected: string | null;
  /** A line or zone being drawn right now: shown as a light overlay until released (then it joins the texture). */
  draft: BoardItem | null;
  /** Changes whenever the flat drawing (pitch, arrows, zones, text, trails) changes; the ground texture is redrawn. */
  flatKey: string;
  /** The 2D board SVG. Everything flat on it becomes the ground texture, so both views draw lines identically. */
  getFlatSvg: () => SVGSVGElement | null;
  tool: string;
  interactive: boolean;
  camera: { preset: CameraPreset; n: number };
  /** Press on the pitch. Return true to take the gesture (place, draw, drag); false lets it orbit the camera. */
  onDown: (p: Pt, hit: string | null, capture: () => void) => boolean;
  onMove: (p: Pt) => void;
  onUp: () => void;
  /** The gesture was interrupted (second finger, cancelled pointer): drop a half-drawn line, keep a drag where it is. */
  onCancel: () => void;
  onDouble: (p: Pt, hit: string | null) => void;
  /** Opened by switching from 2D: start looking straight down (like the flat board) and tilt into the chosen view. */
  intro: boolean;
  /** Switching back to 2D: tilt to the top view, then call onExited so the flat board takes over seamlessly. */
  exiting: boolean;
  onExited: () => void;
  /** Changes when players should face the way their team attacks again (e.g. after lining up in a formation). */
  faceNonce: number;
  /** WebGL is not available: the caller falls back to 2D. */
  onUnsupported: () => void;
  label: string;
};

const SHORTS = { home: "#f8fafc", away: "#111827", neutral: "#1f2937" } as const;
const SKIN = "#d6a77a";
const TEX_SCALE = 2; // ground texture pixels per board unit
const CAMERA_MS = 750; // camera moves: long enough to follow where you are going, short enough not to wait for
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
// On touch these act on a tap (release without moving), so a camera gesture never places or erases by accident.
const TAP_TOOLS = new Set(["home", "away", "neutral", "ball", "cone", "goal", "text", "erase"]);

/** One shared set of geometries and materials; every figure on the pitch reuses them. */
function makeKit() {
  const g = {
    torso: new THREE.CylinderGeometry(9, 7.5, 19, 16),
    shorts: new THREE.CylinderGeometry(7.8, 7.8, 7, 16),
    leg: new THREE.CylinderGeometry(2.6, 2.2, 17, 10),
    arm: new THREE.CylinderGeometry(2.1, 1.9, 16, 8),
    head: new THREE.SphereGeometry(6.2, 20, 16),
    hair: new THREE.SphereGeometry(6.4, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2.2),
    shoe: new THREE.BoxGeometry(4.6, 2.6, 7.5),
    ball: new THREE.SphereGeometry(6.5, 24, 18),
    cone: new THREE.ConeGeometry(8, 22, 20),
    coneBase: new THREE.CylinderGeometry(11, 11, 1.6, 20),
    post: new THREE.CylinderGeometry(1.7, 1.7, 1, 10),
    ring: new THREE.RingGeometry(22, 27, 40),
    shadowDisc: new THREE.CircleGeometry(14, 24),
  };
  const std = (color: string, roughness = 0.6) => new THREE.MeshStandardMaterial({ color, roughness });
  const m = {
    team: { home: std(TEAM_COLOR.home), away: std(TEAM_COLOR.away), neutral: std(TEAM_COLOR.neutral) },
    shorts: { home: std(SHORTS.home), away: std(SHORTS.away), neutral: std(SHORTS.neutral) },
    skin: std(SKIN, 0.75),
    hair: std("#2b1d14", 0.9),
    sock: std("#f1f5f9"),
    shoe: std("#0f172a", 0.4),
    ball: new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.45 }),
    cone: std("#f97316", 0.5),
    white: std("#ffffff", 0.35),
    net: new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }),
    ring: new THREE.MeshBasicMaterial({ color: "#38bdf8", transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }),
  };
  return { g, m };
}
type Kit = ReturnType<typeof makeKit>;

function ballTexture() {
  const c = document.createElement("canvas");
  c.width = 256; c.height = 128;
  const x = c.getContext("2d")!;
  x.fillStyle = "#f8fafc"; x.fillRect(0, 0, 256, 128);
  x.fillStyle = "#111827";
  for (let row = 0; row < 3; row++) for (let col = 0; col < 6; col++) {
    const cx = col * 43 + (row % 2 ? 21 : 0) + 10, cy = 22 + row * 42, r = 11;
    x.beginPath();
    for (let k = 0; k < 5; k++) { const a = (k / 5) * Math.PI * 2 - Math.PI / 2; x.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
    x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function labelSprite(text: string, color: string) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d")!;
  x.beginPath(); x.arc(64, 64, 54, 0, Math.PI * 2);
  x.fillStyle = color; x.fill();
  x.lineWidth = 9; x.strokeStyle = "#ffffff"; x.stroke();
  x.fillStyle = "#ffffff";
  x.font = `700 ${text.length > 2 ? 44 : 60}px Arial, sans-serif`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(text, 64, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  s.scale.set(19, 19, 1);
  s.position.y = 72;
  s.renderOrder = 2;
  return s;
}

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) {
  const o = new THREE.Mesh(geo, mat);
  o.position.set(x, y, z);
  o.castShadow = true;
  return o;
}

/** A low-poly footballer. Local +z is the direction they face. */
function player(kit: Kit, team: "home" | "away" | "neutral", label: string) {
  const { g, m } = kit;
  const o = new THREE.Group();
  for (const s of [-1, 1]) {
    o.add(mesh(g.leg, m.sock, 3.6 * s, 8.5, 0));
    o.add(mesh(g.shoe, m.shoe, 3.6 * s, 1.3, 1.2));
    const arm = mesh(g.arm, m.skin, 11 * s, 34, 0);
    arm.rotation.z = 0.18 * s;
    o.add(arm);
  }
  o.add(mesh(g.shorts, m.shorts[team], 0, 20.5, 0));
  o.add(mesh(g.torso, m.team[team], 0, 33.5, 0));
  o.add(mesh(g.head, m.skin, 0, 50, 0));
  const hair = mesh(g.hair, m.hair, 0, 50.4, -0.6);
  hair.rotation.x = -0.25;
  o.add(hair);
  o.add(labelSprite(label, TEAM_COLOR[team]));
  return o;
}

function goal(kit: Kit) {
  const { g, m } = kit;
  const o = new THREE.Group();
  const W = 80, H = 26, D = 28;
  const bar = (len: number) => { const b = mesh(g.post, m.white, 0, 0, 0); b.scale.y = len; return b; };
  for (const s of [-1, 1]) {
    const p = bar(H); p.position.set((W / 2) * s, H / 2, D / 2); o.add(p);
    const back = bar(H * 0.6); back.position.set((W / 2) * s, H * 0.3, -D / 2); o.add(back);
  }
  const cross = bar(W); cross.rotation.z = Math.PI / 2; cross.position.set(0, H, D / 2); o.add(cross);
  const net = (w: number, h: number, x: number, y: number, z: number, ry: number, rx = 0) => {
    const n = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m.net);
    n.position.set(x, y, z); n.rotation.set(rx, ry, 0); o.add(n);
  };
  net(W, H * 0.6, 0, H * 0.3, -D / 2, 0);
  for (const s of [-1, 1]) net(D, H, (W / 2) * s, H / 2, 0, Math.PI / 2);
  net(W, Math.hypot(D, H * 0.4), 0, H * 0.8, 0, 0, -Math.PI / 2 + Math.atan2(H * 0.4, D));
  return o;
}

function solidObject(kit: Kit, item: BoardItem): THREE.Object3D {
  const { g, m } = kit;
  switch (item.kind) {
    case "player": return player(kit, item.team, item.label);
    case "ball": return mesh(g.ball, m.ball, 0, 6.5, 0);
    case "cone": {
      const o = new THREE.Group();
      o.add(mesh(g.coneBase, m.cone, 0, 0.8, 0));
      o.add(mesh(g.cone, m.cone, 0, 12, 0));
      return o;
    }
    default: return goal(kit);
  }
}
/** What an object looks like; when this changes the object is rebuilt. */
const signature = (i: BoardItem) => (i.kind === "player" ? `p:${i.team}:${i.label}` : i.kind);

function disposeTree(o: THREE.Object3D, kit: Kit) {
  const shared = new Set<unknown>([...Object.values(kit.g), ...Object.values(kit.m).flatMap((v) => (v instanceof THREE.Material ? [v] : Object.values(v)))]);
  o.traverse((n) => {
    const any = n as THREE.Mesh | THREE.Sprite;
    if ("geometry" in any && any.geometry && !shared.has(any.geometry)) any.geometry.dispose();
    const mat = (any as THREE.Mesh).material as THREE.Material | undefined;
    if (mat && !shared.has(mat)) {
      (mat as THREE.SpriteMaterial).map?.dispose();
      mat.dispose();
    }
  });
}

type Scene = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  ground: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  apron: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  texture: THREE.CanvasTexture;
  canvas: HTMLCanvasElement;
  solids: THREE.Group;
  objects: Map<string, { sig: string; obj: THREE.Object3D; x: number; z: number }>;
  ring: THREE.Mesh;
  line: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  zone: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  kit: Kit;
  light: THREE.DirectionalLight;
  render: () => void;
  center: Pt;
};

export default function Board3D(props: Board3DProps) {
  const host = useRef<HTMLDivElement>(null);
  const S = useRef<Scene | null>(null);
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });

  // --- camera moves -------------------------------------------------------------------------------------------
  // Eased flight from wherever the camera is (the user may have orbited) to a preset. One flight at a time; a new
  // one starts from the current position, so rapid clicks retarget smoothly instead of jumping.
  const flight = useRef<{ raf: number; timer: number; exit: boolean }>({ raf: 0, timer: 0, exit: false });
  const stopFlight = () => {
    cancelAnimationFrame(flight.current.raf);
    window.clearTimeout(flight.current.timer);
  };
  const pose = (s: Scene, preset: CameraPreset) => {
    const [, , vw, vh] = PITCHES[latest.current.pitch].vb;
    const fit = Math.max(vw / Math.max(s.camera.aspect, 0.6), vh) / (2 * Math.tan(THREE.MathUtils.degToRad(s.camera.fov / 2)));
    if (preset === "top") return new THREE.Vector3(0, fit * 1.12, 0.01);
    const d = fit * 1.08, a = THREE.MathUtils.degToRad(48);
    return new THREE.Vector3(0, d * Math.sin(a), d * Math.cos(a));
  };
  const place = (s: Scene, to: THREE.Vector3) => {
    s.camera.position.copy(to);
    s.controls.target.set(0, 0, 0);
    s.controls.update();
    s.render();
  };
  const fly = (s: Scene, to: THREE.Vector3, done?: () => void, exit = false) => {
    stopFlight();
    flight.current.exit = exit;
    if (reducedMotion()) { place(s, to); done?.(); return; }
    const from = s.camera.position.clone(), fromTarget = s.controls.target.clone(), origin = new THREE.Vector3();
    const t0 = performance.now();
    const finish = () => { stopFlight(); place(s, to); flight.current.exit = false; done?.(); };
    const frame = (now: number) => {
      const k = Math.min(1, (now - t0) / CAMERA_MS);
      if (k >= 1) return finish();
      const e = easeInOut(k);
      s.camera.position.lerpVectors(from, to, e);
      s.controls.target.lerpVectors(fromTarget, origin, e);
      s.controls.update();
      s.render();
      flight.current.raf = requestAnimationFrame(frame);
    };
    flight.current.raf = requestAnimationFrame(frame);
    // Background tabs pause animation frames; a camera glide simply resumes later, but a pending switch to 2D must not
    // wait for the tab to come back.
    if (exit) flight.current.timer = window.setTimeout(finish, CAMERA_MS + 250);
  };

  // --- scene setup (once) ------------------------------------------------------------------------------------
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      latest.current.onUnsupported();
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const dom = renderer.domElement;
    dom.className = "block size-full touch-none select-none outline-none";
    dom.setAttribute("role", "img");
    dom.setAttribute("aria-label", latest.current.label);
    el.appendChild(dom);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#0d1710");
    const camera = new THREE.PerspectiveCamera(38, 1, 2, 20000);
    scene.add(new THREE.HemisphereLight("#f4f8ff", "#2d4a2f", 1.15));
    const light = new THREE.DirectionalLight("#ffffff", 2.1);
    light.position.set(-420, 900, 520);
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    Object.assign(light.shadow.camera, { left: -760, right: 760, top: 760, bottom: -760, near: 10, far: 2600 });
    light.shadow.bias = -0.0004;
    light.shadow.radius = 4;
    scene.add(light);

    const canvas = document.createElement("canvas");
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map: texture, roughness: 0.95 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ color: "#245f2d", roughness: 1 }));
    apron.rotation.x = -Math.PI / 2;
    apron.position.y = -0.6;
    apron.receiveShadow = true;
    scene.add(apron);

    const kit = makeKit();
    const solids = new THREE.Group();
    scene.add(solids);
    const ring = new THREE.Mesh(kit.g.ring, kit.m.ring);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.8;
    ring.visible = false;
    scene.add(ring);
    // Overlay for a line or zone being drawn; cheaper than redrawing the ground texture on every pointer move.
    const line = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: "#fde047" }));
    line.visible = false;
    scene.add(line);
    const zone = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: "#fde047", transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide }));
    zone.rotation.x = -Math.PI / 2;
    zone.position.y = 0.7;
    zone.visible = false;
    scene.add(zone);

    const render = () => renderer.render(scene, camera);

    // Our handler is registered before OrbitControls so it can switch the controls off for a press that edits.
    const ray = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const cast = (e: PointerEvent | MouseEvent) => {
      const r = dom.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      let hit: string | null = null;
      for (const h of ray.intersectObjects(solids.children, true)) {
        let o: THREE.Object3D | null = h.object;
        while (o && !o.userData.id) o = o.parent;
        if (o) { hit = o.userData.id as string; break; }
      }
      const v = new THREE.Vector3();
      const s = S.current!;
      const [vx, vy, vw, vh] = PITCHES[latest.current.pitch].vb;
      const onPlane = ray.ray.intersectPlane(plane, v);
      const p: Pt | null = onPlane
        ? [Math.round(Math.min(vx + vw, Math.max(vx, v.x + s.center[0]))), Math.round(Math.min(vy + vh, Math.max(vy, v.z + s.center[1])))]
        : null;
      return { hit, p };
    };
    // Gesture rules: one press at a time edits; any second pointer belongs to the camera (two-finger pan/pinch).
    // On touch, placing tools act on a tap (release without moving), so a one-finger camera drag places nothing.
    const active = new Set<number>(); // pointers currently down on the canvas
    let owned: number | null = null; // pointer id of a press we took from the camera
    let tap: { id: number; x: number; y: number } | null = null; // pending touch placement
    const release = () => {
      owned = null;
      controls.enabled = true;
    };
    const down = (e: PointerEvent) => {
      active.add(e.pointerId);
      const P = latest.current;
      if (active.size > 1) {
        // A second finger: hand the gesture to the camera and drop whatever the first finger started.
        tap = null;
        if (owned !== null) { release(); P.onCancel(); }
        return;
      }
      if (!P.interactive || e.button !== 0) return;
      // Text opens a dialog: do it on release with any pointer, so the dialog never swallows the release.
      if ((e.pointerType === "touch" && TAP_TOOLS.has(P.tool)) || P.tool === "text") {
        tap = { id: e.pointerId, x: e.clientX, y: e.clientY };
        return;
      }
      const { hit, p } = cast(e);
      if (!p) return;
      const capture = () => { try { dom.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ } };
      if (P.onDown(p, hit, capture)) {
        owned = e.pointerId;
        controls.enabled = false;
      }
    };
    const move = (e: PointerEvent) => {
      const P = latest.current;
      if (owned === e.pointerId) {
        const { p } = cast(e);
        if (p) P.onMove(p);
        return;
      }
      if (tap?.id === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8) tap = null; // it became a camera drag
      if (e.buttons) return;
      const { hit } = cast(e);
      dom.style.cursor = !P.interactive ? "grab"
        : hit && (P.tool === "select" || P.tool === "erase") ? (P.tool === "erase" ? "pointer" : "move")
          : P.tool === "select" || P.tool === "erase" ? "grab" : "crosshair";
    };
    const up = (e: PointerEvent) => {
      active.delete(e.pointerId);
      const P = latest.current;
      if (tap?.id === e.pointerId) {
        tap = null;
        const { hit, p } = cast(e);
        if (p && e.type === "pointerup" && P.interactive && P.onDown(p, hit, () => {})) P.onUp();
        return;
      }
      if (owned !== e.pointerId) return;
      release();
      if (e.type === "pointercancel") P.onCancel(); else P.onUp();
    };
    const dbl = (e: MouseEvent) => {
      if (!latest.current.interactive) return;
      const { hit, p } = cast(e);
      if (p) latest.current.onDouble(p, hit);
    };
    dom.addEventListener("pointerdown", down);
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerup", up);
    dom.addEventListener("pointercancel", up);
    dom.addEventListener("dblclick", dbl);

    const controls = new OrbitControls(camera, dom);
    controls.enableDamping = false; // no animation loop: the scene is drawn only when something changes
    controls.maxPolarAngle = 1.42;
    controls.minDistance = 120;
    controls.maxDistance = 4200;
    controls.screenSpacePanning = false;
    controls.addEventListener("change", render);
    controls.addEventListener("start", () => { if (!flight.current.exit) stopFlight(); }); // grabbing the camera interrupts a move

    S.current = { renderer, scene, camera, controls, ground, apron, texture, canvas, solids, objects: new Map(), ring, line, zone, kit, light, render, center: [0, 0] };

    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    return () => {
      ro.disconnect();
      controls.dispose();
      dom.removeEventListener("pointerdown", down);
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerup", up);
      dom.removeEventListener("pointercancel", up);
      dom.removeEventListener("dblclick", dbl);
      const s = S.current;
      if (s) {
        for (const { obj } of s.objects.values()) disposeTree(obj, s.kit);
        Object.values(s.kit.g).forEach((g) => g.dispose());
        for (const v of Object.values(s.kit.m)) for (const mat of v instanceof THREE.Material ? [v] : Object.values(v)) mat.dispose();
        s.kit.m.ball.map?.dispose();
        texture.dispose();
        ground.geometry.dispose(); ground.material.dispose();
        apron.geometry.dispose(); apron.material.dispose();
        line.geometry.dispose(); line.material.dispose();
        zone.geometry.dispose(); zone.material.dispose();
      }
      stopFlight();
      renderer.dispose();
      renderer.forceContextLoss(); // browsers cap live WebGL contexts; free this one when switching back to 2D
      dom.remove();
      S.current = null;
    };
  }, []);

  // --- pitch size, surroundings and camera framing ----------------------------------------------------------
  const { pitch, camera: cam } = props;
  const framed = useRef(false);
  useEffect(() => {
    const s = S.current;
    if (!s) return;
    const spec = PITCHES[pitch];
    const [vx, vy, vw, vh] = spec.vb;
    s.center = [vx + vw / 2, vy + vh / 2];
    s.ground.geometry.dispose();
    s.ground.geometry = new THREE.PlaneGeometry(vw, vh);
    s.apron.geometry.dispose();
    s.apron.geometry = new THREE.PlaneGeometry(vw + 520, vh + 520);
    const th = THEMES[spec.theme];
    s.apron.material.color.set(spec.theme === "white" || spec.theme === "grey" ? "#9aa3ad" : new THREE.Color(th.a).multiplyScalar(0.78));
    // Frame the whole pitch. Coming from 2D, start from straight above (what the flat board showed) and tilt in.
    const preset = latest.current.camera.preset;
    if (!framed.current && latest.current.intro && preset !== "top") {
      place(s, pose(s, "top"));
      fly(s, pose(s, preset));
    } else place(s, pose(s, preset));
    framed.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- camera helpers read the latest props through refs
  }, [pitch]);

  // Camera preset buttons: glide to the new view.
  const lastCam = useRef(cam.n);
  useEffect(() => {
    const s = S.current;
    if (!s || lastCam.current === cam.n) return;
    lastCam.current = cam.n;
    fly(s, pose(s, cam.preset));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- camera helpers read the latest props through refs
  }, [cam.n, cam.preset]);

  // Leaving for 2D: tilt to the top view first, so the flat board appears where the 3D pitch was.
  const { exiting } = props;
  useEffect(() => {
    const s = S.current;
    if (!exiting) return;
    if (!s) { latest.current.onExited(); return; }
    fly(s, pose(s, "top"), () => latest.current.onExited(), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- camera helpers read the latest props through refs
  }, [exiting]);

  // Face the attacking direction again.
  const { faceNonce } = props;
  useEffect(() => {
    const s = S.current;
    if (!s || !faceNonce) return;
    for (const { obj } of s.objects.values()) if (typeof obj.userData.face === "number") obj.rotation.y = obj.userData.face;
    s.render();
  }, [faceNonce]);

  // --- ground texture from the 2D drawing (latest request wins: rasterizing the SVG is asynchronous) ---------
  const { flatKey } = props;
  const job = useRef(0);
  useEffect(() => {
    const s = S.current;
    const svg = latest.current.getFlatSvg();
    if (!s || !svg) return;
    const n = ++job.current;
    const [, , vw, vh] = PITCHES[latest.current.pitch].vb;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.querySelectorAll("[data-solid], [data-draft]").forEach((x) => x.remove());
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("width", String(vw * TEX_SCALE));
    clone.setAttribute("height", String(vh * TEX_SCALE));
    clone.removeAttribute("class");
    clone.removeAttribute("style");
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" }));
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const cur = S.current;
      if (n !== job.current || !cur) return;
      cur.canvas.width = vw * TEX_SCALE;
      cur.canvas.height = vh * TEX_SCALE;
      cur.canvas.getContext("2d")!.drawImage(img, 0, 0, cur.canvas.width, cur.canvas.height);
      cur.texture.dispose(); // the canvas size can change between pitches
      cur.texture.needsUpdate = true;
      cur.render();
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }, [flatKey, pitch]);

  // --- players, balls, cones, goals --------------------------------------------------------------------------
  const { solids, selected } = props;
  useEffect(() => {
    const s = S.current;
    if (!s) return;
    const portrait = PITCHES[pitch].portrait;
    const seen = new Set<string>();
    for (const item of solids) {
      if (item.kind === "arrow" || item.kind === "zone" || item.kind === "text") continue;
      seen.add(item.id);
      const sig = signature(item);
      let e = s.objects.get(item.id);
      const x = item.x - s.center[0], z = item.y - s.center[1];
      if (!e || e.sig !== sig) {
        if (e) { s.solids.remove(e.obj); disposeTree(e.obj, s.kit); }
        const obj = solidObject(s.kit, item);
        obj.userData.id = item.id;
        if (item.kind === "player") {
          // Face the way the team attacks: home to the right (down in portrait), away the other way.
          const dir = item.team === "away" ? -1 : 1;
          obj.rotation.y = portrait ? (dir === 1 ? 0 : Math.PI) : dir * (Math.PI / 2);
          obj.userData.face = obj.rotation.y;
        }
        s.solids.add(obj);
        e = { sig, obj, x, z };
        s.objects.set(item.id, e);
      } else if (item.kind === "player") {
        const dx = x - e.x, dz = z - e.z;
        // Turn to face where they are going during drags and playback; a jump between steps keeps the facing.
        const d = Math.hypot(dx, dz);
        if (d > 0.75 && d < 60) e.obj.rotation.y = Math.atan2(dx, dz);
      }
      if (item.kind === "goal") e.obj.rotation.y = z > 0 ? Math.PI : 0; // net away from the centre of the pitch
      e.obj.position.set(x, 0, z);
      e.x = x; e.z = z;
    }
    for (const [id, e] of s.objects) {
      if (seen.has(id)) continue;
      s.solids.remove(e.obj);
      disposeTree(e.obj, s.kit);
      s.objects.delete(id);
    }
    const sel = selected ? s.objects.get(selected) : undefined;
    s.ring.visible = !!sel;
    if (sel) s.ring.position.set(sel.x, 0.8, sel.z);
    s.render();
  }, [solids, selected, pitch]);

  // --- the line or zone being drawn ---------------------------------------------------------------------------
  const { draft } = props;
  useEffect(() => {
    const s = S.current;
    if (!s) return;
    const [cx, cz] = s.center;
    s.line.visible = draft?.kind === "arrow";
    s.zone.visible = draft?.kind === "zone";
    if (draft?.kind === "arrow") {
      const [[x1, y1], [x2, y2]] = draft.points;
      const len = Math.max(1, Math.hypot(x2 - x1, y2 - y1));
      s.line.material.color.set(draft.style === "pass" ? "#ffffff" : "#fde047");
      s.line.scale.set(len, 0.6, 4);
      s.line.position.set((x1 + x2) / 2 - cx, 0.9, (y1 + y2) / 2 - cz);
      s.line.rotation.y = -Math.atan2(y2 - y1, x2 - x1);
    } else if (draft?.kind === "zone") {
      s.zone.scale.set(Math.max(1, Math.abs(draft.w)), Math.max(1, Math.abs(draft.h)), 1);
      s.zone.position.set(draft.x + draft.w / 2 - cx, 0.7, draft.y + draft.h / 2 - cz);
    }
    s.render();
  }, [draft]);

  return <div ref={host} className="size-full" />;
}
