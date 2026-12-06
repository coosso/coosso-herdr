// A path belongs to the machine it runs on. An unknown path is unique to its space.
export function locationKey(machine, path, id) {
  const folder = path?.replace(/\/+$/, "") || path;
  return JSON.stringify(folder ? [machine, folder] : [machine, null, id]);
}

// Map insertion order records when a space joined its current directory.
export function pathOrder(previous, spaces, keys, prune = false) {
  const current = new Map(spaces.map((space, index) => [space.id, keys[index]]));
  const next = new Map(previous);
  let changed = false;
  for (const [id, key] of previous) {
    if (current.has(id) ? current.get(id) !== key : prune) {
      next.delete(id);
      changed = true;
    }
  }
  for (const [id, key] of current) {
    if (!next.has(id)) {
      next.set(id, key);
      changed = true;
    }
  }
  const ranks = new Map();
  const counts = new Map();
  for (const [id, key] of next) {
    if (!current.has(id)) continue;
    const rank = counts.get(key) ?? 0;
    ranks.set(id, rank);
    counts.set(key, rank + 1);
  }
  return { order: changed ? next : previous, ranks, counts };
}

const SHADE_MIX = 0.12;

export function shadeColor(color, rank = 1) {
  if (rank === 1 || !/^#[0-9a-f]{6}$/i.test(color)) return color;
  const target = rank === 0 ? 0 : 255;
  const channels = [1, 3, 5].map(index => {
    const channel = parseInt(color.slice(index, index + 2), 16);
    const value = Math.round(channel + (target - channel) * SHADE_MIX);
    return value.toString(16).padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

export function displayNames(spaces) {
  const reserved = new Set(spaces.map(space => space.name));
  const used = new Set(spaces.filter(space => space.named).map(space => space.name));
  const next = new Map();
  return new Map(spaces.map(({ id, name, named }) => {
    if (named || !used.has(name)) {
      used.add(name);
      return [id, name];
    }
    let number = next.get(name) ?? 2;
    let label = `${name} ${number}`;
    while (reserved.has(label) || used.has(label)) {
      label = `${name} ${++number}`;
    }
    next.set(name, number + 1);
    used.add(label);
    return [id, label];
  }));
}

export function assignColors(spaces, keys, stored, palette) {
  const groups = new Map();
  for (const [index, space] of spaces.entries()) {
    const key = keys[index];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(space);
  }
  const colors = { ...stored };
  const present = new Set(spaces.map(space => space.id));
  const counts = new Map(palette.map(color => [color, 0]));
  const count = color => {
    if (counts.has(color)) counts.set(color, counts.get(color) + 1);
  };
  for (const [id, color] of Object.entries(stored)) {
    if (!present.has(id)) count(color);
  }
  const pending = [];
  for (const group of groups.values()) {
    const color = group.map(space => stored[space.id]).find(Boolean);
    if (color) {
      count(color);
      for (const space of group) colors[space.id] = color;
    } else if (group.some(space => space.name !== "~")) {
      pending.push(group);
    }
  }
  for (const group of pending) {
    let color = palette[0];
    for (const [candidate, used] of counts) {
      if (used < counts.get(color)) color = candidate;
    }
    count(color);
    for (const space of group) colors[space.id] = color;
  }
  return colors;
}

export function recolorPath(spaces, keys, stored, id, color) {
  const index = spaces.findIndex(space => space.id === id);
  if (index < 0) return stored;

  const colors = { ...stored };
  const key = keys[index];
  for (const [i, space] of spaces.entries()) {
    if (keys[i] === key) colors[space.id] = color;
  }
  return colors;
}
