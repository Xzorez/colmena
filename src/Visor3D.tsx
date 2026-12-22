import { tr, locale } from "./idioma";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

type Vista = "frente" | "derecha" | "atras" | "izquierda" | "arriba" | "abajo" | "inicio";

/** Where the camera goes for each preset, as a direction from the model's centre. */
const DIRS: Record<Vista, [number, number, number]> = {
  inicio: [1.6, 1.1, 1.9],
  frente: [0, 0, 1],
  derecha: [1, 0, 0],
  atras: [0, 0, -1],
  izquierda: [-1, 0, 0],
  arriba: [0, 1, 0.0001],
  abajo: [0, -1, 0.0001],
};

interface Ctl {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  radius: number;
  setWire: (on: boolean) => void;
}

/** Interactive view of a GLB given as a data URL: drag to turn, wheel to zoom, right-drag to pan.
 *  With `menu`, a small toolbar adds preset views, auto-rotation and a wireframe toggle. */
export default function Visor3D({ url, menu = false }: { url: string; menu?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const ctl = useRef<Ctl | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [spin, setSpin] = useState(true);
  const [wire, setWire] = useState(false);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    // PBR materials (metallic/roughness maps) look black without something to reflect.
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(3, 5, 4);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 1.5;
    controls.addEventListener("start", () => {
      controls.autoRotate = false;
      setSpin(false);
    });

    const size = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(size);
    ro.observe(el);
    size();

    let model: THREE.Object3D | null = null;
    fetch(url)
      .then((r) => r.arrayBuffer())
      .then((buf) => new GLTFLoader().parseAsync(buf, ""))
      .then((gltf) => {
        model = gltf.scene;
        const box = new THREE.Box3().setFromObject(model);
        const center = box.getCenter(new THREE.Vector3());
        const radius = box.getSize(new THREE.Vector3()).length() / 2 || 1;
        model.position.sub(center);
        scene.add(model);
        camera.position.set(radius * 1.6, radius * 1.1, radius * 1.9);
        camera.near = radius / 100;
        camera.far = radius * 50;
        camera.updateProjectionMatrix();
        controls.target.set(0, 0, 0);
        controls.minDistance = radius * 0.3;
        controls.maxDistance = radius * 8;
        controls.update();
        let tris = 0;
        const mats: THREE.Material[] = [];
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const g = m.geometry;
          tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
          (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => mats.push(x));
        });
        const sz = box.getSize(new THREE.Vector3());
        setInfo(tr("{0} triángulos · {1} × {2} × {3}", Math.round(tris).toLocaleString(locale()), sz.x.toFixed(2), sz.y.toFixed(2), sz.z.toFixed(2)));
        ctl.current = {
          camera,
          controls,
          radius,
          setWire: (on) => mats.forEach((x) => ((x as THREE.MeshStandardMaterial).wireframe = on)),
        };
      })
      .catch((e) => setError(String(e)));

    let frame = 0;
    const loop = () => {
      frame = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      ctl.current = null;
      cancelAnimationFrame(frame);
      ro.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        mats.forEach((mat) => {
          Object.values(mat).forEach((v) => v instanceof THREE.Texture && v.dispose());
          mat.dispose();
        });
      });
      scene.environment?.dispose();
      pmrem.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
  }, [url]);

  const look = (v: Vista) => {
    const c = ctl.current;
    if (!c) return;
    const d = new THREE.Vector3(...DIRS[v]).normalize();
    const dist = v === "inicio" ? c.radius * 2.7 : c.radius * 2.6;
    // A chosen view should stay put: stop the auto-rotation.
    c.controls.autoRotate = false;
    setSpin(false);
    c.controls.target.set(0, 0, 0);
    c.camera.position.copy(d.multiplyScalar(dist));
    c.controls.update();
  };
  const toggleSpin = () => {
    const c = ctl.current;
    if (!c) return;
    c.controls.autoRotate = !spin;
    setSpin(!spin);
  };
  const toggleWire = () => {
    ctl.current?.setWire(!wire);
    setWire(!wire);
  };

  return (
    <div className="visor3d" ref={host}>
      {error && <div className="error">{tr("No se pudo abrir el modelo:")} {error}</div>}
      {menu && !error && (
        <div className="visor3d-menu" onMouseDown={(e) => e.stopPropagation()}>
          <div className="visor3d-views">
            <button className="mini" onClick={() => look("frente")}>{tr("Frente")}</button>
            <button className="mini" onClick={() => look("derecha")}>{tr("Derecha")}</button>
            <button className="mini" onClick={() => look("atras")}>{tr("Atrás")}</button>
            <button className="mini" onClick={() => look("izquierda")}>{tr("Izquierda")}</button>
            <button className="mini" onClick={() => look("arriba")}>{tr("Arriba")}</button>
            <button className="mini" onClick={() => look("abajo")}>{tr("Abajo")}</button>
          </div>
          <div className="visor3d-views">
            <button className={"mini" + (spin ? " on" : "")} onClick={toggleSpin}>{tr("Girar solo")}</button>
            <button className={"mini" + (wire ? " on" : "")} onClick={toggleWire}>{tr("Malla")}</button>
            <button className="mini" onClick={() => look("inicio")}>{tr("Centrar")}</button>
          </div>
        </div>
      )}
      {menu && info && <div className="visor3d-info muted small">{info}</div>}
    </div>
  );
}
