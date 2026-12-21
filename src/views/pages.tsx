import type { FC } from "hono/jsx";
import type { TokenInfo } from "../auth/credentials.ts";
import type { Viewer } from "../auth/viewer.ts";
import { type Board, LEADERBOARD_DAYS } from "../leaderboard.ts";
import { type Project, YSWS_NOTICE } from "../projects.ts";
import type { AdminChange, AdminEntry } from "../roles.ts";
import type { StripeConnection } from "../stripe/service.ts";
import { Icon, type IconName, Layout } from "./layout.tsx";
import { BoardPanel } from "./leaderboard.tsx";
import { StripeSection } from "./stripe.tsx";

const day = (d: Date) => d.toISOString().slice(0, 10);
const when = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

export const snippetFor = (baseUrl: string, writeKey: string) =>
  `<script defer src="${baseUrl}/t.js" data-project="${writeKey}"></script>`;

const HUES = ["red", "orange", "yellow", "green", "cyan", "blue", "purple"] as const;
const hash = (text: string) => [...text].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

/** A small pseudo-random stream so decorative art is the same on every render. */
function stream(seed: number) {
  let s = seed || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Decoration for the sign-in page: a browser window with a chart in it. Not data. */
const WindowArt: FC = () => (
  <svg viewBox="0 0 320 200" aria-hidden="true">
    <rect width="320" height="200" fill="#1f2d3d" />
    <rect x="28" y="24" width="264" height="152" rx="12" fill="#2c3b4e" />
    <circle cx="44" cy="40" r="3.5" fill="#5f6f84" />
    <circle cx="56" cy="40" r="3.5" fill="#5f6f84" />
    <circle cx="68" cy="40" r="3.5" fill="#5f6f84" />
    <path
      d="M44 132 78 118 112 124 146 92 180 100 214 70 248 78 276 56"
      fill="none"
      stroke="#ff8c37"
      stroke-width="4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M44 150 78 142 112 146 146 126 180 130 214 112 248 116 276 100"
      fill="none"
      stroke="#338eda"
      stroke-width="4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <rect
      x="196"
      y="52"
      width="36"
      height="36"
      rx="10"
      fill="none"
      stroke="#f1c40f"
      stroke-width="2.5"
      stroke-dasharray="5 4"
    />
    <circle cx="214" cy="70" r="6" fill="#ec3750" />
  </svg>
);

/** Decoration for page headers: dots either side of a dashed curve. Not data. */
const ScatterArt: FC = () => {
  const next = stream(11);
  const curve = (x: number) => 95 - 52 * Math.sin((x / 240) * Math.PI * 2 - 2.2);
  const dots = Array.from({ length: 40 }, () => {
    const x = 8 + next() * 224;
    const y = 8 + next() * 174;
    return { x, y, above: y < curve(x) };
  });
  const path = Array.from(
    { length: 25 },
    (_, i) => `${i ? "L" : "M"}${i * 10},${curve(i * 10).toFixed(1)}`,
  ).join("");
  return (
    <svg viewBox="0 0 240 190" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {[48, 96, 144, 192].map((v) => (
        <path
          d={`M${v} 0V190M0 ${v - 10}H240`}
          stroke="var(--line)"
          stroke-width="1.5"
          fill="none"
        />
      ))}
      <path
        d={path}
        fill="none"
        stroke="var(--ink)"
        stroke-width="3"
        stroke-dasharray="9 7"
        stroke-linecap="round"
      />
      {dots.map((d) => (
        <circle
          cx={d.x.toFixed(1)}
          cy={d.y.toFixed(1)}
          r="5.5"
          fill={d.above ? "var(--blue)" : "var(--red)"}
        />
      ))}
    </svg>
  );
};

export const PageHero: FC<{ title: string; lede?: string; children?: unknown }> = ({
  title,
  lede,
  children,
}) => (
  <div class="hero">
    <div>
      <h1>{title}</h1>
      {lede && <p class="lede">{lede}</p>}
      {children}
    </div>
    <div class="art">
      <ScatterArt />
    </div>
  </div>
);

const Step: FC<{ icon: IconName; color: string; title: string; children?: unknown }> = ({
  icon,
  color,
  title,
  children,
}) => (
  <div>
    <span class={`disc lg c-${color}`}>
      <Icon name={icon} />
    </span>
    <b>{title}</b>
    <p>{children}</p>
  </div>
);

const Facts: FC<{ kind: "yes" | "no"; items: string[] }> = ({ kind, items }) => (
  <ul class={`facts ${kind}`}>
    {items.map((item) => (
      <li>
        <Icon name={kind === "yes" ? "check" : "cross"} />
        <span>{item}</span>
      </li>
    ))}
  </ul>
);

export const Landing: FC<{ baseUrl?: string; boards?: Board[]; error?: string }> = ({
  baseUrl = "",
  boards = [],
  error,
}) => (
  <Layout title="Analytics for Hack Club projects">
    <div class="hero red">
      <div>
        <h1>See who visits what you build.</h1>
        <p class="lede">
          Hack a Track is lightweight analytics for Hack Club projects. One script tag, no cookies.
        </p>
        {error && <p class="error">{error}</p>}
        <div class="row">
          <a class="button invert" href="/auth/login">
            Sign in with Hack Club
            <Icon name="arrow" />
          </a>
        </div>
      </div>
      <div class="polaroid">
        <WindowArt />
        One script tag
      </div>
    </div>

    <h2 class="big">How the tracking works</h2>
    <div class="panel steps">
      <Step icon="code" color="yellow" title="You add one script tag">
        It is under 1.5 KB and sets no cookies.
      </Step>
      <Step icon="eye" color="orange" title="A visitor opens a page">
        The script sends the page address, the referring page, the browser's timezone and a random
        ID kept in that browser. When they leave, it sends how long the page was on screen.
      </Step>
      <Step icon="shield" color="red" title="We keep the minimum">
        The country, region and city are worked out from the IP address, then the address is thrown
        away. Known bots are dropped.
      </Step>
      <Step icon="chart" color="blue" title="You read the results">
        Visitors, pages, referrers, a map of where visitors are, time on site and how long visitors
        keep coming back. Export as CSV or ask over MCP.
      </Step>
    </div>
    <div class="panel">
      <h2>The whole setup</h2>
      <pre>{snippetFor(baseUrl, "your-project-key")}</pre>
      <p class="muted">
        Page visits are recorded automatically, including route changes in single-page apps. Not a
        website? Send the same events over HTTP from any app.
      </p>
    </div>
    <div class="grid">
      <div class="panel">
        <h2>What is stored for each event</h2>
        <Facts
          kind="yes"
          items={[
            "The time",
            "The page path, without the query string",
            "The referring site's hostname",
            "UTM campaign tags",
            "Country, region, city and timezone",
            "How long each page was on screen",
            "Device type, browser and operating system",
            "The random visitor ID",
            "Names and properties of events you send yourself",
          ]}
        />
      </div>
      <div class="panel">
        <h2>What is never stored</h2>
        <Facts
          kind="no"
          items={[
            "IP addresses",
            "Coordinates, or any location finer than the city",
            "Full user-agent strings",
            "Cookies",
            "Full referrer addresses",
            "Query strings, other than UTM tags",
          ]}
        />
        <p class="muted small">
          Reports only name a region or city once it has at least five visitors in the period being
          looked at. Smaller places are grouped as "Other". The CSV export is the raw events, city
          included.
        </p>
      </div>
    </div>

    <div class="head">
      <h2 class="big">Leaderboard</h2>
      <a class="button quiet" href="/leaderboard">
        See the full leaderboard
        <Icon name="arrow" />
      </a>
    </div>
    <div class="grid">
      {boards.map((board) => (
        <BoardPanel board={board} />
      ))}
    </div>
    <p class="muted">
      Totals across each member's projects. Project names and the sites being tracked are never
      shown, and members can appear as Anonymous.
    </p>
  </Layout>
);

export const LeaderboardPage: FC<{
  viewer: Viewer | null;
  boards: Board[];
  anonymous: boolean;
  /** Present only for a member with Stripe connected: whether they show their revenue. */
  revenue?: boolean;
  saved?: boolean;
}> = ({ viewer, boards, anonymous, revenue, saved }) => (
  <Layout title="Leaderboard" viewer={viewer} nav="leaderboard">
    <PageHero
      title="Leaderboard"
      lede={`Totals across each member's projects over the last ${LEADERBOARD_DAYS} days. Project names and the sites being tracked are never shown.`}
    />
    {saved && (
      <div class="notice ok">
        <Icon name="check" />
        <span>Saved.</span>
      </div>
    )}
    <div class="grid">
      {boards.map((board) => (
        <BoardPanel board={board} />
      ))}
    </div>
    {viewer ? (
      <form method="post" action="/leaderboard/anonymous" class="panel">
        <h2>How you appear</h2>
        <label class="check">
          <input type="checkbox" name="anonymous" checked={anonymous} />
          <span>Anonymous mode</span>
        </label>
        <p class="muted">
          Your place and numbers stay on the leaderboard, but your name is replaced with
          "Anonymous". With it off, only your first name is shown.
        </p>
        {revenue !== undefined && (
          <>
            <input type="hidden" name="revenue_offered" value="1" />
            <label class="check">
              <input type="checkbox" name="revenue" checked={revenue} />
              <span>Show my revenue on the leaderboard</span>
            </label>
            <p class="muted">
              Off unless you turn it on. When on, the revenue board shows your net verified revenue
              over the last {LEADERBOARD_DAYS} days, added up across your projects and rounded to
              whole US dollars. Nothing else about your payments is shown.
            </p>
          </>
        )}
        <p>
          <button type="submit">Save</button>
        </p>
      </form>
    ) : (
      <p class="muted">
        This page is public. <a href="/auth/login">Sign in</a> to see your own place or to appear as
        Anonymous.
      </p>
    )}
  </Layout>
);

/** Decoration for a project card, seeded by the project so each one looks its own. Not data. */
const CardArt: FC<{ project: Project }> = ({ project }) => {
  const seed = hash(project.id);
  const hue = `var(--${HUES[seed % HUES.length]})`;
  const next = stream(seed);
  const cells = Array.from({ length: 27 }, (_, i) => ({
    x: 96 + (i % 9) * 17,
    y: 12 + Math.floor(i / 9) * 17,
    on: next() > 0.62,
  }));
  return (
    <svg viewBox="0 0 250 72" aria-hidden="true">
      <rect x="4" y="6" width="60" height="60" rx="16" fill={hue} />
      <text x="34" y="47" text-anchor="middle" fill="#1f2d3d">
        {[...project.name][0]?.toUpperCase()}
      </text>
      {cells.map((c) => (
        <rect x={c.x} y={c.y} width="12" height="12" rx="3" fill={c.on ? hue : "var(--night-2)"} />
      ))}
    </svg>
  );
};

const SharingTag: FC<{ shared: boolean }> = ({ shared }) => (
  <span class={shared ? "tag shared" : "tag"}>{shared ? "Shared with Hack Club" : "Private"}</span>
);

export const ProjectList: FC<{
  viewer: Viewer;
  projects: Project[];
  title: string;
  showOwner?: boolean;
}> = ({ viewer, projects, title, showOwner }) => (
  <Layout title={title} viewer={viewer} nav={showOwner ? "shared" : "projects"}>
    <PageHero
      title={title}
      lede={
        showOwner ? "Every project shared with the Hack Club team." : "One project per site or app."
      }
    />
    {projects.length === 0 ? (
      <div class="empty">
        <b>{showOwner ? "No projects are shared yet." : "No projects yet."}</b>
        {!showOwner && (
          <>
            <p>Create one to get a snippet.</p>
            <p>
              <a class="button" href="/projects/new">
                <Icon name="plus" />
                New project
              </a>
            </p>
          </>
        )}
      </div>
    ) : (
      <div class="cards">
        {projects.map((p) => (
          <a class="card" href={`/projects/${p.id}`}>
            <div class="top">
              <CardArt project={p} />
            </div>
            <div class="body">
              <SharingTag shared={p.shared} />
              <b>{p.name}</b>
            </div>
            <div class="foot">
              <span>
                {showOwner ? (p.ownerId === viewer.id ? "You" : p.ownerName || p.ownerEmail) : ""}
              </span>
              <span>Created {day(p.createdAt)}</span>
            </div>
          </a>
        ))}
        {!showOwner && (
          <a class="card dashed" href="/projects/new">
            <Icon name="plus" />
            New project
          </a>
        )}
      </div>
    )}
  </Layout>
);

const SharingField: FC<{ shared: boolean }> = ({ shared }) => (
  <>
    <label class="check">
      <input type="checkbox" name="shared" checked={shared} />
      <span>Share with the Hack Club team</span>
    </label>
    <p class="muted">Hack Club admins can view this project's dashboard. They cannot change it.</p>
    <div class="notice">
      <Icon name="info" />
      <span>{YSWS_NOTICE}</span>
    </div>
  </>
);

export const NewProject: FC<{
  viewer: Viewer;
  name?: string;
  shared?: boolean;
  error?: string;
}> = ({ viewer, name = "", shared = true, error }) => (
  <Layout title="New project" viewer={viewer} nav="projects">
    <PageHero title="New project" lede="Name it, choose who can see it, and get your snippet." />
    <form method="post" action="/projects" class="panel">
      {error && <p class="error">{error}</p>}
      <label for="name">Name</label>
      <input type="text" id="name" name="name" value={name} maxlength={64} required autofocus />
      <p class="muted">One project per site or app. Its data is kept separate from every other.</p>
      <SharingField shared={shared} />
      <p>
        <button type="submit">Create project</button>
      </p>
    </form>
  </Layout>
);

export const SetupInstructions: FC<{ baseUrl: string; project: Project }> = ({
  baseUrl,
  project,
}) => (
  <>
    <h2>1. Add this to every page</h2>
    <pre>{snippetFor(baseUrl, project.writeKey)}</pre>
    <p class="muted">
      That is all a website needs. Page visits are recorded automatically, including route changes
      in single-page apps.
    </p>
    <h2>2. Optional: record your own events</h2>
    <pre>{`analytics.track("signup", { plan: "free" })`}</pre>
    <h2>Not a website?</h2>
    <p class="muted">
      Send events over HTTP from any app. Generate a random visitor ID once per install and reuse
      it.
    </p>
    <pre>{`curl -X POST ${baseUrl}/ingest \\
  -H 'content-type: application/json' \\
  -d '{"key":"${project.writeKey}","type":"pageview","visitor":"<random-id>","path":"/home"}'`}</pre>
    <p class="muted">
      The snippet stores a random ID in your visitors' browsers. Depending on where they live, you
      may need their consent first. See the setup guide.
    </p>
  </>
);

export const SetupPage: FC<{ viewer: Viewer; baseUrl: string; project: Project }> = ({
  viewer,
  baseUrl,
  project,
}) => (
  <Layout title={`Set up ${project.name}`} viewer={viewer} nav="projects">
    <PageHero title={`Set up ${project.name}`} lede="Add the snippet, then load a page.">
      <div class="row">
        <a class="button" href={`/projects/${project.id}`}>
          Go to dashboard
          <Icon name="arrow" />
        </a>
      </div>
    </PageHero>
    <div class="panel">
      <SetupInstructions baseUrl={baseUrl} project={project} />
    </div>
  </Layout>
);

export const ProjectSettings: FC<{
  viewer: Viewer;
  project: Project;
  error?: string;
  saved?: boolean;
  /** Absent when verified revenue is not configured. */
  stripe?: { connection: StripeConnection | null; error?: string; started?: boolean };
}> = ({ viewer, project, error, saved, stripe }) => (
  <Layout title={`${project.name} settings`} viewer={viewer} nav="projects">
    <PageHero title={`${project.name} settings`}>
      <div class="row">
        <a class="button quiet" href={`/projects/${project.id}`}>
          Back to dashboard
        </a>
      </div>
    </PageHero>
    {error && <p class="error">{error}</p>}
    {saved && (
      <div class="notice ok">
        <Icon name="check" />
        <span>Saved.</span>
      </div>
    )}
    <form method="post" action={`/projects/${project.id}/settings`} class="panel">
      <label for="name">Name</label>
      <input type="text" id="name" name="name" value={project.name} maxlength={64} required />
      <SharingField shared={project.shared} />
      <label for="origins">Allowed origins</label>
      <textarea id="origins" name="origins" placeholder="https://example.com">
        {project.allowedOrigins.join("\n")}
      </textarea>
      <p class="muted">
        One per line. When set, browsers on any other site cannot send events to this project. Leave
        empty to accept events from anywhere.
      </p>
      <p>
        <button type="submit">Save</button>
      </p>
    </form>
    <div class="panel">
      <h2>Write key</h2>
      <p>
        <code>{project.writeKey}</code>
      </p>
      <p class="muted">
        This key is public: it can only add events. Rotating it stops the old key working at once,
        so update your snippet straight after.
      </p>
      <form method="post" action={`/projects/${project.id}/rotate-key`}>
        <button type="submit" class="quiet">
          Rotate write key
        </button>
      </form>
    </div>
    {stripe && <StripeSection project={project} {...stripe} />}
    <div class="panel">
      <h2>Delete project</h2>
      <p class="muted">
        This permanently deletes the project, every event it has recorded, its reported sales, and
        any Stripe key and verified revenue stored for it. Type the project name to confirm.
      </p>
      <form method="post" action={`/projects/${project.id}/delete`} class="row">
        <input type="text" name="confirm" placeholder={project.name} autocomplete="off" required />
        <button type="submit" class="danger">
          Delete project
        </button>
      </form>
    </div>
  </Layout>
);

export const mcpConfigFor = (baseUrl: string, token: string) =>
  JSON.stringify(
    {
      mcpServers: {
        "hack-a-track": {
          type: "http",
          url: `${baseUrl}/mcp`,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );

export const TokensPage: FC<{
  viewer: Viewer;
  baseUrl: string;
  tokens: TokenInfo[];
  created?: { name: string; value: string };
  error?: string;
}> = ({ viewer, baseUrl, tokens, created, error }) => {
  const shown = created?.value ?? "<your-token>";
  return (
    <Layout title="Tokens & MCP" viewer={viewer} nav="tokens">
      <PageHero
        title="Tokens & MCP"
        lede="A personal access token lets your scripts and AI tools read the Hack a Track data you can see. It cannot change anything."
      />
      {error && <p class="error">{error}</p>}
      {created && (
        <div class="panel">
          <h2>Token "{created.name}" created</h2>
          <p>Copy it now. It will not be shown again.</p>
          <pre>{created.value}</pre>
        </div>
      )}
      <form method="post" action="/tokens" class="panel">
        <h2>Create a token</h2>
        <div class="row">
          <input type="text" name="name" placeholder="e.g. laptop" maxlength={64} required />
          <button type="submit">Create token</button>
        </div>
      </form>
      <div class="panel">
        <h2>Your tokens</h2>
        {tokens.length === 0 ? (
          <p class="muted">No tokens yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Created</th>
                <th>Last used</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => (
                <tr>
                  <td>{t.name}</td>
                  <td>{day(t.createdAt)}</td>
                  <td>{t.lastUsedAt ? when(t.lastUsedAt) : "Never"}</td>
                  <td class="num">
                    <form method="post" action={`/tokens/${t.id}/revoke`}>
                      <button type="submit" class="quiet">
                        Revoke
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div class="panel" id="api">
        <h2>Use the API</h2>
        <p>
          The <a href="/docs/api">API</a> reads projects by their owner's Hack Club Auth ID. This is
          yours:
        </p>
        <div class="idrow">
          <input
            type="text"
            id="hca-id"
            value={viewer.sub}
            readonly
            aria-label="Your Hack Club Auth ID"
            onclick="this.select()"
          />
          <button
            type="button"
            class="quiet"
            onclick="navigator.clipboard.writeText(document.getElementById('hca-id').value).then(()=>{this.textContent='Copied'})"
          >
            Copy
          </button>
        </div>
        <pre>{`curl '${baseUrl}/api/v1/users/${encodeURIComponent(viewer.sub)}/projects' \\
  -H 'Authorization: Bearer ${shown}'`}</pre>
        <p class="muted">
          A YSWS program that asks for your Hack Club Auth ID can read the projects you have shared
          with the Hack Club team, and nothing else. <a href="/docs/api">Read the API docs</a>.
        </p>
      </div>
      <div class="panel">
        <h2>Connect an AI tool over MCP</h2>
        <p>
          Endpoint: <code>{baseUrl}/mcp</code>
        </p>
        <p class="muted">Claude Code:</p>
        <pre>{`claude mcp add --transport http hack-a-track ${baseUrl}/mcp \\
  --header "Authorization: Bearer ${shown}"`}</pre>
        <p class="muted">
          Cursor, VS Code and other tools that read an <code>mcpServers</code> config:
        </p>
        <pre>{mcpConfigFor(baseUrl, shown)}</pre>
        <p class="muted">
          Any MCP client works if it supports streamable HTTP and a custom Authorization header.
        </p>
      </div>
    </Layout>
  );
};

export const AdminsPage: FC<{
  viewer: Viewer;
  superadminSlackId: string;
  admins: AdminEntry[];
  changes: AdminChange[];
  error?: string;
}> = ({ viewer, superadminSlackId, admins, changes, error }) => (
  <Layout title="Admins" viewer={viewer} nav="admins">
    <PageHero
      title="Admins"
      lede="Admins can view the dashboard of every project shared with the Hack Club team. They cannot see private projects or change anything. Only you can add or remove admins."
    />
    {error && <p class="error">{error}</p>}
    <form method="post" action="/admin/admins" class="panel">
      <h2>Add an admin</h2>
      <div class="row">
        <input type="text" name="slack_id" placeholder="Slack ID, e.g. U0123ABCD" required />
        <button type="submit">Add admin</button>
      </div>
      <p class="muted">
        They get access the next time they load a page, or on their first sign-in.
      </p>
    </form>
    <div class="panel">
      <h2>Current admins</h2>
      <table>
        <thead>
          <tr>
            <th>Slack ID</th>
            <th>Account</th>
            <th>Added</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>{superadminSlackId}</code>
            </td>
            <td>Superadmin (set in configuration)</td>
            <td />
            <td />
          </tr>
          {admins.map((a) => (
            <tr>
              <td>
                <code>{a.slackId}</code>
              </td>
              <td>{a.email ? `${a.name || a.email} (${a.email})` : "Has not signed in yet"}</td>
              <td>{day(a.addedAt)}</td>
              <td class="num">
                <form method="post" action="/admin/admins/remove">
                  <input type="hidden" name="slack_id" value={a.slackId} />
                  <button type="submit" class="quiet">
                    Remove
                  </button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <div class="panel">
      <h2>Change record</h2>
      {changes.length === 0 ? (
        <p class="muted">No changes yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Action</th>
              <th>Slack ID</th>
              <th>By</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((c) => (
              <tr>
                <td>{when(c.at)}</td>
                <td>{c.action === "add" ? "Added" : "Removed"}</td>
                <td>
                  <code>{c.slackId}</code>
                </td>
                <td>{c.actorName || c.actorEmail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  </Layout>
);

export const NotFound: FC<{ viewer?: Viewer | null }> = ({ viewer }) => (
  <Layout title="Not found" viewer={viewer}>
    <div class="empty">
      <b>Not found</b>
      <p>That page does not exist.</p>
      <p>
        <a class="button" href="/">
          Back to projects
        </a>
      </p>
    </div>
  </Layout>
);
