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
    if (t.access === "private" || t.access === "no") continue;
    for (let k = 0; k < w.nodes.length - 1; k++) {
      const a = w.geometry[k], b = w.geometry[k + 1];
      if (!a || !b) continue;
      const pa = [a.lat, a.lon], pb = [b.lat, b.lon];
      nodes[w.nodes[k]] = pa; nodes[w.nodes[k + 1]] = pb;
      edges.push({u: w.nodes[k], v: w.nodes[k + 1], len: dist(pa, pb), name: t.name || "", hw: t.highway || "", line: [pa, pb]});
    }
  }
  return {nodes, edges};
}
// Build the graph and keep only the largest connected piece, so A and B can't land on an island.
function makeGraph(raw) {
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
// A flood is either a whole named street ({street, cm}) or one spot ({lat, lon, r, cm}).
function hit(f, e) {
  if (f.street) return e.name === f.street;
  const p = [f.lat, f.lon];
  return Math.min(dist(p, e.mid), dist(p, e.line[0]), dist(p, e.line[e.line.length - 1])) <= f.r;
}
function depthMap(G, floods) {
  const d = {};
  floods.forEach(f => G.edges.forEach((e, i) => { if (f.cm > (d[i] || 0) && hit(f, e)) d[i] = f.cm; }));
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
      if (noSteps && E[i].hw === "steps") continue;
      const nd = d + E[i].len;
      if (nd < (dist2.get(to) ?? Infinity)) { dist2.set(to, nd); prev.set(to, [n, i]); push([nd, to]); }
    }
  }
  if (!dist2.has(goal)) return null;
  const used = [];
  for (let n = goal; n !== start;) { const [p, i] = prev.get(n); used.push(i); n = p; }
  return {len: dist2.get(goal), edges: used.reverse()};
}
function steps(G, edges) {
  const out = [];
  edges.forEach(i => { const n = G.edges[i].name || "Unnamed path", last = out[out.length - 1]; if (last && last.n === n) last.m += G.edges[i].len; else out.push({n, m: G.edges[i].len}); });
  return out;
}
if (typeof module !== "undefined") module.exports = {dist, fromOverpass, makeGraph, nearestNode, hit, depthMap, route, steps};
