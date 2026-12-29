type GoogleIdentity = {
  initialize(options: {
    client_id: string;
    nonce: string;
    auto_select: boolean;
    use_fedcm_for_prompt: boolean;
    callback: (response: { credential: string }) => void;
  }): void;
  prompt(): void;
  cancel(): void;
  disableAutoSelect(): void;
};
declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdentity } };
  }
}

export type Prompt =
  { enabled: false } | { enabled: true; clientId: string; nonce: string };

export function offerGoogle(
  prompt: Promise<Prompt>,
  accept: (token: string, nonce: string) => void,
) {
  let active = true;
  let gis: GoogleIdentity | undefined;
  let script: HTMLScriptElement | undefined;
  function start({ clientId, nonce }: Extract<Prompt, { enabled: true }>) {
    if (!active) return;
    gis = window.google?.accounts?.id;
    if (!gis) throw Error("Google Identity Services unavailable");
    gis.initialize({
      client_id: clientId,
      nonce,
      auto_select: true,
      use_fedcm_for_prompt: true,
      callback: ({ credential }) => {
        if (!active || !credential) return;
        active = false;
        accept(credential, nonce);
      },
    });
    gis.prompt();
  }
  async function load() {
    const config = await prompt;
    if (!active || !config.enabled) return;
    if (!window.google?.accounts?.id) {
      await new Promise<void>((resolve, reject) => {
        script = document.createElement("script");
        script.src = "https://accounts.google.com/gsi/client";
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () =>
          reject(Error("Google Identity Services blocked"));
        document.head.append(script);
      });
    }
    start(config);
  }
  void load().catch(() => {
    if (active)
      console.warn("Google One Tap unavailable. Use Continue with Google.");
  });
  return () => {
    active = false;
    script?.remove();
    gis?.cancel();
  };
}

export function disableGoogleAutoSelect() {
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch {
    console.warn(
      "Google auto-selection unavailable. Relay has paused One Tap.",
    );
  }
}
