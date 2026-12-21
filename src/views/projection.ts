/**
 * Equal Earth projection (Šavrič, Patterson and Jenny, 2018), scaled to the world
 * map's viewBox. Used by scripts/build-map.ts to draw the country outlines and by
 * the server to place city markers on them, so the two always agree.
 */
const A1 = 1.340264;
const A2 = -0.081106;
const A3 = 0.000893;
const A4 = 0.003796;
const M = Math.sqrt(3) / 2;
const RAD = Math.PI / 180;

function raw(lat: number, lon: number): [number, number] {
  const theta = Math.asin(M * Math.sin(lat * RAD));
  const t2 = theta * theta;
  const t6 = t2 * t2 * t2;
  const x = (lon * RAD * Math.cos(theta)) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)));
  const y = theta * (A1 + A2 * t2 + t6 * (A3 + A4 * t2));
  return [x, y];
}

export const MAP_WIDTH = 1000;
/** The map stops short of the poles: nothing is drawn north of 84° or south of 57°. */
const NORTH = 84;
const SOUTH = -57;

const SCALE = MAP_WIDTH / (2 * raw(0, 180)[0]);
const TOP = raw(NORTH, 0)[1];
export const MAP_HEIGHT = Math.round((TOP - raw(SOUTH, 0)[1]) * SCALE);

/** Latitude and longitude in degrees to a point in the map's viewBox. */
export function project(lat: number, lon: number): [number, number] {
  const [x, y] = raw(lat, lon);
  return [MAP_WIDTH / 2 + x * SCALE, (TOP - y) * SCALE];
}
