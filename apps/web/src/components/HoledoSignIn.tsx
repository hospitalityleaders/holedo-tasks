import { useRouter } from "next/router";
import { useEffect, useRef, useState } from "react";

import { authClient } from "@kan/auth/client";

import { PageHead } from "~/components/PageHead";

/** Starts the Holedo sign-in at once; Tasks has no sign-in form of its own. */
export function HoledoSignIn() {
  const { query } = useRouter();
  const [failed, setFailed] = useState(Boolean(query.error));
  const started = useRef(false);

  useEffect(() => {
    if (failed || started.current) return;
    started.current = true;
    const next = typeof query.next === "string" ? query.next : "/boards";
    void authClient.signIn
      .oauth2({
        providerId: "oidc",
        callbackURL: next,
        errorCallbackURL: "/login",
      })
      .then(({ error }) => setFailed(Boolean(error)));
  }, [failed, query.next]);

  return (
    <>
      <PageHead title="Holedo Login" />
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#f6f8fa] px-6 text-center text-lg font-semibold text-[#384677] dark:bg-[#151820] dark:text-white">
        {failed ? (
          <>
            <p>The Holedo login could not be completed.</p>
            <button
              type="button"
              onClick={() => window.location.assign("/login")}
              className="rounded-[2px] bg-[#1f2b56] px-5 py-2 text-base text-white"
            >
              Try again
            </button>
          </>
        ) : (
          "Opening Holedo Login…"
        )}
      </main>
    </>
  );
}
