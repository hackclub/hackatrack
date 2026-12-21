import type { FC } from "hono/jsx";
import type { Project } from "../projects.ts";
import { type StripeConnection, SYNC_DAYS } from "../stripe/service.ts";
import { Icon } from "./layout.tsx";

/**
 * The permissions the key is created with: read charges and read disputes, nothing else.
 * These are Stripe's own names for them, as its permission errors spell them.
 */
export const STRIPE_KEY_PERMISSIONS = ["rak_charge_read", "rak_dispute_read"];

/**
 * Stripe's key-creation page with the name and permissions already filled in, so the
 * member only has to press "Create key". It opens in whichever account they are signed in to.
 */
export const STRIPE_KEY_URL = `https://dashboard.stripe.com/apikeys/create?name=${encodeURIComponent(
  "Hack a Track",
)}&${STRIPE_KEY_PERMISSIONS.map((p, i) => `permissions[${i}]=${p}`).join("&")}`;

export const when = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

const KeyForm: FC<{ project: Project; label: string; button: string }> = ({
  project,
  label,
  button,
}) => (
  <form method="post" action={`/projects/${project.id}/stripe/connect`}>
    <label for="stripe-key">{label}</label>
    <div class="row">
      <input
        type="password"
        id="stripe-key"
        name="key"
        placeholder="rk_live_..."
        autocomplete="off"
        spellcheck={false}
        maxlength={255}
        required
      />
      <button type="submit">{button}</button>
    </div>
  </form>
);

const HowToCreate: FC = () => (
  <>
    <p>
      <a class="button quiet" href={STRIPE_KEY_URL} target="_blank" rel="noopener noreferrer">
        Create a read-only key in Stripe
        <Icon name="arrow" />
      </a>
    </p>
    <ol>
      <li>Scroll down and press "Create key".</li>
      <li>
        Do not change the permissions. The link sets <b>Read</b> on <b>Charges</b> and{" "}
        <b>Disputes</b> and nothing else.
      </li>
      <li>Paste the key here. It starts with rk_live_.</li>
      <li>Do not delete the key in Stripe, or revenue can no longer be refreshed.</li>
    </ol>
  </>
);

/** The Stripe part of project settings. Never renders a key, only its last four characters. */
export const StripeSection: FC<{
  project: Project;
  connection: StripeConnection | null;
  error?: string;
  started?: boolean;
}> = ({ project, connection, error, started }) => (
  <div class="panel" id="stripe">
    <h2>Verified revenue from Stripe</h2>
    {error && <p class="error">{error}</p>}
    {!connection ? (
      <>
        <p>
          Connect your Stripe account with a read-only key, and this project's dashboard shows what
          it earns, checked against Stripe. Only verified revenue can count on the leaderboard.
        </p>
        <HowToCreate />
        <KeyForm project={project} label="Restricted Stripe key" button="Connect Stripe" />
        <p class="muted small">
          Hack a Track reads your payments once an hour and keeps, for each one, its Stripe ID,
          amount, refunded and disputed amounts, currency and time. It keeps no customer names,
          emails, card details or descriptions. Your key is stored encrypted and is never shown
          again. A full secret key is refused, and so is a restricted key that is allowed to create
          charges.
        </p>
      </>
    ) : (
      <>
        {connection.keyRejected ? (
          <div class="notice" data-stripe="rejected">
            <Icon name="info" />
            <span>
              Stripe no longer accepts the key ending in {connection.keyLast4}. Revenue is not being
              refreshed, and this project does not count on the leaderboard until you add a new key.
            </span>
          </div>
        ) : connection.lastSyncedAt ? (
          <p data-stripe="connected">
            Connected with the key ending in <code>{connection.keyLast4}</code>. Last refreshed{" "}
            {when(connection.lastSyncedAt)}.
          </p>
        ) : (
          <p data-stripe="importing">
            Connected with the key ending in <code>{connection.keyLast4}</code>. Importing the last{" "}
            {SYNC_DAYS.connect} days of payments. Reload in a moment.
          </p>
        )}
        {started && (
          <div class="notice ok">
            <Icon name="check" />
            <span>Re-import started. Figures update in a moment.</span>
          </div>
        )}
        {connection.keyRejected && <HowToCreate />}
        <KeyForm
          project={project}
          label={connection.keyRejected ? "New restricted key" : "Replace the key"}
          button="Save key"
        />
        <p class="muted small">
          A replacement must be for the same Stripe account. To use a different account, disconnect
          first.
        </p>
        <div class="row">
          {!connection.keyRejected && (
            <form method="post" action={`/projects/${project.id}/stripe/sync`}>
              <button type="submit" class="quiet">
                Re-import the last {SYNC_DAYS.manual} days
              </button>
            </form>
          )}
          <form method="post" action={`/projects/${project.id}/stripe/disconnect`}>
            <button type="submit" class="danger">
              Disconnect Stripe
            </button>
          </form>
        </div>
        <p class="muted small">
          Disconnecting deletes the stored key and this project's verified revenue from Hack a
          Track. It cannot delete the key at Stripe: do that yourself under Developers, API keys.
        </p>
      </>
    )}
  </div>
);
