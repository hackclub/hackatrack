import type { Sql } from "../db.ts";
import type { Place } from "./derive.ts";

/**
 * Records the name of each region and city the first time it is seen, so events
 * need only carry a code. Known places are remembered in process and cost no query.
 */
export class PlaceRegistry {
  private known = new Set<string>();

  constructor(
    private readonly sql: Sql,
    private readonly maxEntries = 100_000,
  ) {}

  async remember(place: Place): Promise<void> {
    const { country, region, city } = place;
    if (!country) return;
    if (region && !this.known.has(region.code)) {
      await this.sql`insert into regions (code, name) values (${region.code}, ${region.name})
                     on conflict (code) do nothing`;
      this.add(region.code);
    }
    if (city && !this.known.has(`c${city.id}`)) {
      await this.sql`
        insert into cities (id, name, country, region, lat, lon)
        values (${city.id}, ${city.name}, ${country}, ${region?.code ?? null}, ${city.lat}, ${city.lon})
        on conflict (id) do nothing`;
      this.add(`c${city.id}`);
    }
  }

  private add(key: string) {
    if (this.known.size >= this.maxEntries) this.known.clear();
    this.known.add(key);
  }
}
