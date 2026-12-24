/**
 * Resolve the master URL + WS port THIS sidecar should call HOME to.
 *
 * Per-host ONLY — no global fallback. Operator must explicitly assign a
 * master URL per host on /admin/host-provisioning. When no per-host record
 * exists, returns null and callers MUST NOT push anything to the sidecar
 * (sidecar keeps using whatever URL it already has, typically the one it
 * was registered with).
 */

import { getProvisioning, listProvisioning, normalizeMasterUrl, normalizeSidecarUrl } from '@/lib/db/host-provisioning';

export async function resolveMasterUrlForHost(
  sidecarUrl: string | null | undefined,
): Promise<string | null> {
  if (!sidecarUrl) return null;
  try {
    const prov = await getProvisioning(sidecarUrl);
    return prov?.masterUrlForHost ?? null;
  } catch {
    return null;
  }
}

export async function resolveMasterEndpointForHost(
  sidecarUrl: string | null | undefined,
): Promise<{ url: string; wsPort: number | null } | null> {
  if (!sidecarUrl) return null;
  try {
    const prov = await getProvisioning(sidecarUrl);
    if (!prov?.masterUrlForHost) return null;
    return {
      url: prov.masterUrlForHost,
      wsPort: prov.masterWsPortForHost ?? null,
    };
  } catch {
    return null;
  }
}

/** One entry of the `masters[]` a sidecar reports in its status. */
export interface ReportedMaster {
  serverUrl: string;
  virtualInference?: { openrouter?: string };
}

/**
 * The URL under which ONE sidecar knows this master.
 *
 * A sidecar files this master's ss-rlm-sandbox slot under the exact URL it
 * dials, and that URL differs per host: some reach the master over the LAN,
 * others over the VPN. A single canonical URL is therefore wrong for part of
 * the fleet (404 from the hand-off), and no URL at all is a 409 as soon as a
 * second master has a key there.
 *
 * Our own addresses are the per-host assignments (sidecarmaster's in follow
 * mode, then the local table) and the canonical URL. When the sidecar reports
 * its masters, the one that matches an address of ours wins, spelled the way
 * the sidecar spells it. We never pick a reported master that is not ours:
 * that would spend another application's key.
 */
export async function resolveSelfUrlOnSidecar(
  sidecarUrl: string | null | undefined,
  reported?: ReportedMaster[] | null,
): Promise<string | null> {
  const key = normalizeSidecarUrl(sidecarUrl ?? '');
  const forHost: string[] = [];
  const elsewhere: string[] = [];
  const add = (rows: Array<{ sidecarUrl: string; masterUrlForHost: string | null }>) => {
    for (const r of rows) {
      const url = normalizeMasterUrl(r.masterUrlForHost);
      if (url) (normalizeSidecarUrl(r.sidecarUrl) === key ? forHost : elsewhere).push(url);
    }
  };
  // Each source is optional: one failing must not hide the others.
  try {
    const { followedProvisioning } = await import('@/lib/db/fleet-source');
    add((await followedProvisioning()) ?? []);
  } catch { /* not following, or sidecarmaster unreachable */ }
  try { add(await listProvisioning()); } catch { /* no local table */ }
  let canonical: string | null = null;
  try {
    const { getCanonicalMasterUrl } = await import('@/lib/gpu/master-identity');
    canonical = normalizeMasterUrl(await getCanonicalMasterUrl());
  } catch { /* unknown */ }

  const own = [...forHost, ...(canonical ? [canonical] : []), ...elsewhere];
  const matches = own.flatMap((url) =>
    (reported ?? []).filter((m) => normalizeMasterUrl(m?.serverUrl) === url));
  const match = matches.find((m) => m.virtualInference?.openrouter === 'configured') ?? matches[0];
  // `elsewhere` is another host's assignment: good for recognising ourselves in
  // the sidecar's list, not good enough to send unconfirmed.
  return match?.serverUrl ?? forHost[0] ?? canonical;
}
