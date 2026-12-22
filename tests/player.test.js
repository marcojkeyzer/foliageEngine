import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  PlayerController, PLAYER_MODES, createPlayerCharacter,
} from '../src/player/PlayerController.js';

function eventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, callback) { listeners.set(type, callback); },
    removeEventListener(type) { listeners.delete(type); },
  };
}

test('drop-in character has animatable limbs and a feet-origin', () => {
  const character = createPlayerCharacter();
  assert.equal(character.name, 'drop-in-player-character');
  assert.equal(character.position.y, 0);
  assert.ok(character.userData.parts.leftArm);
  assert.ok(character.userData.parts.rightLeg);
  let renderableMeshes = 0;
  character.traverse((child) => { if (child.isMesh) renderableMeshes++; });
  assert.equal(renderableMeshes, 1, 'all visible parts share one draw call');
  const mesh = character.getObjectByName('player-batched-parts');
  const beforePose = mesh.instanceMatrix.array.slice();
  character.userData.parts.leftArm.rotation.x = 0.5;
  character.userData.updatePose();
  assert.notDeepEqual(mesh.instanceMatrix.array, beforePose);
  const geometries = new Set();
  const materials = new Set();
  character.traverse((child) => {
    if (child.geometry) geometries.add(child.geometry);
    if (child.material) materials.add(child.material);
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
});

test('player controller moves on injected terrain and switches both cameras', () => {
  const previousWindow = globalThis.window;
  const windowTarget = eventTarget();
  globalThis.window = windowTarget;
  const domElement = {
    ...eventTarget(),
    ownerDocument: { pointerLockElement: null, exitPointerLock() {} },
  };
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 5, 0);
  camera.lookAt(0, 5, -1);
  camera.updateMatrixWorld();
  const orbitControls = { enabled: true, autoRotate: false, target: new THREE.Vector3() };
  let lookEnabled = true;
  let flyEnabled = true;
  const lookControls = { setEnabled(value) { lookEnabled = value; } };
  const flyControls = {
    enabled: true,
    setEnabled(value) { this.enabled = value; flyEnabled = value; },
  };
  const controller = new PlayerController(camera, domElement, {
    terrain: { getHeight: () => 2 },
    orbitControls,
    lookControls,
    flyControls,
    mode: PLAYER_MODES.FIRST,
  });
  try {
    controller.setEnabled(true);
    assert.equal(controller.enabled, true);
    assert.equal(orbitControls.enabled, false);
    assert.equal(lookEnabled, false);
    assert.equal(flyEnabled, false);
    assert.equal(controller.position.y, 2);
    assert.equal(controller.character.visible, false);
    const yawBeforeMouse = controller.yaw;
    domElement.listeners.get('pointerdown')({
      button: 0, pointerId: 1, preventDefault() {},
    });
    domElement.listeners.get('pointermove')({ movementX: 80, movementY: 20 });
    domElement.listeners.get('pointerup')({ pointerId: 1 });
    assert.notEqual(controller.yaw, yawBeforeMouse);
    controller.setMode(PLAYER_MODES.THIRD);
    assert.equal(controller.character.visible, true);
    const before = controller.position.clone();
    controller.keys.add('KeyW');
    controller.update(0.05);
    assert.ok(controller.position.distanceTo(before) > 0);
    assert.equal(controller.position.y, 2);
    assert.ok(camera.position.distanceTo(controller.position) > 2);
    controller.setMode(PLAYER_MODES.FIRST);
    controller.update(0);
    assert.equal(controller.character.visible, false);
    assert.ok(Math.abs(camera.position.y - (controller.position.y + controller.eyeHeight)) < 1e-8);
    controller.setEnabled(false);
    assert.equal(orbitControls.enabled, true);
    assert.equal(lookEnabled, true);
    assert.equal(flyEnabled, true);
  } finally {
    controller.dispose();
    globalThis.window = previousWindow;
  }
});
