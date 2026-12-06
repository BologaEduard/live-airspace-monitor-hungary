// Loaded only when the 3D model switch is on (dynamic import keeps three.js out of the main bundle).
import * as THREE from 'three';
import { MercatorCoordinate } from 'maplibre-gl';
import { buildMesh } from './aircraft-mesh.js';

const VISUAL_LENGTH_PX = 54; // drawn at a constant screen size so it reads at every zoom level

function lights(scene) {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-40, 60, 80); scene.add(sun);
}

function normalise(group) {
  // Scale the airframe to unit length and centre it.
  const box = new THREE.Box3().setFromObject(group);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  group.position.sub(centre);
  const holder = new THREE.Group(); holder.add(group);
  holder.scale.setScalar(1 / Math.max(size.x, size.y, size.z));
  return holder;
}

/** MapLibre custom layer that draws the selected aircraft at its altitude (×exaggeration). */
export function createAircraftLayer(exaggeration) {
  const scene = new THREE.Scene(); lights(scene);
  const camera = new THREE.Camera();
  let renderer = null, map = null, model = null, shape = null, pose = null;
  const layer = {
    id: 'aircraft-3d', type: 'custom', renderingMode: '3d',
    onAdd(target, gl) {
      map = target;
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
    },
    render(gl, options) {
      if (!model || !pose) return;
      const altitude = Number.isFinite(pose.altitude) ? pose.altitude * exaggeration : 0;
      const origin = MercatorCoordinate.fromLngLat([pose.lon, pose.lat], altitude);
      const metresPerPixel = (40075016.686 * Math.cos(pose.lat * Math.PI / 180)) / (512 * 2 ** map.getZoom());
      const scale = origin.meterInMercatorCoordinateUnits() * VISUAL_LENGTH_PX * metresPerPixel;
      // Mercator y grows southwards: flip it, then turn the nose (+y) to the true track.
      const heading = -THREE.MathUtils.degToRad(Number.isFinite(pose.track) ? pose.track : 0);
      const transform = new THREE.Matrix4()
        .makeTranslation(origin.x, origin.y, origin.z)
        .scale(new THREE.Vector3(scale, -scale, scale))
        .multiply(new THREE.Matrix4().makeRotationZ(heading));
      camera.projectionMatrix = new THREE.Matrix4().fromArray(options.defaultProjectionData.mainMatrix).multiply(transform);
      renderer.resetState();
      renderer.render(scene, camera);
      map.triggerRepaint();
    },
  };
  return {
    layer,
    show(next) {
      pose = next;
      if (next.shape !== shape) {
        if (model) scene.remove(model);
        shape = next.shape; model = normalise(buildMesh(shape)); scene.add(model);
      }
      map?.triggerRepaint();
    },
    hide() { pose = null; map?.triggerRepaint(); },
  };
}

/** Small rotating preview in the aircraft card. */
export function createPreview(canvas, reduceMotion) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  const scene = new THREE.Scene(); lights(scene);
  const camera = new THREE.PerspectiveCamera(30, 2, 0.01, 10);
  camera.up.set(0, 0, 1); camera.position.set(1.3, -1.6, 0.9); camera.lookAt(0, 0, 0);
  let model = null, shape = null, frame = null, angle = 0, heading = 0;
  const size = () => {
    const width = canvas.clientWidth || 300, height = canvas.clientHeight || 150;
    renderer.setSize(width, height, false); camera.aspect = width / height; camera.updateProjectionMatrix();
  };
  const draw = () => {
    if (model) model.rotation.z = reduceMotion() ? -THREE.MathUtils.degToRad(heading) : angle;
    renderer.render(scene, camera);
  };
  const loop = () => { angle += 0.006; draw(); frame = requestAnimationFrame(loop); };
  return {
    show(nextShape, track) {
      heading = Number.isFinite(track) ? track : 0;
      if (nextShape !== shape) {
        if (model) scene.remove(model);
        shape = nextShape; model = normalise(buildMesh(shape)); scene.add(model);
      }
      size();
      if (reduceMotion()) { cancelAnimationFrame(frame); frame = null; draw(); } else if (!frame) loop();
    },
    stop() { cancelAnimationFrame(frame); frame = null; },
  };
}
