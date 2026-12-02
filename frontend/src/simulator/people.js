// Small figures: students leaving the cracked school, onlookers at the collapse site.
import * as THREE from 'three'

export class People {
  constructor(scene, max = 520) {
    this.max = max
    const bodyGeo = new THREE.CylinderGeometry(0.26, 0.21, 1.15, 7).translate(0, 0.62, 0)
    const headGeo = new THREE.SphereGeometry(0.17, 8, 6).translate(0, 1.38, 0)
    this.body = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ roughness: 0.85 }), max)
    this.head = new THREE.InstancedMesh(headGeo, new THREE.MeshStandardMaterial({ color: 0xc89a78, roughness: 0.8 }), max)
    for (const m of [this.body, this.head]) { m.count = 0; m.frustumCulled = false; m.castShadow = true; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(m) }
    const c = new THREE.Color(1, 1, 1)
    for (let i = 0; i < max; i++) this.body.setColorAt(i, c)
    this.list = []
    this.m = new THREE.Matrix4()
    this.q = new THREE.Quaternion()
    this.p = new THREE.Vector3()
    this.s = new THREE.Vector3(1.3, 1.3, 1.3)
    this.Y = new THREE.Vector3(0, 1, 0)
    this.col = new THREE.Color()
  }

  add({ x, z, tx, tz, speed = 2.4, delay = 0, color = '#ffffff', face, tag }) {
    if (this.list.length >= this.max) return
    const i = this.list.length
    this.list.push({ x, z, tx, tz, speed, delay, face, tag, color, ph: Math.random() * 6.28, h: 0 })
    this.body.setColorAt(i, this.col.set(color))
    this.body.instanceColor.needsUpdate = true
  }

  removeTag(tag) {
    this.list = this.list.filter((p) => p.tag !== tag)
    this.list.forEach((p, i) => this.body.setColorAt(i, this.col.set(p.color)))
    this.body.instanceColor.needsUpdate = true
  }

  clear() { this.list = []; this.body.count = this.head.count = 0 }

  update(dt, t) {
    const n = this.list.length
    this.body.count = this.head.count = n
    for (let i = 0; i < n; i++) {
      const p = this.list[i]
      let moving = false
      if (p.delay > 0) p.delay -= dt
      else {
        const dx = p.tx - p.x, dz = p.tz - p.z, d = Math.hypot(dx, dz)
        if (d > 0.3) {
          const st = Math.min(d, p.speed * dt)
          p.x += (dx / d) * st
          p.z += (dz / d) * st
          p.h = Math.atan2(dx, dz)
          moving = true
        } else if (p.face) p.h = Math.atan2(p.face.x - p.x, p.face.z - p.z)
      }
      const hidden = p.delay > 0
      const bob = moving ? Math.abs(Math.sin(t * 9 + p.ph)) * 0.12 : Math.sin(t * 1.5 + p.ph) * 0.02
      this.p.set(p.x, hidden ? -50 : bob, p.z)
      this.q.setFromAxisAngle(this.Y, p.h)
      this.m.compose(this.p, this.q, this.s)
      this.body.setMatrixAt(i, this.m)
      this.head.setMatrixAt(i, this.m)
    }
    this.body.instanceMatrix.needsUpdate = this.head.instanceMatrix.needsUpdate = true
  }
}
