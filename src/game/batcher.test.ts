import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { batchStaticMeshes, makeBatchKey } from './batcher';

test('makeBatchKey distinguishes geometry, material, shadow flags, renderOrder, and frustumCulled', () => {
  const base = {
    geometryUuid: 'g1',
    materialUuid: 'm1',
    castShadow: true,
    receiveShadow: true,
    renderOrder: 0,
    frustumCulled: true,
  };
  const keyBase = makeBatchKey(base);
  assert.notEqual(keyBase, makeBatchKey({ ...base, geometryUuid: 'g2' }));
  assert.notEqual(keyBase, makeBatchKey({ ...base, materialUuid: 'm2' }));
  assert.notEqual(keyBase, makeBatchKey({ ...base, castShadow: false }));
  assert.notEqual(keyBase, makeBatchKey({ ...base, receiveShadow: false }));
  assert.notEqual(keyBase, makeBatchKey({ ...base, renderOrder: 2 }));
  assert.notEqual(keyBase, makeBatchKey({ ...base, frustumCulled: false }));
});

test('batchStaticMeshes merges repeated meshes across nested groups and preserves exact transforms', () => {
  const root = new THREE.Group();
  root.position.set(10, 5, -20);

  const geo = new THREE.BoxGeometry(1, 2, 3);
  const matA = new THREE.MeshBasicMaterial();
  const matB = new THREE.MeshBasicMaterial();

  const expectedPositions: THREE.Vector3[] = [];
  for (let i = 0; i < 6; i++) {
    const parent = new THREE.Group();
    parent.position.set(i * 4, 0, -i * 3);
    parent.rotation.y = Math.PI * 0.5;
    const mesh = new THREE.Mesh(geo, matA);
    mesh.position.set(1, 2, 0.5);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    root.add(parent);

    root.updateMatrixWorld(true);
    const wp = new THREE.Vector3();
    mesh.getWorldPosition(wp);
    expectedPositions.push(wp);
  }

  // Separate shadow flag should stay in its own bucket (and singletons should remain unbatched)
  const noShadowMesh = new THREE.Mesh(geo, matA);
  noShadowMesh.castShadow = false;
  noShadowMesh.receiveShadow = true;
  root.add(noShadowMesh);

  // Excluded noBatch & disposeGeo meshes must remain untouched
  const noBatchMesh = new THREE.Mesh(geo, matA);
  noBatchMesh.castShadow = true;
  noBatchMesh.receiveShadow = true;
  noBatchMesh.userData = { noBatch: true };
  root.add(noBatchMesh);

  const disposeGeoMesh = new THREE.Mesh(geo, matA);
  disposeGeoMesh.castShadow = true;
  disposeGeoMesh.receiveShadow = true;
  disposeGeoMesh.userData = { disposeGeo: true };
  root.add(disposeGeoMesh);

  // Single mesh with matB should stay unbatched
  const singleB = new THREE.Mesh(geo, matB);
  root.add(singleB);

  const res = batchStaticMeshes(root);
  assert.equal(res.batchedMeshCount, 6);
  assert.equal(res.instancedMeshCount, 1);
  assert.equal(res.drawCallsSaved, 5);

  const inst = root.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
  assert.ok(inst, 'Expected an InstancedMesh in root');
  assert.equal(inst.count, 6);
  assert.equal(inst.castShadow, true);
  assert.equal(inst.receiveShadow, true);

  // Verify every instance world position matches original nested mesh
  root.updateMatrixWorld(true);
  const actualMat = new THREE.Matrix4();
  const worldMat = new THREE.Matrix4();
  const actualPos = new THREE.Vector3();
  const actualPositions: THREE.Vector3[] = [];
  for (let i = 0; i < inst.count; i++) {
    inst.getMatrixAt(i, actualMat);
    worldMat.multiplyMatrices(inst.matrixWorld, actualMat);
    actualPos.setFromMatrixPosition(worldMat);
    actualPositions.push(actualPos.clone());
  }

  for (const exp of expectedPositions) {
    assert.ok(
      actualPositions.some((p) => p.distanceTo(exp) < 1e-4),
      `Missing preserved transform ${exp.toArray().join(',')}`
    );
  }

  // Empty parent Groups should be pruned
  const remainingGroups = root.children.filter((c) => c instanceof THREE.Group);
  assert.equal(remainingGroups.length, 0);

  // Excluded meshes and singletons stay attached
  assert.ok(root.children.includes(noShadowMesh));
  assert.ok(root.children.includes(noBatchMesh));
  assert.ok(root.children.includes(disposeGeoMesh));
  assert.ok(root.children.includes(singleB));

  // Verify Box3.setFromObject encloses all instanced positions
  const box = new THREE.Box3().setFromObject(root);
  for (const exp of expectedPositions) {
    assert.ok(box.containsPoint(exp), `Bounding box should contain ${exp.toArray().join(',')}`);
  }

  geo.dispose();
  matA.dispose();
  matB.dispose();
  inst.dispose();
});
