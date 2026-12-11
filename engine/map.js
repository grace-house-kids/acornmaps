'use strict';
// Draws the roads around a point on a canvas: dark Apple-Maps-like style, route on top,
// optional heading-up rotation. Only road pieces whose bounding box touches the view are drawn.

(function (exports) {
  const M_PER_DEG_LAT = 110540;
  const M_PER_DEG_LON_EQ = 111320;

  // Road classes from build_data.py: 0 motorway … 12 living_street
  const STYLE = [
    { w: 5.0, c: '#9a9aa0' }, { w: 2.5, c: '#7c7c82' },   // motorway, link
    { w: 4.5, c: '#8e8e93' }, { w: 2.5, c: '#7c7c82' },   // trunk, link
    { w: 4.0, c: '#7c7c82' }, { w: 2.2, c: '#6e6e73' },   // primary, link
    { w: 3.2, c: '#6e6e73' }, { w: 2.0, c: '#636366' },   // secondary, link
    { w: 2.6, c: '#5a5a5e' }, { w: 1.8, c: '#545458' },   // tertiary, link
    { w: 1.8, c: '#48484a' }, { w: 1.6, c: '#424245' }, { w: 1.2, c: '#3a3a3c' }  // unclassified, residential, living
  ];
  const BG = '#121214';
  const ROUTE = '#0a84ff';
  const ROUTE_CASING = '#003d80';

  class MapView {
    constructor(canvas, data) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.data = data;
      this.mpp = 3.5;              // metres per pixel (fixed driving zoom)
      this.center = null;          // [lat, lon] of the view centre
      this.heading = 0;            // degrees; map rotates so this points up
      this.anchorY = 0.5;          // where the centre sits vertically (0.68 when driving heading-up)
      this.route = null;           // Float64Array or array [lat, lon, ...]
      this.me = null;              // {lat, lon, heading, accuracy}
      this.drawing = false;
    }

    /** Project lat/lon to canvas pixels (after rotation). */
    project(lat, lon) {
      const [clat, clon] = this.center;
      const kx = M_PER_DEG_LON_EQ * Math.cos(clat * Math.PI / 180) / this.mpp;
      const ky = M_PER_DEG_LAT / this.mpp;
      let x = (lon - clon) * kx;
      let y = -(lat - clat) * ky;
      if (this.heading) {
        const a = -this.heading * Math.PI / 180;
        const c = Math.cos(a); const s = Math.sin(a);
        [x, y] = [x * c - y * s, x * s + y * c];
      }
      return [this.canvas.width / 2 + x, this.canvas.height * this.anchorY + y];
    }

    /** Move the view by a number of pixels on screen (used for panning with the D-pad). */
    pan(dxPx, dyPx) {
      const a = this.heading * Math.PI / 180;
      const c = Math.cos(a); const s = Math.sin(a);
      const ex = dxPx * c - dyPx * s;                // undo rotation
      const ny = dxPx * s + dyPx * c;
      const [clat, clon] = this.center;
      this.center = [clat - ny * this.mpp / M_PER_DEG_LAT,
        clon + ex * this.mpp / (M_PER_DEG_LON_EQ * Math.cos(clat * Math.PI / 180))];
    }

    async draw() {
      if (!this.center || this.drawing) return;
      this.drawing = true;
      try {
        const { canvas, ctx } = this;
        const W = canvas.width; const H = canvas.height;
        const radius = Math.hypot(W, H) * this.mpp * 0.6;
        const runs = await this.data.roadsNear(this.center[0], this.center[1], radius);
        const [clat, clon] = this.center;
        const dLat = radius / M_PER_DEG_LAT;
        const dLon = radius / (M_PER_DEG_LON_EQ * Math.cos(clat * Math.PI / 180));

        ctx.fillStyle = BG;
        ctx.fillRect(0, 0, W, H);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Group visible runs by class; draw minor roads first.
        const byClass = [];
        for (const run of runs) {
          if (!run.bbox) run.bbox = bbox(run.pts);
          const b = run.bbox;
          if (b[2] < clat - dLat || b[0] > clat + dLat || b[3] < clon - dLon || b[1] > clon + dLon) continue;
          (byClass[run.cls] || (byClass[run.cls] = [])).push(run);
        }
        for (let cls = STYLE.length - 1; cls >= 0; cls--) {
          const list = byClass[cls];
          if (!list) continue;
          ctx.strokeStyle = STYLE[cls].c;
          ctx.lineWidth = STYLE[cls].w;
          ctx.beginPath();
          for (const run of list) this.pathOf(run.pts, 0, run.pts.length);
          ctx.stroke();
        }

        if (this.route && this.route.length >= 4) {
          ctx.lineWidth = 8; ctx.strokeStyle = ROUTE_CASING;
          ctx.beginPath(); this.pathOf(this.route, 0, this.route.length); ctx.stroke();
          ctx.lineWidth = 5.5; ctx.strokeStyle = ROUTE;
          ctx.beginPath(); this.pathOf(this.route, 0, this.route.length); ctx.stroke();
        }

        if (this.turn) {          // next turn: white dot on the route
          const [x, y] = this.project(this.turn[0], this.turn[1]);
          ctx.fillStyle = '#fff'; ctx.strokeStyle = ROUTE_CASING; ctx.lineWidth = 2.5;
          ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
        if (this.pins) for (const pin of this.pins) this.drawPin(pin);
        if (this.me) this.drawMe();
      } finally {
        this.drawing = false;
      }
    }

    pathOf(pts, from, to) {
      const ctx = this.ctx;
      let [x, y] = this.project(pts[from], pts[from + 1]);
      ctx.moveTo(x, y);
      for (let i = from + 2; i < to; i += 2) {
        [x, y] = this.project(pts[i], pts[i + 1]);
        ctx.lineTo(x, y);
      }
    }

    /** A saved place or destination: {lat, lon, label, color}. */
    drawPin(pin) {
      const ctx = this.ctx;
      const [x, y] = this.project(pin.lat, pin.lon);
      if (x < -20 || y < -20 || x > this.canvas.width + 20 || y > this.canvas.height + 20) return;
      ctx.fillStyle = pin.color || '#ff9f0a';
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (pin.label && this.mpp < 20) {
        ctx.font = '600 11px "Open Sans", sans-serif';
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.strokeText(pin.label, x + 9, y + 4);
        ctx.fillStyle = '#fff';
        ctx.fillText(pin.label, x + 9, y + 4);
      }
    }

    drawMe() {
      const ctx = this.ctx;
      const { lat, lon, heading, accuracy, live } = this.me;
      const [x, y] = this.project(lat, lon);
      if (accuracy && accuracy / this.mpp > 12) {
        ctx.fillStyle = 'rgba(10,132,255,0.15)';
        ctx.beginPath(); ctx.arc(x, y, accuracy / this.mpp, 0, Math.PI * 2); ctx.fill();
      }
      ctx.save();
      ctx.translate(x, y);
      if (heading != null && !isNaN(heading)) {
        ctx.rotate((heading - this.heading) * Math.PI / 180);
        // Navigation arrow
        ctx.fillStyle = live ? ROUTE : '#8e8e93';
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, -11); ctx.lineTo(8, 8); ctx.lineTo(0, 4); ctx.lineTo(-8, 8); ctx.closePath();
        ctx.fill(); ctx.stroke();
      } else {
        ctx.fillStyle = live ? ROUTE : '#8e8e93';
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(0, 0, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    }
  }

  function bbox(pts) {
    let a = Infinity; let b = Infinity; let c = -Infinity; let d = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      if (pts[i] < a) a = pts[i];
      if (pts[i] > c) c = pts[i];
      if (pts[i + 1] < b) b = pts[i + 1];
      if (pts[i + 1] > d) d = pts[i + 1];
    }
    return [a, b, c, d];   // minLat, minLon, maxLat, maxLon
  }

  exports.MapView = MapView;
})(typeof module !== 'undefined' ? module.exports : window);
