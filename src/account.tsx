import { useState, useEffect, type FormEvent, type ReactNode } from "react";
import {
  ShieldCheck,
  ArrowRight,
  Layers3,
  Building2,
  KeyRound,
  LogOut,
  Globe2,
} from "lucide-react";
import QRCode from "qrcode";
import {
  request,
  Fault,
  selectSpace,
  signOut,
  provider,
  providerError,
  message,
  type Setup,
  type Profile,
  type Session,
  type Management,
} from "./session";
import { Modal } from "./ui";

import { offerGoogle, type Prompt } from "./google";
import { usernameHelp, usernamePattern } from "./username";

function Username({ current }: { current?: string }) {
  return (
    <label>
      Username
      <input
        name="username"
        defaultValue={current}
        required
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        pattern={usernamePattern}
        title={usernameHelp}
        maxLength={24}
        placeholder="alex_lee"
      />
      <span className="usernameHelp">{usernameHelp}</span>
    </label>
  );
}

export function Gate({ children }: { children: (s: Session) => ReactNode }) {
  const [session, ready] = useState<Session>();
  const [setup, configure] = useState<Setup>();
  const [step, setStep] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [error, report] = useState("");
  useEffect(() => {
    async function load() {
      const params = new URLSearchParams(location.search);
      const token = params.get("token");
      if (token) {
        history.replaceState(null, "", location.pathname);
        setResetToken(token);
      }
      const setup = await request<Setup>("setup");
      configure(setup);
      if (token) {
        setStep("Reset password");
        return;
      }
      if (params.has("error")) {
        report(providerError(params.get("error") ?? ""));
        history.replaceState(null, "", location.pathname + location.hash);
      }
      const profile = await request<Profile>("me");
      const choice = Number(sessionStorage.getItem("relay.space"));
      let space =
        profile.spaces.find((s) => s.id === choice && !s.locked)?.id ??
        profile.personal;
      let org: Management;
      try {
        org = await request<Management>("management", undefined, space);
      } catch (e) {
        if (space === profile.personal) throw e;
        space = profile.personal;
        org = await request<Management>("management", undefined, space);
        report(message(e));
      }
      ready({ setup, profile, org, space });
    }
    load().catch((e) => {
      if (e instanceof Fault && e.status === 401) setStep("Sign in");
      else if (e instanceof Fault && e.status === 428)
        setStep("Two-factor verification");
      else report(message(e));
    });
  }, []);
  if (session)
    return (
      <>
        {error && (
          <button role="alert" onClick={() => report("")}>
            {error} · Dismiss
          </button>
        )}
        {children(session)}
      </>
    );
  if (!setup || !step)
    return (
      <div className="empty">
        {error || "Loading Relay…"}
        {error && <button onClick={() => location.reload()}>Retry</button>}
      </div>
    );
  return (
    <Login
      setup={setup}
      step={step}
      resetToken={resetToken}
      change={(s) => {
        setResetToken("");
        report("");
        setStep(s);
      }}
      error={error}
      report={report}
    />
  );
}
function Login({
  setup,
  step,
  resetToken,
  change,
  error,
  report,
}: {
  setup: Setup;
  step: string;
  resetToken: string;
  change: (v: string) => void;
  error: string;
  report: (s: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [backup, setBackup] = useState(false);
  const [email, mail] = useState("");
  const [pendingVerification, setPendingVerification] = useState("");
  async function resendVerification() {
    report("");
    setBusy(true);
    try {
      await request("auth/send-verification-email", {
        email: pendingVerification,
        callbackURL: location.origin + "/",
      });
      setNotice(
        setup.local
          ? "Check Relay’s .data/mail folder for the latest link."
          : "Check your inbox for the latest verification link.",
      );
    } catch (e) {
      report(message(e));
    } finally {
      setBusy(false);
    }
  }
  const join = step === "Create account",
    login = step === "Sign in",
    verify = step === "Two-factor verification",
    reset = step === "Reset password",
    forgot = step === "Recover password";
  // Offer One Tap once, before any manual sign-in, recovery or MFA activity.
  const [offer, setOffer] = useState(
    login && !error && setup.providers.includes("google"),
  );
  useEffect(() => {
    if (!offer) return;
    return offerGoogle(
      request<Prompt>("auth/google/prompt", {}),
      async (token, nonce) => {
        setOffer(false);
        setBusy(true);
        try {
          const result = await request<{ twoFactorRedirect?: boolean }>(
            "auth/sign-in/social",
            {
              provider: "google",
              idToken: { token, nonce },
            },
          );
          if (result.twoFactorRedirect) {
            setBusy(false);
            change("Two-factor verification");
          } else location.reload();
        } catch (e) {
          report(providerError(message(e)));
          setBusy(false);
        }
      },
    );
  }, [offer]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setOffer(false);
    const fields = new FormData(e.currentTarget),
      password = fields.get("password");
    report("");
    setNotice("");
    setBusy(true);
    try {
      if (verify) {
        await request(
          "auth/two-factor/verify-" + (backup ? "backup-code" : "totp"),
          { code: fields.get("code") },
        );
      } else if (reset) {
        await request("auth/reset-password", {
          token: resetToken,
          newPassword: password,
        });
        change("Sign in");
        setNotice("Password updated. Sign in again.");
        return;
      } else if (forgot || join) {
        if (join) {
          await request("auth/sign-up/email", {
            name: fields.get("name"),
            username: fields.get("username"),
            email,
            password,
            callbackURL: location.origin + "/",
          });
          setPendingVerification(email);
        } else {
          setPendingVerification("");
          await request("auth/request-password-reset", {
            email,
            redirectTo: location.origin + "/",
          });
        }
        change("Sign in");
        setNotice(
          (join
            ? "Open the verification link before signing in."
            : "Check your password reset link.") +
            (setup.local
              ? " Find the latest message in Relay’s .data/mail folder."
              : " Check your inbox."),
        );
        return;
      } else {
        const result = await request<{ twoFactorRedirect?: boolean }>(
          email.trim().includes("@", 1)
            ? "auth/sign-in/email"
            : "auth/sign-in/username",
          email.trim().includes("@", 1)
            ? { email: email.trim(), password }
            : { username: email.trim().replace(/^@/, ""), password },
        );
        if (result.twoFactorRedirect) {
          change("Two-factor verification");
          return;
        }
      }
      location.reload();
    } catch (e) {
      report(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <section
        className="loginBox"
        onInput={() => setOffer(false)}
        onClickCapture={() => setOffer(false)}
      >
        <div className="wordmark">
          <Layers3 /> Relay
        </div>
        <h1>{step}</h1>
        <p>
          {join
            ? "Start with your own private workspace."
            : verify
              ? "Enter a code to finish signing in."
              : forgot
                ? "We’ll send a link to your registered address."
                : reset
                  ? "Choose a new password."
                  : "Continue to your workspace."}
        </p>
        <form className="stack" key={step} onSubmit={submit}>
          {join && (
            <label>
              Full name
              <input
                name="name"
                required
                autoComplete="name"
                pattern=".*\S.*"
                maxLength={80}
              />
            </label>
          )}
          {join && <Username />}
          {!verify && !reset && (
            <label>
              {login ? "Email address or username" : "Email address"}
              <input
                type={login ? "text" : "email"}
                name="email"
                value={email}
                onChange={(e) => {
                  mail(e.target.value);
                  setNotice("");
                }}
                required
                autoComplete={login ? "username" : "email"}
                autoCapitalize="none"
                placeholder={
                  login ? "you@example.com or alex_lee" : "you@example.com"
                }
              />
            </label>
          )}
          {!verify && !forgot && (
            <label>
              Password
              <input
                type="password"
                autoComplete={login ? "current-password" : "new-password"}
                name="password"
                required
                minLength={12}
                maxLength={128}
                placeholder="At least 12 characters"
              />
            </label>
          )}
          {verify && (
            <label>
              {backup ? "Recovery code" : "Authenticator code"}
              <input name="code" required autoComplete="one-time-code" />
            </label>
          )}
          {error && <div role="alert">{error}</div>}
          {notice && <div className="notice">{notice}</div>}
          {login && pendingVerification && pendingVerification === email && (
            <button
              className="text"
              type="button"
              disabled={busy}
              onClick={resendVerification}
            >
              Resend verification email
            </button>
          )}
          <button className="primary" disabled={busy}>
            {busy
              ? "Please wait…"
              : verify
                ? "Verify"
                : forgot
                  ? "Send reset link"
                  : step}
            <ArrowRight />
          </button>
        </form>
        {(join || login) &&
          setup.providers.map((p) => (
            <button
              key={p}
              className="outline"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                provider(p).catch((e) => {
                  report(message(e));
                  setBusy(false);
                });
              }}
            >
              Continue with {p === "google" ? "Google" : "GitHub"}
            </button>
          ))}
        <div className="between">
          {verify ? (
            <>
              <button className="text" onClick={() => setBackup(!backup)}>
                {backup ? "Use authenticator" : "Use recovery code"}
              </button>
              <button
                className="text"
                onClick={() => signOut().catch((e) => report(message(e)))}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                className="text"
                onClick={() => {
                  setNotice("");
                  change(login ? "Create account" : "Sign in");
                }}
                disabled={busy}
              >
                {login ? "Create account" : "Back to sign in"}
              </button>
              {login && (
                <button
                  className="text"
                  onClick={() => {
                    setNotice("");
                    change("Recover password");
                  }}
                >
                  Forgot password?
                </button>
              )}
            </>
          )}
        </div>
        {setup.local && <small>Local email delivery · .data/mail</small>}
        {setup.personalMail && (
          <small>
            Personal email delivery · Use your Resend account email.
          </small>
        )}
      </section>
    </main>
  );
}
export type Panel = "Account security" | "Workspaces";
type AccountProps = { s: Session; close: () => void; mode: Panel };
export function Account({ s, close, mode }: AccountProps) {
  const { profile, space, setup } = s;
  const [error, report] = useState(""),
    [busy, setBusy] = useState(false);
  const [notice, noticeSet] = useState("");
  const [accounts, linked] = useState<{ providerId: string }[]>([]);
  const [sessions, setSessions] = useState<
    { token: string; userAgent: string; createdAt: string }[]
  >([]);
  const [enroll, setEnroll] = useState<{ qr: string; codes: string[] }>();
  const [kind, setKind] = useState("Standard"),
    [discover, setDiscover] = useState(false);
  const [token, setToken] = useState(
    location.hash.includes("join=") ? location.hash.slice(6) : "",
  );
  const security = mode === "Account security";
  const load = async () => {
    linked(await request("auth/list-accounts"));
    setSessions(await request("auth/list-sessions"));
  };
  useEffect(() => {
    if (security) load().catch((e) => report(message(e)));
  }, []);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    report("");
    noticeSet("");
    try {
      await fn();
    } catch (e) {
      report(message(e));
    } finally {
      setBusy(false);
    }
  }
  function form(fn: (f: FormData) => Promise<unknown>) {
    return (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      void run(() => fn(f));
    };
  }
  const join = async (body: object) => {
    const result = await request<{ id: number }>("join", body);
    selectSpace(result.id);
  };
  return (
    <Modal title={mode} close={close}>
      <div className="stack adminStack" aria-busy={busy}>
        {error && <div role="alert">{error}</div>}
        {notice && <div className="notice">{notice}</div>}
        {security ? (
          <>
            <div className="between">
              <div>
                <b>{profile.user.name}</b>
                <p>{profile.user.email}</p>
              </div>
              <button className="outline" onClick={() => run(signOut)}>
                <LogOut />
                Sign out
              </button>
            </div>
            <form
              onSubmit={form(async (f) => {
                await request("username", { username: f.get("username") });
                location.reload();
              })}
            >
              <Username current={profile.user.username} />
              <button className="outline" disabled={busy}>
                Save username
              </button>
            </form>
            <section>
              <h3>
                <ShieldCheck />
                Two-factor authentication
              </h3>
              {enroll ? (
                <form
                  onSubmit={form(async (f) => {
                    await request("auth/two-factor/verify-totp", {
                      code: f.get("code"),
                    });
                    location.reload();
                  })}
                >
                  <p>
                    Scan with an authenticator. Store these one-time recovery
                    codes somewhere private before continuing.
                  </p>
                  <img alt="Authenticator setup" width={180} src={enroll.qr} />
                  <pre>{enroll.codes.join("\n")}</pre>
                  <input
                    aria-label="Authenticator code"
                    name="code"
                    placeholder="6-digit code"
                    required
                  />
                  <button disabled={busy} className="primary">
                    Confirm code
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={form(async (f) => {
                    const password = f.get("password") || undefined;
                    if (profile.user.mfa) {
                      await request("auth/two-factor/disable", { password });
                      location.reload();
                      return;
                    }
                    const result = await request<{
                      totpURI: string;
                      backupCodes: string[];
                    }>("auth/two-factor/enable", { password });
                    setEnroll({
                      qr: await QRCode.toDataURL(result.totpURI),
                      codes: result.backupCodes,
                    });
                  })}
                >
                  <p>
                    {profile.user.mfa
                      ? "Enabled. Disabling locks access to workspaces that require it."
                      : "Required for company owners and administrators."}
                  </p>
                  {accounts.some((a) => a.providerId === "credential") && (
                    <input
                      type="password"
                      autoComplete="current-password"
                      required
                      name="password"
                      placeholder="Current password"
                    />
                  )}
                  <button disabled={busy} className="outline">
                    {profile.user.mfa
                      ? "Disable two-factor authentication"
                      : "Set up authenticator"}
                  </button>
                </form>
              )}
            </section>
            <section>
              <h3>
                <KeyRound />
                Sign-in methods
              </h3>
              <p>
                {accounts
                  .map((a) =>
                    a.providerId === "credential"
                      ? "Email and password"
                      : a.providerId,
                  )
                  .join(" · ")}
              </p>
              {!accounts.some((a) => a.providerId === "credential") && (
                <button
                  className="text"
                  onClick={() =>
                    run(async () => {
                      await request("auth/request-password-reset", {
                        email: profile.user.email,
                        redirectTo: location.origin + "/",
                      });
                      noticeSet("Check your password setup email.");
                    })
                  }
                >
                  Set a password by email
                </button>
              )}
              {["google", "github"].map((p) => {
                const exists = accounts.some((a) => a.providerId === p);
                return (
                  <div className="between" key={p}>
                    {p === "google" ? "Google" : "GitHub"}
                    {!setup.providers.includes(p) ? (
                      <small>Not configured</small>
                    ) : (
                      <button
                        className="text"
                        onClick={() =>
                          run(async () => {
                            if (exists) {
                              await request("auth/unlink-account", {
                                providerId: p,
                              });
                              await load();
                            } else await provider(p, true);
                          })
                        }
                      >
                        {exists ? "Unlink" : "Link"}
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
            <section>
              <h3>Sessions</h3>
              {sessions.map((item, i) => (
                <div className="between" key={i}>
                  <small>
                    {item.userAgent || "Local browser"} ·{" "}
                    {new Date(item.createdAt).toLocaleString()}
                  </small>
                  <button
                    className="text"
                    onClick={() =>
                      run(async () => {
                        await request("auth/revoke-session", {
                          token: item.token,
                        });
                        location.reload();
                      })
                    }
                  >
                    Revoke
                  </button>
                </div>
              ))}
              <button
                className="outline"
                onClick={() =>
                  run(async () => {
                    await request("auth/revoke-sessions", {});
                    await signOut();
                  })
                }
              >
                Sign out everywhere
              </button>
            </section>
            <section>
              <h3>Security activity</h3>
              {profile.security.map((item, i) => (
                <div key={i} className="between">
                  {item.event}
                  <small>{new Date(item.time).toLocaleString()}</small>
                </div>
              ))}
            </section>
          </>
        ) : (
          <>
            <section>
              <h3>Your workspaces</h3>
              {profile.spaces.map((w) => (
                <button
                  key={w.id}
                  className="linkRow"
                  disabled={w.locked}
                  onClick={() => selectSpace(w.id)}
                >
                  {w.name}
                  <small>
                    {w.kind} ·{" "}
                    {w.locked
                      ? "Set up 2FA"
                      : w.id === space
                        ? "Current"
                        : w.role}
                  </small>
                </button>
              ))}
            </section>
            {profile.claim && (
              <section>
                <h3>Import your original projects</h3>
                <form
                  onSubmit={form(async (f) => {
                    await request(
                      "claim",
                      { code: String(f.get("code")).trim() },
                      profile.personal,
                    );
                    selectSpace(profile.personal);
                  })}
                >
                  <p>
                    Enter the code from Relay’s .data/claim.txt on the original
                    computer.
                  </p>
                  <input
                    type="password"
                    required
                    name="code"
                    placeholder="Local claim code"
                  />
                  <button className="outline">Import into Personal</button>
                </form>
              </section>
            )}
            <section>
              <h3>
                <Building2 />
                New organization
              </h3>
              <form
                onSubmit={form(async (f) => {
                  if (
                    discover &&
                    !confirm(
                      "Publish the name, logo and description and allow join requests?",
                    )
                  )
                    return;
                  const result = await request<{ id: number }>(
                    "organizations",
                    {
                      name: f.get("name"),
                      kind,
                      discoverable: discover,
                      confirm: discover,
                    },
                  );
                  selectSpace(result.id);
                })}
              >
                <input
                  aria-label="Organization name"
                  required
                  name="name"
                  maxLength={80}
                  placeholder="Organization name"
                />
                <select
                  aria-label="Organization type"
                  value={kind}
                  onChange={(e) => setKind(e.target.value)}
                >
                  <option>Standard</option>
                  <option>Company</option>
                </select>
                {kind === "Company" && !profile.user.mfa && (
                  <p>
                    Set up two-factor authentication in Account security before
                    creating a company.
                  </p>
                )}
                <label className="tick">
                  <input
                    type="checkbox"
                    checked={discover}
                    onChange={(e) => setDiscover(e.target.checked)}
                  />
                  Publicly discoverable
                </label>
                <button disabled={busy} className="primary">
                  Create organization
                </button>
              </form>
            </section>
            <section>
              <h3>Invitations</h3>
              {profile.invitations.map((i) => (
                <button
                  key={i.invite}
                  className="linkRow"
                  onClick={() =>
                    run(() => join({ id: i.id, invite: i.invite }))
                  }
                >
                  Join {i.name}
                </button>
              ))}
              <form
                className="pair"
                onSubmit={form(async () => {
                  const [id, key] = token.split("join=").pop()!.split(".");
                  if (!key) throw Error("Paste a complete invitation link.");
                  await join({ id: Number(id), token: key });
                })}
              >
                <input
                  value={token}
                  required
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Invitation link"
                />
                <button className="outline" disabled={busy}>
                  Join
                </button>
              </form>
            </section>
            <section>
              <h3>
                <Globe2 />
                Discover organizations
              </h3>
              {!profile.discover.length && (
                <p>No public organizations available.</p>
              )}
              {profile.discover.map((d) => (
                <div className="between" key={d.id}>
                  <div>
                    {d.logo} {d.name}
                    <p>{d.description}</p>
                  </div>
                  <button
                    className="outline"
                    disabled={d.pending || busy}
                    onClick={() =>
                      run(async () => {
                        await request("join", { id: d.id, request: true });
                        selectSpace(space, "#workspaces");
                      })
                    }
                  >
                    {d.pending ? "Pending" : "Request to join"}
                  </button>
                </div>
              ))}
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
