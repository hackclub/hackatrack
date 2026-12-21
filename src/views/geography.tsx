import { raw } from "hono/html";
import type { FC } from "hono/jsx";
import type { GeoCity, GeoCountry, GeoRegion } from "../reports.ts";
import { MAP_HEIGHT, MAP_WIDTH, project } from "./projection.ts";
import { WORLD_SHAPES } from "./world-map.ts";

const num = (n: number) => n.toLocaleString("en-US");
const counts = (p: { visitors: number; pageviews: number }) =>
  `${num(p.visitors)} ${p.visitors === 1 ? "visitor" : "visitors"}, ${num(p.pageviews)} page ${
    p.pageviews === 1 ? "visit" : "visits"
  }`;

/**
 * The country outlines, served once at /world-map.svg and cached. Pages refer to a
 * country with <use href="/world-map.svg#DE">, so a dashboard carries one short
 * element per country instead of the outlines themselves.
 */
export const WORLD_MAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MAP_WIDTH} ${MAP_HEIGHT}"><defs>${WORLD_SHAPES.map(
  (s, i) => `<path id="${s.code ?? `x${i}`}" d="${s.d}"/>`,
).join("")}</defs></svg>`;

const SPRITE = "/world-map.svg";
/** Shade steps, lightest to darkest. Step 0 is "no visitors". */
export const MAP_STEPS = 5;

/**
 * Which shade a count gets. The scale is logarithmic, because a few countries usually
 * hold most visitors and a linear scale would leave every other country the same pale shade.
 */
export function shadeStep(visitors: number, max: number): number {
  if (visitors <= 0) return 0;
  if (max <= 1) return MAP_STEPS;
  return (
    1 + Math.min(MAP_STEPS - 1, Math.floor((MAP_STEPS - 1) * (Math.log(visitors) / Math.log(max))))
  );
}

/** Path segments under `base` for a place, e.g. "DE", "DE/DE-BE", "US/-/5391959". */
export function placePath(country: string, region?: string | null, cityId?: number | null) {
  if (cityId) return `${country}/${region ?? "-"}/${cityId}`;
  return region ? `${country}/${region}` : country;
}

type Marker = { city: GeoCity; country: GeoCountry; region: GeoRegion; x: number; y: number };

/**
 * Upgrades the browser's plain tooltips to a card that follows the pointer and also
 * appears on keyboard focus. Without scripts the <title> tooltips and links still work.
 */
const HOVER_SCRIPT = `(()=>{for(const m of document.querySelectorAll(".map")){const c=m.querySelector(".tip");
for(const a of m.querySelectorAll("a[data-tip]")){const t=a.querySelector("title");
if(t){a.setAttribute("aria-label",t.textContent);t.remove()}
const show=(x,y)=>{c.querySelector("b").textContent=a.dataset.tip;c.querySelector("span").textContent=a.dataset.counts;
c.hidden=false;const r=m.getBoundingClientRect();
c.style.left=Math.max(0,Math.min(x-r.left+14,r.width-c.offsetWidth))+"px";
c.style.top=Math.max(0,y-r.top-c.offsetHeight-10)+"px"};
a.addEventListener("pointermove",e=>show(e.clientX,e.clientY));
a.addEventListener("pointerleave",()=>{c.hidden=true});
a.addEventListener("focus",()=>{const b=a.getBoundingClientRect();show(b.left+b.width/2,b.top)});
a.addEventListener("blur",()=>{c.hidden=true})}}})()`;

/**
 * A world map shaded by visitors, with a marker on every named city. It draws only
 * what the geography report names, so a place folded into "Other" cannot appear here.
 */
export const WorldMap: FC<{ countries: GeoCountry[]; href: (path: string) => string }> = ({
  countries,
  href,
}) => {
  const byCode = new Map(countries.filter((c) => c.code).map((c) => [c.code as string, c]));
  const max = Math.max(0, ...countries.filter((c) => c.code).map((c) => c.visitors));
  const markers: Marker[] = [];
  for (const country of countries) {
    for (const region of country.regions) {
      for (const city of region.cities) {
        if (city.kind !== "named" || city.lat === null || city.lon === null) continue;
        const [x, y] = project(city.lat, city.lon);
        markers.push({ city, country, region, x, y });
      }
    }
  }
  // Largest first, so a small city drawn later stays on top and can be pointed at.
  markers.sort((a, b) => b.city.visitors - a.city.visitors);
  const maxCity = Math.max(1, ...markers.map((m) => m.city.visitors));

  return (
    <div class="map">
      <svg
        viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
        aria-label="World map of visitors by country and city. The same figures are in the table below."
      >
        {WORLD_SHAPES.map((shape, i) => {
          const country = shape.code ? byCode.get(shape.code) : undefined;
          const use = <use href={`${SPRITE}#${shape.code ?? `x${i}`}`} />;
          if (!country || !shape.code) return <g class="m0">{use}</g>;
          return (
            <a
              href={href(placePath(shape.code))}
              class={`m${shadeStep(country.visitors, max)}`}
              data-tip={country.name}
              data-counts={counts(country)}
            >
              <title>{`${country.name}: ${counts(country)}`}</title>
              {use}
            </a>
          );
        })}
        {markers.map(({ city, country, region, x, y }) => (
          <a
            href={href(placePath(country.code as string, region.code, city.id))}
            class="city"
            data-tip={`${city.name}, ${country.name}`}
            data-counts={counts(city)}
          >
            <title>{`${city.name}, ${country.name}: ${counts(city)}`}</title>
            <circle
              cx={x.toFixed(1)}
              cy={y.toFixed(1)}
              r={(4 + 6 * Math.sqrt(city.visitors / maxCity)).toFixed(1)}
            />
          </a>
        ))}
      </svg>
      <div class="tip" hidden>
        <b />
        <span />
      </div>
      <div class="maplegend">
        <span>Fewer visitors</span>
        {Array.from({ length: MAP_STEPS }, (_, i) => (
          <i class={`m${i + 1}`} />
        ))}
        <span>More</span>
        <span class="dot">
          <i class="city" />
          City
        </span>
      </div>
      <script>{raw(HOVER_SCRIPT)}</script>
    </div>
  );
};

type RowProps = {
  name: string;
  link?: string;
  visitors: number;
  pageviews: number;
  top: number;
};

const Cells: FC<RowProps> = ({ name, link, visitors, pageviews, top }) => (
  <>
    <span class="place" title={name}>
      <i class="bar" style={`width:${((visitors / Math.max(top, 1)) * 100).toFixed(1)}%`} />
      {link ? <a href={link}>{name}</a> : <span class="muted">{name}</span>}
    </span>
    <span class="num">{num(visitors)}</span>
    <span class="num">{num(pageviews)}</span>
  </>
);

/**
 * Countries with their regions and cities beneath them. Rows open with <details>,
 * so they work without scripts. "Other" and "Unknown" rows are not links: there is
 * no place behind them to open.
 */
export const GeographyTable: FC<{ countries: GeoCountry[]; href: (path: string) => string }> = ({
  countries,
  href,
}) => {
  const top = Math.max(1, ...countries.map((c) => c.visitors));
  const cityRow = (country: GeoCountry, region: GeoRegion, city: GeoCity) => (
    <div class="georow l3">
      <Cells
        name={city.name}
        link={
          city.kind === "named" && country.code
            ? href(placePath(country.code, region.code, city.id))
            : undefined
        }
        visitors={city.visitors}
        pageviews={city.pageviews}
        top={top}
      />
    </div>
  );
  const regionRow = (country: GeoCountry, region: GeoRegion) => {
    const cells = (
      <Cells
        name={region.name}
        link={
          region.kind === "named" && country.code
            ? href(placePath(country.code, region.code))
            : undefined
        }
        visitors={region.visitors}
        pageviews={region.pageviews}
        top={top}
      />
    );
    if (region.cities.length === 0) return <div class="georow l2">{cells}</div>;
    return (
      <details>
        <summary class="georow l2">{cells}</summary>
        {region.cities.map((city) => cityRow(country, region, city))}
      </details>
    );
  };
  return (
    <div class="geo t-green">
      <div class="georow head">
        <span>Country, region, city</span>
        <span class="num">Visitors</span>
        <span class="num">Page visits</span>
      </div>
      {countries.map((country) => {
        const cells = (
          <Cells
            name={country.name}
            link={country.code ? href(placePath(country.code)) : undefined}
            visitors={country.visitors}
            pageviews={country.pageviews}
            top={top}
          />
        );
        if (country.regions.length === 0) return <div class="georow l1">{cells}</div>;
        return (
          <details>
            <summary class="georow l1">{cells}</summary>
            {country.regions.map((region) => regionRow(country, region))}
          </details>
        );
      })}
    </div>
  );
};

export const GeographyPanel: FC<{
  countries: GeoCountry[];
  minVisitors: number;
  href: (path: string) => string;
}> = ({ countries, minVisitors, href }) => (
  <div class="panel" id="geography">
    <h2>Where visitors are</h2>
    {countries.length === 0 ? (
      <p class="muted">Nothing in this range.</p>
    ) : (
      <>
        <WorldMap countries={countries} href={href} />
        <GeographyTable countries={countries} href={href} />
        <p class="muted small">
          Select a place to see its own overview. Regions and cities with fewer than {minVisitors}{" "}
          visitors in this range are grouped as "Other" and never named. A visitor seen in two
          places is counted in both. Events recorded before regions and cities were collected show
          as "Unknown".
        </p>
      </>
    )}
  </div>
);
