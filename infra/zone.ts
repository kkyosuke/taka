import type { GetZonesArgs } from "@pulumi/cloudflare";

interface Zone {
  name: string;
  id: string;
  status: string;
  account: { id: string };
}

// Query exact names from the host towards its parents. This also handles
// delegated subdomains and multi-part public suffixes without a suffix list.
export async function findZoneId(
  accountId: string,
  hostname: string,
  getZones: (args: GetZonesArgs) => Promise<{ results: Zone[] }>,
) {
  const labels = hostname.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const name = labels.slice(i).join(".");
    const { results } = await getZones({
      account: { id: accountId },
      name,
      match: "all",
      maxItems: 2,
    });
    if (!results.length) continue;
    const [zone] = results;
    if (
      results.length !== 1 ||
      zone.account?.id !== accountId ||
      zone.name !== name ||
      zone.status !== "active" ||
      !/^[a-f0-9]{32}$/.test(zone.id)
    ) {
      throw Error(
        "Expected one active Cloudflare zone for " +
          name +
          " in the configured account",
      );
    }
    return zone.id;
  }
  throw Error(
    "No matching zone for " +
      hostname +
      ". Check the account, hostname and Cloudflare Zone Read permission.",
  );
}
