import type { GetServerSideProps } from "next";

import { HoledoAuthRedirect } from "~/components/HoledoAuthRedirect";
import { HoledoSignIn } from "~/components/HoledoSignIn";
import { env } from "~/env";

interface LoginPageProps {
  canSignInHere: boolean;
}

export const getServerSideProps: GetServerSideProps<LoginPageProps> = () =>
  Promise.resolve({
    props: {
      canSignInHere: Boolean(
        env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET && env.OIDC_DISCOVERY_URL,
      ),
    },
  });

export default function LoginPage({ canSignInHere }: LoginPageProps) {
  return canSignInHere ? <HoledoSignIn /> : <HoledoAuthRedirect kind="login" />;
}
