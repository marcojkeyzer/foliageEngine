import * as THREE from 'three';

/* Orbit-centre and fixed-position free-look modes. Orbit mode delegates to
   OrbitControls (including autoRotate); look mode rotates only the camera. */
export class LookControls {
  constructor(camera, controls, domElement, { center = new THREE.Vector3(0, 5, 0), onModeChange = null } = {}) {
    this.camera = camera;
    this.controls = controls;
    this.domElement = domElement;
    this.center = center.clone();
    this.onModeChange = onModeChange;
    this.mode = 'orbit';
    this.enabled = true;
    this.yaw = 0;
    this.pitch = 0;
    this.dragging = false;
    this.pointerId = null;
    this.lastX = 0;
    this.lastY = 0;
    this._direction = new THREE.Vector3();
    this._lookTarget = new THREE.Vector3();

    this._onPointerDown = (event) => {
      if (!this.enabled || this.mode !== 'look' || event.button !== 0) return;
      this.dragging = true;
      this.pointerId = event.pointerId;
      this.lastX = event.clientX;
      this.lastY = event.clientY;
      this.domElement.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    this._onPointerMove = (event) => {
      if (!this.enabled || !this.dragging || event.pointerId !== this.pointerId) return;
      const dx = event.clientX - this.lastX;
      const dy = event.clientY - this.lastY;
      this.lastX = event.clientX;
      this.lastY = event.clientY;
      this.yaw -= dx * 0.003;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.003, -1.55, 1.55);
      this._applyLook();
      event.preventDefault();
    };
    this._onPointerUp = (event) => {
      if (event.pointerId !== this.pointerId) return;
      this.dragging = false;
      this.pointerId = null;
      if (this.domElement.hasPointerCapture(event.pointerId)) {
        this.domElement.releasePointerCapture(event.pointerId);
      }
    };
    this._onKeyDown = (event) => {
      if (!this.enabled || event.code !== 'KeyC' || event.target?.closest?.('.lil-gui, input, textarea, select')) return;
      this.setMode(this.mode === 'orbit' ? 'look' : 'orbit');
      event.preventDefault();
    };

    domElement.addEventListener('pointerdown', this._onPointerDown);
    domElement.addEventListener('pointermove', this._onPointerMove);
    domElement.addEventListener('pointerup', this._onPointerUp);
    domElement.addEventListener('pointercancel', this._onPointerUp);
    window.addEventListener('keydown', this._onKeyDown);
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (!this.enabled) {
      this.dragging = false;
      if (this.pointerId !== null && this.domElement.hasPointerCapture(this.pointerId)) {
        this.domElement.releasePointerCapture(this.pointerId);
      }
      this.pointerId = null;
    }
  }

  setMode(mode) {
    if (mode !== 'orbit' && mode !== 'look') return;
    if (mode === this.mode) return;
    this.mode = mode;
    this.dragging = false;
    if (mode === 'look') {
      const direction = this.camera.getWorldDirection(this._direction);
      this.yaw = Math.atan2(direction.x, direction.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
      this.controls.enabled = false;
      this.controls.autoRotate = false;
      this.domElement.style.cursor = 'crosshair';
      this._applyLook();
    } else {
      this.controls.enabled = true;
      this.controls.target.copy(this.center);
      this.controls.update();
      this.domElement.style.cursor = '';
    }
    this.onModeChange?.(mode);
  }

  setCenter(center) {
    this.center.copy(center);
    if (this.mode === 'orbit') {
      this.controls.target.copy(this.center);
      this.controls.update();
    }
  }

  _applyLook() {
    const cosPitch = Math.cos(this.pitch);
    this._direction.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      Math.cos(this.yaw) * cosPitch
    ).normalize();
    this._lookTarget.copy(this.camera.position).add(this._direction);
    this.camera.lookAt(this._lookTarget);
    this.controls.target.copy(this.camera.position).addScaledVector(this._direction, 10);
  }

  dispose() {
    this.domElement.removeEventListener('pointerdown', this._onPointerDown);
    this.domElement.removeEventListener('pointermove', this._onPointerMove);
    this.domElement.removeEventListener('pointerup', this._onPointerUp);
    this.domElement.removeEventListener('pointercancel', this._onPointerUp);
    window.removeEventListener('keydown', this._onKeyDown);
  }
}
