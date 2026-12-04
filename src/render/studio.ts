import * as THREE from 'three';

/**
 * Студийное окружение, из которого запекается карта отражений (PMREM).
 * Порт proto-3 (`arena/cbe7fd77`, «Итерация 7», `src/viewer/environment/studio.ts`).
 *
 * Металл почти не имеет собственного цвета рассеяния — он показывает то, что отражает. Поэтому
 * окружение важнее материала: в тёмной комнате с яркими узкими полосами любая сталь выглядит
 * хромом (чёрное + белые полосы), а пятна шероховатости — грязью. Предметная съёмка металла
 * делается в светлой студии: большие рассеянные софтбоксы, мягкий градиент «потолок — горизонт —
 * пол», без резких границ:
 *
 *  - купол даёт ровную заливку, на которой видны цвет металла и фактура покрытия;
 *  - софтбоксы с мягким краем (спад яркости к кромке) дают протяжённые блики без «зебры»;
 *  - вертикальные панели по кругу — блики на цилиндрах и гранях шестигранника с любого ракурса,
 *    широкие и неяркие.
 *
 * Отношение яркости «софтбокс : горизонт» ≤ 20 (tests/surface.test.ts); у прежней студии proto-2
 * оно доходило до ≈ 26 (ключевая панель 11 к горизонту 0,43).
 */
/** Цвета купола (линейные): потолок, горизонт, пол. */
export const STUDIO_DOME = {
  top: [0.3, 0.305, 0.325],
  horizon: [0.24, 0.245, 0.255],
  floor: [0.13, 0.13, 0.135],
} as const;

export function buildStudio(): THREE.Scene {
  const s = new THREE.Scene();
  s.add(dome());
  // [ширина, высота, яркость, позиция, оттенок]
  softbox(s, 36, 36, 2.5, [0, 32, 2], 0xfff6ee); // верхний
  softbox(s, 14, 30, 4.6, [-28, 10, 18], 0xfff0e0); // ключевой, тёплый
  softbox(s, 10, 28, 3.6, [30, 9, -10], 0xe8f0ff); // контровой, холодный
  softbox(s, 44, 14, 1.5, [0, 3, 34], 0xffffff); // фронтальный заполняющий
  softbox(s, 28, 7, 2.2, [0, 12, -36], 0xffffff); // задний
  // Вертикальные панели по кругу — для бликов на цилиндрах с любого ракурса. Уходят ниже горизонта:
  // камера смотрит сверху, и вертикальная стенка отражает направление вниз (−20…−40°).
  const ring = [1.7, 1.1, 2.0, 1.3, 1.6, 1.0];
  ring.forEach((k, i) => {
    const a = (i / ring.length) * Math.PI * 2 + 0.9;
    softbox(s, 12, 56, k, [Math.cos(a) * 40, -4, Math.sin(a) * 40], 0xffffff);
  });
  return s;
}

const glsl = (c: readonly number[]) => c.map((v) => v.toFixed(3)).join(', ');

/** Купол-градиент: светлый потолок, серый горизонт, тёмный пол (отражение стола). */
function dome(): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.SphereGeometry(80, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader:
        'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec3 vP;
        void main() {
          float h = normalize(vP).y;
          vec3 top = vec3(${glsl(STUDIO_DOME.top)}), hor = vec3(${glsl(STUDIO_DOME.horizon)}), bot = vec3(${glsl(STUDIO_DOME.floor)});
          vec3 c = h > 0.0 ? mix(hor, top, pow(h, 0.6)) : mix(hor, bot, pow(-h, 0.5));
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
}

/**
 * Софтбокс: прямоугольник с плавным спадом яркости к краю (как рассеиватель с бортиком).
 * Складывается с куполом (аддитивно), поэтому края не дают тёмного контура.
 */
function softbox(
  s: THREE.Scene,
  w: number,
  h: number,
  power: number,
  pos: [number, number, number],
  tint: number,
): void {
  const color = new THREE.Color(tint).multiplyScalar(power);
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      uniforms: { uColor: { value: color } },
      vertexShader:
        'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying vec2 vUv;
        void main() {
          vec2 e = min(vUv, 1.0 - vUv);
          float k = smoothstep(0.0, 0.18, e.x) * smoothstep(0.0, 0.18, e.y);
          gl_FragColor = vec4(uColor * k, 1.0);
        }`,
    }),
  );
  m.position.set(...pos);
  m.lookAt(0, 0, 0);
  s.add(m);
}

/** Карта окружения, запечённая из студии; временная сцена и генератор освобождаются в любом случае. */
export function makeStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = buildStudio();
  const pmrem = new THREE.PMREMGenerator(renderer);
  try {
    return pmrem.fromScene(scene, 0.015).texture;
  } finally {
    pmrem.dispose();
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) (mesh.material as THREE.Material).dispose();
    });
  }
}
