import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { CharacterId, EnemyKind } from '../game/types';

export interface LoadedModelEntry {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  baseHeight: number;
}

export interface CharacterModelSet {
  hero: string;
  enemies: Record<EnemyKind, string>;
  props: string[];
}

export const CHARACTER_MODEL_PATHS: Record<CharacterId, CharacterModelSet> = {
  edm_club: {
    hero: './models/mini-arcade/character-gamer.glb',
    enemies: {
      static: './models/blocky-characters/character-a.glb',
      brute: './models/blocky-characters/character-k.glb',
      dasher: './models/blocky-characters/character-e.glb',
      caster: './models/mini-arcade/character-employee.glb',
      boss: './models/blocky-characters/character-p.glb',
    },
    props: [
      './models/mini-arcade/column.glb',
      './models/mini-arcade/arcade-machine.glb',
      './models/mini-arcade/dance-machine.glb',
    ],
  },
  scottish_bard: {
    hero: './models/mini-dungeon/character-human.glb',
    enemies: {
      static: './models/graveyard/character-skeleton.glb',
      brute: './models/mini-dungeon/character-orc.glb',
      dasher: './models/graveyard/character-ghost.glb',
      caster: './models/graveyard/character-keeper.glb',
      boss: './models/mini-dungeon/character-orc.glb',
    },
    props: [
      './models/castle/tower-hexagon-base.glb',
      './models/castle/flag-banner-long.glb',
      './models/castle/rocks-large.glb',
      './models/mini-dungeon/column.glb',
      './models/mini-dungeon/barrel.glb',
    ],
  },
  classical_maestro: {
    hero: './models/graveyard/character-vampire.glb',
    enemies: {
      static: './models/graveyard/character-ghost.glb',
      brute: './models/graveyard/character-zombie.glb',
      dasher: './models/graveyard/character-skeleton.glb',
      caster: './models/graveyard/character-keeper.glb',
      boss: './models/graveyard/character-vampire.glb',
    },
    props: [
      './models/graveyard/column-large.glb',
      './models/graveyard/candle-multiple.glb',
      './models/graveyard/altar-stone.glb',
      './models/graveyard/crypt-a.glb',
    ],
  },
};

export interface SpawnedRig {
  root: THREE.Group;
  mixer: THREE.AnimationMixer | null;
  walkAction: THREE.AnimationAction | null;
  idleAction: THREE.AnimationAction | null;
  meshes: THREE.Mesh[];
}

export class ModelBank {
  private loader = new GLTFLoader();
  private cache = new Map<string, LoadedModelEntry>();
  private loading = new Set<string>();
  private onModelReadyCallbacks = new Set<() => void>();

  constructor() {
    this.preloadAll();
  }

  public onModelReady(cb: () => void): void {
    this.onModelReadyCallbacks.add(cb);
  }

  public preloadAll(): void {
    const urls = new Set<string>();
    for (const set of Object.values(CHARACTER_MODEL_PATHS)) {
      urls.add(set.hero);
      for (const eUrl of Object.values(set.enemies)) urls.add(eUrl);
      for (const pUrl of set.props) urls.add(pUrl);
    }
    for (const url of urls) {
      this.load(url);
    }
  }

  private load(url: string): void {
    if (this.cache.has(url) || this.loading.has(url)) return;
    this.loading.add(url);
    this.loader.load(
      url,
      (gltf: GLTF) => {
        const scene = gltf.scene;
        const box = new THREE.Box3().setFromObject(scene);
        const size = new THREE.Vector3();
        box.getSize(size);
        const baseHeight = Math.max(0.25, size.y);

        scene.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
          }
        });

        this.cache.set(url, {
          scene,
          animations: gltf.animations ?? [],
          baseHeight,
        });
        this.loading.delete(url);
        for (const cb of this.onModelReadyCallbacks) cb();
      },
      undefined,
      () => {
        this.loading.delete(url);
      },
    );
  }

  public has(url: string): boolean {
    return this.cache.has(url);
  }

  /**
   * Clones a loaded GLB with independent skeleton & materials so every unit
   * can flash on hit and animate walk/sprint cycles cleanly at 60fps.
   */
  public instantiate(url: string, targetHeight: number, tintHex?: string): SpawnedRig | null {
    const entry = this.cache.get(url);
    if (!entry) {
      this.load(url);
      return null;
    }

    const cloned = SkeletonUtils.clone(entry.scene) as THREE.Group;
    const scale = targetHeight / entry.baseHeight;
    cloned.scale.setScalar(scale);

    // Ensure feet sit cleanly on y = 0
    const box = new THREE.Box3().setFromObject(cloned);
    if (Number.isFinite(box.min.y)) {
      cloned.position.y -= box.min.y;
    }

    const meshes: THREE.Mesh[] = [];
    const tintColor = tintHex ? new THREE.Color(tintHex) : null;

    cloned.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        // Clone material so hit-flash doesn't flash other enemies
        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map((m) => this.prepMaterial(m, tintColor));
        } else if (mesh.material) {
          mesh.material = this.prepMaterial(mesh.material, tintColor);
        }
        meshes.push(mesh);
      }
    });

    const root = new THREE.Group();
    root.add(cloned);

    let mixer: THREE.AnimationMixer | null = null;
    let walkAction: THREE.AnimationAction | null = null;
    let idleAction: THREE.AnimationAction | null = null;

    if (entry.animations.length > 0) {
      mixer = new THREE.AnimationMixer(cloned);
      const walkClip =
        entry.animations.find((a) => a.name.toLowerCase().includes('sprint')) ??
        entry.animations.find((a) => a.name.toLowerCase().includes('walk'));
      const idleClip = entry.animations.find((a) => a.name.toLowerCase().includes('idle'));

      if (walkClip) {
        walkAction = mixer.clipAction(walkClip);
        walkAction.play();
      }
      if (idleClip) {
        idleAction = mixer.clipAction(idleClip);
        if (!walkAction) idleAction.play();
      }
    }

    return { root, mixer, walkAction, idleAction, meshes };
  }

  private prepMaterial(mat: THREE.Material, tint: THREE.Color | null): THREE.Material {
    const copy = mat.clone();
    if (copy instanceof THREE.MeshStandardMaterial) {
      copy.roughness = Math.min(0.85, copy.roughness);
      copy.metalness = Math.min(0.25, copy.metalness);
      if (tint) {
        copy.color.lerp(tint, 0.22);
      }
    }
    return copy;
  }
}

/**
 * Builds chunky, unmistakable Megabonk-style 3D musical instrument accessories
 * mounted directly onto each hero's 3D rig!
 */
export function buildHeroInstrumentAccessory(characterId: CharacterId): THREE.Group {
  const group = new THREE.Group();

  if (characterId === 'edm_club') {
    // 1. Glowing Cyan Cyber Visor
    const visor = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.16, 0.24),
      new THREE.MeshStandardMaterial({
        color: '#22d3ee',
        emissive: '#22d3ee',
        emissiveIntensity: 1.4,
        roughness: 0.2,
      }),
    );
    visor.position.set(0, 1.56, 0.28);
    group.add(visor);

    // 2. Electric Neon Keytar slung at hero's right side
    const keytar = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.34, 1.15),
      new THREE.MeshStandardMaterial({
        color: '#ff3d81',
        emissive: '#ff3d81',
        emissiveIntensity: 0.45,
        roughness: 0.3,
        metalness: 0.4,
      }),
    );
    const keys = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.12, 0.72),
      new THREE.MeshStandardMaterial({
        color: '#f8fafc',
        emissive: '#facc15',
        emissiveIntensity: 0.5,
      }),
    );
    keys.position.set(0, 0.08, 0.05);
    const neck = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.12, 0.65),
      new THREE.MeshStandardMaterial({ color: '#facc15', emissive: '#facc15', emissiveIntensity: 0.7 }),
    );
    neck.position.set(0, 0.05, 0.85);
    keytar.add(body, keys, neck);
    keytar.position.set(0.48, 0.95, 0.25);
    keytar.rotation.set(-0.22, 0.12, -0.25);
    group.add(keytar);
  } else if (characterId === 'scottish_bard') {
    // 1. Enchanted Highland Bagpipes (tartan bag + 3 glowing vertical drone pipes!)
    const pipes = new THREE.Group();
    const bag = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 10, 8),
      new THREE.MeshStandardMaterial({ color: '#059669', roughness: 0.65 }),
    );
    bag.scale.set(0.85, 0.8, 1.2);
    pipes.add(bag);

    const woodMat = new THREE.MeshStandardMaterial({ color: '#78350f', roughness: 0.55 });
    const glowCapMat = new THREE.MeshStandardMaterial({
      color: '#fbbf24',
      emissive: '#10b981',
      emissiveIntensity: 1.1,
    });
    for (const [dx, h, tilt] of [
      [-0.14, 1.15, -0.24],
      [0, 1.38, -0.06],
      [0.14, 1.08, 0.14],
    ]) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, h, 8), woodMat);
      pipe.position.set(dx, h * 0.5 + 0.12, -0.15);
      pipe.rotation.z = tilt;
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.055, 0.14, 8), glowCapMat);
      cap.position.set(dx - Math.sin(tilt) * (h * 0.52), h + 0.12, -0.15);
      cap.rotation.z = tilt;
      pipes.add(pipe, cap);
    }
    pipes.position.set(0.45, 0.95, 0.18);
    group.add(pipes);

    // 2. Wooden Celtic Lute slung across Callum's back
    const lute = new THREE.Group();
    const bowl = new THREE.Mesh(
      new THREE.SphereGeometry(0.34, 10, 8),
      new THREE.MeshStandardMaterial({ color: '#b45309', roughness: 0.55 }),
    );
    bowl.scale.set(0.95, 1.25, 0.48);
    const neck = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.82, 0.08), woodMat);
    neck.position.set(0, 0.65, 0);
    lute.add(bowl, neck);
    lute.position.set(0, 1.02, -0.36);
    lute.rotation.z = -0.55;
    group.add(lute);
  } else {
    // Maestro Valerius: Glowing Golden Conductor's Baton + Floating Spectral Violin Halo
    const baton = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.04, 1.05, 8),
      new THREE.MeshStandardMaterial({
        color: '#fef08a',
        emissive: '#eab308',
        emissiveIntensity: 1.5,
      }),
    );
    baton.rotation.x = Math.PI * 0.35;
    baton.position.set(0.45, 1.15, 0.45);
    group.add(baton);

    const tip = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.12, 0),
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        emissive: '#fef08a',
        emissiveIntensity: 2.0,
      }),
    );
    tip.position.set(0.45, 1.38, 0.92);
    group.add(tip);
  }

  return group;
}

/**
 * Builds a dramatic glowing 3D crown/halo mounted atop Headliner Bosses.
 */
export function buildBossCrown(color: string): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 1.2,
    roughness: 0.25,
    metalness: 0.6,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.09, 8, 24), mat);
  ring.rotation.x = Math.PI * 0.5;
  g.add(ring);

  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.42, 6), mat);
    spike.position.set(Math.cos(a) * 0.72, 0.22, Math.sin(a) * 0.72);
    g.add(spike);
  }
  return g;
}
