import type { FC } from "hono/jsx";
import {
  API_BASE,
  curlFor,
  ERROR_TEXT,
  OPERATIONS,
  type OpenApiDocument,
  type Operation,
} from "../api/openapi.ts";
import { ERROR_CODES, type ErrorCode } from "../api/schema.ts";
import type { Viewer } from "../auth/viewer.ts";
import { Layout } from "./layout.tsx";
import { PageHero } from "./pages.tsx";

type Schema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: string[];
};
type Field = { name: string; type: string; description: string };

const typeOf = (s: Schema): string => {
  const types = [s.type ?? "object"].flat();
  const base = types.filter((t) => t !== "null").join(" or ");
  const named = base === "array" ? `list of ${typeOf(s.items ?? {})}` : base;
  return types.includes("null") ? `${named} or null` : named;
};

/** Every field of a response, nested ones written as "project.owner.id" and "projects[].name". */
export function fieldsOf(schema: Schema, prefix = ""): Field[] {
  const out: Field[] = [];
  for (const [key, value] of Object.entries(schema.properties ?? {})) {
    const name = prefix + key;
    const inner = value.type === "array" ? value.items : value;
    const description = [value.description, value.enum && `One of: ${value.enum.join(", ")}.`]
      .filter(Boolean)
      .join(" ");
    out.push({ name, type: typeOf(value), description });
    if (inner?.properties) {
      out.push(...fieldsOf(inner, `${name}${value.type === "array" ? "[]" : ""}.`));
    }
  }
  return out;
}

const FieldTable: FC<{ fields: Field[] }> = ({ fields }) => (
  <div class="scroll">
    <table>
      <thead>
        <tr>
          <th>Field</th>
          <th>Type</th>
          <th>Meaning</th>
        </tr>
      </thead>
      <tbody>
        {fields.map((f) => (
          <tr>
            <td>
              <code>{f.name}</code>
            </td>
            <td>{f.type}</td>
            <td>{f.description}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** The schema of an operation's successful response, as the document publishes it. */
function successSchema(document: OpenApiDocument, op: Operation): Schema | undefined {
  const ok = document.paths[op.path]?.[op.method]?.responses["200"] as
    | { content?: { "application/json"?: { schema?: Schema } } }
    | undefined;
  return ok?.content?.["application/json"]?.schema;
}

/** The public API documentation, rendered from the same document served as openapi.json. */
export const ApiDocsPage: FC<{
  viewer: Viewer | null;
  baseUrl: string;
  rateLimitPerMinute: number;
  document: OpenApiDocument;
}> = ({ viewer, baseUrl, rateLimitPerMinute, document }) => {
  const detail = OPERATIONS.find((op) => op.operationId === "getProjectById");
  const reportsSchema = detail && successSchema(document, detail)?.properties?.reports;
  return (
    <Layout title="API" viewer={viewer} nav="api">
      <PageHero
        title="API"
        lede="Read a user's projects and their analytics over HTTP. Read-only, with the same figures the dashboard shows."
      />

      <div class="panel" id="authentication">
        <h2>Authentication</h2>
        <p>
          Every request needs a personal access token sent as a Bearer token. Create one under{" "}
          <a href="/tokens">Tokens &amp; MCP</a>. A token acts as the person who created it and can
          change nothing.
        </p>
        <pre>{"Authorization: Bearer pat_your_token"}</pre>
        <p class="muted">
          Project write keys (<code>pk_...</code>) and browser sessions are not accepted. The base
          address is{" "}
          <code>
            {baseUrl}
            {API_BASE}
          </code>
          .
        </p>
      </div>

      <div class="panel" id="access">
        <h2>Who can read what</h2>
        <p>
          Both operations name a user by their Hack Club Auth ID, the ID issued when they sign in
          with Hack Club. Yours is shown under <a href="/tokens">Tokens &amp; MCP</a>.
        </p>
        <ul>
          <li>
            <b>Your own ID:</b> all your projects, shared or not.
          </li>
          <li>
            <b>Someone else's ID, as a Hack Club admin:</b> the projects that person has shared with
            the Hack Club team.
          </li>
          <li>
            <b>Someone else's ID, otherwise:</b> nothing.
          </li>
        </ul>
        <p class="muted">
          The ID in the address says whose projects to look at. It never decides who you are: that
          comes from the token alone. Access is checked on every request, so it ends as soon as a
          project stops being shared or an admin is removed.
        </p>
      </div>

      {OPERATIONS.map((op) => {
        const spec = document.paths[op.path]?.[op.method];
        if (!spec) return null;
        const response = successSchema(document, op);
        if (!response) return null;
        return (
          <div class="panel" id={op.operationId}>
            <h2>{op.operationId}</h2>
            <pre>{`GET ${API_BASE}${op.path}`}</pre>
            <p>{spec.description}</p>
            <h3>Parameters</h3>
            <div class="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Where</th>
                    <th>Required</th>
                    <th>Meaning</th>
                  </tr>
                </thead>
                <tbody>
                  {spec.parameters.map((p) => (
                    <tr>
                      <td>
                        <code>{p.name}</code>
                      </td>
                      <td>{p.in}</td>
                      <td>{p.required ? "yes" : "no"}</td>
                      <td>{p.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3>Example</h3>
            <pre>{curlFor(baseUrl, op)}</pre>
            <pre>{JSON.stringify(op.example.body, null, 2)}</pre>
            <h3>Response</h3>
            <FieldTable fields={fieldsOf(response).filter((f) => !f.name.startsWith("reports."))} />
            <p class="muted">
              Errors:{" "}
              {op.errors.map((code, i) => (
                <>
                  {i > 0 && ", "}
                  <code>
                    {ERROR_CODES[code]} {code}
                  </code>
                </>
              ))}
              .
            </p>
          </div>
        );
      })}

      {reportsSchema && (
        <div class="panel" id="reports">
          <h2>Reports</h2>
          <p>
            <code>getProjectById</code> returns these under <code>reports</code>. Ask for some of
            them with <code>include</code>, for example <code>include=overview,timeseries</code>, to
            get a faster and smaller response.
          </p>
          <FieldTable fields={fieldsOf(reportsSchema)} />
        </div>
      )}

      <div class="panel" id="errors">
        <h2>Errors</h2>
        <p>Every error has the same form:</p>
        <pre>
          {JSON.stringify({ error: { code: "not_found", message: "No such project." } }, null, 2)}
        </pre>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Code</th>
                <th>Meaning</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(ERROR_CODES) as ErrorCode[]).map((code) => (
                <tr>
                  <td>{ERROR_CODES[code]}</td>
                  <td>
                    <code>{code}</code>
                  </td>
                  <td>{ERROR_TEXT[code]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel" id="limits">
        <h2>Limits</h2>
        <p>
          Each token may send {rateLimitPerMinute} requests a minute. Past that, requests get{" "}
          <code>429 rate_limited</code> with a <code>Retry-After</code> header giving the seconds to
          wait. Other tokens are not affected.
        </p>
        <p class="muted">
          Responses never contain project write keys, email addresses, Slack IDs or tokens. A region
          or city is only named once it has enough visitors in the range. The machine-readable
          description of this API is at{" "}
          <a href={`${API_BASE}/openapi.json`}>{API_BASE}/openapi.json</a> (OpenAPI 3.1).
        </p>
      </div>
    </Layout>
  );
};
