/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ComputedPlane, Point3D } from '../../types/planes';
import {
  Play,
  Pause,
  RotateCcw,
  SkipBack,
  SkipForward,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Layers,
} from 'lucide-react';

interface PlaneThreeDViewProps {
  computed: ComputedPlane;
  hpColor?: string;
  vpColor?: string;
  isDark?: boolean;
}

const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createTextSprite(text: string, color: string, fontSize = 26): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.font = `bold ${fontSize}px "Space Grotesk", sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 80, 32);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const spriteMat = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true });
  const sprite = new THREE.Sprite(spriteMat);
  sprite.scale.set(18, 7.2, 1);
  return sprite;
}

/**
 * Interpolates vertex positions smoothly across construction stages (0 .. stages.length - 1)
 */
function interpolateStagePoints(computed: ComputedPlane, animPhase: number): Point3D[] {
  const stages = computed.stages;
  if (stages.length === 0) return [];
  if (stages.length === 1) return stages[0].points3D;

  const clamped = Math.max(0, Math.min(stages.length - 1, animPhase));
  const idx0 = Math.floor(clamped);
  const idx1 = Math.min(stages.length - 1, idx0 + 1);
  const t = clamped - idx0;
  // Smooth cubic ease
  const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  const pts0 = stages[idx0].points3D;
  const pts1 = stages[idx1].points3D;

  // Center each stage locally around originX=40 so the 3D animation rotates in place instead of sliding sideways!
  const xShift0 = stages[idx0].stageOriginX - 60;
  const xShift1 = stages[idx1].stageOriginX - 60;

  return pts0.map((p0, i) => {
    const p1 = pts1[i] || p0;
    return {
      x: (p0.x - xShift0) * (1 - ease) + (p1.x - xShift1) * ease,
      y: p0.y * (1 - ease) + p1.y * ease,
      z: p0.z * (1 - ease) + p1.z * ease,
    };
  });
}

export const PlaneThreeDView: React.FC<PlaneThreeDViewProps> = ({
  computed,
  hpColor = '#2563eb',
  vpColor = '#dc2626',
  isDark = false,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const [webGlAvailable, setWebGlAvailable] = useState(true);

  // Layer Visibility & Rendering Controls
  const [showHP, setShowHP] = useState(true);
  const [showVP, setShowVP] = useState(true);
  const [showSurface, setShowSurface] = useState(true);
  const [showEdges, setShowEdges] = useState(true);
  const [showVertices, setShowVertices] = useState(true);
  const [showInclinations, setShowInclinations] = useState(true);
  const [showProjectors, setShowProjectors] = useState(true);
  const [solidSurface, setSolidSurface] = useState(false);
  const [isHudCollapsed, setIsHudCollapsed] = useState(false);

  // Construction Animation State (0 .. maxPhase)
  const maxPhase = Math.max(0, computed.stages.length - 1);
  const [animPhase, setAnimPhase] = useState<number>(maxPhase);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  useEffect(() => {
    setAnimPhase(Math.max(0, computed.stages.length - 1));
    setIsPlaying(false);
  }, [computed.stages.length, computed.input.shape, computed.input.initialPlane, computed.input.thetaDeg, computed.input.phiDeg]);

  // Mutable refs for Three.js lifecycle
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const requestRenderRef = useRef<(() => void) | null>(null);
  const dynamicRootRef = useRef<THREE.Group | null>(null);
  const camTransitionRef = useRef<{
    active: boolean;
    pos: THREE.Vector3;
    target: THREE.Vector3;
  }>({
    active: false,
    pos: new THREE.Vector3(165, 135, 195),
    target: new THREE.Vector3(60, 25, 25),
  });

  // Initialize WebGL Scene Once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = container.clientWidth || 640;
    const height = 470;

    let renderer: THREE.WebGLRenderer;
    let controls: OrbitControls;
    let frameId = 0;
    let disposed = false;

    try {
      const scene = new THREE.Scene();
      sceneRef.current = scene;
      const bgHex = isDark ? 0x090d16 : 0xf8fafc;
      scene.background = new THREE.Color(bgHex);
      scene.fog = new THREE.FogExp2(bgHex, 0.0012);

      const camera = new THREE.PerspectiveCamera(42, width / height, 1, 2500);
      camera.position.set(165, 135, 195);
      cameraRef.current = camera;

      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
      renderer.setSize(width, height);
      rendererRef.current = renderer;

      const pmremGenerator = new THREE.PMREMGenerator(renderer);
      scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
      pmremGenerator.dispose();

      // Warm key + cool hemisphere lighting rig
      const hemi = new THREE.HemisphereLight(0xdbeafe, 0x334155, 0.85);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.05);
      keyLight.position.set(180, 240, 160);
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0xc7d2fe, 0.45);
      rimLight.position.set(-140, 80, -140);
      scene.add(rimLight);

      container.replaceChildren(renderer.domElement);

      controls = new OrbitControls(camera, renderer.domElement);
      controls.target.set(60, 25, 25);
      controls.enableDamping = !isSoftwareGl;
      controls.dampingFactor = 0.08;
      controls.minDistance = 45;
      controls.maxDistance = 650;
      controlsRef.current = controls;

      let renderBusy = false;
      let renderDirty = false;

      const afterDraw = (cb: () => void) => {
        try {
          const gl = renderer.getContext() as WebGL2RenderingContext;
          const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
          if (!sync) {
            frameId = window.setTimeout(cb, 80);
            return;
          }
          const poll = () => {
            if (disposed) return;
            const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
            if (state === gl.UNSIGNALED) {
              frameId = window.setTimeout(poll, 5);
            } else {
              gl.deleteSync(sync);
              frameId = window.setTimeout(cb, 80);
            }
          };
          frameId = window.setTimeout(poll, 5);
        } catch {
          frameId = window.setTimeout(cb, 80);
        }
      };

      const requestRender = () => {
        if (disposed) return;
        if (renderBusy) {
          renderDirty = true;
          return;
        }
        renderBusy = true;
        frameId = requestAnimationFrame(() => {
          if (disposed) return;
          renderDirty = false;

          if (camTransitionRef.current.active) {
            const k = 0.16;
            camera.position.lerp(camTransitionRef.current.pos, k);
            controls.target.lerp(camTransitionRef.current.target, k);
            if (
              camera.position.distanceTo(camTransitionRef.current.pos) < 0.6 &&
              controls.target.distanceTo(camTransitionRef.current.target) < 0.4
            ) {
              camera.position.copy(camTransitionRef.current.pos);
              controls.target.copy(camTransitionRef.current.target);
              camTransitionRef.current.active = false;
            } else {
              renderDirty = true;
            }
          }

          controls.update();
          renderer.render(scene, camera);

          const done = () => {
            renderBusy = false;
            if (renderDirty && !disposed) requestRender();
          };
          if (isSoftwareGl) afterDraw(done);
          else done();
        });
      };

      requestRenderRef.current = requestRender;

      controls.addEventListener('start', () => {
        camTransitionRef.current.active = false;
      });
      controls.addEventListener('change', () => {
        requestRender();
      });

      const handleResize = () => {
        if (!mountRef.current || !rendererRef.current || !cameraRef.current) return;
        const w = mountRef.current.clientWidth || 640;
        cameraRef.current.aspect = w / height;
        cameraRef.current.updateProjectionMatrix();
        rendererRef.current.setSize(w, height);
        requestRender();
      };
      window.addEventListener('resize', handleResize);

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }
      requestRender();

      return () => {
        disposed = true;
        cancelAnimationFrame(frameId);
        clearTimeout(frameId);
        window.removeEventListener('resize', handleResize);
        controls.dispose();
        try {
          renderer.dispose();
        } catch {}
        if (container.contains(renderer.domElement)) {
          container.removeChild(renderer.domElement);
        }
        rendererRef.current = null;
        sceneRef.current = null;
        cameraRef.current = null;
        controlsRef.current = null;
      };
    } catch (err) {
      console.warn('WebGL init failed in PlaneThreeDView:', err);
      setWebGlAvailable(false);
    }
  }, []);

  // Update background on theme toggle
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const bgHex = isDark ? 0x090d16 : 0xf8fafc;
    scene.background = new THREE.Color(bgHex);
    scene.fog = new THREE.FogExp2(bgHex, 0.0012);
    requestRenderRef.current?.();
  }, [isDark]);

  // Construction animation loop
  useEffect(() => {
    if (!isPlaying || maxPhase <= 0) return;
    let raf = 0;
    let last = performance.now();
    const speed = 0.65; // stages per second

    const step = (now: number) => {
      const dt = Math.min(0.08, (now - last) / 1000);
      last = now;
      setAnimPhase((prev) => {
        const next = prev + dt * speed;
        if (next >= maxPhase) {
          setIsPlaying(false);
          return maxPhase;
        }
        return next;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, maxPhase]);

  // Rebuild dynamic 3D geometry cleanly whenever state/animation changes
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    if (dynamicRootRef.current) {
      dynamicRootRef.current.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
      scene.remove(dynamicRootRef.current);
    }

    const root = new THREE.Group();
    dynamicRootRef.current = root;

    const planeW = 240;
    const planeD = 180;
    const planeH = 170;

    // 1. Horizontal Plane (HP) on X-Z plane (Y = 0)
    if (showHP) {
      const hpGroup = new THREE.Group();
      const hpGeo = new THREE.PlaneGeometry(planeW, planeD);
      const hpMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(hpColor),
        transparent: true,
        opacity: isDark ? 0.16 : 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const hpMesh = new THREE.Mesh(hpGeo, hpMat);
      hpMesh.rotation.x = Math.PI / 2;
      hpMesh.position.set(60, 0, planeD / 2 - 20);
      hpGroup.add(hpMesh);

      const hpEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(hpGeo),
        new THREE.LineBasicMaterial({ color: new THREE.Color(hpColor), transparent: true, opacity: 0.6 })
      );
      hpEdges.rotation.x = Math.PI / 2;
      hpEdges.position.copy(hpMesh.position);
      hpGroup.add(hpEdges);

      const hpLbl = createTextSprite('HP (Top View)', hpColor, 20);
      hpLbl.position.set(145, 2, 125);
      hpGroup.add(hpLbl);
      root.add(hpGroup);
    }

    // 2. Vertical Plane (VP) on X-Y plane (Z = 0)
    if (showVP) {
      const vpGroup = new THREE.Group();
      const vpGeo = new THREE.PlaneGeometry(planeW, planeH);
      const vpMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(vpColor),
        transparent: true,
        opacity: isDark ? 0.16 : 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const vpMesh = new THREE.Mesh(vpGeo, vpMat);
      vpMesh.position.set(60, planeH / 2 - 15, 0);
      vpGroup.add(vpMesh);

      const vpEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(vpGeo),
        new THREE.LineBasicMaterial({ color: new THREE.Color(vpColor), transparent: true, opacity: 0.6 })
      );
      vpEdges.position.copy(vpMesh.position);
      vpGroup.add(vpEdges);

      const vpLbl = createTextSprite('VP (Front View)', vpColor, 20);
      vpLbl.position.set(145, 125, 2);
      vpGroup.add(vpLbl);
      root.add(vpGroup);
    }

    // 3. XY Ground Reference Line
    const xyGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-60, 0, 0),
      new THREE.Vector3(185, 0, 0),
    ]);
    const xyMat = new THREE.LineBasicMaterial({ color: isDark ? 0xe2e8f0 : 0x0f172a });
    root.add(new THREE.Line(xyGeo, xyMat));
    const xLbl = createTextSprite('X', isDark ? '#f8fafc' : '#0f172a', 28);
    xLbl.position.set(-66, 5, 0);
    root.add(xLbl);
    const yLbl = createTextSprite('Y', isDark ? '#f8fafc' : '#0f172a', 28);
    yLbl.position.set(191, 5, 0);
    root.add(yLbl);

    // 4. Interpolated 3D Lamina Surface & Projections
    if (computed.isValid && computed.stages.length > 0) {
      const pts3D = interpolateStagePoints(computed, animPhase);
      const finalStage = computed.stages[computed.stages.length - 1];
      const labels3D = finalStage.labels3D;
      const n = pts3D.length;

      // Convert engineering (x, y, z) -> Three.js (x, z, y)
      const vec3D = pts3D.map((p) => new THREE.Vector3(p.x, p.z, p.y));
      const vecHP = pts3D.map((p) => new THREE.Vector3(p.x, 0.15, p.y));
      const vecVP = pts3D.map((p) => new THREE.Vector3(p.x, p.z, 0.15));

      // Lamina Surface Mesh (Fan triangulation from centroid for convex/star polygons)
      if (showSurface && n >= 3) {
        const centroid = new THREE.Vector3();
        vec3D.forEach((v) => centroid.add(v));
        centroid.divideScalar(n);

        const positions: number[] = [];
        for (let i = 0; i < n; i++) {
          const a = vec3D[i];
          const b = vec3D[(i + 1) % n];
          positions.push(centroid.x, centroid.y, centroid.z, a.x, a.y, a.z, b.x, b.y, b.z);
        }
        const surfGeo = new THREE.BufferGeometry();
        surfGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        surfGeo.computeVertexNormals();

        const surfMat = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#7138E8'),
          roughness: 0.28,
          metalness: 0.08,
          clearcoat: 0.35,
          transparent: !solidSurface,
          opacity: solidSurface ? 0.96 : 0.48,
          side: THREE.DoubleSide,
          depthWrite: solidSurface,
        });
        root.add(new THREE.Mesh(surfGeo, surfMat));
      }

      // Edges in 3D Space (highlight reference edge 0->1 in amber if edge-resting)
      if (showEdges && n >= 2) {
        for (let i = 0; i < n; i++) {
          const a = vec3D[i];
          const b = vec3D[(i + 1) % n];
          if (a.distanceTo(b) < 0.2) continue;
          const isRefEdge = i === 0 && computed.input.restingFeature !== 'CORNER';
          const curve = new THREE.LineCurve3(a, b);
          const tubeGeo = new THREE.TubeGeometry(curve, 8, isRefEdge ? 1.1 : 0.75, 8, false);
          const tubeMat = new THREE.MeshStandardMaterial({
            color: isRefEdge ? 0xf59e0b : 0x10b981,
            roughness: 0.25,
            metalness: 0.35,
          });
          root.add(new THREE.Mesh(tubeGeo, tubeMat));
        }
      }

      // Vertices & Labels in 3D Space
      if (showVertices) {
        const sphereGeo = new THREE.SphereGeometry(1.4, 14, 14);
        const sphereMat = new THREE.MeshStandardMaterial({ color: 0x059669, roughness: 0.2 });
        const refMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.2 });
        vec3D.forEach((v, idx) => {
          const m = new THREE.Mesh(sphereGeo, idx === 0 ? refMat : sphereMat);
          m.position.copy(v);
          root.add(m);
          if (!finalStage.isClosedCurve || idx % 3 === 0) {
            const lbl = createTextSprite(labels3D[idx], isDark ? '#6ee7b7' : '#047857', 24);
            lbl.position.set(v.x, v.y + 6, v.z + 3);
            root.add(lbl);
          }
        });
      }

      // Projected Top View (on HP) & Front View (on VP)
      if (n >= 2) {
        const hpLoopPts = [...vecHP, vecHP[0]];
        const vpLoopPts = [...vecVP, vecVP[0]];

        const hpProjLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(hpLoopPts),
          new THREE.LineBasicMaterial({ color: new THREE.Color(hpColor) })
        );
        root.add(hpProjLine);

        const vpProjLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(vpLoopPts),
          new THREE.LineBasicMaterial({ color: new THREE.Color(vpColor) })
        );
        root.add(vpProjLine);

        // Filled semi-transparent shadow on HP and VP
        if (n >= 3) {
          const buildProjectedMesh = (pts: THREE.Vector3[], hexColor: string) => {
            const c = new THREE.Vector3();
            pts.forEach((p) => c.add(p));
            c.divideScalar(pts.length);
            const arr: number[] = [];
            for (let i = 0; i < pts.length; i++) {
              const pA = pts[i];
              const pB = pts[(i + 1) % pts.length];
              arr.push(c.x, c.y, c.z, pA.x, pA.y, pA.z, pB.x, pB.y, pB.z);
            }
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
            g.computeVertexNormals();
            return new THREE.Mesh(
              g,
              new THREE.MeshBasicMaterial({
                color: new THREE.Color(hexColor),
                transparent: true,
                opacity: 0.22,
                side: THREE.DoubleSide,
                depthWrite: false,
              })
            );
          };
          root.add(buildProjectedMesh(vecHP, hpColor));
          root.add(buildProjectedMesh(vecVP, vpColor));
        }

        // Labels on HP & VP
        if (showVertices) {
          vecHP.forEach((v, idx) => {
            if (!finalStage.isClosedCurve || idx % 3 === 0) {
              const lbl = createTextSprite(labels3D[idx].toLowerCase(), hpColor, 20);
              lbl.position.set(v.x, 1.5, v.z + 5);
              root.add(lbl);
            }
          });
          vecVP.forEach((v, idx) => {
            if (!finalStage.isClosedCurve || idx % 3 === 0) {
              const lbl = createTextSprite(`${labels3D[idx].toLowerCase()}′`, vpColor, 20);
              lbl.position.set(v.x, v.y + 5, 1.5);
              root.add(lbl);
            }
          });
        }
      }

      // Projectors from 3D space vertices to HP & VP
      if (showProjectors) {
        const projMat = new THREE.LineDashedMaterial({
          color: isDark ? 0x64748b : 0x94a3b8,
          dashSize: 2.5,
          gapSize: 2,
          transparent: true,
          opacity: 0.65,
        });
        for (let i = 0; i < n; i++) {
          if (finalStage.isClosedCurve && i % 3 !== 0) continue;
          const g1 = new THREE.BufferGeometry().setFromPoints([vec3D[i], vecHP[i]]);
          const l1 = new THREE.Line(g1, projMat);
          l1.computeLineDistances();
          root.add(l1);

          const g2 = new THREE.BufferGeometry().setFromPoints([vec3D[i], vecVP[i]]);
          const l2 = new THREE.Line(g2, projMat);
          l2.computeLineDistances();
          root.add(l2);
        }
      }

      // Inclination Angle Indicator Arcs
      if (showInclinations && computed.summary.effectiveThetaDeg > 1 && computed.summary.effectiveThetaDeg < 89.5) {
        const pPivot = vec3D[0];
        const oppIdx = Math.floor(n / 2);
        const pFar = vec3D[oppIdx];
        _vec3A.copy(pFar).sub(pPivot);
        const horizLen = Math.hypot(_vec3A.x, _vec3A.z);
        if (horizLen > 5) {
          const dirX = _vec3A.x / horizLen;
          const dirZ = _vec3A.z / horizLen;
          const rArc = Math.min(26, horizLen * 0.55);
          const angRad = Math.atan2(_vec3A.y, horizLen);
          const arcPts: THREE.Vector3[] = [];
          for (let s = 0; s <= 16; s++) {
            const a = (s / 16) * angRad;
            arcPts.push(
              new THREE.Vector3(
                pPivot.x + rArc * Math.cos(a) * dirX,
                pPivot.y + rArc * Math.sin(a),
                pPivot.z + rArc * Math.cos(a) * dirZ
              )
            );
          }
          const arcLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(arcPts),
            new THREE.LineBasicMaterial({ color: 0xf59e0b })
          );
          root.add(arcLine);

          const thetaBadge = createTextSprite(`θ=${computed.summary.effectiveThetaDeg}°`, '#d97706', 20);
          thetaBadge.position.set(
            pPivot.x + (rArc + 10) * dirX,
            pPivot.y + rArc * 0.6,
            pPivot.z + (rArc + 10) * dirZ
          );
          root.add(thetaBadge);
        }
      }
    }

    scene.add(root);
    requestRenderRef.current?.();
  }, [
    computed,
    animPhase,
    hpColor,
    vpColor,
    isDark,
    showHP,
    showVP,
    showSurface,
    showEdges,
    showVertices,
    showInclinations,
    showProjectors,
    solidSurface,
  ]);

  const setCameraPreset = useCallback((preset: 'iso' | 'front' | 'top' | 'side') => {
    const target = new THREE.Vector3(60, 25, 25);
    let pos = new THREE.Vector3(165, 135, 195);
    if (preset === 'front') pos = new THREE.Vector3(60, 35, 240);
    else if (preset === 'top') pos = new THREE.Vector3(60, 245, 32);
    else if (preset === 'side') pos = new THREE.Vector3(245, 40, 25);
    camTransitionRef.current = { active: true, pos, target };
    requestRenderRef.current?.();
  }, []);

  const currentStageNum = Math.min(
    computed.stages.length,
    Math.max(1, Math.round(animPhase) + 1)
  );

  return (
    <div className="relative rounded-2xl border border-[#E8E2F5] dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
      {/* Dedicated WebGL Mount Container (unobstructed center) */}
      <div ref={mountRef} className="w-full h-[470px] cursor-grab active:cursor-grabbing">
        {!webGlAvailable && (
          <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-slate-500 dark:text-slate-400">
            <p className="text-sm font-semibold">3D WebGL Renderer Unavailable</p>
            <p className="text-xs mt-1">Orthographic projections and step-by-step construction remain active below.</p>
          </div>
        )}
      </div>

      {/* Minimal Top-Left Spec Badge */}
      <div className="absolute top-3 left-3 px-3 py-1.5 rounded-xl bg-white/95 dark:bg-slate-900/95 border border-[#E8E2F5] dark:border-slate-700 text-[11px] font-mono flex items-center gap-2.5 shadow-xs">
        <span className="font-bold text-[#7138E8] dark:text-purple-300">
          3D Plane Space
        </span>
        <span className="text-slate-300 dark:text-slate-700">|</span>
        <span className="text-slate-700 dark:text-slate-300">
          Stage {currentStageNum}/{Math.max(1, computed.stages.length)}
        </span>
        <span className="text-slate-300 dark:text-slate-700">|</span>
        <span className="text-slate-600 dark:text-slate-400">
          θ={computed.summary.effectiveThetaDeg}° · φ={computed.summary.effectivePhiDeg}°
        </span>
      </div>

      {/* Collapsible Bottom Control Dock (Zero Viewport Occlusion) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 w-[min(920px,95%)] flex flex-col items-center pointer-events-none">
        <button
          type="button"
          onClick={() => setIsHudCollapsed((v) => !v)}
          className="pointer-events-auto mb-1.5 px-3 py-1 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-[#E8E2F5] dark:border-slate-700 text-[11px] font-semibold text-[#6035B5] dark:text-purple-300 flex items-center gap-1 shadow-xs cursor-pointer"
        >
          {isHudCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          <span>{isHudCollapsed ? 'Show 3D Controls' : 'Hide Controls'}</span>
        </button>

        {!isHudCollapsed && (
          <div className="pointer-events-auto w-full rounded-2xl bg-white/95 dark:bg-slate-900/95 border border-[#E8E2F5] dark:border-slate-700 shadow-lg p-2.5 flex flex-col gap-2">
            {/* Row 1: Animation Playback & Scrubber */}
            {computed.stages.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 pb-2 border-b border-[#F0ECF9] dark:border-slate-800">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      setAnimPhase(0);
                    }}
                    title="Jump to Stage 1"
                    className="p-1.5 rounded-lg bg-[#F1EBFF] dark:bg-slate-800 text-[#7138E8] dark:text-purple-300 hover:bg-[#E6DAFF] cursor-pointer"
                  >
                    <SkipBack className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (animPhase >= maxPhase) setAnimPhase(0);
                      setIsPlaying((p) => !p);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#7138E8] hover:bg-[#5E28D1] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{isPlaying ? 'Pause' : animPhase >= maxPhase ? 'Replay' : 'Play'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      setAnimPhase((prev) => Math.min(maxPhase, Math.floor(prev) + 1));
                    }}
                    title="Next Stage"
                    className="p-1.5 rounded-lg bg-[#F1EBFF] dark:bg-slate-800 text-[#7138E8] dark:text-purple-300 hover:bg-[#E6DAFF] cursor-pointer"
                  >
                    <SkipForward className="w-3.5 h-3.5" />
                  </button>
                </div>

                <input
                  type="range"
                  min={0}
                  max={maxPhase}
                  step={0.01}
                  value={animPhase}
                  onChange={(e) => {
                    setIsPlaying(false);
                    setAnimPhase(parseFloat(e.target.value));
                  }}
                  aria-label="3D Construction animation stage scrubber"
                  className="flex-1 min-w-[120px] accent-[#7138E8] cursor-pointer"
                />

                <div className="flex items-center gap-1 text-[10px] font-mono">
                  {computed.stages.map((st, idx) => (
                    <button
                      key={st.stageNumber}
                      type="button"
                      onClick={() => {
                        setIsPlaying(false);
                        setAnimPhase(idx);
                      }}
                      className={`px-2 py-0.5 rounded-md border cursor-pointer transition ${
                        Math.round(animPhase) === idx
                          ? 'bg-[#7138E8] text-white border-[#7138E8]'
                          : 'bg-[#F8F7FC] dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-[#E8E2F5] dark:border-slate-700'
                      }`}
                    >
                      S{st.stageNumber}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Row 2: Layer Toggles + Material Mode + Camera Presets */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1">
                {[
                  { label: 'HP', active: showHP, toggle: () => setShowHP((v) => !v) },
                  { label: 'VP', active: showVP, toggle: () => setShowVP((v) => !v) },
                  { label: 'Surface', active: showSurface, toggle: () => setShowSurface((v) => !v) },
                  { label: 'Edges', active: showEdges, toggle: () => setShowEdges((v) => !v) },
                  { label: 'Vertices', active: showVertices, toggle: () => setShowVertices((v) => !v) },
                  { label: 'Projectors', active: showProjectors, toggle: () => setShowProjectors((v) => !v) },
                  { label: 'Angles', active: showInclinations, toggle: () => setShowInclinations((v) => !v) },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={item.toggle}
                    className={`px-2 py-1 rounded-lg border font-medium flex items-center gap-1 cursor-pointer transition ${
                      item.active
                        ? 'bg-[#F1EBFF] dark:bg-purple-950/60 text-[#6035B5] dark:text-purple-200 border-[#D9CCF8] dark:border-purple-800'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {item.active ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                    <span>{item.label}</span>
                  </button>
                ))}

                <button
                  type="button"
                  onClick={() => setSolidSurface((v) => !v)}
                  className="px-2 py-1 rounded-lg border bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium flex items-center gap-1 cursor-pointer"
                  title="Switch between transparent and solid surface rendering"
                >
                  <Layers className="w-3 h-3" />
                  <span>{solidSurface ? 'Solid' : 'Transparent'}</span>
                </button>
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'iso', label: 'Iso' },
                    { id: 'front', label: 'Front' },
                    { id: 'top', label: 'Top' },
                    { id: 'side', label: 'Side' },
                  ] as const
                ).map((cam) => (
                  <button
                    key={cam.id}
                    type="button"
                    onClick={() => setCameraPreset(cam.id)}
                    className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-[#7138E8] hover:text-white text-slate-700 dark:text-slate-200 font-semibold cursor-pointer transition"
                  >
                    {cam.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setCameraPreset('iso')}
                  title="Reset camera"
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
