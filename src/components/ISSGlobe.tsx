import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import GlobeOrig from 'react-globe.gl';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Globe = GlobeOrig as any;
import * as THREE from 'three';
import * as solar from 'solar-calculator';
import { type AuroraOvationPoint } from '../services/noaaApi';
import ErrorBoundary from './ErrorBoundary';
import { Satellite } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { logError } from '../utils/logger';

interface Props {
  globeWidth: number;
  auroraData: AuroraOvationPoint[];
  issLat: number | null;
  issLng: number | null;
  userLat?: number | null;
  userLng?: number | null;
  theme?: string;
  active?: boolean;
}

const DAY_NIGHT_SHADER = {
  vertexShader: `
    varying vec3 vNormal;
    varying vec2 vUv;
    void main() {
      vNormal = normalize(normalMatrix * normal);
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    #define PI 3.141592653589793
    uniform sampler2D dayTexture;
    uniform sampler2D nightTexture;
    uniform vec2 sunPosition;
    uniform vec2 globeRotation;
    varying vec3 vNormal;
    varying vec2 vUv;

    float toRad(in float a) { return a * PI / 180.0; }

    vec3 Polar2Cartesian(in vec2 c) {
      float theta = toRad(90.0 - c.x);
      float phi = toRad(90.0 - c.y);
      return vec3(sin(phi) * cos(theta), cos(phi), sin(phi) * sin(theta));
    }

    void main() {
      float invLon = toRad(globeRotation.x);
      float invLat = -toRad(globeRotation.y);
      mat3 rotX = mat3(1,0,0, 0,cos(invLat),-sin(invLat), 0,sin(invLat),cos(invLat));
      mat3 rotY = mat3(cos(invLon),0,sin(invLon), 0,1,0, -sin(invLon),0,cos(invLon));
      vec3 rotatedSunDir = rotX * rotY * Polar2Cartesian(sunPosition);
      float intensity = dot(normalize(vNormal), normalize(rotatedSunDir));
      vec4 dayColor = texture2D(dayTexture, vUv);
      vec4 nightColor = texture2D(nightTexture, vUv);
      float blendFactor = smoothstep(-0.1, 0.1, intensity);
      gl_FragColor = mix(nightColor, dayColor, blendFactor);
    }
  `
};

function sunPosAt(dt: number): [number, number] {
  const day = new Date(+dt).setUTCHours(0, 0, 0, 0);
  const t = solar.century(new Date(dt));
  const longitude = (day - dt) / 864e5 * 360 - 180;
  return [longitude - solar.equationOfTime(t) / 4, solar.declination(t)];
}

function GlobeUnavailable() {
  const { t } = useLanguage();
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
      <Satellite className="w-10 h-10 text-[#f97316]/50" />
      <p className="text-[#94a3b8] text-sm">{t('aurora.globeUnavailable')}</p>
    </div>
  );
}

export default function ISSGlobe(props: Props) {
  const [webglAvailable, setWebglAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    // Three's renderer requires WebGL2. Check before mounting it or loading
    // textures: unsupported devices should keep the rest of the ISS page usable.
    let context: WebGL2RenderingContext | null = null;
    try {
      context = document.createElement('canvas').getContext('webgl2');
      setWebglAvailable(Boolean(context));
    } catch {
      setWebglAvailable(false);
    } finally {
      // The probe owns a temporary GPU context, not the globe's renderer.
      context?.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }, []);

  if (webglAvailable === null) return null;
  if (!webglAvailable) return <GlobeUnavailable />;

  return (
    <ErrorBoundary fallback={<GlobeUnavailable />}>
      <SupportedISSGlobe {...props} />
    </ErrorBoundary>
  );
}

function SupportedISSGlobe({ globeWidth, auroraData, issLat, issLng, userLat, userLng, theme, active = true }: Props) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const globeRef = useRef<any>(null);
  const prevAuroraTextureRef = useRef<THREE.CanvasTexture | null>(null);
  const auroraLayersRef = useRef<THREE.Mesh[]>([]);

  const [globeMaterial, setGlobeMaterial] = useState<THREE.ShaderMaterial | null>(null);

  useEffect(() => {
    const loader = new THREE.TextureLoader();
    const textures = new Set<THREE.Texture>();
    let disposed = false;
    let material: THREE.ShaderMaterial | null = null;
    const disposeTextures = () => {
      textures.forEach(texture => texture.dispose());
      textures.clear();
    };
    const loadTexture = async (url: string) => {
      const texture = await loader.loadAsync(url);
      // TextureLoader requests cannot be cancelled. A late result still belongs
      // to this effect, including when its sibling request already failed.
      if (disposed) {
        texture.dispose();
        return null;
      }
      textures.add(texture);
      return texture;
    };
    Promise.all([
      loadTexture('/textures/earth-blue-marble.jpg'),
      loadTexture('/textures/earth-night.jpg'),
    ]).then(([dayTexture, nightTexture]) => {
      if (disposed || !dayTexture || !nightTexture) return;
      material = new THREE.ShaderMaterial({
        uniforms: {
          dayTexture: { value: dayTexture },
          nightTexture: { value: nightTexture },
          sunPosition: { value: new THREE.Vector2() },
          globeRotation: { value: new THREE.Vector2() },
        },
        vertexShader: DAY_NIGHT_SHADER.vertexShader,
        fragmentShader: DAY_NIGHT_SHADER.fragmentShader,
      });
      setGlobeMaterial(material);
    }).catch(err => {
      if (disposed) return;
      disposed = true;
      disposeTextures();
      logError('ISSGlobe texture load failed', err);
    });

    return () => {
      disposed = true;
      material?.dispose();
      disposeTextures();
    };
  }, []);

  useEffect(() => {
    if (!globeMaterial) return;
    const update = () => {
      const [lng, lat] = sunPosAt(Date.now());
      globeMaterial.uniforms.sunPosition.value.set(lng, lat);
    };
    update();
    const id = setInterval(update, 60_000);
    return () => clearInterval(id);
  }, [globeMaterial]);

  const handleZoom = useCallback(({ lng, lat }: { lng: number; lat: number }) => {
    globeMaterial?.uniforms.globeRotation.value.set(lng, lat);
  }, [globeMaterial]);

  // Combined HTML markers: ISS (SVG icon) + user location (pin)
  type Marker = { lat: number; lng: number; kind: 'iss' | 'user' };
  const htmlMarkers = useMemo<Marker[]>(() => {
    const m: Marker[] = [];
    if (issLat != null && issLng != null) m.push({ lat: issLat, lng: issLng, kind: 'iss' });
    if (userLat != null && userLng != null) m.push({ lat: userLat, lng: userLng, kind: 'user' });
    return m;
  }, [issLat, issLng, userLat, userLng]);

  const auroraTexture = useMemo(() => {
    if (auroraData.length === 0) return null;
    const W = 2048, H = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.globalCompositeOperation = 'lighter';
    auroraData.forEach(point => {
      if (point.intensity < 2) return;
      const x = ((point.lng + 180) / 360) * W;
      const y = ((90 - point.lat) / 180) * H;
      const intensity = point.intensity;
      const radius = 18 + intensity / 2.5;
      const alpha = Math.min(0.65, intensity / 55);
      let r = 57, g = 255, b = 20;
      if (intensity > 75) { r = 220; g = 20; b = 20; }
      else if (intensity > 50) { r = 255; g = 100; b = 0; }
      else if (intensity > 25) { r = 80; g = 255; b = 40; }
      const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
      grad.addColorStop(0, `rgba(${r},${g},${b},${alpha})`);
      grad.addColorStop(0.45, `rgba(${r},${g},${b},${alpha * 0.35})`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    });
    return new THREE.CanvasTexture(canvas);
  }, [auroraData]);

  useEffect(() => {
    if (!auroraTexture) return;

    if (prevAuroraTextureRef.current && prevAuroraTextureRef.current !== auroraTexture) {
      prevAuroraTextureRef.current.dispose();
    }
    prevAuroraTextureRef.current = auroraTexture;

    const timer = setTimeout(() => {
      try {
        if (!globeRef.current) return;
        const scene = typeof globeRef.current.scene === 'function' ? globeRef.current.scene() : null;
        if (!scene) return;

        scene.children
          .filter((c: THREE.Object3D) => c.userData?.isAurora)
          .forEach((c: THREE.Object3D) => {
            const m = c as THREE.Mesh;
            m.geometry.dispose();
            (m.material as THREE.Material).dispose();
            scene.remove(c);
          });

        const layers = [
          { radius: 102.0, opacity: 0.6 },
          { radius: 104.0, opacity: 0.35 },
          { radius: 106.5, opacity: 0.15 },
        ];
        auroraLayersRef.current = [];
        layers.forEach(({ radius, opacity }) => {
          const geo = new THREE.SphereGeometry(radius, 128, 64);
          const mat = new THREE.MeshBasicMaterial({
            map: auroraTexture, transparent: true, opacity,
            blending: THREE.AdditiveBlending, side: THREE.FrontSide,
          });
          const mesh = new THREE.Mesh(geo, mat);
          mesh.rotation.y = -Math.PI / 2;
          mesh.userData = { isAurora: true };
          scene.add(mesh);
          auroraLayersRef.current.push(mesh);
        });
      } catch (err) {
        logError('ISSGlobe aurora overlay update failed', err);
      }
    }, 1000);

    return () => clearTimeout(timer);
  }, [auroraTexture]);

  useEffect(() => {
    if (!globeRef.current) return;
    if (active) {
      globeRef.current.resumeAnimation?.();
    } else {
      globeRef.current.pauseAnimation?.();
    }
  }, [active]);

  // Camera follows ISS position
  useEffect(() => {
    if (!globeRef.current) return;
    if (issLat != null && issLng != null) {
      globeRef.current.pointOfView({ lat: issLat, lng: issLng, altitude: 2 }, 1000);
    }
  }, [issLat, issLng]);

  useEffect(() => {
    return () => {
      auroraLayersRef.current.forEach(mesh => {
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      });
      auroraLayersRef.current = [];
      if (prevAuroraTextureRef.current) {
        prevAuroraTextureRef.current.dispose();
        prevAuroraTextureRef.current = null;
      }
    };
  }, []);

  return (
      <Globe
        ref={globeRef}
        width={globeWidth}
        height={Math.max(280, Math.round(globeWidth * 0.74))}
        backgroundColor="rgba(0,0,0,0)"
        globeMaterial={globeMaterial || undefined}
        globeImageUrl={globeMaterial ? undefined : '/textures/earth-night.jpg'}
        atmosphereColor={theme === 'light' ? 'rgba(100,160,255,0.4)' : '#f97316'}
        atmosphereAltitude={0.15}
        onZoom={handleZoom}
        htmlElementsData={htmlMarkers}
        htmlLat="lat"
        htmlLng="lng"
        htmlAltitude={0.05}
        htmlElement={(d: object) => {
          const { kind } = d as { kind: 'iss' | 'user' };
          if (kind === 'iss') {
            const el = document.createElement('div');
            el.style.cssText = 'pointer-events:none;transform:translate(-50%,-50%);filter:drop-shadow(0 0 5px rgba(249,115,22,0.95)) drop-shadow(0 0 12px rgba(249,115,22,0.5));';
            el.innerHTML = `<svg width="40" height="20" viewBox="0 0 40 20" xmlns="http://www.w3.org/2000/svg">
              <rect x="0"  y="4.5" width="12" height="4"  rx="1" fill="#93c5fd" stroke="#bfdbfe" stroke-width="0.5"/>
              <rect x="0"  y="11.5" width="12" height="4" rx="1" fill="#93c5fd" stroke="#bfdbfe" stroke-width="0.5"/>
              <rect x="12" y="8"   width="16" height="4"  rx="0.5" fill="#e2e8f0"/>
              <rect x="28" y="4.5" width="12" height="4"  rx="1" fill="#93c5fd" stroke="#bfdbfe" stroke-width="0.5"/>
              <rect x="28" y="11.5" width="12" height="4" rx="1" fill="#93c5fd" stroke="#bfdbfe" stroke-width="0.5"/>
              <rect x="15" y="5.5" width="10" height="9"  rx="2" fill="white" stroke="#cbd5e1" stroke-width="0.5"/>
              <rect x="17.5" y="7.5" width="5" height="5" rx="1" fill="#f1f5f9" stroke="#94a3b8" stroke-width="0.3"/>
            </svg>`;
            return el;
          }
          // user location pin
          const wrapper = document.createElement('div');
          wrapper.style.cssText = 'display:flex;flex-direction:column;align-items:center;transform:translateY(-100%);pointer-events:none;';
          const pin = document.createElement('div');
          pin.style.cssText = 'width:18px;height:18px;background:#10b981;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:2.5px solid white;box-shadow:0 0 14px rgba(16,185,129,0.9),0 0 4px rgba(0,0,0,0.4);';
          const stem = document.createElement('div');
          stem.style.cssText = 'width:2.5px;height:10px;background:white;border-radius:2px;box-shadow:0 0 4px rgba(0,0,0,0.4);margin-top:1px;';
          wrapper.appendChild(pin);
          wrapper.appendChild(stem);
          return wrapper;
        }}
      />
  );
}
