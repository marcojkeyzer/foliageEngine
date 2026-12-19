import * as THREE from 'three';

const HANDLED = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space',
  'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
]);

/* Keyboard flight layered on OrbitControls. Camera and target translate
   together, preserving the current look direction and orbit distance. */
export class FlyControls {
  constructor(camera, controls, { speed = 14 } = {}) {
    this.camera = camera;
    this.controls = controls;
    this.speed = speed;
    this.enabled = true;
    this.keys = new Set();
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._move = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);

    this._onKeyDown = (event) => {
      if (!this.enabled || event.target?.closest?.('.lil-gui, input, textarea, select')) return;
      if (!HANDLED.has(event.code)) return;
      this.keys.add(event.code);
      event.preventDefault();
    };
    this._onKeyUp = (event) => {
      this.keys.delete(event.code);
      if (HANDLED.has(event.code) && !event.target?.closest?.('.lil-gui, input, textarea, select')) {
        event.preventDefault();
      }
    };
    this._onBlur = () => this.keys.clear();
    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp, { passive: false });
    window.addEventListener('blur', this._onBlur);
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) this.keys.clear();
  }

  update(dt) {
    if (!this.enabled || this.keys.size === 0) return;
    const keys = this.keys;
    this.camera.getWorldDirection(this._forward);
    this._right.crossVectors(this._forward, this.camera.up).normalize();
    this._move.set(0, 0, 0);

    if (keys.has('KeyW')) this._move.add(this._forward);
    if (keys.has('KeyS')) this._move.sub(this._forward);
    if (keys.has('KeyD')) this._move.add(this._right);
    if (keys.has('KeyA')) this._move.sub(this._right);
    if (keys.has('Space')) this._move.add(this._worldUp);
    if (keys.has('ControlLeft') || keys.has('ControlRight')) this._move.sub(this._worldUp);
    if (this._move.lengthSq() === 0) return;

    const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4 : 1;
    this._move.normalize().multiplyScalar(this.speed * boost * Math.min(dt, 0.1));
    this.camera.position.add(this._move);
    this.controls.target.add(this._move);
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    this.keys.clear();
  }
}
