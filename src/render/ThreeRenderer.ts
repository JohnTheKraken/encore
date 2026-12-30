import * as THREE from 'three';
import { computeRhythmSnapshot } from '../audio/rhythmClock';
import { CHARACTERS, getThemedInstrument } from '../data/characters';
import type { GameEngine } from '../game/GameEngine';
import type { CharacterId, CharacterTheme, Enemy } from '../game/types';
import {
  buildBossCrown,
  buildHeroInstrumentAccessory,
  CHARACTER_MODEL_PATHS,
  ModelBank,
  type SpawnedRig,
} from './ModelBank';

export const WORLD_SCALE = 1 / 28; // 28 simulation px = 1 Three.js meter

interface EnemyVisual {
  rig: SpawnedRig | null;
  fallback: THREE.Mesh;
  group: THREE.Group;
  modelUrl: string;
  targetHeight: number;
  tint: string;
  isBoss: boolean;
  crown?: THREE.Group;
  telegraphLine?: THREE.Mesh;
  lastX: number;
  lastZ: number;
}

interface BurstParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  rotSpeed: number;
  life: number;
  maxLife: number;
}

export class ThreeRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private fxCtx: CanvasRenderingContext2D;
  private models = new ModelBank();

  private width = 1280;
  private height = 720;
  private builtThemeId: CharacterId | null = null;
  private propsNeedRebuild = false;

  // Scene layers
  private arenaGroup = new THREE.Group();
  private entityGroup = new THREE.Group();
  private vfxGroup = new THREE.Group();

  // Dynamic lights
  private hemiLight: THREE.HemisphereLight;
  private dirLight: THREE.DirectionalLight;
  private heroLight: THREE.PointLight;
  private accentLightA: THREE.PointLight;
  private accentLightB: THREE.PointLight;
  private floorMesh: THREE.Mesh | null = null;
  private floorMat: THREE.MeshStandardMaterial | null = null;
  private centerRingMesh: THREE.Mesh | null = null;
  private spotlightCones: THREE.Mesh[] = [];

  // Hero visual state
  private heroGroup = new THREE.Group();
  private heroRig: SpawnedRig | null = null;
  private heroRigCharId: CharacterId | null = null;
  private heroAccessory: THREE.Group | null = null;
  private heroBeatRingOuter: THREE.Mesh;
  private heroBeatRingTarget: THREE.Mesh;
  private heroInstrumentOrbs: THREE.Mesh[] = [];

  // Tracked entity pools
  private enemyVisuals = new Map<number, EnemyVisual>();
  private gemMeshes = new Map<number, THREE.Mesh>();
  private projMeshes = new Map<number, THREE.Group>();
  private zoneMeshes = new Map<number, THREE.Group>();
  private stringBlades: THREE.Mesh[] = [];
  private burstParticles: BurstParticle[] = [];
  private transientVfx: THREE.Object3D[] = [];

  // Shared geometries for high FPS
  private gemGeo = new THREE.OctahedronGeometry(0.32, 0);
  private healGeo = new THREE.CylinderGeometry(0.24, 0.28, 0.56, 8);
  private noteGeo = new THREE.OctahedronGeometry(0.28, 0);
  private beamGeo = new THREE.CylinderGeometry(0.16, 0.16, 1.35, 8);
  private orbGeo = new THREE.SphereGeometry(0.3, 10, 8);
  private debrisGeo = new THREE.BoxGeometry(0.24, 0.24, 0.24);

  // Raycaster for 3D ground mouse aim
  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private rayTarget = new THREE.Vector3();
  private ndc = new THREE.Vector2();
  private projVec = new THREE.Vector3();

  constructor(
    webglCanvas: HTMLCanvasElement,
    private fxCanvas: HTMLCanvasElement,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas: webglCanvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;

    const fxCtx = fxCanvas.getContext('2d');
    if (!fxCtx) throw new Error('Could not acquire 2D FX overlay context');
    this.fxCtx = fxCtx;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.5, 160);

    // Base lighting rig
    this.hemiLight = new THREE.HemisphereLight('#c4b5fd', '#1e1b4b', 0.95);
    this.scene.add(this.hemiLight);

    this.dirLight = new THREE.DirectionalLight('#ffffff', 1.45);
    this.dirLight.position.set(14, 28, 16);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(1024, 1024);
    this.dirLight.shadow.camera.near = 2;
    this.dirLight.shadow.camera.far = 90;
    const s = 26;
    this.dirLight.shadow.camera.left = -s;
    this.dirLight.shadow.camera.right = s;
    this.dirLight.shadow.camera.top = s;
    this.dirLight.shadow.camera.bottom = -s;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    this.heroLight = new THREE.PointLight('#ff3d81', 3.5, 16);
    this.heroLight.position.set(0, 3.2, 0);
    this.scene.add(this.heroLight);

    this.accentLightA = new THREE.PointLight('#22d3ee', 2.4, 34);
    this.accentLightB = new THREE.PointLight('#facc15', 2.4, 34);
    this.scene.add(this.accentLightA, this.accentLightB);

    this.scene.add(this.arenaGroup, this.entityGroup, this.vfxGroup);

    // Diegetic 3D Beat Rings around the hero's feet
    this.heroBeatRingOuter = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1.0, 36),
      new THREE.MeshBasicMaterial({
        color: '#22d3ee',
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
      }),
    );
    this.heroBeatRingOuter.rotation.x = -Math.PI * 0.5;
    this.heroBeatRingOuter.position.y = 0.06;

    this.heroBeatRingTarget = new THREE.Mesh(
      new THREE.RingGeometry(1.05, 1.18, 36),
      new THREE.MeshBasicMaterial({
        color: '#ff3d81',
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
      }),
    );
    this.heroBeatRingTarget.rotation.x = -Math.PI * 0.5;
    this.heroBeatRingTarget.position.y = 0.05;

    this.scene.add(this.heroBeatRingOuter, this.heroBeatRingTarget, this.heroGroup);

    // Rebuild perimeter props cleanly once GLBs finish streaming in
    this.models.onModelReady(() => {
      this.propsNeedRebuild = true;
    });

    this.resize();
  }

  public resize(): { width: number; height: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / Math.max(1, this.height);
    this.camera.updateProjectionMatrix();

    this.fxCanvas.width = Math.floor(this.width * dpr);
    this.fxCanvas.height = Math.floor(this.height * dpr);
    this.fxCanvas.style.width = `${this.width}px`;
    this.fxCanvas.style.height = `${this.height}px`;
    this.fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    return { width: this.width, height: this.height };
  }

  public getSize(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  /**
   * Projects mouse screen coordinates onto the Y=0 3D ground plane and returns
   * equivalent simulation (x, y) coordinates so aiming feels razor-accurate in 3D!
   */
  public screenToSimWorld(screenX: number, screenY: number): { x: number; y: number } | null {
    this.ndc.set((screenX / Math.max(1, this.width)) * 2 - 1, -(screenY / Math.max(1, this.height)) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.groundPlane, this.rayTarget);
    if (!hit) return null;
    return {
      x: hit.x / WORLD_SCALE,
      y: hit.z / WORLD_SCALE,
    };
  }

  public render(engine: GameEngine, nowSec: number, dt = 0.016): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const theme = CHARACTERS[engine.characterId];
    const snap = engine.music.isRunning()
      ? engine.music.getRhythmSnapshot()
      : computeRhythmSnapshot(nowSec, theme.bpm);
    const pulse = engine.settings.reducedFlash ? snap.pulse * 0.35 : snap.pulse;
    const fever = engine.player.feverTimer > 0;

    // Rebuild 3D themed world & hero rig whenever character changes or models finish loading
    if (this.builtThemeId !== theme.id || this.propsNeedRebuild) {
      this.buildArenaTheme(theme);
      this.builtThemeId = theme.id;
      this.propsNeedRebuild = false;
    }
    this.ensureHeroRig(theme);

    // Animate floor texture & lighting to the beat
    if (this.floorMesh) {
      // Infinite-feeling floor scrolling with hero
      const snapTile = 4;
      const hx = engine.screen === 'title' ? 0 : engine.player.x * WORLD_SCALE;
      const hz = engine.screen === 'title' ? 0 : engine.player.y * WORLD_SCALE;
      this.floorMesh.position.x = Math.floor(hx / snapTile) * snapTile;
      this.floorMesh.position.z = Math.floor(hz / snapTile) * snapTile;
    }
    if (this.floorMat) {
      this.floorMat.emissiveIntensity = fever ? 0.34 + pulse * 0.28 : 0.14 + pulse * 0.18;
    }
    if (this.centerRingMesh) {
      this.centerRingMesh.rotation.z = nowSec * 0.45;
      const s = 1 + pulse * 0.06;
      this.centerRingMesh.scale.set(s, s, 1);
    }

    // Animate sweeping 3D stage spotlights
    this.spotlightCones.forEach((cone, idx) => {
      cone.rotation.z = Math.sin(nowSec * (0.7 + idx * 0.15) + idx * 1.5) * 0.38;
      cone.rotation.x = Math.cos(nowSec * (0.55 + idx * 0.12) + idx) * 0.24;
      const mat = cone.material as THREE.MeshBasicMaterial;
      mat.opacity = fever ? 0.14 + pulse * 0.08 : 0.065 + pulse * 0.05;
    });

    // Camera choreography: dramatic turntable orbit on Character Select, Megabonk chase-cam in combat!
    const shakeAmt = engine.screenShake * 0.045;
    const shakeX = shakeAmt > 0.01 ? (Math.random() - 0.5) * shakeAmt : 0;
    const shakeY = shakeAmt > 0.01 ? (Math.random() - 0.5) * shakeAmt : 0;

    if (engine.screen === 'title') {
      const orbit = nowSec * 0.32;
      this.camera.position.set(Math.cos(orbit) * 14, 7.2, Math.sin(orbit) * 14);
      this.camera.lookAt(0, 1.3, 0);
      this.updateHeroTitlePose(nowSec, pulse, safeDt);
      this.heroBeatRingOuter.visible = false;
      this.heroBeatRingTarget.visible = false;
      this.clearCombatScene();
    } else {
      const camX = engine.cameraX * WORLD_SCALE;
      const camZ = engine.cameraY * WORLD_SCALE;
      const beatZoom = pulse * (fever ? 0.45 : 0.22);
      this.camera.position.set(camX + shakeX, 18.2 - beatZoom + shakeY, camZ + 18.6 - beatZoom);
      this.camera.lookAt(camX, 0.7, camZ - 0.6);

      this.dirLight.position.set(camX + 14, 28, camZ + 16);
      this.dirLight.target.position.set(camX, 0, camZ);

      this.updateHeroCombat(engine, theme, snap.beatPhase, pulse, safeDt);
      this.syncEnemies(engine, theme, pulse, nowSec, safeDt);
      this.syncXpGems(engine, nowSec);
      this.syncProjectiles(engine, nowSec);
      this.syncZones(engine, theme);
      this.syncOrbitingStrings(engine, theme);
      this.syncTransientVfx(engine);
      this.updateBurstParticles(safeDt);
    }

    // Dynamic accent lights around arena
    const heroX = engine.screen === 'title' ? 0 : engine.player.x * WORLD_SCALE;
    const heroZ = engine.screen === 'title' ? 0 : engine.player.y * WORLD_SCALE;
    this.heroLight.position.set(heroX, 3.2, heroZ);
    this.heroLight.color.set(fever ? theme.uiTheme.gold : theme.uiTheme.accent);
    this.heroLight.intensity = (fever ? 5.2 : 3.4) + pulse * 1.6;

    this.accentLightA.position.set(heroX + Math.cos(nowSec) * 11, 5.5, heroZ + Math.sin(nowSec) * 11);
    this.accentLightB.position.set(heroX - Math.cos(nowSec * 0.8) * 11, 5.5, heroZ - Math.sin(nowSec * 0.8) * 11);

    this.renderer.render(this.scene, this.camera);
    this.render2DOverlay(engine, theme, snap.beatPhase, pulse);
  }

  // ==================== 3D THEMED ARENA BUILDER ====================

  private buildArenaTheme(theme: CharacterTheme): void {
    while (this.arenaGroup.children.length > 0) {
      this.arenaGroup.remove(this.arenaGroup.children[0]);
    }
    this.spotlightCones = [];

    // Sky / Fog / Lighting palette per character
    this.scene.background = new THREE.Color(theme.uiTheme.bg);
    this.scene.fog = new THREE.FogExp2(theme.uiTheme.bg, theme.id === 'scottish_bard' ? 0.014 : 0.012);

    this.hemiLight.color.set(theme.id === 'scottish_bard' ? '#d1fae5' : theme.id === 'classical_maestro' ? '#fde68a' : '#e0e7ff');
    this.hemiLight.groundColor.set(theme.uiTheme.floorTileB);
    this.dirLight.color.set(theme.id === 'edm_club' ? '#f0f9ff' : '#fff7ed');
    this.accentLightA.color.set(theme.uiTheme.accent);
    this.accentLightB.color.set(theme.uiTheme.secondary);

    // Procedural high-contrast tiled 3D floor texture
    const floorTex = this.createArenaFloorTexture(theme);
    floorTex.wrapS = THREE.RepeatWrapping;
    floorTex.wrapT = THREE.RepeatWrapping;
    floorTex.repeat.set(36, 36);

    this.floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      emissive: new THREE.Color(theme.uiTheme.accent),
      emissiveMap: floorTex,
      emissiveIntensity: 0.16,
      roughness: theme.id === 'scottish_bard' ? 0.88 : 0.48,
      metalness: theme.id === 'edm_club' ? 0.3 : 0.1,
    });
    this.floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(144, 144), this.floorMat);
    this.floorMesh.rotation.x = -Math.PI * 0.5;
    this.floorMesh.receiveShadow = true;
    this.arenaGroup.add(this.floorMesh);

    // Stage Centerpiece Ring at (0, 0)
    this.centerRingMesh = new THREE.Mesh(
      new THREE.RingGeometry(4.4, 4.9, 48),
      new THREE.MeshBasicMaterial({
        color: theme.uiTheme.gold,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
      }),
    );
    this.centerRingMesh.rotation.x = -Math.PI * 0.5;
    this.centerRingMesh.position.y = 0.04;
    this.arenaGroup.add(this.centerRingMesh);

    // Perimeter 3D Landmarks & Stage Props (Kenney CC0 3D GLBs + Custom Sculpted Monuments!)
    const propPaths = CHARACTER_MODEL_PATHS[theme.id].props;
    const landmarkCount = 16;
    for (let i = 0; i < landmarkCount; i += 1) {
      const a = (i / landmarkCount) * Math.PI * 2;
      const dist = i % 2 === 0 ? 22 : 34;
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;
      const path = propPaths[i % propPaths.length];
      const rig = this.models.instantiate(path, i % 2 === 0 ? 4.4 : 5.6);
      if (rig) {
        rig.root.position.set(px, 0, pz);
        rig.root.rotation.y = -a + Math.PI * 0.5;
        this.arenaGroup.add(rig.root);
      } else {
        // Clean low-poly pillar fallback while GLB streams
        const col = new THREE.Mesh(
          new THREE.CylinderGeometry(0.65, 0.85, 4.5, 6),
          new THREE.MeshStandardMaterial({ color: theme.uiTheme.floorTileA, roughness: 0.7 }),
        );
        col.position.set(px, 2.25, pz);
        col.castShadow = true;
        this.arenaGroup.add(col);
      }

      // Add glowing crystal/torch/speaker beacon atop inner ring landmarks
      if (i % 2 === 0) {
        const beacon = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.45, 0),
          new THREE.MeshStandardMaterial({
            color: i % 4 === 0 ? theme.uiTheme.accent : theme.uiTheme.secondary,
            emissive: i % 4 === 0 ? theme.uiTheme.accent : theme.uiTheme.secondary,
            emissiveIntensity: 1.5,
          }),
        );
        beacon.position.set(px, 5.2, pz);
        this.arenaGroup.add(beacon);
      }
    }

    // Iconic Heroic Backdrop Monument North of Stage Center!
    this.buildStageMonument(theme);

    // Sweeping Volumetric 3D Stage Spotlights
    const coneGeo = new THREE.ConeGeometry(4.2, 22, 16, 1, true);
    coneGeo.translate(0, -11, 0);
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? theme.uiTheme.spotlightA : theme.uiTheme.spotlightB,
        transparent: true,
        opacity: 0.08,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const cone = new THREE.Mesh(coneGeo, mat);
      cone.position.set(Math.cos(a) * 18, 17, Math.sin(a) * 18);
      this.arenaGroup.add(cone);
      this.spotlightCones.push(cone);
    }
  }

  private buildStageMonument(theme: CharacterTheme): void {
    const mon = new THREE.Group();
    mon.position.set(0, 0, -24);

    if (theme.id === 'classical_maestro') {
      // Towering Golden Cathedral Pipe Organ!
      const pipeMat = new THREE.MeshStandardMaterial({
        color: '#eab308',
        emissive: '#78350f',
        emissiveIntensity: 0.35,
        metalness: 0.78,
        roughness: 0.25,
      });
      const base = new THREE.Mesh(
        new THREE.BoxGeometry(10, 2.2, 2.5),
        new THREE.MeshStandardMaterial({ color: '#3b0a18', roughness: 0.6 }),
      );
      base.position.y = 1.1;
      mon.add(base);
      for (let i = -5; i <= 5; i += 1) {
        const h = 9.5 - Math.abs(i) * 0.85;
        const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, h, 8), pipeMat);
        pipe.position.set(i * 0.82, 2.2 + h * 0.5, 0);
        pipe.castShadow = true;
        mon.add(pipe);
      }
    } else if (theme.id === 'scottish_bard') {
      // Ancient Highland Standing Stone Arch & Bonfire!
      const stoneMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.92 });
      const left = new THREE.Mesh(new THREE.BoxGeometry(1.6, 7.2, 1.5), stoneMat);
      left.position.set(-3.2, 3.6, 0);
      left.rotation.z = 0.06;
      const right = new THREE.Mesh(new THREE.BoxGeometry(1.6, 7.2, 1.5), stoneMat);
      right.position.set(3.2, 3.6, 0);
      right.rotation.z = -0.06;
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(9.2, 1.6, 1.9), stoneMat);
      lintel.position.set(0, 7.4, 0);
      const flame = new THREE.Mesh(
        new THREE.ConeGeometry(1.2, 2.8, 7),
        new THREE.MeshStandardMaterial({
          color: '#f59e0b',
          emissive: '#f59e0b',
          emissiveIntensity: 1.8,
        }),
      );
      flame.position.set(0, 1.4, 0.8);
      mon.add(left, right, lintel, flame);
    } else {
      // Colossal Neon EDM DJ Booth & Subwoofer Wall!
      const boothMat = new THREE.MeshStandardMaterial({ color: '#110d24', roughness: 0.4, metalness: 0.5 });
      const frame = new THREE.Mesh(new THREE.BoxGeometry(11, 5.2, 2.4), boothMat);
      frame.position.y = 2.6;
      const led = new THREE.Mesh(
        new THREE.BoxGeometry(9.8, 3.8, 0.2),
        new THREE.MeshStandardMaterial({
          color: '#ff3d81',
          emissive: '#22d3ee',
          emissiveIntensity: 1.1,
        }),
      );
      led.position.set(0, 2.7, 1.25);
      mon.add(frame, led);
    }

    this.arenaGroup.add(mon);
  }

  private createArenaFloorTexture(theme: CharacterTheme): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = theme.uiTheme.floorTileB;
    ctx.fillRect(0, 0, 256, 256);

    if (theme.id === 'scottish_bard') {
      // Weathered stone courtyard blocks
      const blocks = [
        [4, 4, 120, 118],
        [130, 4, 122, 118],
        [4, 128, 78, 124],
        [88, 128, 164, 124],
      ];
      for (const [x, y, w, h] of blocks) {
        ctx.fillStyle = theme.uiTheme.floorTileA;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.28)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
      }
      ctx.fillStyle = 'rgba(16, 185, 129, 0.22)';
      ctx.fillRect(10, 10, 26, 18);
      ctx.fillRect(190, 140, 32, 22);
    } else if (theme.id === 'classical_maestro') {
      // Ornate burgundy & obsidian marble checkerboard with gold filigree border
      ctx.fillStyle = theme.uiTheme.floorTileA;
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillRect(128, 128, 128, 128);
      ctx.strokeStyle = 'rgba(234, 179, 8, 0.36)';
      ctx.lineWidth = 3;
      ctx.strokeRect(8, 8, 112, 112);
      ctx.strokeRect(136, 136, 112, 112);
      ctx.strokeStyle = 'rgba(225, 29, 72, 0.25)';
      ctx.strokeRect(136, 8, 112, 112);
      ctx.strokeRect(8, 136, 112, 112);
    } else {
      // Neon LED Club Tiles
      ctx.fillStyle = theme.uiTheme.floorTileA;
      ctx.fillRect(4, 4, 120, 120);
      ctx.fillRect(132, 132, 120, 120);
      ctx.strokeStyle = '#ff3d81';
      ctx.lineWidth = 3;
      ctx.strokeRect(4, 4, 120, 120);
      ctx.strokeStyle = '#22d3ee';
      ctx.strokeRect(132, 132, 120, 120);
      ctx.strokeStyle = 'rgba(168, 85, 247, 0.45)';
      ctx.strokeRect(132, 4, 120, 120);
      ctx.strokeRect(4, 132, 120, 120);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // ==================== HERO & ENEMY 3D RIG SYNC ====================

  private ensureHeroRig(theme: CharacterTheme): void {
    if (this.heroRigCharId === theme.id && this.heroRig) return;

    while (this.heroGroup.children.length > 0) {
      this.heroGroup.remove(this.heroGroup.children[0]);
    }
    this.heroRig = null;
    this.heroAccessory = null;

    const url = CHARACTER_MODEL_PATHS[theme.id].hero;
    const rig = this.models.instantiate(url, 2.05);
    if (rig) {
      this.heroRig = rig;
      this.heroRigCharId = theme.id;
      this.heroGroup.add(rig.root);
    } else {
      // Clean temporary low-poly capsule until GLB completes
      const placeholder = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.45, 0.9, 6, 10),
        new THREE.MeshStandardMaterial({ color: theme.uiTheme.accent }),
      );
      placeholder.position.y = 0.95;
      placeholder.castShadow = true;
      this.heroGroup.add(placeholder);
    }

    this.heroAccessory = buildHeroInstrumentAccessory(theme.id);
    this.heroGroup.add(this.heroAccessory);
  }

  private updateHeroTitlePose(nowSec: number, pulse: number, dt: number): void {
    this.heroGroup.position.set(0, pulse * 0.16, 0);
    this.heroGroup.rotation.set(0, Math.sin(nowSec * 0.7) * 0.55, 0);
    this.heroGroup.scale.set(1 + pulse * 0.04, 1 - pulse * 0.03, 1 + pulse * 0.04);
    this.heroRig?.mixer?.update(dt * 0.6);
  }

  private updateHeroCombat(
    engine: GameEngine,
    theme: CharacterTheme,
    beatPhase: number,
    pulse: number,
    dt: number,
  ): void {
    const p = engine.player;
    const hx = p.x * WORLD_SCALE;
    const hz = p.y * WORLD_SCALE;
    const speed = Math.hypot(p.vx, p.vy);

    this.heroGroup.position.set(hx, pulse * 0.18 + (p.dashTimer > 0 ? 0.35 : 0), hz);
    // Rotate hero to face movement or aim direction smoothly
    const targetRotY = Math.atan2(Math.cos(p.aimAngle), Math.sin(p.aimAngle));
    this.heroGroup.rotation.y = targetRotY;
    this.heroGroup.rotation.x = p.dashTimer > 0 ? 0.35 : Math.min(0.18, speed * 0.0005);

    const squash = 1 + pulse * 0.06;
    this.heroGroup.scale.set(squash, 2 - squash, squash);

    if (this.heroAccessory) {
      const swing = p.strikeSwingTimer > 0 ? Math.sin((p.strikeSwingTimer / 0.22) * Math.PI) * 1.1 : 0;
      this.heroAccessory.rotation.y = swing;
    }

    if (this.heroRig?.mixer) {
      this.heroRig.mixer.update(dt * (speed > 20 ? 1.55 : 0.65));
    }

    // Diegetic 3D Beat Ring around hero's feet
    this.heroBeatRingOuter.visible = engine.settings.showBeatRing;
    this.heroBeatRingTarget.visible = engine.settings.showBeatRing;
    if (engine.settings.showBeatRing) {
      const closing = 1.12 + (1 - beatPhase) * 2.1;
      this.heroBeatRingOuter.position.set(hx, 0.06, hz);
      this.heroBeatRingOuter.scale.set(closing, closing, 1);
      (this.heroBeatRingOuter.material as THREE.MeshBasicMaterial).color.set(
        p.feverTimer > 0 ? theme.uiTheme.gold : theme.uiTheme.secondary,
      );

      this.heroBeatRingTarget.position.set(hx, 0.05, hz);
      (this.heroBeatRingTarget.material as THREE.MeshBasicMaterial).color.set(theme.uiTheme.accent);
      (this.heroBeatRingTarget.material as THREE.MeshBasicMaterial).opacity = 0.25 + pulse * 0.45;
    }

    // Floating 3D Instrument Orbs orbiting the hero
    const owned = engine.getOwnedInstrumentList();
    while (this.heroInstrumentOrbs.length < owned.length) {
      const orb = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.22, 0),
        new THREE.MeshStandardMaterial({ emissiveIntensity: 1.4, roughness: 0.2 }),
      );
      this.vfxGroup.add(orb);
      this.heroInstrumentOrbs.push(orb);
    }
    this.heroInstrumentOrbs.forEach((orb, idx) => {
      if (idx >= owned.length) {
        orb.visible = false;
        return;
      }
      orb.visible = true;
      const inst = owned[idx];
      const def = getThemedInstrument(theme.id, inst.id);
      const a = engine.stats.elapsedSec * 1.4 + (idx / owned.length) * Math.PI * 2;
      const r = 1.55 + inst.eqLevel * 0.28;
      orb.position.set(hx + Math.cos(a) * r, 1.4 + Math.sin(a * 2) * 0.25 + inst.eqLevel * 0.35, hz + Math.sin(a) * r);
      orb.rotation.y += dt * 3;
      const mat = orb.material as THREE.MeshStandardMaterial;
      mat.color.set(def.color);
      mat.emissive.set(def.color);
      const sc = 0.85 + inst.eqLevel * 0.55;
      orb.scale.setScalar(sc);
    });
  }

  private syncEnemies(
    engine: GameEngine,
    theme: CharacterTheme,
    pulse: number,
    nowSec: number,
    dt: number,
  ): void {
    const aliveIds = new Set<number>();
    const modelPaths = CHARACTER_MODEL_PATHS[theme.id].enemies;

    for (const e of engine.enemies) {
      aliveIds.add(e.id);
      let vis = this.enemyVisuals.get(e.id);
      const desiredUrl = modelPaths[e.kind];

      if (!vis) {
        vis = this.createEnemyVisual(e, desiredUrl);
        this.enemyVisuals.set(e.id, vis);
      } else if (!vis.rig && this.models.has(desiredUrl)) {
        // Hot-upgrade placeholder to loaded 3D GLB seamlessly
        const rig = this.models.instantiate(desiredUrl, vis.targetHeight, vis.tint);
        if (rig) {
          vis.group.remove(vis.fallback);
          vis.rig = rig;
          vis.group.add(rig.root);
        }
      }

      const ex = e.x * WORLD_SCALE;
      const ez = e.y * WORLD_SCALE;
      vis.lastX = ex;
      vis.lastZ = ez;

      const hop = Math.abs(Math.sin(nowSec * (theme.bpm / 60) * Math.PI + e.beatPhaseOffset)) * (e.kind === 'boss' ? 0.14 : 0.24);
      vis.group.position.set(ex, hop, ez);

      const speed = Math.hypot(e.vx, e.vy);
      if (speed > 4) {
        vis.group.rotation.y = Math.atan2(e.vx, e.vy);
      }

      const s = 1 + pulse * (e.kind === 'boss' ? 0.05 : 0.09);
      vis.group.scale.set(s, 2 - s, s);

      if (vis.rig?.mixer) {
        vis.rig.mixer.update(dt * (e.stunTimer > 0 ? 0.1 : 1.35));
      }

      if (vis.crown) {
        vis.crown.rotation.y = nowSec * 1.8;
      }

      // Bright white Megabonk hit-flash on damage!
      const flash = e.hitFlash > 0.15;
      const stunned = e.stunTimer > 0;
      const targets = vis.rig ? vis.rig.meshes : [vis.fallback];
      for (const m of targets) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          if (mat instanceof THREE.MeshStandardMaterial) {
            if (flash) {
              mat.emissive.set('#ffffff');
              mat.emissiveIntensity = 1.4;
            } else if (stunned) {
              mat.emissive.set(theme.uiTheme.gold);
              mat.emissiveIntensity = 0.65;
            } else {
              mat.emissive.set('#000000');
              mat.emissiveIntensity = 0;
            }
          }
        }
      }

      // Dasher 3D laser telegraph lane on the arena floor
      if (e.kind === 'dasher' && e.telegraphTimer > 0) {
        if (!vis.telegraphLine) {
          vis.telegraphLine = new THREE.Mesh(
            new THREE.PlaneGeometry(0.28, 5.5),
            new THREE.MeshBasicMaterial({
              color: theme.uiTheme.secondary,
              transparent: true,
              opacity: 0.72,
              side: THREE.DoubleSide,
            }),
          );
          vis.telegraphLine.rotation.x = -Math.PI * 0.5;
          this.vfxGroup.add(vis.telegraphLine);
        }
        vis.telegraphLine.visible = true;
        const ang = Math.atan2(e.telegraphDirX, e.telegraphDirY);
        vis.telegraphLine.position.set(
          ex + e.telegraphDirX * 2.75,
          0.08,
          ez + e.telegraphDirY * 2.75,
        );
        vis.telegraphLine.rotation.z = -ang;
      } else if (vis.telegraphLine) {
        vis.telegraphLine.visible = false;
      }
    }

    // Remove defeated enemies with juicy 3D voxel pop particles!
    for (const [id, vis] of this.enemyVisuals.entries()) {
      if (!aliveIds.has(id)) {
        this.spawnDeathBurst(vis.lastX, vis.lastZ, vis.tint, vis.isBoss ? 18 : 6);
        this.entityGroup.remove(vis.group);
        if (vis.telegraphLine) this.vfxGroup.remove(vis.telegraphLine);
        this.enemyVisuals.delete(id);
      }
    }
  }

  private createEnemyVisual(e: Enemy, url: string): EnemyVisual {
    const group = new THREE.Group();
    const targetHeight =
      e.kind === 'boss' ? 4.2 : e.kind === 'brute' ? 2.45 : e.kind === 'caster' ? 1.9 : 1.58;

    const fallback = new THREE.Mesh(
      new THREE.CapsuleGeometry(e.radius * WORLD_SCALE * 0.85, targetHeight * 0.45, 5, 8),
      new THREE.MeshStandardMaterial({ color: e.color, roughness: 0.5 }),
    );
    fallback.position.y = targetHeight * 0.5;
    fallback.castShadow = true;

    const rig = this.models.instantiate(url, targetHeight, e.color);
    if (rig) {
      group.add(rig.root);
    } else {
      group.add(fallback);
    }

    let crown: THREE.Group | undefined;
    if (e.kind === 'boss') {
      crown = buildBossCrown(e.color);
      crown.position.y = targetHeight + 0.55;
      group.add(crown);
    }

    this.entityGroup.add(group);
    return {
      rig,
      fallback,
      group,
      modelUrl: url,
      targetHeight,
      tint: e.color,
      isBoss: e.kind === 'boss',
      crown,
      lastX: e.x * WORLD_SCALE,
      lastZ: e.y * WORLD_SCALE,
    };
  }

  private spawnDeathBurst(x: number, z: number, color: string, count: number): void {
    const mat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.9,
      roughness: 0.3,
    });
    for (let i = 0; i < count; i += 1) {
      if (this.burstParticles.length > 140) break;
      const mesh = new THREE.Mesh(this.debrisGeo, mat);
      mesh.position.set(x, 0.8 + Math.random() * 0.6, z);
      const a = Math.random() * Math.PI * 2;
      const spd = 2.5 + Math.random() * 5.2;
      this.vfxGroup.add(mesh);
      this.burstParticles.push({
        mesh,
        vx: Math.cos(a) * spd,
        vy: 3.5 + Math.random() * 4.5,
        vz: Math.sin(a) * spd,
        rotSpeed: (Math.random() - 0.5) * 14,
        life: 0.55,
        maxLife: 0.55,
      });
    }
  }

  private updateBurstParticles(dt: number): void {
    for (let i = this.burstParticles.length - 1; i >= 0; i -= 1) {
      const bp = this.burstParticles[i];
      bp.life -= dt;
      if (bp.life <= 0) {
        this.vfxGroup.remove(bp.mesh);
        this.burstParticles.splice(i, 1);
        continue;
      }
      bp.vy -= 14 * dt;
      bp.mesh.position.x += bp.vx * dt;
      bp.mesh.position.y = Math.max(0.12, bp.mesh.position.y + bp.vy * dt);
      bp.mesh.position.z += bp.vz * dt;
      bp.mesh.rotation.x += bp.rotSpeed * dt;
      bp.mesh.rotation.y += bp.rotSpeed * dt;
      const sc = bp.life / bp.maxLife;
      bp.mesh.scale.setScalar(sc);
    }
  }

  // ==================== 3D PICKUPS, PROJECTILES, ZONES & VFX ====================

  private syncXpGems(engine: GameEngine, nowSec: number): void {
    const alive = new Set<number>();
    for (const gem of engine.xpGems) {
      alive.add(gem.id);
      let mesh = this.gemMeshes.get(gem.id);
      if (!mesh) {
        mesh = new THREE.Mesh(
          gem.heal ? this.healGeo : this.gemGeo,
          new THREE.MeshStandardMaterial({
            color: gem.color,
            emissive: gem.color,
            emissiveIntensity: 1.15,
            roughness: 0.2,
          }),
        );
        mesh.castShadow = true;
        this.vfxGroup.add(mesh);
        this.gemMeshes.set(gem.id, mesh);
      }
      mesh.position.set(gem.x * WORLD_SCALE, 0.55 + Math.sin(nowSec * 5 + gem.id) * 0.16, gem.y * WORLD_SCALE);
      mesh.rotation.y = nowSec * 2.8 + gem.id;
    }

    for (const [id, mesh] of this.gemMeshes.entries()) {
      if (!alive.has(id)) {
        this.vfxGroup.remove(mesh);
        this.gemMeshes.delete(id);
      }
    }
  }

  private syncProjectiles(engine: GameEngine, nowSec: number): void {
    const alive = new Set<number>();
    for (const p of engine.projectiles) {
      alive.add(p.id);
      let g = this.projMeshes.get(p.id);
      if (!g) {
        g = new THREE.Group();
        const mat = new THREE.MeshStandardMaterial({
          color: p.color,
          emissive: p.color,
          emissiveIntensity: 1.5,
          roughness: 0.2,
        });
        const geo = p.kind === 'beam' ? this.beamGeo : p.kind === 'note' ? this.noteGeo : this.orbGeo;
        const m = new THREE.Mesh(geo, mat);
        if (p.kind === 'beam') m.rotation.x = Math.PI * 0.5;
        g.add(m);
        this.vfxGroup.add(g);
        this.projMeshes.set(p.id, g);
      }
      g.position.set(p.x * WORLD_SCALE, 0.95, p.y * WORLD_SCALE);
      if (p.kind === 'beam') {
        g.rotation.y = Math.atan2(p.vx, p.vy);
      } else {
        g.rotation.y = nowSec * 6;
        g.rotation.x = nowSec * 4;
      }
    }

    for (const [id, g] of this.projMeshes.entries()) {
      if (!alive.has(id)) {
        this.vfxGroup.remove(g);
        this.projMeshes.delete(id);
      }
    }
  }

  private syncZones(engine: GameEngine, theme: CharacterTheme): void {
    const zoneColor = getThemedInstrument(theme.id, 'turntable').color;
    const alive = new Set<number>();

    for (const z of engine.turntables) {
      alive.add(z.id);
      let g = this.zoneMeshes.get(z.id);
      if (!g) {
        g = new THREE.Group();
        const r = z.radius * WORLD_SCALE;
        const disc = new THREE.Mesh(
          new THREE.CylinderGeometry(r, r, 0.08, 28),
          new THREE.MeshStandardMaterial({
            color: '#0f172a',
            emissive: zoneColor,
            emissiveIntensity: 0.45,
            transparent: true,
            opacity: 0.62,
          }),
        );
        const rim = new THREE.Mesh(
          new THREE.TorusGeometry(r, 0.09, 8, 32),
          new THREE.MeshBasicMaterial({ color: zoneColor }),
        );
        rim.rotation.x = Math.PI * 0.5;
        rim.position.y = 0.06;
        g.add(disc, rim);
        this.vfxGroup.add(g);
        this.zoneMeshes.set(z.id, g);
      }
      g.position.set(z.x * WORLD_SCALE, 0.05, z.y * WORLD_SCALE);
      g.rotation.y = z.spinAngle;
      const sc = 1 + z.pulse * 0.1;
      g.scale.set(sc, 1, sc);
    }

    for (const [id, g] of this.zoneMeshes.entries()) {
      if (!alive.has(id)) {
        this.vfxGroup.remove(g);
        this.zoneMeshes.delete(id);
      }
    }
  }

  private syncOrbitingStrings(engine: GameEngine, theme: CharacterTheme): void {
    const strings = engine.instruments.get('strings');
    const count = strings ? 1 + (engine.player.feverTimer > 0 ? 5 : strings.level) : 0;
    const color = getThemedInstrument(theme.id, 'strings').color;

    while (this.stringBlades.length < count) {
      const blade = new THREE.Mesh(
        new THREE.ConeGeometry(0.24, 1.05, 5),
        new THREE.MeshStandardMaterial({
          color: '#ffffff',
          emissive: color,
          emissiveIntensity: 1.7,
        }),
      );
      blade.rotation.x = Math.PI * 0.5;
      this.vfxGroup.add(blade);
      this.stringBlades.push(blade);
    }

    const orbitRadius =
      (82 + (strings ? strings.level : 1) * 11 + engine.beatFlash * 10) *
      engine.getAreaMultiplier() *
      WORLD_SCALE;
    const hx = engine.player.x * WORLD_SCALE;
    const hz = engine.player.y * WORLD_SCALE;

    this.stringBlades.forEach((blade, idx) => {
      if (idx >= count) {
        blade.visible = false;
        return;
      }
      blade.visible = true;
      const a = engine.stringOrbitAngle + (idx / count) * Math.PI * 2;
      blade.position.set(hx + Math.cos(a) * orbitRadius, 1.05, hz + Math.sin(a) * orbitRadius);
      blade.rotation.set(Math.PI * 0.5, 0, a);
      (blade.material as THREE.MeshStandardMaterial).emissive.set(color);
    });
  }

  private syncTransientVfx(engine: GameEngine): void {
    for (const obj of this.transientVfx) {
      this.vfxGroup.remove(obj);
    }
    this.transientVfx = [];

    for (const ef of engine.effects) {
      const t = Math.max(0.01, ef.life / ef.maxLife);
      const ex = ef.x * WORLD_SCALE;
      const ez = ef.y * WORLD_SCALE;

      if (ef.kind === 'ring' || ef.kind === 'drop_nova') {
        const r = Math.max(0.2, ef.radius * WORLD_SCALE);
        const tube = ef.kind === 'drop_nova' ? 0.28 * t : 0.12 * t;
        const mesh = new THREE.Mesh(
          new THREE.TorusGeometry(r, Math.max(0.03, tube), 8, 36),
          new THREE.MeshBasicMaterial({
            color: ef.color,
            transparent: true,
            opacity: t * 0.85,
          }),
        );
        mesh.rotation.x = Math.PI * 0.5;
        mesh.position.set(ex, 0.35, ez);
        this.vfxGroup.add(mesh);
        this.transientVfx.push(mesh);
      } else if (ef.kind === 'slash') {
        const r = Math.max(0.4, ef.radius * WORLD_SCALE);
        const arc = ef.arc ?? Math.PI * 0.6;
        const ang = ef.angle ?? 0;
        const geo = new THREE.RingGeometry(r * 0.65, r, 24, 1, -arc * 0.5, arc);
        const mesh = new THREE.Mesh(
          geo,
          new THREE.MeshBasicMaterial({
            color: ef.color,
            transparent: true,
            opacity: t * 0.72,
            side: THREE.DoubleSide,
          }),
        );
        mesh.rotation.x = -Math.PI * 0.5;
        mesh.rotation.z = -ang;
        mesh.position.set(ex, 0.75, ez);
        this.vfxGroup.add(mesh);
        this.transientVfx.push(mesh);
      } else if (ef.kind === 'lightning' && ef.points && ef.points.length > 1) {
        const pts = ef.points.map((pt) => new THREE.Vector3(pt.x * WORLD_SCALE, 1.15, pt.y * WORLD_SCALE));
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const line = new THREE.Line(
          geo,
          new THREE.LineBasicMaterial({ color: ef.color, transparent: true, opacity: t }),
        );
        this.vfxGroup.add(line);
        this.transientVfx.push(line);
      }
    }
  }

  private clearCombatScene(): void {
    for (const vis of this.enemyVisuals.values()) {
      this.entityGroup.remove(vis.group);
      if (vis.telegraphLine) this.vfxGroup.remove(vis.telegraphLine);
    }
    this.enemyVisuals.clear();
    for (const m of this.gemMeshes.values()) this.vfxGroup.remove(m);
    this.gemMeshes.clear();
    for (const g of this.projMeshes.values()) this.vfxGroup.remove(g);
    this.projMeshes.clear();
    for (const g of this.zoneMeshes.values()) this.vfxGroup.remove(g);
    this.zoneMeshes.clear();
    for (const obj of this.transientVfx) this.vfxGroup.remove(obj);
    this.transientVfx = [];
    for (const orb of this.heroInstrumentOrbs) orb.visible = false;
    for (const blade of this.stringBlades) blade.visible = false;
  }

  // ==================== CRISP 2D OVERLAY (BEAT BAR + 3D-PROJECTED TEXT) ====================

  private render2DOverlay(
    engine: GameEngine,
    theme: CharacterTheme,
    beatPhase: number,
    pulse: number,
  ): void {
    const ctx = this.fxCtx;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    if (engine.screen !== 'playing') return;

    // 1. Project floating combat feedback text from 3D world positions onto screen!
    ctx.save();
    ctx.textAlign = 'center';
    for (const ft of engine.feedbackTexts) {
      this.projVec.set(ft.x * WORLD_SCALE, 2.4, ft.y * WORLD_SCALE);
      this.projVec.project(this.camera);
      if (this.projVec.z > 1) continue;
      const sx = (this.projVec.x * 0.5 + 0.5) * w;
      const sy = (-this.projVec.y * 0.5 + 0.5) * h;

      const alpha = Math.min(1, (ft.life / ft.maxLife) * 1.4);
      ctx.globalAlpha = alpha;
      ctx.font = `900 ${Math.round(16 * ft.scale)}px "Inter", system-ui, sans-serif`;
      ctx.fillStyle = ft.color;
      ctx.shadowColor = 'rgba(0,0,0,0.9)';
      ctx.shadowBlur = 8;
      ctx.fillText(ft.text, sx, sy);
    }
    ctx.restore();

    // 2. Crisp zero-latency bottom-center Beat Bar
    this.drawBeatBar(ctx, w, h, engine, theme, beatPhase, pulse);

    // 3. Themed Encore Overdrive Banner
    if (engine.dropBannerTimer > 0) {
      const alpha = Math.min(1, engine.dropBannerTimer);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font =
        theme.id === 'edm_club'
          ? '900 44px "Inter", system-ui, sans-serif'
          : '900 44px Georgia, "Times New Roman", serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = theme.uiTheme.gold;
      ctx.shadowColor = theme.uiTheme.accent;
      ctx.shadowBlur = 24;
      ctx.fillText(theme.encoreBanner, w * 0.5, h * 0.22);
      ctx.restore();
    }
  }

  private drawBeatBar(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    engine: GameEngine,
    theme: CharacterTheme,
    beatPhase: number,
    pulse: number,
  ): void {
    const cx = w * 0.5;
    const cy = h - 42;
    const halfWidth = Math.min(240, w * 0.27);
    const accent = theme.uiTheme.accent;
    const secondary = theme.uiTheme.secondary;
    const gold = theme.uiTheme.gold;

    ctx.save();
    ctx.fillStyle = 'rgba(10, 7, 20, 0.86)';
    ctx.strokeStyle = `${gold}55`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(cx - halfWidth - 18, cy - 18, (halfWidth + 18) * 2, 36, 18);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - halfWidth, cy);
    ctx.lineTo(cx + halfWidth, cy);
    ctx.stroke();

    const sweetHalf = 22;
    ctx.fillStyle = `${gold}${Math.round((0.12 + pulse * 0.16) * 255).toString(16).padStart(2, '0')}`;
    ctx.fillRect(cx - sweetHalf, cy - 13, sweetHalf * 2, 26);

    const beatsVisible = 3;
    for (let k = 0; k <= beatsVisible; k += 1) {
      const distBeats = k + (1 - beatPhase);
      if (distBeats > beatsVisible) continue;
      const norm = distBeats / beatsVisible;
      const offsetX = norm * halfWidth;
      const alpha = Math.min(1, (1 - norm * 0.72) * 1.1);
      const tickHeight = 11 + (1 - norm) * 9;

      ctx.strokeStyle = k === 0 ? accent : secondary;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = k === 0 ? 4 : 3;
      ctx.lineCap = 'round';

      ctx.beginPath();
      ctx.moveTo(cx - offsetX, cy - tickHeight);
      ctx.lineTo(cx - offsetX, cy + tickHeight);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cx + offsetX, cy - tickHeight);
      ctx.lineTo(cx + offsetX, cy + tickHeight);
      ctx.stroke();
    }

    ctx.globalAlpha = 1;
    const recentGrade =
      engine.lastBeatGrade && engine.stats.elapsedSec - engine.lastBeatGrade.at < 0.35
        ? engine.lastBeatGrade.grade
        : null;
    const diamondColor =
      recentGrade === 'PERFECT'
        ? gold
        : recentGrade === 'GOOD'
          ? secondary
          : recentGrade === 'MISS'
            ? '#64748b'
            : accent;
    const dSize = 11 + pulse * 4;

    ctx.translate(cx, cy);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = diamondColor;
    ctx.shadowColor = diamondColor;
    ctx.shadowBlur = 16;
    ctx.fillRect(-dSize, -dSize, dSize * 2, dSize * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(-dSize, -dSize, dSize * 2, dSize * 2);

    ctx.restore();
  }
}
