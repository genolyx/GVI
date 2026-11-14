/** Parent links from hp.obo. Distance is the number of is_a steps. */

export type HpoOntology = {
  parents: Map<string, string[]>;
  names: Map<string, string>;
};

const ancestorCache = new WeakMap<HpoOntology, Map<string, Map<string, number>>>();

export function parseHpObo(text: string): HpoOntology {
  const parents = new Map<string, string[]>();
  const names = new Map<string, string>();
  for (const block of text.split(/\n(?=\[Term\])/)) {
    if (!block.includes("[Term]")) continue;
    if (/\nis_obsolete:\s*true/i.test(block)) continue;
    const id = block.match(/\nid:\s*(HP:\d+)/)?.[1];
    if (!id) continue;
    const name = block.match(/\nname:\s*(.+)/)?.[1]?.trim();
    if (name) names.set(id, name);
    const links: string[] = [];
    for (const match of block.matchAll(/\nis_a:\s*(HP:\d+)/g)) {
      if (match[1]) links.push(match[1]);
    }
    parents.set(id, links);
  }
  return { parents, names };
}

function ancestorsOf(ontology: HpoOntology, id: string): Map<string, number> {
  let cache = ancestorCache.get(ontology);
  if (!cache) {
    cache = new Map();
    ancestorCache.set(ontology, cache);
  }
  const hit = cache.get(id);
  if (hit) return hit;
  const found = new Map<string, number>();
  const queue: { id: string; distance: number }[] = [{ id, distance: 0 }];
  const seen = new Set<string>([id]);
  while (queue.length) {
    const current = queue.shift();
    if (!current || current.distance >= 12) continue;
    for (const parent of ontology.parents.get(current.id) || []) {
      if (seen.has(parent)) continue;
      seen.add(parent);
      found.set(parent, current.distance + 1);
      queue.push({ id: parent, distance: current.distance + 1 });
    }
  }
  cache.set(id, found);
  return found;
}

/** Steps between a term and its ancestor, in either direction. Null when unrelated. */
export function ancestorDistance(ontology: HpoOntology, left: string, right: string): number | null {
  if (!left || !right || left === right) return null;
  const leftUp = ancestorsOf(ontology, left).get(right);
  if (leftUp) return leftUp;
  const rightUp = ancestorsOf(ontology, right).get(left);
  return rightUp ?? null;
}
