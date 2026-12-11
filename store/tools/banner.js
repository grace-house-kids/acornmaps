// Draws the 240x130 KaiStore banner inside the running AcornMaps app (the phone's real fonts), for
// rdp.py shot + weather/store/tools/make_banner.py (crop to 130 px, JPEG under 100 KB):
//   python3 phone-mods/tools/rdp.py evalfile acornmaps acornmaps/store/tools/banner.js
// Dark map background (faint streets, a blue route ending at a pin), the acorn icon, the name and two lines.
(function () {
  const old = document.getElementById('__banner');
  if (old) old.remove();
  const b = document.createElement('div');
  b.id = '__banner';
  b.style.cssText = 'position:fixed;left:0;top:0;width:240px;height:130px;z-index:99;overflow:hidden;color:#fff;' +
    'font-family:"Open Sans",sans-serif;background:#101418';
  const c = document.createElement('canvas');
  c.width = 240; c.height = 130;
  c.style.cssText = 'position:absolute;left:0;top:0';
  const g = c.getContext('2d');
  // streets: a loose grid with a few diagonals, faint
  g.strokeStyle = 'rgba(255,255,255,0.10)'; g.lineWidth = 1.5; g.lineCap = 'round';
  const line = (pts) => { g.beginPath(); g.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]); g.stroke(); };
  [[0, 18, 240, 26], [0, 52, 240, 47], [0, 88, 240, 95], [0, 118, 240, 112],
    [30, 0, 22, 130], [70, 0, 78, 130], [112, 0, 106, 130], [150, 0, 158, 130], [196, 0, 190, 130], [232, 0, 236, 130],
    [0, 130, 120, 0], [130, 130, 240, 40]].forEach(line);
  g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 3;
  line([0, 70, 60, 66, 120, 74, 180, 64, 240, 70]);            // a highway
  // the route: blue, from the bottom right up to a pin
  g.strokeStyle = '#0a84ff'; g.lineWidth = 4; g.lineJoin = 'round';
  line([240, 104, 196, 100, 190, 66, 214, 40]);
  g.fillStyle = '#ff453a';
  g.beginPath(); g.arc(214, 30, 7, Math.PI, 0); g.lineTo(214, 44); g.closePath(); g.fill();
  g.fillStyle = '#fff'; g.beginPath(); g.arc(214, 30, 2.6, 0, Math.PI * 2); g.fill();
  b.appendChild(c);
  // a soft dark panel behind the text so it reads over the streets
  const shade = document.createElement('div');
  shade.style.cssText = 'position:absolute;left:0;top:0;width:178px;height:130px;' +
    'background:linear-gradient(90deg,rgba(16,20,24,0.96) 0%,rgba(16,20,24,0.9) 70%,rgba(16,20,24,0) 100%)';
  b.appendChild(shade);
  b.insertAdjacentHTML('beforeend',
    '<img src="icons/acornmaps_112.png" style="position:absolute;left:8px;top:28px;width:72px;height:72px">' +
    '<div style="position:absolute;left:86px;top:28px;font-size:21px;line-height:26px;font-weight:700;letter-spacing:-0.4px">AcornMaps</div>' +
    '<div style="position:absolute;left:87px;top:57px;font-size:12px;line-height:16px;color:rgba(255,255,255,.9)">Offline maps &amp;<br>spoken directions</div>' +
    '<div style="position:absolute;left:87px;top:94px;font-size:10px;line-height:13px;color:rgba(255,255,255,.62)">No internet needed · GPS only</div>');
  document.body.appendChild(b);
  return 'banner drawn';
})();
