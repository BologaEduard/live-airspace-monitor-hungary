// Procedural low-poly aircraft, written for this project (no downloaded models).
// Model space: +y forward (nose), +x right wing, +z up; units are metres of a typical airframe.
import * as THREE from 'three';

const SPECS = {
  narrowbody: { length: 38, radius: 2, span: 35, sweep: 9, engines: 2, engineX: [6.5], tail: 'low' },
  widebody: { length: 62, radius: 3, span: 60, sweep: 14, engines: 2, engineX: [10], tail: 'low' },
  regional: { length: 30, radius: 1.6, span: 26, sweep: 6, engines: 2, rearEngines: true, tail: 't' },
  business: { length: 20, radius: 1.1, span: 19, sweep: 6, engines: 2, rearEngines: true, tail: 't' },
  turboprop: { length: 27, radius: 1.5, span: 27, sweep: 1, engines: 2, engineX: [4.5], props: true, highWing: true, tail: 't' },
  light: { length: 8, radius: 0.6, span: 11, sweep: 0, engines: 1, noseProp: true, highWing: true, tail: 'low' },
  helicopter: { length: 13, radius: 1.3, helicopter: true },
  generic: { length: 38, radius: 2, span: 35, sweep: 9, engines: 2, engineX: [6.5], tail: 'low' },
};

function wing(span, root, tip, sweep, thickness) {
  // A swept, tapered half-wing outline extruded to a thin slab.
  const shape = new THREE.Shape();
  shape.moveTo(0, root / 2);
  shape.lineTo(span, root / 2 - sweep);
  shape.lineTo(span, root / 2 - sweep - tip);
  shape.lineTo(0, -root / 2);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geometry.translate(0, 0, -thickness / 2);
  return geometry;
}

/** A small airframe group for the given shape; materials are created per call. */
export function buildMesh(shape = 'generic') {
  const spec = SPECS[shape] ?? SPECS.generic;
  const body = new THREE.MeshStandardMaterial({ color: 0xe9eef2, roughness: 0.55, metalness: 0.15, flatShading: true });
  const accent = new THREE.MeshStandardMaterial({ color: 0x2f86b5, roughness: 0.5, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: 0x3a4a56, roughness: 0.6, flatShading: true });
  const group = new THREE.Group();
  const L = spec.length, R = spec.radius;

  const fuselage = new THREE.Mesh(new THREE.CapsuleGeometry(R, L - 2 * R, 4, 10), body);
  group.add(fuselage); // capsule axis is +y already

  if (spec.helicopter) {
    fuselage.scale.set(1.1, 0.45, 1.1);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.4, L * 0.6, 6), body);
    boom.position.set(0, -L * 0.45, 0.4); group.add(boom);
    const rotor = new THREE.Mesh(new THREE.CylinderGeometry(L * 0.55, L * 0.55, 0.08, 24), new THREE.MeshStandardMaterial({ color: 0x3a4a56, transparent: true, opacity: 0.35 }));
    rotor.rotation.x = Math.PI / 2; rotor.position.set(0, 0, R * 1.3); group.add(rotor);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.15, 1.2, 1.8), accent);
    fin.position.set(0, -L * 0.74, 1.1); group.add(fin);
    return group;
  }

  const root = L * 0.22, tip = root * 0.35, half = spec.span / 2;
  const wingZ = spec.highWing ? R * 0.9 : -R * 0.45;
  for (const side of [1, -1]) {
    const w = new THREE.Mesh(wing(half - R * 0.5, root, tip, spec.sweep, 0.5), body);
    w.position.set(side * R * 0.5, -L * 0.04, wingZ);
    if (side < 0) w.scale.x = -1;
    group.add(w);
    // Horizontal stabiliser; on a T-tail it sits on top of the fin.
    const stab = new THREE.Mesh(wing(half * 0.3, root * 0.45, root * 0.2, spec.sweep * 0.5, 0.3), body);
    stab.position.set(side * R * 0.3, -L * 0.43, spec.tail === 't' ? R + L * 0.13 : R * 0.2);
    if (side < 0) stab.scale.x = -1;
    group.add(stab);
    if (spec.rearEngines) {
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.45, R * 0.4, L * 0.14, 10), dark);
      pod.position.set(side * R * 1.45, -L * 0.3, R * 0.45); group.add(pod);
    } else if (spec.engineX) {
      for (const offset of spec.engineX) {
        const pod = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.5, R * 0.42, L * 0.13, 10), dark);
        pod.position.set(side * offset, L * 0.04, wingZ - R * 0.7); group.add(pod);
        if (spec.props) {
          const prop = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.4, R * 1.4, 0.05, 16), new THREE.MeshStandardMaterial({ color: 0x3a4a56, transparent: true, opacity: 0.3 }));
          prop.rotation.z = 0; prop.position.set(side * offset, L * 0.12, wingZ - R * 0.7); group.add(prop);
        }
      }
    }
  }
  if (spec.noseProp) {
    const prop = new THREE.Mesh(new THREE.CylinderGeometry(R * 2, R * 2, 0.04, 16), new THREE.MeshStandardMaterial({ color: 0x3a4a56, transparent: true, opacity: 0.35 }));
    prop.position.set(0, L / 2 + 0.1, 0); group.add(prop);
  }
  // Vertical fin with an accent colour, leaning back.
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0); finShape.lineTo(-L * 0.16, 0); finShape.lineTo(-L * 0.2, L * 0.15); finShape.lineTo(-L * 0.12, L * 0.15); finShape.closePath();
  const fin = new THREE.Mesh(new THREE.ExtrudeGeometry(finShape, { depth: 0.35, bevelEnabled: false }), accent);
  fin.rotation.set(Math.PI / 2, 0, Math.PI / 2);
  fin.position.set(-0.17, -L * 0.3, R * 0.6);
  group.add(fin);
  return group;
}
