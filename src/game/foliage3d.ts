import * as THREE from 'three';

function hash1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

interface MeshAccumulator {
  positions: number[];
  colors: number[];
  indices: number[];
}

function appendIndexedTriangles(
  acc: MeshAccumulator,
  verts: ReadonlyArray<number>,
  cols: ReadonlyArray<number>,
  tris: ReadonlyArray<number>
): void {
  const base = acc.positions.length / 3;
  for (let i = 0; i < verts.length; i++) acc.positions.push(verts[i]);
  for (let i = 0; i < cols.length; i++) acc.colors.push(cols[i]);
  for (let i = 0; i < tris.length; i++) acc.indices.push(base + tris[i]);
}

function appendBufferGeo(
  acc: MeshAccumulator,
  geo: THREE.BufferGeometry,
  colorFn: (x: number, y: number, z: number) => THREE.Color
): void {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  const pos = nonIdx.attributes.position as THREE.BufferAttribute;
  const base = acc.positions.length / 3;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const c = colorFn(x, y, z);
    acc.positions.push(x, y, z);
    acc.colors.push(c.r, c.g, c.b);
    acc.indices.push(base + i);
  }
  if (nonIdx !== geo) nonIdx.dispose();
  geo.dispose();
}

/**
 * Builds a sculpted 3D drooping, feathered palm frond:
 * tapered arched V-shaped central midrib spine + 18 pairs of individual angled, folded,
 * gently drooping 3D leaflet blades with baked base-to-tip vertex color shading.
 * Pivot sits at (0, 0, 0), extending outward along +Z (length ≈ 5.4m).
 */
export function buildSculpted3DPalmFrondGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { positions: [], colors: [], indices: [] };
  const length = 5.4;
  const midribSegs = 12;

  const spinePoint = (t: number) => ({
    y: Math.sin(t * Math.PI * 0.86) * 0.88 - t * t * 2.15,
    z: t * length,
  });
  const spineTangentY = (t: number) => {
    const a = spinePoint(Math.max(0, t - 0.02));
    const b = spinePoint(Math.min(1, t + 0.02));
    const dy = b.y - a.y;
    const dz = Math.max(0.0001, b.z - a.z);
    return dy / dz;
  };

  const cStemBase = new THREE.Color('#4d6b24');
  const cStemTip = new THREE.Color('#6c9430');
  const cLeafInner = new THREE.Color('#254f1a');
  const cLeafMid = new THREE.Color('#4d8e2c');
  const cLeafTip = new THREE.Color('#7db844');
  const cTmp = new THREE.Color();

  // 1. Arched tapered 3D V-shaped central midrib spine
  const spineBaseVerts: number[] = [];
  const spineCols: number[] = [];
  const spineTris: number[] = [];
  for (let i = 0; i <= midribSegs; i++) {
    const t = i / midribSegs;
    const p = spinePoint(t);
    const halfW = 0.085 * (1 - t * 0.82) + 0.012;
    const ridgeH = 0.075 * (1 - t * 0.8) + 0.01;
    // Triangular cross-section: left edge, top crest, right edge
    spineBaseVerts.push(-halfW, p.y, p.z, 0, p.y + ridgeH, p.z, halfW, p.y, p.z);
    cTmp.copy(cStemBase).lerp(cStemTip, t);
    for (let k = 0; k < 3; k++) spineCols.push(cTmp.r, cTmp.g, cTmp.b);
    if (i < midribSegs) {
      const a = i * 3;
      const b = a + 3;
      spineTris.push(
        a + 0, b + 0, a + 1, a + 1, b + 0, b + 1,
        a + 1, b + 1, a + 2, a + 2, b + 1, b + 2,
        a + 0, a + 2, b + 0, b + 0, a + 2, b + 2
      );
    }
  }
  appendIndexedTriangles(acc, spineBaseVerts, spineCols, spineTris);

  // 2. 18 pairs of individually sculpted, V-folded, drooping 3D leaflet blades
  const pairs = 18;
  for (let i = 0; i < pairs; i++) {
    const t = 0.1 + (i / (pairs - 1)) * 0.86;
    const root = spinePoint(t);
    const slope = spineTangentY(t);
    // Longer leaflets across middle arch, gracefully tapered toward stem base and tip
    const envelope = Math.sin(Math.pow((t - 0.05) / 0.96, 0.72) * Math.PI);
    const bladeLen = 0.42 + envelope * 1.18;
    const bladeWidth = 0.095 + envelope * 0.065;
    const forwardSweep = 0.34 + t * 0.56;

    for (const side of [-1, 1]) {
      const j = hash1(i * 13.7 + side * 4.1);
      const len = bladeLen * (0.9 + j * 0.18);
      const lift = (0.18 - t * 0.24) + (j - 0.5) * 0.06;
      const droop = 0.38 + t * 0.42 + j * 0.14;

      // 3-station curved blade (base -> arched mid crest -> pointed drooping tip)
      const rootZ = root.z;
      const rootY = root.y + 0.02;
      const rootX = side * (0.04 * (1 - t * 0.6));

      const midX = side * (len * 0.52);
      const midY = rootY + lift * len * 0.5 + slope * 0.08;
      const midZ = rootZ + forwardSweep * len * 0.34;

      const tipX = side * (len * 0.96);
      const tipY = midY - droop * len * 0.55;
      const tipZ = rootZ + forwardSweep * len * 0.82;

      // Slight V-fold along midrib centerline for volumetric 3D sunlight catch
      const verts = [
        rootX, rootY, rootZ - bladeWidth * 0.36,
        rootX, rootY + 0.015, rootZ + bladeWidth * 0.36,
        midX, midY - 0.028, midZ - bladeWidth * 0.54,
        midX, midY + 0.042, midZ,
        midX, midY - 0.028, midZ + bladeWidth * 0.54,
        tipX, tipY, tipZ,
      ];
      cTmp.copy(cLeafInner).lerp(cLeafMid, 0.28 + j * 0.18);
      const r0 = cTmp.r, g0 = cTmp.g, b0 = cTmp.b;
      cTmp.copy(cLeafMid).lerp(cLeafTip, 0.32 + t * 0.35);
      const r1 = cTmp.r, g1 = cTmp.g, b1 = cTmp.b;
      cTmp.copy(cLeafTip).multiplyScalar(0.95 + j * 0.12);
      const r2 = cTmp.r, g2 = cTmp.g, b2 = cTmp.b;

      const cols = [
        r0, g0, b0,
        r0, g0, b0,
        r1 * 0.88, g1 * 0.9, b1 * 0.88,
        r1, g1, b1,
        r1 * 0.88, g1 * 0.9, b1 * 0.88,
        r2, g2, b2,
      ];
      const tris = [
        0, 2, 3,
        0, 3, 1,
        1, 3, 4,
        2, 5, 3,
        3, 5, 4,
      ];
      appendIndexedTriangles(acc, verts, cols, tris);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
  geo.setIndex(acc.indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a bushy, volumetric 3D multi-stem shrub cluster (curved woody stems + organic
 * layered faceted foliage clump lobes with baked core-to-tip ambient occlusion vertex colors).
 * Roots extend slightly below y=0 so shrubs stay firmly anchored on sloped terrain.
 */
export function buildVolumetric3DShrubGeo(variant: 'desert' | 'oasis'): THREE.BufferGeometry {
  const acc: MeshAccumulator = { positions: [], colors: [], indices: [] };
  const isOasis = variant === 'oasis';
  const branchCount = isOasis ? 6 : 5;
  const stemColor = new THREE.Color(isOasis ? '#4a3d28' : '#63533a');
  const innerLeaf = new THREE.Color(isOasis ? '#154720' : '#3c4923');
  const midLeaf = new THREE.Color(isOasis ? '#267836' : '#5e7037');
  const outerLeaf = new THREE.Color(isOasis ? '#47a64d' : '#859657');
  const baseRadius = isOasis ? 1.55 : 0.98;
  const baseHeight = isOasis ? 1.95 : 1.08;
  const tmpColor = new THREE.Color();

  // 1. Multi-stem tapered woody branches radiating upward from rooted crown
  for (let b = 0; b < branchCount; b++) {
    const ang = (b / branchCount) * Math.PI * 2 + (hash1(b * 7.3) - 0.5) * 0.45;
    const reach = baseRadius * (0.45 + hash1(b * 11.9) * 0.25);
    const stemH = baseHeight * (0.55 + hash1(b * 5.7) * 0.28);
    const rBot = isOasis ? 0.085 : 0.055;
    const rTop = rBot * 0.42;
    const cyl = new THREE.CylinderGeometry(rTop, rBot, stemH, 5, 1);
    cyl.translate(0, stemH * 0.5 - 0.16, 0);
    const tilt = 0.38 + hash1(b * 3.1) * 0.28;
    cyl.rotateZ(tilt);
    cyl.rotateY(ang);
    appendBufferGeo(acc, cyl, () => stemColor);

    // 2. Layered organic displaced leaf-clump lobes clustered around each branch tip
    const tipX = Math.cos(ang) * reach * 0.72;
    const tipZ = -Math.sin(ang) * reach * 0.72;
    const tipY = stemH * 0.78;
    const lobeCount = 2;
    for (let l = 0; l < lobeCount; l++) {
      const seed = b * 19.3 + l * 7.1 + (isOasis ? 5.0 : 0.0);
      const lobeR = baseRadius * (l === 0 ? 0.46 : 0.35) * (0.86 + hash1(seed) * 0.28);
      const lobe = new THREE.IcosahedronGeometry(lobeR, 1);
      const lPos = lobe.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < lPos.count; i++) {
        let vx = lPos.getX(i);
        let vy = lPos.getY(i);
        let vz = lPos.getZ(i);
        // Organic lumpy botanical breakup so clumps look bushy instead of spherical
        const bump =
          0.78 +
          0.32 * Math.sin(vx * 5.2 + vy * 3.8 + seed) * Math.cos(vz * 4.9 - seed * 0.7) +
          0.14 * Math.sin(vy * 8.4 - vx * 6.1 + seed * 1.3);
        vx *= bump * 1.18;
        vy *= bump * 0.82;
        vz *= bump * 1.14;
        lPos.setXYZ(i, vx, vy, vz);
      }
      const offAng = ang + (l === 0 ? 0.2 : -0.55);
      const ox = tipX + Math.cos(offAng) * (l === 0 ? 0.14 : lobeR * 0.68);
      const oy = tipY + (l === 0 ? 0.12 : lobeR * 0.42);
      const oz = tipZ + Math.sin(offAng) * (l === 0 ? 0.14 : lobeR * 0.68);
      lobe.translate(ox, oy, oz);
      appendBufferGeo(acc, lobe, (x, y, z) => {
        // Baked radial & height ambient occlusion: deep shadow inside core, warm sunlit crown tips
        const normH = Math.max(0, Math.min(1, y / (baseHeight * 1.15)));
        const radial = Math.min(1, Math.hypot(x, z) / (baseRadius * 1.05));
        const sunAO = normH * 0.68 + radial * 0.32;
        if (sunAO < 0.48) {
          return tmpColor.copy(innerLeaf).lerp(midLeaf, sunAO / 0.48);
        }
        return tmpColor.copy(midLeaf).lerp(outerLeaf, (sunAO - 0.48) / 0.52);
      });
    }
  }

  // Central crown foliage mass to give full lush silhouette from every driving angle
  const coreR = baseRadius * 0.58;
  const coreGeo = new THREE.IcosahedronGeometry(coreR, 1);
  const cPos = coreGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < cPos.count; i++) {
    let vx = cPos.getX(i);
    let vy = cPos.getY(i);
    let vz = cPos.getZ(i);
    const bump = 0.8 + 0.28 * Math.cos(vx * 4.5 + vz * 4.1) * Math.sin(vy * 5.2 + 1.4);
    cPos.setXYZ(i, vx * bump * 1.24, vy * bump * 0.84, vz * bump * 1.22);
  }
  coreGeo.translate(0, baseHeight * 0.72, 0);
  appendBufferGeo(acc, coreGeo, (x, y, z) => {
    const normH = Math.max(0, Math.min(1, y / (baseHeight * 1.2)));
    const radial = Math.min(1, Math.hypot(x, z) / (baseRadius * 0.85));
    const sunAO = normH * 0.72 + radial * 0.28;
    return tmpColor.copy(innerLeaf).lerp(outerLeaf, sunAO);
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
  geo.setIndex(acc.indices);
  geo.computeVertexNormals();
  return geo;
}
