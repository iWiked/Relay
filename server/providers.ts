import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { APIError } from "better-auth/api";
import type { Config, Mail } from "./identity";

const fields = z.strictObject({
  RELAY_INBOX: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
});
type Settings = z.infer<typeof fields>;

export function savedProviders(): Settings {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) return {};
  const path = join(process.env.LOCALAPPDATA, "Relay", "providers.dat");
  if (!existsSync(path)) return {};
  try {
    // Only the encrypted blob goes through stdin. No secrets on the command line.
    const json = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
          "$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); " +
          "$data=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,'CurrentUser'); " +
          "[Console]::OpenStandardOutput().Write($data,0,$data.Length)",
      ],
      {
        input: readFileSync(path).toString("base64"),
        windowsHide: true,
        stdio: "pipe",
        timeout: 10000,
      },
    );
    return fields.parse(JSON.parse(json.toString("utf8")));
  } catch {
    throw new Error(
      "Cannot read saved Relay credentials. Check your Windows account and run npm run setup.",
    );
  }
}

export function smtpSettings(env: NodeJS.ProcessEnv) {
  const url = env.SMTP_URL?.trim(),
    from = env.MAIL_FROM?.trim();
  if (!!url !== !!from) throw Error("Supply both SMTP_URL and MAIL_FROM.");
  return { url, from };
}
export function providerConfig(settings: Settings, send = fetch) {
  const providers: NonNullable<Config["providers"]> = {};
  for (const name of ["google", "github"] as const) {
    const prefix = name === "google" ? "GOOGLE" : "GITHUB";
    const clientId = settings[`${prefix}_CLIENT_ID`]?.trim();
    const clientSecret = settings[`${prefix}_CLIENT_SECRET`]?.trim();
    if (!!clientId !== !!clientSecret)
      throw Error("Supply both " + name + " credentials.");
    if (clientId && clientSecret) providers[name] = { clientId, clientSecret };
  }
  const inbox = settings.RELAY_INBOX?.trim().toLowerCase();
  const key = settings.RESEND_API_KEY?.trim();
  if (!inbox && !key) return { providers };
  if (!key || !inbox || !z.email().safeParse(inbox).success)
    throw Error("Provide a valid RELAY_INBOX and RESEND_API_KEY together.");
  async function deliver({ email, subject, url }: Mail) {
    if (email.trim().toLowerCase() !== inbox)
      throw new APIError("BAD_REQUEST", {
        message:
          "Personal email delivery only supports your configured Resend inbox.",
      });
    try {
      const response = await send("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: "Relay <onboarding@resend.dev>",
          to: [inbox],
          subject,
          text: subject + "\n\n" + url,
        }),
      });
      if (response.ok && (await response.json()).id) return;
    } catch {
      // Do not expose provider errors, credentials or verification links.
    }
    throw new APIError("BAD_GATEWAY", {
      message:
        "Relay could not send email. Check your connection, Resend key and registered inbox, then try again.",
    });
  }
  return { providers, inbox, deliver };
}
