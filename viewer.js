import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const qid = params.get('q');

function message(text) {
  const p = document.createElement('p');
  p.className = 'msg';
  p.textContent = text;
  $('stage').replaceChildren(p);
}

async function showIndex() {
  try {
    const list = await (await fetch('models/index.json')).json();
    const box = document.createElement('div');
    box.id = 'list';
    const years = new Map();
    for (const m of list) {
      const y = m.id.split('-')[0];
      if (!years.has(y)) years.set(y, []);
      years.get(y).push(m);
    }
    for (const y of [...years.keys()].sort()) {
      const h = document.createElement('h2');
      h.textContent = y;
      const grid = document.createElement('div');
      grid.className = 'grid';
      for (const m of years.get(y)) {
        const a = document.createElement('a');
        a.href = `?q=${encodeURIComponent(m.id)}`;
        const b = document.createElement('b');
        b.textContent = m.id.slice(y.length + 1) || m.id;
        const s = document.createElement('small');
        s.textContent = m.parts.length > 1 ? `${m.parts.length} parts` : '1 part';
        a.append(b, s);
        grid.append(a);
      }
      box.append(h, grid);
    }
    document.body.classList.add('index');
    $('stage').replaceChildren(box);
  } catch {
    message('No models listed.');
  }
}

async function start() {
  let model;
  try {
    const r = await fetch(`models/${qid}.json`);
    if (!r.ok) throw new Error(r.status);
    model = await r.json();
  } catch {
    return message('Model not found.');
  }
  try {
    build(model);
  } catch (e) {
    console.error(e);
    message('This model could not be displayed (WebGL is required).');
  }
}

// Curved solids: `frustum` (cone r2=0, cylinder r1=r2; base circle at `center`, rising `height` along `axis`), `sphere`, `hemisphere` (lower bowl, open on top).
function solidData(s) {
  const c = new THREE.Vector3(...(s.center || [0, 0, 0]));
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...(s.axis || [0, 0, 1])).normalize());
  const place = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(q).add(c);
  const arc = (f, t0, t1, n = 64) => Array.from({ length: n + 1 }, (_, i) => f(t0 + ((t1 - t0) * i) / n));
  let geo;
  const rings = [];
  const gens = [];
  if (s.type === 'sphere' || s.type === 'hemisphere') {
    const r = s.r;
    const bowl = s.type === 'hemisphere';
    geo = bowl ? new THREE.SphereGeometry(r, 48, 24, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2) : new THREE.SphereGeometry(r, 48, 32);
    const t0 = bowl ? Math.PI : 0;
    rings.push(arc((t) => place(r * Math.cos(t), 0, r * Math.sin(t)), 0, Math.PI * 2));
    rings.push(arc((t) => place(r * Math.cos(t), r * Math.sin(t), 0), t0, Math.PI * 2));
    rings.push(arc((t) => place(0, r * Math.sin(t), r * Math.cos(t)), t0, Math.PI * 2));
  } else {
    const h = s.height;
    const r1 = s.r1;
    const r2 = s.r2 || 0;
    geo = new THREE.CylinderGeometry(r2, r1, h, 64, 1);
    geo.translate(0, h / 2, 0);
    rings.push(arc((t) => place(r1 * Math.cos(t), 0, r1 * Math.sin(t)), 0, Math.PI * 2));
    if (r2 > 0) rings.push(arc((t) => place(r2 * Math.cos(t), h, r2 * Math.sin(t)), 0, Math.PI * 2));
    for (const a of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) gens.push([place(r1 * Math.cos(a), 0, r1 * Math.sin(a)), place(r2 * Math.cos(a), h, r2 * Math.sin(a))]);
  }
  geo.applyQuaternion(q);
  geo.translate(c.x, c.y, c.z);
  return { geo, rings, gens };
}

// ---- Parameters: numbers in a model may be expressions of slider values. No eval: a small parser.
// Grammar: sum = product (('+'|'-') product)*; product = unary (('*'|'/') unary)*;
// unary = ('-'|'+') unary | power; power = atom ('^' unary)?; atom = number | name | fn(args) | (sum)
const FN = { sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, abs: Math.abs, min: Math.min, max: Math.max };
const compiled = new Map();

function compile(src) {
  const toks = src.match(/\d*\.?\d+(?:e[+-]?\d+)?|[A-Za-z_]\w*|\S/g) || [];
  let i = 0;
  const fail = () => { throw new Error(`bad expression: ${src}`); };
  const eat = (t) => { if (toks[i] !== t) fail(); i++; };
  const atom = () => {
    const t = toks[i++];
    if (t === '(') { const e = sum(); eat(')'); return e; }
    if (t !== undefined && /^[\d.]/.test(t)) { const n = Number(t); return () => n; }
    if (t !== undefined && /^[A-Za-z_]/.test(t)) {
      if (toks[i] === '(') {
        const f = Object.hasOwn(FN, t) ? FN[t] : fail();
        i++;
        const args = [sum()];
        while (toks[i] === ',') { i++; args.push(sum()); }
        eat(')');
        return (v) => f(...args.map((a) => a(v)));
      }
      if (t === 'pi') return () => Math.PI;
      return (v) => (Object.hasOwn(v, t) ? v[t] : fail());
    }
    return fail();
  };
  const power = () => { const b = atom(); if (toks[i] !== '^') return b; i++; const e = unary(); return (v) => b(v) ** e(v); };
  const unary = () => {
    if (toks[i] === '-') { i++; const e = unary(); return (v) => -e(v); }
    if (toks[i] === '+') { i++; return unary(); }
    return power();
  };
  const product = () => {
    let e = unary();
    while (toks[i] === '*' || toks[i] === '/') {
      const op = toks[i++];
      const a = e;
      const b = unary();
      e = op === '*' ? (v) => a(v) * b(v) : (v) => a(v) / b(v);
    }
    return e;
  };
  const sum = () => {
    let e = product();
    while (toks[i] === '+' || toks[i] === '-') {
      const op = toks[i++];
      const a = e;
      const b = product();
      e = op === '+' ? (v) => a(v) + b(v) : (v) => a(v) - b(v);
    }
    return e;
  };
  const e = sum();
  if (i !== toks.length) fail();
  return e;
}

function evaluate(src, vars) {
  if (!compiled.has(src)) compiled.set(src, compile(src));
  return compiled.get(src)(vars);
}

// Copy of the model for one set of slider values: expressions -> numbers, "{expr}" / "{expr:d}" in texts -> values.
function resolve(model, vars) {
  const num = (x) => (typeof x === 'string' ? evaluate(x, vars) : x);
  const txt = (s) => (typeof s === 'string' ? s.replace(/\{([^{}:]+)(?::(\d))?\}/g, (_, e, d) => String(+evaluate(e, vars).toFixed(d === undefined ? 2 : +d))) : s);
  const pts = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, v.map(num)]));
  const withText = (o) => ({ ...o, text: txt(o.text) });
  const KEEP = new Set(['id', 'type', 'parts', 'aid']);
  const solids = (model.solids || []).map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, KEEP.has(k) ? v : Array.isArray(v) ? v.map(num) : num(v)])));
  const g = model.given || {};
  const parts = {};
  for (const [id, p] of Object.entries(model.parts)) {
    const hl = p.highlight || {};
    const ax = p.aux || {};
    parts[id] = { ...p, legend: (p.legend || []).map(withText), answer: (p.answer || []).map(txt),
      highlight: { ...hl, angles: (hl.angles || []).map(withText) }, aux: { ...ax, angles: (ax.angles || []).map(withText) } };
  }
  return { ...model, points: pts(model.points), aux_points: pts(model.aux_points), solids, parts,
    given: { ...g, lengths: (g.lengths || []).map(withText), angles: (g.angles || []).map(withText) } };
}

// ---- Which parts of a model are on screen. `parts` limits an item to some Parts; `aid` shows it only with Aids.
const forPart = (it, id) => !it.parts || it.parts.includes(id);
const shown = (it, id, aids) => forPart(it, id) && (!it.aid || aids);
const edgesOf = (m) => (m.edges || []).map((e) => (Array.isArray(e) ? { p: e } : e));
const flat = (a) => (a || []).flat();

// Points, solids and extent of what the Part shows (Problem View, plus Aids when on).
function geometry(m, partId, aids) {
  const P = {};
  for (const [k, v] of Object.entries({ ...m.points, ...(m.aux_points || {}) })) P[k] = new THREE.Vector3(...v);
  const solids = {};
  for (const s of m.solids || []) if (shown(s, partId, aids)) solids[s.id] = solidData(s);
  const part = m.parts[partId];
  const sh = part.show || {};
  const hl = part.highlight || {};
  const ax = part.aux || {};
  const g = m.given || {};
  const names = new Set(Object.keys(m.points));
  const add = (a) => a.forEach((n) => names.add(n));
  for (const e of edgesOf(m)) if (shown(e, partId, aids)) add(e.p);
  for (const f of m.faces || []) add(f);
  add(sh.points || []); add(sh.dots || []); add(flat(sh.faces)); add(flat(sh.edges)); add(flat(sh.dashed));
  for (const l of g.lengths || []) if (forPart(l, partId)) add(l.p);
  for (const a of g.angles || []) if (forPart(a, partId)) add([a.at, a.from, a.to]);
  if (aids) {
    for (const f of hl.faces || []) add(f.pts);
    for (const l of hl.lines || []) add(l.pts);
    for (const a of [...(hl.angles || []), ...(ax.angles || [])]) add([a.at, a.from, a.to]);
    add(ax.points || []); add(flat(ax.lines)); add(flat(ax.dashed));
  }
  const extent = [...[...names].map((n) => P[n]), ...Object.values(solids).flatMap((o) => o.rings.flat())];
  const box = new THREE.Box3().setFromPoints(extent);
  return { P, solids, extent, names, center: box.getCenter(new THREE.Vector3()), radius: box.getBoundingSphere(new THREE.Sphere()).radius || 1 };
}

// Scene content of a resolved model for one Part. `ref` is the Part's reference size (fixed while a slider moves).
function makeWorld(m, partId, aids, ref) {
  const root = new THREE.Group();
  const { P, solids, extent, names: onScreen, center, radius } = geometry(m, partId, aids);
  ref = ref || radius;
  const part = m.parts[partId];
  const sh = part.show || {};
  const hl = part.highlight || {};
  const ax = part.aux || {};
  const gv = m.given || {};
  const edges = edgesOf(m).filter((e) => shown(e, partId, aids));
  let nLabels = 0;

  const lineMats = [];
  const line = (pts, { color = 0x111111, width = 2, dashed = false, depthTest = true, order = 2, opacity = 1 } = {}) => {
    const g = new LineGeometry();
    g.setPositions(pts.flatMap((p) => [p.x, p.y, p.z]));
    const mat = new LineMaterial({ color, linewidth: width, dashed, dashSize: ref * 0.04, gapSize: ref * 0.03, depthTest, transparent: opacity < 1, opacity });
    lineMats.push(mat);
    const l = new Line2(g, mat);
    if (dashed) l.computeLineDistances();
    l.renderOrder = order;
    return l;
  };

  // Visible part solid, hidden part dashed: faces write depth only, so lines behind them fail the depth test.
  const edge = (g, a, b, color, width) => {
    const pts = [P[a], P[b]];
    g.add(line(pts, { color: 0xa6a6a6, width: 1.5, dashed: true, depthTest: false, order: 1 }));
    g.add(line(pts, { color, width, order: 2 }));
  };

  const polyGeometry = (names) => {
    const v = names.map((n) => P[n]);
    const pos = [];
    for (let i = 1; i < v.length - 1; i++) pos.push(v[0].x, v[0].y, v[0].z, v[i].x, v[i].y, v[i].z, v[i + 1].x, v[i + 1].y, v[i + 1].z);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return g;
  };

  const label = (text, pos, cls) => {
    const el = document.createElement('div');
    el.className = `lbl ${cls}`;
    el.textContent = text;
    const o = new CSS2DObject(el);
    o.position.copy(pos);
    return o;
  };

  const pointLabel = (name, g, cls) => {
    const dir = P[name].clone().sub(center);
    if (dir.lengthSq() > 0) dir.normalize();
    g.add(label(name, P[name].clone().addScaledVector(dir, ref * 0.07), cls));
    nLabels++;
  };

  const dot = (name, color) => {
    const d = new THREE.Mesh(new THREE.SphereGeometry(ref * 0.014, 12, 8), new THREE.MeshBasicMaterial({ color, depthTest: false }));
    d.position.copy(P[name]);
    d.renderOrder = 4;
    return d;
  };

  const angleMark = (a, color, textCls) => {
    const g = new THREE.Group();
    const V = P[a.at];
    const u = P[a.from].clone().sub(V);
    const w = P[a.to].clone().sub(V);
    const rho = Math.min(ref * 0.14, 0.35 * Math.min(u.length(), w.length()));
    u.normalize();
    w.normalize();
    let pts;
    if (a.right) {
      const s = rho * 0.7;
      pts = [V.clone().addScaledVector(u, s), V.clone().addScaledVector(u, s).addScaledVector(w, s), V.clone().addScaledVector(w, s)];
    } else {
      const th = u.angleTo(w);
      pts = [];
      for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        const d = u.clone().multiplyScalar(Math.sin((1 - t) * th)).addScaledVector(w, Math.sin(t * th)).divideScalar(Math.sin(th));
        pts.push(V.clone().addScaledVector(d, rho));
      }
    }
    g.add(line(pts, { color, width: 2.5, depthTest: false, order: 4 }));
    if (a.text) {
      const bis = u.clone().add(w).normalize();
      g.add(label(a.text, V.clone().addScaledVector(bis, rho * 1.7), textCls));
    }
    return g;
  };

  // Horizontal ground reference plane (z = 0 by default) for questions that lie on or tilt above the ground.
  if (m.ground) {
    const gz = typeof m.ground === 'object' && m.ground.z !== undefined ? m.ground.z : 0;
    const xs = extent.map((p) => p.x);
    const ys = extent.map((p) => p.y);
    let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const minSpan = ref * 0.9;
    if (x1 - x0 < minSpan) { const c = (x0 + x1) / 2; x0 = c - minSpan / 2; x1 = c + minSpan / 2; }
    if (y1 - y0 < minSpan) { const c = (y0 + y1) / 2; y0 = c - minSpan / 2; y1 = c + minSpan / 2; }
    const pad = ref * 0.2;
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
    const gw = x1 - x0, gh = y1 - y0;
    const gnd = new THREE.Group();
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(gw, gh),
      new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false })
    );
    plane.position.set((x0 + x1) / 2, (y0 + y1) / 2, gz - ref * 0.002);
    plane.renderOrder = -2;
    gnd.add(plane);
    const zLine = gz - ref * 0.001;
    const step = Math.max(gw, gh) / 6;
    const nx = Math.max(2, Math.round(gw / step));
    const ny = Math.max(2, Math.round(gh / step));
    for (let i = 1; i < nx; i++) {
      const x = x0 + (gw * i) / nx;
      gnd.add(line([new THREE.Vector3(x, y0, zLine), new THREE.Vector3(x, y1, zLine)], { color: 0xcbd5e1, width: 1, opacity: 0.55, order: -1 }));
    }
    for (let j = 1; j < ny; j++) {
      const y = y0 + (gh * j) / ny;
      gnd.add(line([new THREE.Vector3(x0, y, zLine), new THREE.Vector3(x1, y, zLine)], { color: 0xcbd5e1, width: 1, opacity: 0.55, order: -1 }));
    }
    const corners = [
      new THREE.Vector3(x0, y0, zLine), new THREE.Vector3(x1, y0, zLine),
      new THREE.Vector3(x1, y1, zLine), new THREE.Vector3(x0, y1, zLine)
    ];
    gnd.add(line([...corners, corners[0]], { color: 0x64748b, width: 1.5, dashed: true, order: 0 }));
    root.add(gnd);
    extent.push(...corners);
  }

  // Problem View: what the question (and this Part) states
  const base = new THREE.Group();
  const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 8 });
  const tintMat = new THREE.MeshBasicMaterial({ color: 0x6b8cc7, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false });
  for (const f of [...(m.faces || []), ...(sh.faces || [])]) {
    const geo = polyGeometry(f);
    const m1 = new THREE.Mesh(geo, depthMat);
    m1.renderOrder = 0;
    base.add(m1, new THREE.Mesh(geo, tintMat));
  }
  for (const o of Object.values(solids)) {
    const m1 = new THREE.Mesh(o.geo, depthMat);
    m1.renderOrder = 0;
    base.add(m1, new THREE.Mesh(o.geo, tintMat));
    for (const pts of [...o.rings, ...o.gens]) {
      base.add(line(pts, { color: 0xa6a6a6, width: 1.5, dashed: true, depthTest: false, order: 1 }));
      base.add(line(pts, { color: 0x111111, width: 2, order: 2 }));
    }
  }
  for (const e of edges) edge(base, e.p[0], e.p[1], 0x111111, 2.5);
  for (const [a, b] of sh.edges || []) edge(base, a, b, 0x111111, 2.5);
  for (const [a, b] of sh.dashed || []) base.add(line([P[a], P[b]], { color: 0x555555, width: 2, dashed: true, depthTest: false, order: 3 }));
  for (const n of sh.dots || []) base.add(dot(n, 0x111111));
  for (const name of Object.keys(m.points)) pointLabel(name, base, 'pt');
  for (const name of sh.points || []) pointLabel(name, base, 'pt');
  root.add(base);

  // Given data
  const given = new THREE.Group();
  const lens = (gv.lengths || []).filter((l) => forPart(l, partId) && l.text);
  const angs = (gv.angles || []).filter((a) => forPart(a, partId) && (a.text || a.right));
  for (const l of lens) given.add(label(l.text, P[l.p[0]].clone().add(P[l.p[1]]).multiplyScalar(0.5), 'giv'));
  for (const a of angs) given.add(angleMark(a, 0x0b6b3a, 'giv'));
  root.add(given);

  // Aids: highlights, constructions, Invented Points
  const hasAids = !!((part.legend || []).length || (hl.faces || []).length || (hl.solids || []).length || (hl.lines || []).length || (hl.angles || []).length
    || (ax.points || []).length || (ax.labels || []).length || (ax.lines || []).length || (ax.angles || []).length || (ax.dashed || []).length
    || (m.aid_labels || []).length || (m.solids || []).some((s) => s.aid && forPart(s, partId))
    || edgesOf(m).some((e) => e.aid && forPart(e, partId)) || (m.params || []).some((p) => p.aid && forPart(p, partId)));

  if (aids) {
    const AUX = 0xc2410c;
    const aid = new THREE.Group();
    const labelled = new Set([...Object.keys(m.points), ...(sh.points || []), ...(ax.points || [])]);
    const hi = new THREE.Group();
    for (const f of hl.faces || []) {
      const color = new THREE.Color(f.color);
      const mesh = new THREE.Mesh(polyGeometry(f.pts), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthTest: false, depthWrite: false }));
      mesh.renderOrder = 3;
      hi.add(mesh);
      hi.add(line([...f.pts, f.pts[0]].map((n) => P[n]), { color, width: 3, depthTest: false, order: 4 }));
    }
    for (const s of hl.solids || []) {
      const o = solids[s.id];
      if (!o) continue;
      const color = new THREE.Color(s.color);
      const mesh = new THREE.Mesh(o.geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthTest: false, depthWrite: false }));
      mesh.renderOrder = 3;
      hi.add(mesh);
      for (const pts of o.rings) hi.add(line(pts, { color, width: 3, depthTest: false, order: 4 }));
    }
    for (const l of hl.lines || []) hi.add(line(l.pts.map((n) => P[n]), { color: new THREE.Color(l.color), width: 4, depthTest: false, order: 4 }));
    for (const a of hl.angles || []) hi.add(angleMark(a, 0xb0114f, 'ang'));
    aid.add(hi);

    for (const e of edgesOf(m).filter((x) => x.aid && forPart(x, partId))) edge(aid, e.p[0], e.p[1], 0x111111, 2.5);
    for (const [a, b] of ax.lines || []) edge(aid, a, b, AUX, 2.5);
    for (const name of ax.points || []) {
      aid.add(dot(name, AUX));
      pointLabel(name, aid, 'pt aux');
    }
    for (const name of [...(ax.labels || []), ...(m.aid_labels || [])]) {
      if (labelled.has(name) || !onScreen.has(name)) continue;
      labelled.add(name);
      pointLabel(name, aid, 'pt aux');
    }
    for (const a of ax.angles || []) aid.add(angleMark(a, 0xb0114f, 'ang'));

    // An aux point on a base edge produced (outside the solid): dashed extension from the nearer end of the edge.
    const ends = new Set(edges.flatMap((e) => e.p));
    const names = new Set([...(ax.points || []), ...flat(ax.lines), ...(hl.lines || []).flatMap((l) => l.pts)]);
    const tol = ref * 1e-3;
    const dashed = [];
    for (const x of names) {
      if (!(m.aux_points || {})[x] || ends.has(x)) continue;
      const X = P[x];
      const cand = [];
      for (const { p: [a, b] } of edges) {
        const A = P[a];
        const AB = P[b].clone().sub(A);
        const t = X.clone().sub(A).dot(AB) / AB.lengthSq();
        if (t > -1e-3 && t < 1 + 1e-3) continue;
        if (X.clone().sub(A).addScaledVector(AB, -t).length() > tol) continue;
        cand.push(t < 0 ? A : P[b]);
      }
      cand.sort((e1, e2) => e1.distanceTo(X) - e2.distanceTo(X));
      const kept = [];
      for (const E of cand) {
        if (kept.some((K) => Math.abs(E.distanceTo(K) + K.distanceTo(X) - E.distanceTo(X)) < tol)) continue;
        kept.push(E);
        dashed.push([E, X]);
      }
    }
    for (const [a, b] of ax.dashed || []) dashed.push([P[a], P[b]]);
    for (const pts of dashed) aid.add(line(pts, { color: AUX, width: 2, dashed: true, depthTest: false, order: 3 }));
    root.add(aid);
  }
  return { m, root, given, center, radius, extent, lineMats, hasAids, hasGiven: lens.length + angs.length > 0, hasLabels: nLabels > 0 };
}

function build(model) {
  const stage = $('stage');
  const FOV = 28; // fixed: portrait screens move the camera back instead of widening the view
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 1000);
  camera.up.set(0, 0, 1);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0xffffff);
  stage.replaceChildren(renderer.domElement);
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'css2d';
  stage.append(labelRenderer.domElement);

  const hint = document.createElement('div');
  hint.id = 'hint';
  hint.textContent = 'Drag to rotate · Pinch or scroll to zoom';
  stage.append(hint);

  let touched = false;
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.addEventListener('start', () => { touched = true; hint.classList.add('gone'); });
  controls.enableDamping = true;

  const partIds = Object.keys(model.parts);
  const defs = model.params || [];
  const vars = Object.fromEntries(defs.map((p) => [p.id, p.value]));
  const state = { part: params.get('p') && model.parts[params.get('p')] ? params.get('p') : partIds[0],
    aids: params.get('aids') === '1' || params.get('aux') === '1', given: true, letters: true, answer: false };
  const live = () => defs.filter((p) => forPart(p, state.part) && (!p.aid || state.aids));

  // Reference size of a Part at the default slider values: dashes, arcs and label offsets keep it while a slider moves.
  const refs = {};
  const refFor = (id) => (refs[id] ??= geometry(resolve(model, Object.fromEntries(defs.map((p) => [p.id, p.value]))), id, false).radius);

  let W = null;
  let size = [1, 1];
  let framed = null;
  const rebuild = () => {
    if (W) {
      scene.remove(W.root);
      W.root.traverse((o) => {
        if (o.element) o.element.remove();
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    }
    const on = live();
    W = makeWorld(resolve(model, Object.fromEntries(defs.map((p) => [p.id, on.includes(p) ? vars[p.id] : p.value]))), state.part, state.aids, refFor(state.part));
    for (const mat of W.lineMats) mat.resolution.set(...size);
    scene.add(W.root);
  };
  rebuild();

  const decimals = (step) => Math.max(0, Math.min(4, Math.ceil(-Math.log10(step || 1) - 1e-9)));
  const renderParams = () => {
    const box = $('params');
    const on = live();
    box.hidden = !on.length;
    box.replaceChildren(...on.map((p) => {
      const row = document.createElement('label');
      const name = document.createElement('span');
      name.textContent = p.label || p.id;
      const input = document.createElement('input');
      Object.assign(input, { type: 'range', min: p.min, max: p.max, step: p.step || 'any' });
      input.value = vars[p.id];
      const out = document.createElement('output');
      const show = () => { out.textContent = `${vars[p.id].toFixed(decimals(p.step))}${p.unit ? ` ${p.unit}` : ''}`; };
      show();
      input.addEventListener('input', () => {
        vars[p.id] = Number(input.value);
        show();
        rebuild();
        refresh();
      });
      row.append(name, out, input);
      return row;
    }));
  };

  const setVis = (g, v) => g.traverse((o) => { o.visible = v; });
  const refresh = () => {
    setVis(W.given, state.given);
    document.body.classList.toggle('noletters', !state.letters);
    for (const b of $('parts').children) b.setAttribute('aria-pressed', String(b.dataset.id === state.part));
    $('t-aids').hidden = !W.hasAids;
    $('t-given').hidden = !W.hasGiven;
    $('t-letters').hidden = !W.hasLabels;
    $('t-aids').setAttribute('aria-pressed', String(state.aids));
    $('t-given').setAttribute('aria-pressed', String(state.given));
    $('t-letters').setAttribute('aria-pressed', String(state.letters));
    const part = W.m.parts[state.part];
    const lines = part.answer || [];
    $('t-answer').hidden = !lines.length;
    $('t-answer').setAttribute('aria-pressed', String(state.answer));
    const ans = $('answer');
    ans.hidden = !(state.answer && lines.length);
    ans.replaceChildren(...lines.map((t) => Object.assign(document.createElement('p'), { textContent: t })));
    const legend = $('legend');
    legend.replaceChildren();
    if (state.aids) {
      for (const it of part.legend || []) {
        const s = document.createElement('span');
        if (it.color) {
          const sw = document.createElement('i');
          sw.style.background = it.color;
          s.append(sw);
        }
        s.append(it.text);
        legend.append(s);
      }
    } else if (W.hasAids) {
      const s = document.createElement('span');
      s.className = 'hint-aids';
      const b = document.createElement('b');
      b.textContent = 'Aids';
      s.append('Tap ', b, ` for hints${partIds.length > 1 ? ` on ${part.tab || state.part}` : ''}`);
      legend.append(s);
    }
  };

  $('qid').textContent = model.id;
  document.title = `${model.id} · HKDSE 3D`;

  // Look from `view.dir` (fitted to the question's figure) and frame what the Part shows.
  const resetView = () => {
    const v = model.view || {};
    const dir = v.dir || (v.position ? v.position.map((x, i) => x - (v.target || W.center.toArray())[i]) : [-1, -1.2, 0.9]);
    const d = new THREE.Vector3(...dir).normalize();
    const right = new THREE.Vector3().crossVectors(camera.up, d);
    if (right.lengthSq() < 1e-9) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(d, right);
    const q = W.extent.map((p) => p.clone().sub(W.center));
    const xs = q.map((p) => p.dot(right));
    const ys = q.map((p) => p.dot(up));
    const target = W.center.clone()
      .addScaledVector(right, (Math.min(...xs) + Math.max(...xs)) / 2)
      .addScaledVector(up, (Math.min(...ys) + Math.max(...ys)) / 2);
    const tv = Math.tan((camera.fov * Math.PI) / 360);
    let dist = 0;
    for (const p of W.extent) {
      const r = p.clone().sub(target);
      const z = r.dot(d);
      dist = Math.max(dist, z + Math.abs(r.dot(right)) / (tv * camera.aspect), z + Math.abs(r.dot(up)) / tv);
    }
    camera.near = W.radius * 0.02;
    camera.far = W.radius * 80;
    camera.updateProjectionMatrix();
    controls.minDistance = W.radius * 0.6;
    controls.maxDistance = W.radius * 12;
    camera.position.copy(target).addScaledVector(d, dist * 1.15);
    controls.target.copy(target);
    controls.update();
    framed = { center: W.center.clone(), radius: W.radius };
  };
  // After a Part or Aids change: keep the student's angle unless the framing really changed.
  const maybeRefit = () => {
    if (W.center.distanceTo(framed.center) > 0.08 * framed.radius || Math.abs(W.radius - framed.radius) / framed.radius > 0.12) resetView();
  };
  $('reset').addEventListener('click', resetView);

  if (partIds.length > 1) {
    for (const id of partIds) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.id = id;
      b.textContent = model.parts[id].tab || id;
      b.addEventListener('click', () => {
        state.part = id;
        state.answer = false;
        const u = new URL(location.href);
        u.searchParams.set('p', id);
        history.replaceState(null, '', u);
        rebuild();
        renderParams();
        maybeRefit();
        refresh();
      });
      $('parts').append(b);
    }
  }
  $('ctrl').hidden = false;
  $('t-aids').addEventListener('click', () => {
    state.aids = !state.aids;
    rebuild();
    renderParams();
    maybeRefit();
    refresh();
  });
  for (const k of ['given', 'letters', 'answer']) {
    $(`t-${k}`).addEventListener('click', () => { state[k] = !state[k]; refresh(); });
  }

  const resize = () => {
    const w = stage.clientWidth || 1;
    const h = stage.clientHeight || 1;
    renderer.setSize(w, h);
    labelRenderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    size = [w, h];
    for (const mat of W.lineMats) mat.resolution.set(w, h);
    if (!touched && framed) resetView();
  };
  let rafResize = 0;
  new ResizeObserver(() => {
    if (rafResize) return;
    rafResize = requestAnimationFrame(() => { rafResize = 0; resize(); });
  }).observe(stage);
  renderParams();
  resize();
  resetView();
  refresh();

  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
    labelRenderer.render(scene, camera);
  });
}

if (!qid) showIndex();
else if (!/^[\w-]+$/.test(qid)) message('Invalid question id.');
else start();
