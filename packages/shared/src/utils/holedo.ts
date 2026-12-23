/**
 * With the Holedo API configured, companies and their members come from Holedo:
 * Tasks then has no company creation, invitations or member removal of its own.
 */
export const isManagedByHoledo = () => Boolean(process.env.HOLEDO_API_URL);
