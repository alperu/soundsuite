/**
 * @jest-environment node
 *
 * Which URL this master sends as its identity to ONE sidecar's sandbox.
 *
 * The bug this pins: with no canonical URL configured the header was missing and
 * every sandbox call got a 409 once a second master had a key; with one canonical
 * URL, the hosts that reach the master by another address answered 404.
 */
jest.mock('@/lib/db/fleet-source', () => ({ followedProvisioning: jest.fn() }));
jest.mock('@/lib/gpu/master-identity', () => ({ getCanonicalMasterUrl: jest.fn() }));
jest.mock('@/lib/db/prisma', () => ({ prisma: { hostProvisioning: { findMany: jest.fn() } } }));

import { followedProvisioning } from '@/lib/db/fleet-source';
import { getCanonicalMasterUrl } from '@/lib/gpu/master-identity';
import { prisma } from '@/lib/db/prisma';
import { resolveSelfUrlOnSidecar } from '../resolve-master-url-for-host';

const LAN = 'http://master-lan:3000';
const VPN = 'http://master-vpn:3000';
const OTHER = 'http://master-lan:3848';
const row = (sidecarUrl: string, masterUrlForHost: string | null) =>
  ({ sidecarUrl, masterUrlForHost, hostOsOverride: null, masterWsPortForHost: null, notes: null });
const reported = (serverUrl: string, openrouter = 'configured') => ({ serverUrl, virtualInference: { openrouter } });

const followed = followedProvisioning as jest.Mock;
const canonical = getCanonicalMasterUrl as jest.Mock;
const local = (prisma as any).hostProvisioning.findMany as jest.Mock;

beforeEach(() => {
  followed.mockReset().mockResolvedValue(null);
  canonical.mockReset().mockResolvedValue(null);
  local.mockReset().mockResolvedValue([row('http://a:8098', LAN), row('http://b:8098', VPN)]);
});

describe('resolveSelfUrlOnSidecar', () => {
  it('uses the per-host address when no canonical URL is set', async () => {
    expect(await resolveSelfUrlOnSidecar('http://a:8098', [reported(LAN), reported(OTHER)])).toBe(LAN);
    expect(await resolveSelfUrlOnSidecar('http://b:8098/', [reported(OTHER), reported(VPN)])).toBe(VPN);
  });

  it('the address the sidecar reports wins over a canonical URL it does not know', async () => {
    canonical.mockResolvedValue(LAN);
    expect(await resolveSelfUrlOnSidecar('http://b:8098', [reported(VPN), reported(OTHER)])).toBe(VPN);
  });

  it('recognises itself on a host with no row, by an address assigned to another host', async () => {
    canonical.mockResolvedValue(LAN);
    expect(await resolveSelfUrlOnSidecar('http://new:8098', [reported(OTHER), reported(VPN)])).toBe(VPN);
  });

  it('prefers the address that holds a configured slot', async () => {
    expect(await resolveSelfUrlOnSidecar('http://a:8098', [reported(LAN, 'unset'), reported(VPN)])).toBe(VPN);
  });

  it('sends the exact spelling the sidecar uses — its lookup is an exact match', async () => {
    expect(await resolveSelfUrlOnSidecar('http://a:8098', [reported(`${LAN}/`)])).toBe(`${LAN}/`);
  });

  it('never takes the identity of another master', async () => {
    local.mockResolvedValue([]);
    expect(await resolveSelfUrlOnSidecar('http://a:8098', [reported(OTHER)])).toBeNull();
  });

  it('does not send another host\'s address unconfirmed', async () => {
    expect(await resolveSelfUrlOnSidecar('http://new:8098')).toBeNull();
    canonical.mockResolvedValue(LAN);
    expect(await resolveSelfUrlOnSidecar('http://new:8098')).toBe(LAN);
  });

  it('uses the sidecarmaster assignment before the local row in follow mode', async () => {
    followed.mockResolvedValue([row('http://a:8098', VPN)]);
    expect(await resolveSelfUrlOnSidecar('http://a:8098')).toBe(VPN);
  });

  it('a failing source does not hide the others', async () => {
    followed.mockRejectedValue(new Error('down'));
    canonical.mockRejectedValue(new Error('down'));
    expect(await resolveSelfUrlOnSidecar('http://a:8098')).toBe(LAN);
  });
});
