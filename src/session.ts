import { disableGoogleAutoSelect } from "./google";
import type { Action, Member, Org } from "./access";
export type Setup = {
  local: boolean;
  personalMail: boolean;
  providers: string[];
};
export type Profile = {
  user: {
    id: string;
    email: string;
    name: string;
    username: string;
    mfa: boolean;
  };
  personal: number;
  claim: boolean;
  spaces: {
    id: number;
    name: string;
    kind: Org["kind"];
    role: string;
    locked: boolean;
  }[];
  invitations: { id: number; name: string; invite: string }[];
  discover: {
    id: number;
    name: string;
    description: string;
    logo: string;
    pending: boolean;
  }[];
  security: { event: string; time: number }[];
};
type AccountMember = Member & { username: string };
export type Management = Omit<Org, "members"> & {
  members: AccountMember[];
  me: AccountMember;
  allowed: Action[];
};
export type Session = {
  profile: Profile;
  setup: Setup;
  space: number;
  org: Management;
};
export class Fault extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function request<T = unknown>(
  path: string,
  body?: object,
  space?: number,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/" + path, {
    signal,
    method: body ? "POST" : "GET",
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(space ? { "x-workspace": String(space) } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok)
    throw new Fault(
      data.message || data.error || "Request failed",
      response.status,
    );
  return data;
}
export function selectSpace(id: number, screen = "") {
  sessionStorage.setItem("relay.space", String(id));
  location.replace("/" + screen);
  location.reload();
}
export async function signOut() {
  await request("auth/sign-out", {});
  disableGoogleAutoSelect();
  sessionStorage.removeItem("relay.space");
  location.replace("/");
  location.reload();
}
export function message(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong";
}
export function providerError(code: string) {
  switch (code.toLowerCase().replaceAll(" ", "_")) {
    case "account_not_linked":
      return "This sign-in method isn’t linked yet. Sign in with your password or another linked account, then open Account security → Sign-in methods and choose Link.";
    case "email_does_not_match":
      return "Choose the provider account with the same verified email as your Relay account.";
    case "account_already_linked_to_different_user":
      return "That sign-in method is already linked to another Relay account.";
    case "email_not_verified":
      return "Verify your email with the provider before signing in.";
    case "access_denied":
      return "Sign-in was canceled. Choose a sign-in method to try again.";
    default:
      return "Sign-in could not be completed. Try the provider button or another sign-in method.";
  }
}
export async function provider(name: string, link = false) {
  const { url } = await request<{ url: string }>(
    link ? "auth/link-social" : "auth/sign-in/social",
    {
      provider: name,
      callbackURL: location.origin + "/",
      errorCallbackURL: location.origin + "/",
    },
  );
  if (!url) throw Error("Provider configuration is missing.");
  location.assign(url);
}
