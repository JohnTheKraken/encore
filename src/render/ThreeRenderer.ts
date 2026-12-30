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
import { applyPsxMaterial, PsxPostPipeline } from './PsxShader';

export const WORLD_SCALE = 1 / 28; // 28 simulation px = 1 Three.js meter

interface PsxWorldPalette {
  sky: string;
  fog: string;
  fogNear: number;
  fogFar: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  dirColor: string;
  dirIntensity: number;
  accentA: string;
  accentB: string;
  floorEmissive: string;
  horizonColor: string;
}

/**
 * Curated vibrant PlayStation 1 color palettes inspired by Wipeout XL / Ridge Racer Type 4,
 * Spyro / MediEvil, and Castlevania / Bloodborne PSX. Rich colored fog & crisp high-contrast hues!
 */
const PSX_PALETTES: Record<CharacterId, PsxWorldPalette> = {
  edm_club: {
    sky: '#160936',
    fog: '#1b0b42',
    fogNear: 20,
    fogFar: 56,
    hemiSky: '#c4b5fd',
    hemiGround: '#2d1157',
    hemiIntensity: 1.05,
    dirColor: '#e0f7ff',
    dirIntensity: 1.5,
    accentA: '#ff2a85',
    accentB: '#00f0ff',
    floorEmissive: '#ff2a85',
    horizonColor: '#2c1260',
  },
  scottish_bard: {
    sky: '#0e2c26',
    fog: '#11352d',
    fogNear: 19,
    fogFar: 54,
    hemiSky: '#ffe7a8',
    hemiGround: '#163f2e',
    hemiIntensity: 1.15,
    dirColor: '#fff1c9',
    dirIntensity: 1.55,
    accentA: '#ff9f1c',
    accentB: '#22d38a',
    floorEmissive: '#10b981',
    horizonColor: '#194a3c',
  },
  classical_maestro: {
    sky: '#240917',
    fog: '#2c0b1c',
    fogNear: 19,
    fogFar: 55,
    hemiSky: '#ffe099',
    hemiGround: '#3d1024',
    hemiIntensity: 1.08,
    dirColor: '#fff2d1',
    dirIntensity: 1.5,
    accentA: '#ff2e63',
    accentB: '#ffcc33',
    floorEmissive: '#c81e4b',
    horizonColor: '#45122b',
  },
};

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
  private snapGridUniform = { value: new THREE.Vector2(220, 124) };
  private psxPost = new PsxPostPipeline();
  private models: ModelBank;

  private width = 1280;
  private height = 720;
  private builtThemeId: CharacterId | null = null;
  private propsNeedRebuild = false;

  // Scene layers
  private arenaGroup = new THREE.Group();
  private entityGroup = new THREE.Group();
  private vfxGroup = new THREE.Group();

  // Dynamic lights & animated arena pieces
  private hemiLight: THREE.HemisphereLight;
  private dirLight: THREE.DirectionalLight;
  private heroLight: THREE.PointLight;
  private accentLightA: THREE.PointLight;
  private accentLightB: THREE.PointLight;
  private floorMesh: THREE.Mesh | null = null;
  private floorMat: THREE.MeshStandardMaterial | null = null;
  private centerRingMesh: THREE.Mesh | null = null;
  private spotlightCones: THREE.Mesh[] = [];
  private floatingCrystals: THREE.Mesh[] = [];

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

  // Shared chunky low-poly PS1 geometries for high FPS & faceted charm
  private gemGeo = new THREE.OctahedronGeometry(0.34, 0);
  private healGeo = new THREE.CylinderGeometry(0.24, 0.28, 0.56, 6);
  private noteGeo = new THREE.OctahedronGeometry(0.3, 0);
  private beamGeo = new THREE.CylinderGeometry(0.17, 0.17, 1.38, 5);
  private orbGeo = new THREE.IcosahedronGeometry(0.32, 0);
  private debrisGeo = new THREE.TetrahedronGeometry(0.24, 0);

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
    this.models = new ModelBank(this.snapGridUniform);

    this.renderer = new THREE.WebGLRenderer({
      canvas: webglCanvas,
      antialias: false, // Razor-sharp PS1 pixels with zero anti-alias blur
      powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.BasicShadowMap; // Authentic hard-edged PS1 shadows
    this.renderer.toneMapping = THREE.LinearToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    const fxCtx = fxCanvas.getContext('2d');
    if (!fxCtx) throw new Error('Could not acquire 2D FX overlay context');
    this.fxCtx = fxCtx;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.5, 160);

    // Base lighting rig
    this.hemiLight = new THREE.HemisphereLight('#c4b5fd', '#2d1157', 1.05);
    this.scene.add(this.hemiLight);

    this.dirLight = new THREE.DirectionalLight('#ffffff', 1.5);
    this.dirLight.position.set(14, 28, 16);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(512, 512);
    this.dirLight.shadow.camera.near = 2;
    this.dirLight.shadow.camera.far = 90;
    const s = 26;
    this.dirLight.shadow.camera.left = -s;
    this.dirLight.shadow.camera.right = s;
    this.dirLight.shadow.camera.top = s;
    this.dirLight.shadow.camera.bottom = -s;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    this.heroLight = new THREE.PointLight('#ff2a85', 3.6, 16);
    this.heroLight.position.set(0, 3.2, 0);
    this.scene.add(this.heroLight);

    this.accentLightA = new THREE.PointLight('#00f0ff', 2.8, 36);
    this.accentLightB = new THREE.PointLight('#ffd166', 2.8, 36);
    this.scene.add(this.accentLightA, this.accentLightB);

    this.scene.add(this.arenaGroup, this.entityGroup, this.vfxGroup);

    // Diegetic 3D Beat Rings around the hero's feet (chunky 16-sided PS1 polygon ring)
    const outerRingMat = new THREE.MeshBasicMaterial({
      color: '#00f0ff',
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
    });
    applyPsxMaterial(outerRingMat, this.snapGridUniform, { flatShading: false });
    this.heroBeatRingOuter = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.04, 16), outerRingMat);
    this.heroBeatRingOuter.rotation.x = -Math.PI * 0.5;
    this.heroBeatRingOuter.position.y = 0.06;

    const targetRingMat = new THREE.MeshBasicMaterial({
      color: '#ff2a85',
      transparent: true,
      opacity: 0.62,
      side: THREE.DoubleSide,
    });
    applyPsxMaterial(targetRingMat, this.snapGridUniform, { flatShading: false });
    this.heroBeatRingTarget = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.2, 16), targetRingMat);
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

    // Keep WebGL output canvas at 1:1 CSS pixels so nearest-neighbor PS1 upscale stays crisp & fast
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / Math.max(1, this.height);
    this.camera.updateProjectionMatrix();

    // Keep 2D text/beat-bar overlay crisp at device DPR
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

    // Configure PlayStation 1 vertex snapping grid + post-process resolution & CRT scanlines
    const psxMode = engine.settings.psxMode;
    if (psxMode === 'classic') {
      this.snapGridUniform.value.set(148, 86);
    } else if (psxMode === 'crisp') {
      this.snapGridUniform.value.set(220, 124);
    } else {
      this.snapGridUniform.value.set(0, 0);
    }
    this.psxPost.configure(this.width, this.height, {
      mode: psxMode,
      scanlines: engine.settings.crtScanlines,
    });

    // Rebuild 3D themed world & hero rig whenever character changes or models finish loading
    if (this.builtThemeId !== theme.id || this.propsNeedRebuild) {
      this.buildArenaTheme(theme);
      this.builtThemeId = theme.id;
      this.propsNeedRebuild = false;
    }
    this.ensureHeroRig(theme);

    // Animate floor texture & lighting to the beat
    if (this.floorMesh) {
      // Infinite-feeling floor scrolling with hero (snapped cleanly to tile size)
      const snapTile = 4;
      const hx = engine.screen === 'title' ? 0 : engine.player.x * WORLD_SCALE;
      const hz = engine.screen === 'title' ? 0 : engine.player.y * WORLD_SCALE;
      this.floorMesh.position.x = Math.floor(hx / snapTile) * snapTile;
      this.floorMesh.position.z = Math.floor(hz / snapTile) * snapTile;
    }
    if (this.floorMat) {
      this.floorMat.emissiveIntensity = fever ? 0.38 + pulse * 0.28 : 0.16 + pulse * 0.18;
    }
    if (this.centerRingMesh) {
      this.centerRingMesh.rotation.z = nowSec * 0.45;
      const s = 1 + pulse * 0.06;
      this.centerRingMesh.scale.set(s, s, 1);
    }

    // Spin floating PS1 low-poly crystal beacons to the beat
    this.floatingCrystals.forEach((crystal, idx) => {
      crystal.rotation.y = nowSec * 1.4 + idx * 0.8;
      crystal.rotation.x = Math.sin(nowSec * 1.1 + idx) * 0.28;
      const baseY = crystal.userData.baseY as number;
      crystal.position.y = baseY + Math.sin(nowSec * 2.4 + idx) * 0.28 + pulse * 0.18;
    });

    // Animate sweeping 3D stage spotlights
    this.spotlightCones.forEach((cone, idx) => {
      cone.rotation.z = Math.sin(nowSec * (0.7 + idx * 0.15) + idx * 1.5) * 0.38;
      cone.rotation.x = Math.cos(nowSec * (0.55 + idx * 0.12) + idx) * 0.24;
      const mat = cone.material as THREE.MeshBasicMaterial;
      mat.opacity = fever ? 0.16 + pulse * 0.08 : 0.08 + pulse * 0.05;
    });

    // Camera choreography: dramatic turntable orbit on Character Select, chase-cam in combat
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
    const pal = PSX_PALETTES[theme.id];
    this.heroLight.position.set(heroX, 3.2, heroZ);
    this.heroLight.color.set(fever ? theme.uiTheme.gold : pal.accentA);
    this.heroLight.intensity = (fever ? 5.6 : 3.8) + pulse * 1.6;

    this.accentLightA.position.set(heroX + Math.cos(nowSec) * 11, 5.5, heroZ + Math.sin(nowSec) * 11);
    this.accentLightB.position.set(heroX - Math.cos(nowSec * 0.8) * 11, 5.5, heroZ - Math.sin(nowSec * 0.8) * 11);

    // Render 3D scene through low-res PS1 Bayer dithering + CRT post-pipeline
    this.psxPost.render(this.renderer, this.scene, this.camera);
    this.render2DOverlay(engine, theme, snap.beatPhase, pulse);
  }

  // ==================== 3D THEMED PS1 ARENA BUILDER ====================

  private makePsxStdMat(params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      roughness: 0.86,
      metalness: 0.08,
      ...params,
    });
    applyPsxMaterial(mat, this.snapGridUniform, { flatShading: true });
    return mat;
  }

  private buildArenaTheme(theme: CharacterTheme): void {
    while (this.arenaGroup.children.length > 0) {
      this.arenaGroup.remove(this.arenaGroup.children[0]);
    }
    this.spotlightCones = [];
    this.floatingCrystals = [];

    const pal = PSX_PALETTES[theme.id];

    // Iconic PS1 colored sky & linear dithered distance fog
    this.scene.background = new THREE.Color(pal.sky);
    this.scene.fog = new THREE.Fog(pal.fog, pal.fogNear, pal.fogFar);

    this.hemiLight.color.set(pal.hemiSky);
    this.hemiLight.groundColor.set(pal.hemiGround);
    this.hemiLight.intensity = pal.hemiIntensity;
    this.dirLight.color.set(pal.dirColor);
    this.dirLight.intensity = pal.dirIntensity;
    this.accentLightA.color.set(pal.accentA);
    this.accentLightB.color.set(pal.accentB);

    // Crisp 64x64 pixel-art PS1 floor texture (NearestFilter, zero mipmap blur)
    const floorTex = this.createArenaFloorTexture(theme);
    floorTex.wrapS = THREE.RepeatWrapping;
    floorTex.wrapT = THREE.RepeatWrapping;
    floorTex.repeat.set(40, 40);

    this.floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      emissive: new THREE.Color(pal.floorEmissive),
      emissiveMap: floorTex,
      emissiveIntensity: 0.18,
      roughness: 0.88,
      metalness: 0.05,
    });
    applyPsxMaterial(this.floorMat, this.snapGridUniform, { flatShading: false });
    // Subdivide ground plane so PS1 vertex snapping & fog gradients look rich across tiles
    this.floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(160, 160, 28, 28), this.floorMat);
    this.floorMesh.rotation.x = -Math.PI * 0.5;
    this.floorMesh.receiveShadow = true;
    this.arenaGroup.add(this.floorMesh);

    // Chunky 16-sided PS1 Stage Centerpiece Ring at (0, 0)
    const centerRingMat = new THREE.MeshBasicMaterial({
      color: theme.uiTheme.gold,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
    });
    applyPsxMaterial(centerRingMat, this.snapGridUniform, { flatShading: false });
    this.centerRingMesh = new THREE.Mesh(new THREE.RingGeometry(4.3, 4.95, 16), centerRingMat);
    this.centerRingMesh.rotation.x = -Math.PI * 0.5;
    this.centerRingMesh.position.y = 0.04;
    this.arenaGroup.add(this.centerRingMesh);

    // Perimeter 3D Landmarks & Stage Props (24 layered Kenney CC0 3D GLBs + Glowing PS1 Crystals)
    const propPaths = CHARACTER_MODEL_PATHS[theme.id].props;
    const landmarkCount = 24;
    for (let i = 0; i < landmarkCount; i += 1) {
      const a = (i / landmarkCount) * Math.PI * 2;
      const isInner = i % 2 === 0;
      const dist = isInner ? 21 : 33;
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;
      const path = propPaths[i % propPaths.length];
      const rig = this.models.instantiate(path, isInner ? 4.4 : 5.8);
      if (rig) {
        rig.root.position.set(px, 0, pz);
        rig.root.rotation.y = -a + Math.PI * 0.5;
        this.arenaGroup.add(rig.root);
      } else {
        const col = new THREE.Mesh(
          new THREE.CylinderGeometry(0.62, 0.88, 4.5, 5),
          this.makePsxStdMat({ color: pal.horizonColor }),
        );
        col.position.set(px, 2.25, pz);
        col.castShadow = true;
        this.arenaGroup.add(col);
      }

      // Floating spinning faceted PS1 beacons atop inner ring landmarks
      if (isInner) {
        const beaconColor = i % 4 === 0 ? pal.accentA : pal.accentB;
        const beacon = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.54, 0),
          this.makePsxStdMat({
            color: beaconColor,
            emissive: beaconColor,
            emissiveIntensity: 1.4,
            roughness: 0.4,
          }),
        );
        beacon.position.set(px, 5.4, pz);
        beacon.userData.baseY = 5.4;
        this.arenaGroup.add(beacon);
        this.floatingCrystals.push(beacon);
      }
    }

    // Extra dense low-poly PS1 scenery & distant horizon peaks/spires
    this.buildExtraPsxScenery(theme, pal);

    // Iconic Heroic Backdrop Monument North of Stage Center!
    this.buildStageMonument(theme, pal);

    // Sweeping Low-Poly 3D Stage Spotlights (7-sided cones for geometric PS1 look)
    const coneGeo = new THREE.ConeGeometry(4.4, 22, 7, 1, true);
    coneGeo.translate(0, -11, 0);
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? pal.accentA : pal.accentB,
        transparent: true,
        opacity: 0.1,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      applyPsxMaterial(mat, this.snapGridUniform, { flatShading: false });
      const cone = new THREE.Mesh(coneGeo, mat);
      cone.position.set(Math.cos(a) * 18, 17, Math.sin(a) * 18);
      this.arenaGroup.add(cone);
      this.spotlightCones.push(cone);
    }
  }

  private buildExtraPsxScenery(theme: CharacterTheme, pal: PsxWorldPalette): void {
    // 1. Mid-ground chunky polygonal theme props (16 scattered around the perimeter)
    const propCount = 16;
    for (let i = 0; i < propCount; i += 1) {
      const a = ((i + 0.5) / propCount) * Math.PI * 2;
      const dist = 26 + (i % 3) * 4.5;
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;

      if (theme.id === 'scottish_bard') {
        // Chunky Spyro/MediEvil-style multi-tiered faceted Highland Pine Tree!
        const tree = new THREE.Group();
        const trunk = new THREE.Mesh(
          new THREE.CylinderGeometry(0.28, 0.45, 2.2, 5),
          this.makePsxStdMat({ color: '#5c3a21' }),
        );
        trunk.position.y = 1.1;
        tree.add(trunk);

        const foliageColors = ['#15803d', '#16a34a', '#22c55e'];
        for (let tier = 0; tier < 3; tier += 1) {
          const cone = new THREE.Mesh(
            new THREE.ConeGeometry(2.1 - tier * 0.45, 2.6 - tier * 0.2, 5),
            this.makePsxStdMat({ color: foliageColors[tier] }),
          );
          cone.position.y = 2.6 + tier * 1.45;
          cone.rotation.y = tier * 0.6;
          cone.castShadow = true;
          tree.add(cone);
        }
        tree.position.set(px, 0, pz);
        this.arenaGroup.add(tree);
      } else if (theme.id === 'classical_maestro') {
        // Baroque Gilded Candelabra Pillar with Diamond Flame!
        const pillar = new THREE.Group();
        const base = new THREE.Mesh(
          new THREE.CylinderGeometry(0.65, 0.9, 0.9, 6),
          this.makePsxStdMat({ color: '#4c1127' }),
        );
        base.position.y = 0.45;
        const shaft = new THREE.Mesh(
          new THREE.CylinderGeometry(0.32, 0.42, 4.4, 6),
          this.makePsxStdMat({ color: '#d4a017', emissive: '#6e4a05', emissiveIntensity: 0.25 }),
        );
        shaft.position.y = 2.9;
        const cup = new THREE.Mesh(
          new THREE.ConeGeometry(0.9, 0.8, 6),
          this.makePsxStdMat({ color: '#facc15' }),
        );
        cup.rotation.x = Math.PI;
        cup.position.y = 5.3;
        const flame = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.48, 0),
          this.makePsxStdMat({ color: '#ff9f1c', emissive: '#ff5e1a', emissiveIntensity: 1.8 }),
        );
        flame.scale.set(0.75, 1.5, 0.75);
        flame.position.y = 6.1;
        flame.userData.baseY = 6.1;
        this.floatingCrystals.push(flame);
        pillar.add(base, shaft, cup, flame);
        pillar.position.set(px, 0, pz);
        this.arenaGroup.add(pillar);
      } else {
        // Wipeout/Ridge Racer-style Neon Crystal Prism Obelisk & Floating Equalizer Bar!
        const obelisk = new THREE.Group();
        const body = new THREE.Mesh(
          new THREE.CylinderGeometry(0.25, 0.95, 5.4, 4),
          this.makePsxStdMat({ color: '#2b125c', emissive: '#1e0b42', emissiveIntensity: 0.4 }),
        );
        body.position.y = 2.7;
        const neonRing = new THREE.Mesh(
          new THREE.TorusGeometry(0.95, 0.14, 4, 6),
          this.makePsxStdMat({
            color: i % 2 === 0 ? '#00f0ff' : '#ff2a85',
            emissive: i % 2 === 0 ? '#00f0ff' : '#ff2a85',
            emissiveIntensity: 1.5,
          }),
        );
        neonRing.rotation.x = Math.PI * 0.5;
        neonRing.position.y = 3.2;
        const crown = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.55, 0),
          this.makePsxStdMat({
            color: i % 2 === 0 ? '#ffd166' : '#ff2a85',
            emissive: i % 2 === 0 ? '#ffd166' : '#ff2a85',
            emissiveIntensity: 1.4,
          }),
        );
        crown.position.y = 6.2;
        crown.userData.baseY = 6.2;
        this.floatingCrystals.push(crown);
        obelisk.add(body, neonRing, crown);
        obelisk.position.set(px, 0, pz);
        this.arenaGroup.add(obelisk);
      }
    }

    // 2. Distant Low-Poly Horizon Ring (PS1 mountains / gothic spires / cyber towers emerging from dithered fog!)
    const horizonCount = 20;
    const horizonMat = this.makePsxStdMat({
      color: pal.horizonColor,
      emissive: pal.fog,
      emissiveIntensity: 0.35,
    });
    for (let i = 0; i < horizonCount; i += 1) {
      const a = (i / horizonCount) * Math.PI * 2;
      const dist = 44 + (i % 2) * 5;
      const h = 9 + (i % 4) * 3.5;
      const geo =
        theme.id === 'edm_club'
          ? new THREE.BoxGeometry(3.8, h, 3.8)
          : new THREE.ConeGeometry(4.6, h, 4);
      const peak = new THREE.Mesh(geo, horizonMat);
      peak.position.set(Math.cos(a) * dist, h * 0.5 - 0.5, Math.sin(a) * dist);
      peak.rotation.y = a + i * 0.5;
      this.arenaGroup.add(peak);
    }
  }

  private buildStageMonument(theme: CharacterTheme, pal: PsxWorldPalette): void {
    const mon = new THREE.Group();
    mon.position.set(0, 0, -24);

    if (theme.id === 'classical_maestro') {
      // Towering Golden Cathedral Pipe Organ (faceted low-poly 5-sided brass pipes!)
      const pipeMat = this.makePsxStdMat({
        color: '#ffd036',
        emissive: '#9a5b08',
        emissiveIntensity: 0.4,
        metalness: 0.35,
        roughness: 0.45,
      });
      const base = new THREE.Mesh(
        new THREE.BoxGeometry(10.6, 2.4, 2.6),
        this.makePsxStdMat({ color: '#52112a' }),
      );
      base.position.y = 1.2;
      mon.add(base);
      for (let i = -5; i <= 5; i += 1) {
        const h = 10.2 - Math.abs(i) * 0.85;
        const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, h, 5), pipeMat);
        pipe.position.set(i * 0.84, 2.4 + h * 0.5, 0);
        pipe.castShadow = true;
        mon.add(pipe);
      }
    } else if (theme.id === 'scottish_bard') {
      // Ancient Highland Standing Stone Arch & Blazing Low-Poly Bonfire!
      const stoneMat = this.makePsxStdMat({ color: '#47685c' });
      const mossMat = this.makePsxStdMat({ color: '#22c55e' });
      const left = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 1.05, 7.6, 5), stoneMat);
      left.position.set(-3.3, 3.8, 0);
      left.rotation.z = 0.07;
      const right = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 1.05, 7.6, 5), stoneMat);
      right.position.set(3.3, 3.8, 0);
      right.rotation.z = -0.07;
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(9.6, 1.65, 2.0), stoneMat);
      lintel.position.set(0, 7.6, 0);
      const mossCap = new THREE.Mesh(new THREE.BoxGeometry(9.8, 0.38, 2.1), mossMat);
      mossCap.position.set(0, 8.5, 0);
      const flame = new THREE.Mesh(
        new THREE.ConeGeometry(1.35, 3.2, 5),
        this.makePsxStdMat({
          color: '#ffb703',
          emissive: '#ff6b00',
          emissiveIntensity: 1.9,
        }),
      );
      flame.position.set(0, 1.6, 0.85);
      mon.add(left, right, lintel, mossCap, flame);
    } else {
      // Colossal PS1 Cyber-Club DJ Booth & Glowing Faceted Disco Prism!
      const boothMat = this.makePsxStdMat({ color: '#230e4d' });
      const frame = new THREE.Mesh(new THREE.BoxGeometry(11.4, 5.4, 2.5), boothMat);
      frame.position.y = 2.7;
      const led = new THREE.Mesh(
        new THREE.BoxGeometry(10.0, 3.8, 0.25),
        this.makePsxStdMat({
          color: pal.accentA,
          emissive: pal.accentB,
          emissiveIntensity: 1.25,
        }),
      );
      led.position.set(0, 2.8, 1.3);
      const discoBall = new THREE.Mesh(
        new THREE.IcosahedronGeometry(1.5, 0),
        this.makePsxStdMat({
          color: '#ffd166',
          emissive: '#ff2a85',
          emissiveIntensity: 1.1,
        }),
      );
      discoBall.position.set(0, 7.8, 0.5);
      discoBall.userData.baseY = 7.8;
      this.floatingCrystals.push(discoBall);
      mon.add(frame, led, discoBall);
    }

    this.arenaGroup.add(mon);
  }

  /**
   * Generates authentic 64x64 low-resolution pixel-art PS1 ground textures with crisp
   * NearestFilter sampling and rich, vibrant palettes!
   */
  private createArenaFloorTexture(theme: CharacterTheme): THREE.CanvasTexture {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;

    const px = (x: number, y: number, w: number, h: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };

    if (theme.id === 'scottish_bard') {
      // Rich Spyro/MediEvil Highland Flagstone + Emerald Moss + Celtic Amber Inlays
      px(0, 0, 64, 64, '#132a23'); // Deep mortar lines

      const stones: [number, number, number, number, string, string][] = [
        [1, 1, 30, 29, '#24473b', '#356353'],
        [33, 1, 30, 29, '#1f3e34', '#2e584a'],
        [1, 32, 20, 31, '#1d3a30', '#2d5648'],
        [23, 32, 40, 31, '#264b3e', '#3a6b59'],
      ];
      for (const [x, y, w, h, base, hi] of stones) {
        px(x, y, w, h, base);
        px(x, y, w, 2, hi); // Top bevel highlight
        px(x, y, 2, h, hi); // Left bevel highlight
        px(x, y + h - 2, w, 2, '#172e26'); // Bottom bevel shadow
      }
      // Crisp pixel-art moss tufts
      px(3, 3, 6, 3, '#22c55e');
      px(4, 6, 3, 2, '#16a34a');
      px(48, 36, 8, 4, '#22c55e');
      px(50, 40, 5, 2, '#4ade80');
      px(10, 54, 6, 4, '#16a34a');
      // Warm Celtic gold-amber rune dots
      px(14, 14, 4, 4, '#f59e0b');
      px(15, 15, 2, 2, '#fde047');
      px(42, 46, 4, 4, '#f59e0b');
      px(43, 47, 2, 2, '#fde047');
      // Pixel stone speckle
      for (let i = 0; i < 24; i += 1) {
        const sx = (i * 17 + 7) % 60;
        const sy = (i * 23 + 11) % 60;
        px(sx, sy, 2, 2, i % 2 === 0 ? '#3f7260' : '#183028');
      }
    } else if (theme.id === 'classical_maestro') {
      // Castlevania / Bloodborne PSX Royal Burgundy & Amethyst Marble + Gold Filigree
      px(0, 0, 64, 64, '#1d0d24');
      // Checkerboard tiles
      px(0, 0, 32, 32, '#4e132b');
      px(32, 32, 32, 32, '#4e132b');
      px(32, 0, 32, 32, '#281330');
      px(0, 32, 32, 32, '#281330');

      // Pixel marble diagonal veins
      for (let k = 0; k < 10; k += 1) {
        px(4 + k * 2, 6 + k * 2, 2, 2, '#732242');
        px(36 + k * 2, 38 + k * 2, 2, 2, '#732242');
        px(38 + k * 2, 22 - k * 2, 2, 2, '#3e214a');
      }
      // Crisp 2px antique gold inlay borders
      const drawBorder = (ox: number, oy: number, col: string) => {
        px(ox + 2, oy + 2, 28, 2, col);
        px(ox + 2, oy + 28, 28, 2, col);
        px(ox + 2, oy + 2, 2, 28, col);
        px(ox + 28, oy + 2, 2, 28, col);
        px(ox + 14, oy + 14, 4, 4, col);
      };
      drawBorder(0, 0, '#facc15');
      drawBorder(32, 32, '#facc15');
      drawBorder(32, 0, '#e11d48');
      drawBorder(0, 32, '#e11d48');
    } else {
      // Wipeout XL / Ridge Racer PS1 Neon Disco Grid — Deep Electric Indigo + Magenta/Cyan/Gold LEDs
      px(0, 0, 64, 64, '#13082e');
      // Four chunky 30x30 LED panels
      px(1, 1, 30, 30, '#23104f');
      px(33, 33, 30, 30, '#23104f');
      px(33, 1, 30, 30, '#1b0d40');
      px(1, 33, 30, 30, '#1b0d40');

      // Bright 2px PS1 neon tile rims
      const frame = (ox: number, oy: number, col: string, core: string) => {
        px(ox + 1, oy + 1, 30, 2, col);
        px(ox + 1, oy + 29, 30, 2, col);
        px(ox + 1, oy + 1, 2, 30, col);
        px(ox + 29, oy + 1, 2, 30, col);
        // Inner retro pixel sub-grid
        px(ox + 7, oy + 7, 18, 18, core);
        px(ox + 14, oy + 14, 4, 4, col);
      };
      frame(0, 0, '#ff2a85', '#32146b');
      frame(32, 32, '#00f0ff', '#162c5c');
      frame(32, 0, '#a855f7', '#261152');
      frame(0, 32, '#ffd166', '#2c1759');
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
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
      const placeholder = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.48, 1.8, 6),
        this.makePsxStdMat({ color: theme.uiTheme.accent }),
      );
      placeholder.position.y = 0.9;
      placeholder.castShadow = true;
      this.heroGroup.add(placeholder);
    }

    this.heroAccessory = buildHeroInstrumentAccessory(theme.id, this.snapGridUniform);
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
        new THREE.OctahedronGeometry(0.24, 0),
        this.makePsxStdMat({ emissiveIntensity: 1.5, roughness: 0.35 }),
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

      // Bright white hit-flash on damage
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
          const telMat = new THREE.MeshBasicMaterial({
            color: theme.uiTheme.secondary,
            transparent: true,
            opacity: 0.78,
            side: THREE.DoubleSide,
          });
          applyPsxMaterial(telMat, this.snapGridUniform, { flatShading: false });
          vis.telegraphLine = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 5.5), telMat);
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

    // Remove defeated enemies with juicy 3D PS1 polygon burst particles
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
      new THREE.CylinderGeometry(e.radius * WORLD_SCALE * 0.72, e.radius * WORLD_SCALE * 0.9, targetHeight * 0.85, 5),
      this.makePsxStdMat({ color: e.color }),
    );
    fallback.position.y = targetHeight * 0.45;
    fallback.castShadow = true;

    const rig = this.models.instantiate(url, targetHeight, e.color);
    if (rig) {
      group.add(rig.root);
    } else {
      group.add(fallback);
    }

    let crown: THREE.Group | undefined;
    if (e.kind === 'boss') {
      crown = buildBossCrown(e.color, this.snapGridUniform);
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
    const mat = this.makePsxStdMat({
      color,
      emissive: color,
      emissiveIntensity: 1.0,
      roughness: 0.4,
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
          this.makePsxStdMat({
            color: gem.color,
            emissive: gem.color,
            emissiveIntensity: 1.25,
            roughness: 0.3,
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
        const mat = this.makePsxStdMat({
          color: p.color,
          emissive: p.color,
          emissiveIntensity: 1.55,
          roughness: 0.3,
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
          new THREE.CylinderGeometry(r, r, 0.08, 12),
          this.makePsxStdMat({
            color: '#0f172a',
            emissive: zoneColor,
            emissiveIntensity: 0.55,
            transparent: true,
            opacity: 0.65,
          }),
        );
        const rimMat = new THREE.MeshBasicMaterial({ color: zoneColor });
        applyPsxMaterial(rimMat, this.snapGridUniform, { flatShading: false });
        const rim = new THREE.Mesh(new THREE.TorusGeometry(r, 0.1, 4, 14), rimMat);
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
        new THREE.ConeGeometry(0.26, 1.08, 4),
        this.makePsxStdMat({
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
        const tube = ef.kind === 'drop_nova' ? 0.28 * t : 0.13 * t;
        const ringMat = new THREE.MeshBasicMaterial({
          color: ef.color,
          transparent: true,
          opacity: t * 0.9,
        });
        applyPsxMaterial(ringMat, this.snapGridUniform, { flatShading: false });
        const mesh = new THREE.Mesh(
          new THREE.TorusGeometry(r, Math.max(0.04, tube), 4, 16),
          ringMat,
        );
        mesh.rotation.x = Math.PI * 0.5;
        mesh.position.set(ex, 0.35, ez);
        this.vfxGroup.add(mesh);
        this.transientVfx.push(mesh);
      } else if (ef.kind === 'slash') {
        const r = Math.max(0.4, ef.radius * WORLD_SCALE);
        const arc = ef.arc ?? Math.PI * 0.6;
        const ang = ef.angle ?? 0;
        const geo = new THREE.RingGeometry(r * 0.65, r, 10, 1, -arc * 0.5, arc);
        const slashMat = new THREE.MeshBasicMaterial({
          color: ef.color,
          transparent: true,
          opacity: t * 0.78,
          side: THREE.DoubleSide,
        });
        applyPsxMaterial(slashMat, this.snapGridUniform, { flatShading: false });
        const mesh = new THREE.Mesh(geo, slashMat);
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
