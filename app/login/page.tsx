import { KeyboardTools } from "@/components/shell/keyboard-tools";
import { HeroPhone } from "@/components/marketing/hero-phone";
import { Topbar } from "@/components/shell/topbar";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cookieName } from "../../lib/auth/auth-cookies";
import { lastLogin } from "../../lib/auth/last-login";
import { getUser } from "../../lib/auth/auth";
import { safeNext } from "../../lib/auth/next-path";
import { PasskeyLogin } from "@/components/auth/passkey-login";
import { LoginDevBar } from "@/components/auth/login-dev-bar";
import { passkeyRelyingParty } from "../../lib/auth/passkeys.ts";
import { env } from "../../lib/env";
import { SELF_HOST } from "../../lib/selfhost";
import s from "../../components/console.module.css";

type Props = { searchParams: Promise<{ error?: string | string[]; next?: string | string[]; loginDesign?: string; loginDevice?: string }> };

export default function LoginPage(props: Props) {
  return <Suspense fallback={<main className={`${s.app} ${s.login}`} aria-label="Loading sign-in" />}>
    <LoginContent {...props} />
  </Suspense>;
}

async function LoginContent({ searchParams }: Props) {
  const { error, next, loginDesign, loginDevice } = await searchParams;
  const destination = safeNext(next);
  if (await getUser()) redirect(destination ?? "/app");
  const store = await cookies();
  const dev = process.env.NODE_ENV === "development";
  const last = lastLogin(store.get(cookieName("last"))?.value) ?? (dev && loginDevice === "passkey" ? "codewarnab" : null);
  const passkeys = passkeyRelyingParty(env.baseUrl, SELF_HOST) !== null;
  // This browser signed in with, or saved, an Emuly passkey before: put the passkey first.
  const hasPasskey = passkeys && (dev && loginDevice ? loginDevice === "passkey" : store.get(cookieName("passkey_device"))?.value === "1");
  const design = dev && (loginDesign === "quiet" || loginDesign === "welcome") ? loginDesign : "swap";
  const welcome = design === "welcome" && hasPasskey && last;
  const start = (extra?: string) => {
    const query = new URLSearchParams(extra ? { [extra]: "1" } : {});
    if (destination) query.set("next", destination);
    return `/auth/start${query.size ? `?${query}` : ""}`;
  };
  return (
    <>
    <KeyboardTools /><Topbar>{null}</Topbar>
    <main className={`${s.app} ${s.login}`} id="main-content" tabIndex={-1}>
      <section className={s.loginText}>
        <h1 className={s.loginH}>{welcome ? "Welcome back" : "Sign in"}</h1>
        <p className={s.loginSub}>Your phones run in your own GitHub account.</p>
        {welcome ? <p className={s.loginWho}>
          <img src={`https://github.com/${last}.png?size=64`} width={36} height={36} alt="" />
          <span>Signed in last time as<strong>@{last}</strong></span>
        </p> : last && <p className={s.loginSub}>
          Last signed in as <strong>@{last}</strong>.{" "}
          <a className={s.link} href={start("switch")}>Not you?</a>
        </p>}
        <div className={s.loginActs}>
          {hasPasskey && design !== "quiet" && <PasskeyLogin next={destination} look="primary" />}
          {welcome
            ? <p className={s.loginMore}>
              <a className={s.link} href={start()}>Use GitHub instead</a>
              <a className={s.link} href={start("switch")}>Not you?</a>
            </p>
            : <a className={hasPasskey && design === "swap" ? s.ghAlt : s.gh} href={start()}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
              </svg>
              Continue with GitHub
            </a>}
          {hasPasskey && design === "quiet" && <PasskeyLogin next={destination} look="secondary" />}
        </div>
        {error && <p className={s.loginError} role="alert">
          {error === "scope"
            ? "GitHub did not grant the codespace permission. Try again and approve it."
            : error === "blocked" ? "This account is blocked."
            : "Sign-in failed. Try again."}
        </p>}
        <p className={s.loginFoot}>
          Codespaces access only. No repo access.{" "}
          <a href="https://github.com/settings/applications" className={s.link} target="_blank" rel="noopener noreferrer">Revoke</a>
        </p>
      </section>
      <div className={s.loginDevice}><HeroPhone /></div>
    </main>
    {dev && <LoginDevBar design={design} device={hasPasskey ? "passkey" : "new"} />}
    </>
  );
}
