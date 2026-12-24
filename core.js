// Routing logic with no page code, so it can be tested on its own.
const R_EARTH = 6371000;
function dist(a, b) {                       // metres between two [lat, lon] points
  const rad = Math.PI / 180, dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(x));
}
// Turn an OpenStreetMap (Overpass "out geom") answer into nodes + edges.
function fromOverpass(j) {
  const nodes = {}, edges = [];
  for (const w of j.elements || []) {
    if (w.type !== "way" || !w.geometry || !w.nodes) continue;
    const t = w.tags || {};
    if (t.access === "private" || t.access === "no" || t.foot === "no") continue;
    for (let k = 0; k < w.nodes.length - 1; k++) {
      const a = w.geometry[k], b = w.geometry[k + 1];
      if (!a || !b) continue;
      const pa = [a.lat, a.lon], pb = [b.lat, b.lon];
      nodes[w.nodes[k]] = pa; nodes[w.nodes[k + 1]] = pb;
      edges.push({u: w.nodes[k], v: w.nodes[k + 1], len: dist(pa, pb), name: t.name || "", hw: t.highway || "", noWheel: t.wheelchair === "no", line: [pa, pb]});
    }
  }
  return {nodes, edges};
}
// Cut roads into pieces of at most PIECE metres, so a small flood marks only the bit it covers.
const PIECE = 15;
function densify(raw) {
  const nodes = {}, edges = [];
  let next = -1;
  for (const e of raw.edges) {
    const line = e.line, lens = line.slice(1).map((p, i) => dist(line[i], p)), total = lens.reduce((a, b) => a + b, 0);
    const scale = total > 0 ? e.len / total : 1;
    let prev = Number(e.u), prevPt = line[0];
    nodes[prev] = raw.nodes[e.u];
    lens.forEach((len, i) => {
      const n = Math.max(1, Math.ceil(len / PIECE));
      for (let k = 1; k <= n; k++) {
        const end = i === lens.length - 1 && k === n;
        const a = line[i], b = line[i + 1], pt = [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n];
        const id = end ? Number(e.v) : next--;
        nodes[id] = end ? raw.nodes[e.v] : pt;
        edges.push({u: prev, v: id, len: len / n * scale, name: e.name, hw: e.hw, noWheel: e.noWheel, line: [prevPt, pt]});
        prev = id; prevPt = pt;
      }
    });
  }
  return {nodes, edges};
}
// Build the graph and keep only the largest connected piece, so A and B can't land on an island.
function makeGraph(input) {
  const raw = densify(input);
  const adj0 = new Map();
  raw.edges.forEach((e, i) => { for (const [a, b] of [[e.u, e.v], [e.v, e.u]]) { if (!adj0.has(a)) adj0.set(a, []); adj0.get(a).push(b); } });
  const comp = new Map(); let best = [], c = 0;
  for (const s of adj0.keys()) {
    if (comp.has(s)) continue;
    const members = [s]; comp.set(s, c);
    for (let k = 0; k < members.length; k++) for (const n of adj0.get(members[k])) if (!comp.has(n)) { comp.set(n, c); members.push(n); }
    if (members.length > best.length) best = members;
    c++;
  }
  const keep = new Set(best), edges = raw.edges.filter(e => keep.has(e.u) && keep.has(e.v)), nodes = {};
  best.forEach(n => nodes[n] = raw.nodes[n]);
  edges.forEach(e => { e.u = Number(e.u); e.v = Number(e.v); e.mid = [(e.line[0][0] + e.line[e.line.length - 1][0]) / 2, (e.line[0][1] + e.line[e.line.length - 1][1]) / 2]; });
  const adj = new Map();
  edges.forEach((e, i) => { for (const [a, b] of [[e.u, e.v], [e.v, e.u]]) { if (!adj.has(a)) adj.set(a, []); adj.get(a).push({to: b, i}); } });
  return {nodes, edges, adj};
}
function nearestNode(G, ll) {
  let best = null, bd = Infinity;
  for (const k in G.nodes) { const d = (G.nodes[k][0] - ll[0]) ** 2 + (G.nodes[k][1] - ll[1]) ** 2; if (d < bd) { bd = d; best = Number(k); } }
  return best;
}
// Distance in metres from point p to the straight piece a-b.
function segDist(p, a, b) {
  const kx = 111320 * Math.cos(p[0] * Math.PI / 180), ky = 110540;
  const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky, bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function roadDistance(G, ll) { let best = Infinity; for (const e of G.edges) { const d = segDist(ll, e.line[0], e.line[1]); if (d < best) best = d; } return best; }
// A flood is either a whole named street ({street, cm}) or one spot ({lat, lon, r, cm}).
function hit(f, e) {
  if (f.street) return e.name === f.street;
  if (Math.abs(e.line[0][0] - f.lat) > (f.r + PIECE + 5) / 110540) return false;     // far away: skip the maths
  return segDist([f.lat, f.lon], e.line[0], e.line[1]) <= f.r;
}
// Moving water pushes harder than still water. Flood guidance rates it by depth x speed (m²/s).
// A traveller is stopped by depth alone, or by depth x speed (t.dv), or by any water at 2 m/s or faster.
function effectiveCm(f, t) {
  if (!t || !f.v) return f.cm;
  return (f.cm / 100) * f.v >= t.dv || f.v >= 2 ? Math.max(f.cm, t.cm) : f.cm;
}
// Water on each road piece. With a traveller t, dangerous flow counts as "too deep" for them.
function depthMap(G, floods, t) {
  const d = {};
  floods.forEach(f => { const cm = effectiveCm(f, t); G.edges.forEach((e, i) => { if (cm > (d[i] || 0) && hit(f, e)) d[i] = cm; }); });
  return d;
}
// Dijkstra: a road is blocked once its water depth reaches the traveller's limit.
function route(G, start, goal, depth, limit, noSteps) {
  const E = G.edges, dist2 = new Map([[start, 0]]), prev = new Map(), h = [[0, start]];
  const push = x => { h.push(x); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
  const pop = () => { const top = h[0], last = h.pop(); if (h.length) { h[0] = last; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= h.length) break; if (c + 1 < h.length && h[c + 1][0] < h[c][0]) c++; if (h[i][0] <= h[c][0]) break; [h[i], h[c]] = [h[c], h[i]]; i = c; } } return top; };
  while (h.length) {
    const [d, n] = pop();
    if (d > dist2.get(n)) continue;
    if (n === goal) break;
    for (const {to, i} of G.adj.get(n) || []) {
      if ((depth[i] || 0) >= limit) continue;
      if (noSteps && (E[i].hw === "steps" || E[i].noWheel)) continue;
      const nd = d + E[i].len;
      if (nd < (dist2.get(to) ?? Infinity)) { dist2.set(to, nd); prev.set(to, [n, i]); push([nd, to]); }
    }
  }
  if (!dist2.has(goal)) return null;
  const used = [], path = [goal];
  for (let n = goal; n !== start;) { const [p, i] = prev.get(n); used.push(i); path.push(p); n = p; }
  return {len: dist2.get(goal), edges: used.reverse(), nodes: path.reverse()};
}
// Compass bearing in degrees from point a to point b.
function bearing(a, b) { return (Math.atan2((b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), b[0] - a[0]) * 180 / Math.PI + 360) % 360; }
const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
// Turn a route into plain directions: "Head east on X", "Turn left onto Y".
function directions(G, r) {
  const legs = [];
  r.edges.forEach((i, k) => {
    const n = G.edges[i].name || "an unnamed path", last = legs[legs.length - 1];
    if (last && last.n === n) { last.m += G.edges[i].len; last.to = k + 1; }
    else legs.push({n, m: G.edges[i].len, from: k, to: k + 1});
  });
  // a short unnamed piece in the middle of one street (a crossing, a kink in the map) is not a turn worth saying
  for (let k = legs.length - 2; k > 0; k--) {
    const a = legs[k - 1], b = legs[k], c = legs[k + 1];
    if (b.n === "an unnamed path" && b.m < 25 && a.n === c.n) { a.m += b.m + c.m; a.to = c.to; legs.splice(k, 2); }
  }
  const P = r.nodes.map(n => G.nodes[n]);
  // direction over about the first / last 20 m of a leg, so tiny kinks don't matter
  const head = leg => { let k = leg.from + 1; while (k < leg.to && dist(P[leg.from], P[k]) < 20) k++; return bearing(P[leg.from], P[k]); };
  const tail = leg => { let k = leg.to - 1; while (k > leg.from && dist(P[k], P[leg.to]) < 20) k--; return bearing(P[k], P[leg.to]); };
  return legs.map((leg, k) => {
    if (!k) return {text: `Head ${COMPASS[Math.round(head(leg) / 45) % 8]} on ${leg.n}`, m: leg.m};
    const turn = ((head(leg) - tail(legs[k - 1]) + 540) % 360) - 180;
    const how = Math.abs(turn) < 30 ? "Continue onto" : Math.abs(turn) > 150 ? "Turn back onto" : turn < 0 ? "Turn left onto" : "Turn right onto";
    return {text: `${how} ${leg.n}`, m: leg.m};
  });
}

// ---- Stress test: many made-up floods, same trips, compare against a route that ignores water ----
function seeded(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function quantile(sorted, q) { if (!sorted.length) return null; const i = (sorted.length - 1) * q, lo = Math.floor(i); return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (i - lo); }
// opts: {n, floodsPer, seed, trip: [A, B] or null for random trips, travellers: {key: {cm, noSteps}}}
function makeScenarios(G, opts) {
  const rnd = seeded(opts.seed), total = G.edges.reduce((a, e) => a + e.len, 0), cum = [];
  G.edges.reduce((a, e, i) => (cum[i] = a + e.len), 0);
  const pointOnRoad = () => { const t = rnd() * total; let lo = 0, hi = cum.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < t) lo = m + 1; else hi = m; } const [a, b] = G.edges[lo].line, f = rnd(); return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]; };
  const ids = Object.keys(G.nodes).map(Number), out = [];
  for (let k = 0; k < opts.n; k++) {
    let S, T;
    if (opts.trip) { S = nearestNode(G, opts.trip[0]); T = nearestNode(G, opts.trip[1]); }
    else { let tries = 0; do { S = ids[Math.floor(rnd() * ids.length)]; T = ids[Math.floor(rnd() * ids.length)]; } while (tries++ < 50 && dist(G.nodes[S], G.nodes[T]) < 300); }
    const floods = [];
    for (let j = 0; j < opts.floodsPer; j++) { const [lat, lon] = pointOnRoad(); floods.push({lat, lon, r: 20 + Math.floor(rnd() * 41), cm: 1 + Math.floor(rnd() * 60)}); }
    out.push({S, T, floods});
  }
  return out;
}
function runScenario(G, sc, travellers) {
  const res = {}, still = depthMap(G, sc.floods);
  for (const key in travellers) {
    const {cm, noSteps} = travellers[key], depth = still;
    const dry = route(G, sc.S, sc.T, {}, 1, noSteps);
    if (!dry) continue;                                            // no way there even when dry
    const wetTrip = dry.edges.some(i => (depth[i] || 0) >= cm);    // would the usual route be too deep?
    const safe = wetTrip ? route(G, sc.S, sc.T, depth, cm, noSteps) : dry;
    res[key] = {dry: dry.len, usualBlocked: wetTrip, found: !!safe, extra: safe ? safe.len - dry.len : null};
  }
  return res;
}
function summarise(results, travellers) {
  const out = {};
  for (const key in travellers) {
    const rows = results.map(r => r[key]).filter(Boolean);
    const blocked = rows.filter(r => r.usualBlocked), saved = blocked.filter(r => r.found), extra = saved.map(r => r.extra).sort((a, b) => a - b);
    out[key] = {trips: rows.length, usualBlocked: blocked.length, rerouted: saved.length, noRoute: blocked.length - saved.length, medianExtra: quantile(extra, .5), p90Extra: quantile(extra, .9)};
  }
  return out;
}
// ---- Rising water ----
// Latest minute you can set off and still arrive, if every marked flood keeps rising at `rate` cm per hour.
// Careful on purpose: the whole route must still be passable at the moment you ARRIVE.
function leaveBy(G, S, T, floods, t, speed, rate, maxMin = 360) {
  const at = min => {
    const risen = floods.map(f => ({...f, cm: f.cm + rate * min / 60}));
    return route(G, S, T, depthMap(G, risen, t), t.cm, t.noSteps);
  };
  const ok = leave => { const now = at(leave); if (!now) return false; const then = at(leave + now.len / speed / 60); return !!then; };
  if (!ok(0)) return {state: "closed"};
  if (ok(maxMin)) return {state: "open", minutes: maxMin};
  let lo = 0, hi = maxMin;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ok(mid)) lo = mid; else hi = mid; }
  return {state: "closing", minutes: lo};
}

// ---- Who gets cut off ----
// Every junction that can still reach at least one safe place.
function reach(G, sources, depth, limit, noSteps) {
  const seen = new Set(sources), queue = [...seen];
  for (let k = 0; k < queue.length; k++) {
    for (const {to, i} of G.adj.get(queue[k]) || []) {
      if (seen.has(to) || (depth[i] || 0) >= limit || (noSteps && (G.edges[i].hw === "steps" || G.edges[i].noWheel))) continue;
      seen.add(to); queue.push(to);
    }
  }
  return seen;
}
const streetMetres = (G, test) => G.edges.reduce((a, e, i) => a + (test(e, i) ? e.len : 0), 0);
// Metres of street that could reach a safe place when dry, but cannot now.
function cutOff(G, sources, floods, t) {
  const dry = reach(G, sources, {}, 1, t.noSteps), depth = depthMap(G, floods, t), wet = reach(G, sources, depth, t.cm, t.noSteps);
  const lost = new Set(), flooded = new Set();
  G.edges.forEach((e, i) => {
    if (!dry.has(e.u) || (t.noSteps && (e.hw === "steps" || e.noWheel))) return;
    if ((depth[i] || 0) >= t.cm) flooded.add(i); else if (!wet.has(e.u) && !wet.has(e.v)) lost.add(i);
  });
  const total = streetMetres(G, e => dry.has(e.u));
  return {total, flooded, lost, floodedM: streetMetres(G, (e, i) => flooded.has(i)), lostM: streetMetres(G, (e, i) => lost.has(i))};
}
// Which single street, if it also flooded, would strand the most OTHER street? Those are the ones to protect first.
function criticalStreets(G, sources, floods, t, cm, top = 8) {
  const base = cutOff(G, sources, floods, t), names = [...new Set(G.edges.map(e => e.name).filter(Boolean))];
  return names.map(name => {
    const c = cutOff(G, sources, floods.concat({street: name, cm}), t);
    let m = 0;
    for (const i of c.lost) if (!base.lost.has(i) && G.edges[i].name !== name) m += G.edges[i].len;
    return {name, strandedM: m};
  }).filter(r => r.strandedM >= 20).sort((a, b) => b.strandedM - a.strandedM).slice(0, top);
}

if (typeof module !== "undefined") module.exports = {effectiveCm, leaveBy, reach, cutOff, criticalStreets, dist, segDist, roadDistance, fromOverpass, makeGraph, nearestNode, hit, depthMap, route, directions, makeScenarios, runScenario, summarise};
