import { env } from "next-runtime-env";

/**
 * Where a company's administrators invite and remove people. Set when companies come
 * from Holedo; Tasks then offers no company creation or invitations of its own.
 */
export const getHoledoMembersUrl = () => env("NEXT_PUBLIC_HOLEDO_MEMBERS_URL");
