// A path belongs to the machine it runs on. An unknown path is unique to its space.
export function locationKey(machine, path, id) {
  const folder = path?.replace(/\/+$/, "") || path;
  return JSON.stringify(folder ? [machine, folder] : [machine, null, id]);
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

export function assignColors(spaces, keys, stored, palette, previousPaths = {}) {
  const groups = new Map();
  const colors = { ...stored };
  const departedColors = new Map();
  for (const [index, { id }] of spaces.entries()) {
    const key = keys[index];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(index);
    if (previousPaths[id] && previousPaths[id] !== key) {
      departedColors.set(id, colors[id]);
      delete colors[id];
    }
  }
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
    const color = group.map(index => colors[spaces[index].id]).find(Boolean);
    if (color) {
      count(color);
      for (const index of group) colors[spaces[index].id] = color;
    } else if (group.some(index => spaces[index].name !== "~")) {
      pending.push(group);
    } else {
      count(palette[0]);
    }
  }
  for (const group of pending) {
    const adjacent = new Set();
    for (const index of group) {
      const machine = spaces[index].machine ?? null;
      for (const neighborIndex of [index - 1, index + 1]) {
        const neighbor = spaces[neighborIndex];
        if (!neighbor || (neighbor.machine ?? null) !== machine || keys[neighborIndex] === keys[index]) continue;
        adjacent.add(colors[neighbor.id] ?? (neighbor.name === "~" ? palette[0] : null));
      }
    }
    // An unused color is already nonadjacent. If all alternatives are taken,
    // the least-used candidate keeps the palette balanced.
    const nonadjacent = palette.filter(color => !adjacent.has(color));
    const available = nonadjacent.length ? nonadjacent : palette;
    // A directory change should be visible even when it frees up the old color.
    const departed = new Set(group.map(index => departedColors.get(spaces[index].id)));
    const different = available.filter(color => !departed.has(color));
    const candidates = different.length ? different : available;
    let color = candidates[0];
    for (const candidate of candidates) {
      if (counts.get(candidate) < counts.get(color)) color = candidate;
    }
    count(color);
    for (const index of group) colors[spaces[index].id] = color;
  }
  return colors;
}

export function setPathValue(spaces, keys, stored, id, value) {
  const index = spaces.findIndex(space => space.id === id);
  if (index < 0) return stored;

  const values = { ...stored };
  const key = keys[index];
  for (const [i, space] of spaces.entries()) {
    if (keys[i] === key) values[space.id] = value;
  }
  return values;
}
