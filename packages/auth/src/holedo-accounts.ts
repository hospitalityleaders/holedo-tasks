import type { dbClient } from "@kan/db/client";
import type { HoledoCompany } from "@kan/db/repository/holedo.repo";
import * as holedoRepo from "@kan/db/repository/holedo.repo";
import { createLogger } from "@kan/logger";
import { isManagedByHoledo } from "@kan/shared";

const log = createLogger("auth");

const CHECK_INTERVAL = 10 * 60 * 1000;
const UNCONFIRMED_LIMIT = 7 * 24 * 60 * 60 * 1000;

interface Member {
  id: string;
  email: string;
}

/**
 * The member's company in Holedo, the only place where companies and their members are
 * managed. Undefined when Holedo cannot say, which is never the same as "no company".
 */
export async function fetchHoledoCompany(
  accessToken: string,
): Promise<HoledoCompany | null | undefined> {
  try {
    const response = await fetch(
      `${process.env.HOLEDO_API_URL?.replace(/\/+$/, "")}/rest/workspaces/me`,
      {
        headers: {
          accept: "application/json",
          AuthApi: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(5000),
      },
    );
    const body = (await response.json()) as {
      success?: boolean;
      data?: {
        company?: { id: number; name: string; role: string } | null;
      };
    };
    if (!response.ok || !body.success || body.data?.company === undefined)
      throw new Error(`Holedo answered ${response.status} without the company`);

    const { company } = body.data;
    return company
      ? {
          id: Number(company.id),
          name: String(company.name).slice(0, 255),
          role: company.role === "admin" ? "admin" : "member",
        }
      : null;
  } catch (error) {
    log.error({ err: error }, "Unable to read the Holedo accounts");
    return undefined;
  }
}

/** Runs at sign-in. A failure never stops the member from reaching their personal workspace. */
export async function syncHoledoCompany(db: dbClient, user: Member) {
  if (!isManagedByHoledo()) return;
  try {
    const accessToken = await holedoRepo.getAccessToken(db, user.id);
    const company = accessToken
      ? await fetchHoledoCompany(accessToken)
      : undefined;
    if (company === undefined) return;
    await holedoRepo.applyCompany(db, user, company);
    await holedoRepo.markConfirmed(db, user.id);
  } catch (error) {
    log.error(
      { err: error, userId: user.id },
      "Unable to apply the Holedo company",
    );
  }
}

/**
 * Checks a member's company again every ten minutes, so someone removed in Holedo loses
 * access here too. An API key outlives the Holedo sign-in behind it: without an answer for
 * seven days the company access stops until the member signs in again.
 */
export async function recheckHoledoCompany(
  db: dbClient,
  user: Member,
  refreshAccessToken: (userId: string) => Promise<string | null | undefined>,
) {
  if (!isManagedByHoledo()) return;
  try {
    const due = await holedoRepo.claimCheck(
      db,
      user.id,
      new Date(Date.now() - CHECK_INTERVAL),
    );
    if (!due) return;

    const accessToken = await refreshAccessToken(user.id).catch(() => null);
    const company = accessToken
      ? await fetchHoledoCompany(accessToken)
      : undefined;
    if (company !== undefined) {
      await holedoRepo.applyCompany(db, user, company);
      await holedoRepo.markConfirmed(db, user.id);
    } else if (
      !due.confirmedAt ||
      due.confirmedAt.getTime() < Date.now() - UNCONFIRMED_LIMIT
    ) {
      await holedoRepo.applyCompany(db, user, null);
    }
  } catch (error) {
    log.error(
      { err: error, userId: user.id },
      "Unable to check the Holedo company again",
    );
  }
}
