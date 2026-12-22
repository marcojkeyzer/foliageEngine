import * as THREE from 'three';

export const PLAYER_MODES = Object.freeze({ FIRST: 'first', THIRD: 'third' });

/**
 * Drop-in low-poly character; origin is at the feet and forward is +Z.
 * All seven visible parts share one instanced draw call. Empty pivot nodes
 * retain the simple limb-animation API without adding renderable meshes.
 */
export function createPlayerCharacter({ color = 0x3f6f8f, accent = 0xd7b58a } = {}) {
  const group = new THREE.Group();
  group.name = 'drop-in-player-character';
  const geometry = new THREE.SphereGeometry(1, 12, 8);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.86, metalness: 0,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, 7);
  mesh.name = 'player-batched-parts';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  group.add(mesh);

  const leftArm = new THREE.Group();
  const rightArm = new THREE.Group();
  leftArm.position.set(-0.34, 1.38, 0);
  rightArm.position.set(0.34, 1.38, 0);
  const leftLeg = new THREE.Group();
  const rightLeg = new THREE.Group();
  leftLeg.position.set(-0.14, 0.78, 0);
  rightLeg.position.set(0.14, 0.78, 0);
  group.add(leftArm, rightArm, leftLeg, rightLeg);

  const bodyColor = new THREE.Color(color);
  const skinColor = new THREE.Color(accent);
  const darkColor = new THREE.Color(0x26313a);
  const descriptors = [
    { offset: [0, 1.12, 0], scale: [0.30, 0.46, 0.25], color: bodyColor },
    { offset: [0, 1.65, 0], scale: [0.20, 0.20, 0.20], color: skinColor },
    { offset: [0, 1.65, 0.19], scale: [0.04, 0.035, 0.05], color: skinColor },
    { offset: [0, -0.27, 0], scale: [0.075, 0.30, 0.075], color: bodyColor, pivot: leftArm },
    { offset: [0, -0.27, 0], scale: [0.075, 0.30, 0.075], color: bodyColor, pivot: rightArm },
    { offset: [0, -0.36, 0], scale: [0.09, 0.34, 0.09], color: darkColor, pivot: leftLeg },
    { offset: [0, -0.36, 0], scale: [0.09, 0.34, 0.09], color: darkColor, pivot: rightLeg },
  ];
  const dummy = new THREE.Object3D();
  const localMatrix = new THREE.Matrix4();
  const partMatrix = new THREE.Matrix4();
  const updatePose = () => {
    for (let index = 0; index < descriptors.length; index++) {
      const part = descriptors[index];
      dummy.position.fromArray(part.offset);
      dummy.scale.fromArray(part.scale);
      dummy.quaternion.identity();
      dummy.updateMatrix();
      localMatrix.copy(dummy.matrix);
      if (part.pivot) {
        part.pivot.updateMatrix();
        partMatrix.multiplyMatrices(part.pivot.matrix, localMatrix);
      } else {
        partMatrix.copy(localMatrix);
      }
      mesh.setMatrixAt(index, partMatrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };

  descriptors.forEach((part, index) => mesh.setColorAt(index, part.color));
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  group.userData.parts = { leftArm, rightArm, leftLeg, rightLeg };
  group.userData.updatePose = updatePose;
  group.userData.height = 1.85;
  updatePose();
  return group;
}

const movedKeys = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space',
  'ShiftLeft', 'ShiftRight',
]);

/**
 * First/third-person character controller with pointer-lock mouse look.
 * Terrain is injected through getHeight(x, z), so the module also works on a
 * flat test surface and does not import the terrain implementation.
 */
export class PlayerController {
  constructor(camera, domElement, {
    scene = null,
    terrain = null,
    character = null,
    orbitControls = null,
    lookControls = null,
    flyControls = null,
    mode = PLAYER_MODES.FIRST,
    moveSpeed = 5.2,
    sprintMultiplier = 1.85,
    jumpSpeed = 7.2,
    eyeHeight = 1.68,
    thirdPersonDistance = 4.6,
    mouseSensitivity = 0.0022,
    onModeChange = null,
    onEnabledChange = null,
  } = {}) {
    this.camera = camera;
    this.domElement = domElement;
    this.terrain = terrain;
    this.orbitControls = orbitControls;
    this.lookControls = lookControls;
    this.flyControls = flyControls;
    this.character = character || createPlayerCharacter();
    this.character.visible = false;
    scene?.add(this.character);
    this.mode = mode === PLAYER_MODES.THIRD ? PLAYER_MODES.THIRD : PLAYER_MODES.FIRST;
    this.moveSpeed = moveSpeed;
    this.sprintMultiplier = sprintMultiplier;
    this.jumpSpeed = jumpSpeed;
    this.eyeHeight = eyeHeight;
    this.thirdPersonDistance = thirdPersonDistance;
    this.mouseSensitivity = mouseSensitivity;
    this.onModeChange = onModeChange;
    this.onEnabledChange = onEnabledChange;
    this.enabled = false;
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.onGround = true;
    this.keys = new Set();
    this.dragging = false;
    this.jumpQueued = false;
    this.walkPhase = 0;
    this.previousFlyEnabled = flyControls?.enabled ?? true;
    this._direction = new THREE.Vector3();
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._wish = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._desiredCamera = new THREE.Vector3();
    this._lookTarget = new THREE.Vector3();
    this._thirdPersonTargetOffset = new THREE.Vector3(0, 1.35, 0);

    this._onKeyDown = (event) => {
      if (event.target?.closest?.('.lil-gui, input, textarea, select')) return;
      if (!this.enabled) return;
      if (event.code === 'KeyV') {
        this.setMode(this.mode === PLAYER_MODES.FIRST ? PLAYER_MODES.THIRD : PLAYER_MODES.FIRST);
        event.preventDefault();
        return;
      }
      if (!movedKeys.has(event.code)) return;
      this.keys.add(event.code);
      if (event.code === 'Space' && !event.repeat) this.jumpQueued = true;
      event.preventDefault();
    };
    this._onKeyUp = (event) => {
      this.keys.delete(event.code);
      if (this.enabled && movedKeys.has(event.code)) event.preventDefault();
    };
    this._onBlur = () => { this.keys.clear(); this.dragging = false; };
    this._onPointerDown = (event) => {
      if (!this.enabled || event.button !== 0) return;
      this.dragging = true;
      this.domElement.setPointerCapture?.(event.pointerId);
      const lock = this.domElement.requestPointerLock?.();
      lock?.catch?.(() => {});
      event.preventDefault();
    };
    this._onPointerMove = (event) => {
      if (!this.enabled) return;
      const locked = this.domElement.ownerDocument?.pointerLockElement === this.domElement;
      if (!locked && !this.dragging) return;
      const dx = locked ? event.movementX : event.movementX || 0;
      const dy = locked ? event.movementY : event.movementY || 0;
      this.yaw -= dx * this.mouseSensitivity;
      this.pitch = THREE.MathUtils.clamp(
        this.pitch - dy * this.mouseSensitivity, -1.35, 1.35,
      );
    };
    this._onPointerUp = (event) => {
      this.dragging = false;
      if (this.domElement.hasPointerCapture?.(event.pointerId)) {
        this.domElement.releasePointerCapture?.(event.pointerId);
      }
    };

    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp, { passive: false });
    window.addEventListener('blur', this._onBlur);
    domElement.addEventListener('pointerdown', this._onPointerDown);
    domElement.addEventListener('pointermove', this._onPointerMove);
    domElement.addEventListener('pointerup', this._onPointerUp);
    domElement.addEventListener('pointercancel', this._onPointerUp);
  }

  groundHeight(x, z) {
    return this.terrain?.getHeight?.(x, z) ?? this.terrain?.sampleHeight?.(x, z) ?? 0;
  }

  setMode(mode) {
    if (!Object.values(PLAYER_MODES).includes(mode) || mode === this.mode) return;
    this.mode = mode;
    this.character.visible = this.enabled && mode === PLAYER_MODES.THIRD;
    this.onModeChange?.(mode);
  }

  setEnabled(enabled) {
    const next = !!enabled;
    if (next === this.enabled) return;
    this.enabled = next;
    this.keys.clear();
    this.dragging = false;
    if (next) {
      this.previousFlyEnabled = this.flyControls?.enabled ?? true;
      this.lookControls?.setEnabled(false);
      this.flyControls?.setEnabled(false);
      if (this.orbitControls) {
        this.orbitControls.autoRotate = false;
        this.orbitControls.enabled = false;
      }
      const direction = this.camera.getWorldDirection(this._direction);
      this.yaw = Math.atan2(direction.x, direction.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
      this.position.set(this.camera.position.x, 0, this.camera.position.z);
      this.position.y = this.groundHeight(this.position.x, this.position.z);
      this.velocity.set(0, 0, 0);
      this.onGround = true;
    } else {
      this.character.visible = false;
      this.lookControls?.setEnabled(true);
      if (this.orbitControls) this.orbitControls.enabled = true;
      this.flyControls?.setEnabled(this.previousFlyEnabled);
      const direction = this.camera.getWorldDirection(this._direction);
      this.orbitControls?.target.copy(this.camera.position).addScaledVector(direction, 10);
      if (this.domElement.ownerDocument?.pointerLockElement === this.domElement) {
        this.domElement.ownerDocument.exitPointerLock?.();
      }
    }
    this.character.visible = next && this.mode === PLAYER_MODES.THIRD;
    this.onEnabledChange?.(next);
    this.update(0);
  }

  update(dt) {
    if (!this.enabled) return;
    const step = Math.min(Math.max(0, dt), 0.05);
    const forwardInput = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const rightInput = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    this._forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this._right.crossVectors(this._forward, this.camera.up).normalize();
    this._wish.set(0, 0, 0)
      .addScaledVector(this._forward, forwardInput)
      .addScaledVector(this._right, rightInput);
    if (this._wish.lengthSq() > 1) this._wish.normalize();
    const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const speed = this.moveSpeed * (sprint ? this.sprintMultiplier : 1);
    const response = 1 - Math.exp(-14 * step);
    this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, this._wish.x * speed, response);
    this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, this._wish.z * speed, response);

    if (this.jumpQueued && this.onGround) {
      this.velocity.y = this.jumpSpeed;
      this.onGround = false;
    }
    this.jumpQueued = false;
    this.velocity.y -= 22 * step;
    this.position.addScaledVector(this.velocity, step);
    const ground = this.groundHeight(this.position.x, this.position.z);
    if (this.position.y <= ground) {
      this.position.y = ground;
      this.velocity.y = 0;
      this.onGround = true;
    } else {
      this.onGround = false;
    }

    const horizontalSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    this.walkPhase += step * horizontalSpeed * 2.2;
    const swing = this.onGround ? Math.sin(this.walkPhase) * Math.min(0.65, horizontalSpeed * 0.11) : 0;
    const parts = this.character.userData.parts;
    if (parts) {
      parts.leftArm.rotation.x = swing;
      parts.rightArm.rotation.x = -swing;
      parts.leftLeg.rotation.x = -swing;
      parts.rightLeg.rotation.x = swing;
    }
    this.character.userData.updatePose?.();
    this.character.position.copy(this.position);
    this.character.rotation.y = this.yaw;

    const cosPitch = Math.cos(this.pitch);
    this._direction.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      Math.cos(this.yaw) * cosPitch,
    ).normalize();
    if (this.mode === PLAYER_MODES.FIRST) {
      this.camera.position.copy(this.position);
      this.camera.position.y += this.eyeHeight;
      this._lookTarget.copy(this.camera.position).add(this._direction);
      this.camera.lookAt(this._lookTarget);
    } else {
      this._target.copy(this.position).add(this._thirdPersonTargetOffset);
      this._desiredCamera.copy(this._target).addScaledVector(this._direction, -this.thirdPersonDistance);
      const cameraGround = this.groundHeight(this._desiredCamera.x, this._desiredCamera.z) + 0.35;
      this._desiredCamera.y = Math.max(this._desiredCamera.y, cameraGround);
      const smoothing = step > 0 ? 1 - Math.exp(-20 * step) : 1;
      this.camera.position.lerp(this._desiredCamera, smoothing);
      this.camera.lookAt(this._target);
    }
    this.camera.updateMatrixWorld();
    if (this.orbitControls) {
      this.orbitControls.target.copy(this.camera.position).addScaledVector(this._direction, 10);
    }
  }

  getState() {
    return {
      enabled: this.enabled,
      mode: this.mode,
      position: this.position.toArray(),
      yaw: this.yaw,
      pitch: this.pitch,
    };
  }

  dispose() {
    this.setEnabled(false);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    this.domElement.removeEventListener('pointerdown', this._onPointerDown);
    this.domElement.removeEventListener('pointermove', this._onPointerMove);
    this.domElement.removeEventListener('pointerup', this._onPointerUp);
    this.domElement.removeEventListener('pointercancel', this._onPointerUp);
    this.character.removeFromParent();
    const geometries = new Set();
    const materials = new Set();
    this.character.traverse((child) => {
      if (child.geometry) geometries.add(child.geometry);
      if (child.material) materials.add(child.material);
    });
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((material) => material.dispose());
  }
}
