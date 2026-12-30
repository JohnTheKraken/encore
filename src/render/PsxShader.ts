import * as THREE from 'three';

export type PsxQualityMode = 'classic' | 'crisp' | 'hd';

export interface PsxConfig {
  mode: PsxQualityMode;
  scanlines: boolean;
}

/**
 * Applies authentic PlayStation 1 (PSX GTE) hardware characteristics to any
 * Three.js material:
 *  - Integer clip-space vertex snapping (subtle authentic PS1 polygon jitter)
 *  - Flat low-poly faceted shading
 *  - Crisp nearest-neighbor texture sampling (no blurry mipmap smear)
 */
export function applyPsxMaterial(
  mat: THREE.Material,
  snapGridUniform: { value: THREE.Vector2 },
  options?: { flatShading?: boolean; skipVertexSnap?: boolean },
): void {
  const std = mat as THREE.MeshStandardMaterial;

  if (std.map) {
    std.map.magFilter = THREE.NearestFilter;
    std.map.minFilter = THREE.NearestFilter;
    std.map.generateMipmaps = false;
    std.map.needsUpdate = true;
  }
  if (std.emissiveMap) {
    std.emissiveMap.magFilter = THREE.NearestFilter;
    std.emissiveMap.minFilter = THREE.NearestFilter;
    std.emissiveMap.generateMipmaps = false;
    std.emissiveMap.needsUpdate = true;
  }

  if (options?.flatShading !== false && 'flatShading' in std) {
    std.flatShading = true;
  }

  if (options?.skipVertexSnap) {
    mat.needsUpdate = true;
    return;
  }

  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);
    shader.uniforms.uPsxSnap = snapGridUniform;

    shader.vertexShader = `uniform vec2 uPsxSnap;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `
      #include <project_vertex>
      if (uPsxSnap.x > 1.0) {
        vec4 snapped = gl_Position;
        snapped.xyz = gl_Position.xyz / gl_Position.w;
        snapped.xy = floor(uPsxSnap * snapped.xy + 0.5) / uPsxSnap;
        snapped.xyz *= gl_Position.w;
        gl_Position = snapped;
      }
      `,
    );
  };
  mat.customProgramCacheKey = () => 'psx-vertex-snap-v1';
  mat.needsUpdate = true;
}

/**
 * Full-screen PlayStation 1 post-processing pass:
 *  - Renders 3D scene into a low-res nearest-neighbor WebGLRenderTarget (e.g. 480x270 or 320x180)
 *  - Applies authentic 4x4 ordered Bayer dithering + 15-bit RGB (5-5-5) color quantization
 *  - Subtle contrast/saturation boost so color palettes pop vibrantly
 *  - Optional subtle CRT scanlines & vignette
 */
export class PsxPostPipeline {
  private target: THREE.WebGLRenderTarget;
  private quadScene: THREE.Scene;
  private quadCamera: THREE.OrthographicCamera;
  private quadMat: THREE.ShaderMaterial;
  private internalWidth = 480;
  private internalHeight = 270;

  constructor() {
    this.target = this.createTarget(this.internalWidth, this.internalHeight);

    this.quadScene = new THREE.Scene();
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.quadMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: this.target.texture },
        uResolution: { value: new THREE.Vector2(this.internalWidth, this.internalHeight) },
        uColorDepth: { value: 28.0 }, // ~5-bit PS1 palette quantization per channel
        uDitherStrength: { value: 1.0 },
        uScanlines: { value: 0.1 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform vec2 uResolution;
        uniform float uColorDepth;
        uniform float uDitherStrength;
        uniform float uScanlines;
        varying vec2 vUv;

        // Classic 4x4 ordered Bayer matrix (authentic PS1 hardware dithering!)
        float bayer4x4(vec2 pos) {
          int x = int(mod(pos.x, 4.0));
          int y = int(mod(pos.y, 4.0));
          int idx = y * 4 + x;
          if (idx == 0) return 0.0 / 16.0;
          if (idx == 1) return 8.0 / 16.0;
          if (idx == 2) return 2.0 / 16.0;
          if (idx == 3) return 10.0 / 16.0;
          if (idx == 4) return 12.0 / 16.0;
          if (idx == 5) return 4.0 / 16.0;
          if (idx == 6) return 14.0 / 16.0;
          if (idx == 7) return 6.0 / 16.0;
          if (idx == 8) return 3.0 / 16.0;
          if (idx == 9) return 11.0 / 16.0;
          if (idx == 10) return 1.0 / 16.0;
          if (idx == 11) return 9.0 / 16.0;
          if (idx == 12) return 15.0 / 16.0;
          if (idx == 13) return 7.0 / 16.0;
          if (idx == 14) return 13.0 / 16.0;
          return 5.0 / 16.0;
        }

        void main() {
          vec4 texel = texture2D(tDiffuse, vUv);
          // Three.js renders MeshStandardMaterial into WebGLRenderTarget in linear space;
          // convert to perceptual sRGB before PS1 15-bit framebuffer dithering so palettes pop!
          vec3 col = pow(max(texel.rgb, vec3(0.0)), vec3(1.0 / 2.2));

          // Rich PS1 palette vibrance & crisp contrast lift
          float luma = dot(col, vec3(0.299, 0.587, 0.114));
          col = mix(vec3(luma), col, 1.22);
          col = clamp((col - 0.5) * 1.06 + 0.5, 0.0, 1.0);

          // Ordered 4x4 Bayer dither + 15-bit PS1 RGB555 color quantization
          if (uDitherStrength > 0.01) {
            vec2 pixCoord = floor(vUv * uResolution);
            float dither = (bayer4x4(pixCoord) - 0.5) * (1.25 / uColorDepth) * uDitherStrength;
            col = clamp(col + dither, 0.0, 1.0);
            col = floor(col * uColorDepth + 0.5) / uColorDepth;
          }

          // Subtle CRT horizontal scanline mask
          if (uScanlines > 0.001) {
            float scan = sin(vUv.y * uResolution.y * 3.14159265) * 0.5 + 0.5;
            col *= 1.0 - (uScanlines * (1.0 - scan));
          }

          // Gentle retro CRT corner vignette
          vec2 centered = vUv * 2.0 - 1.0;
          float vig = 1.0 - dot(centered, centered) * 0.12;
          col *= clamp(vig, 0.76, 1.0);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });

    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.quadMat);
    this.quadScene.add(quad);
  }

  public configure(screenWidth: number, screenHeight: number, config: PsxConfig): void {
    const aspect = Math.max(0.5, screenWidth / Math.max(1, screenHeight));
    let targetH = 270;
    if (config.mode === 'classic') {
      targetH = 192; // Authentic chunky 340x192 PS1 pixelation!
    } else if (config.mode === 'crisp') {
      targetH = 288; // Crisp 512x288 PS1 widescreen sweet spot (Megabonk / Signalis vibe!)
    } else {
      targetH = Math.min(720, Math.max(360, Math.round(screenHeight * 0.75)));
    }
    const targetW = Math.max(160, Math.round(targetH * aspect));

    if (targetW !== this.internalWidth || targetH !== this.internalHeight) {
      this.internalWidth = targetW;
      this.internalHeight = targetH;
      this.target.dispose();
      this.target = this.createTarget(targetW, targetH);
      this.quadMat.uniforms.tDiffuse.value = this.target.texture;
      this.quadMat.uniforms.uResolution.value.set(targetW, targetH);
    }

    this.quadMat.uniforms.uColorDepth.value =
      config.mode === 'classic' ? 20.0 : config.mode === 'crisp' ? 26.0 : 64.0;
    this.quadMat.uniforms.uDitherStrength.value = config.mode === 'hd' ? 0.3 : 1.0;
    this.quadMat.uniforms.uScanlines.value = config.scanlines
      ? config.mode === 'classic'
        ? 0.14
        : 0.085
      : 0.0;
  }

  public render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, camera);

    renderer.setRenderTarget(null);
    renderer.render(this.quadScene, this.quadCamera);
  }

  private createTarget(w: number, h: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    });
  }
}
