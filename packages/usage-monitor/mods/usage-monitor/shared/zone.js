import { setShared, shared } from "herdr";
import { setZoneTable } from "../stats/analytics.js";

// The statistics time zone as the Node helpers last reported it:
// { id, setting, updatedMs, table }. Every view of the mod reads it from
// here, so the bar, the popover and the dashboard agree on "today".
export const KEY_ZONE = "usage-monitor.zone";

const sameZone = (a, b) => a?.id === b?.id && a?.setting === b?.setting && a?.updatedMs === b?.updatedMs
  && JSON.stringify(a?.table) === JSON.stringify(b?.table);

/** Point date math at the current zone; call at the top of a render. */
export function useZone() {
  const zone = shared(KEY_ZONE) ?? null;
  setZoneTable(zone?.table ?? null);
  return zone;
}

/** Store a zone a helper reported. Returns true when it changed. */
export function rememberZone(zone) {
  if (!zone || typeof zone.id !== "string" || !Array.isArray(zone.table)) return false;
  setZoneTable(zone.table);
  if (sameZone(shared(KEY_ZONE), zone)) return false;
  setShared(KEY_ZONE, zone);
  return true;
}
