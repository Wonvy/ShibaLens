import { describe, expect, it } from 'vitest';
import { sortLanInterfaces } from '../apps/web/share-plugin';

describe('sortLanInterfaces', () => {
  it('prioritizes physical LAN interfaces over VPN/TUN/vEthernet adapters', () => {
    const sorted = sortLanInterfaces([
      { name: 'singbox_tun', address: '172.18.0.1' },
      { name: 'vEthernet (Default Switch)', address: '172.29.80.1' },
      { name: 'Tailscale', address: '100.88.12.34' },
      { name: '以太网 4', address: '10.0.0.126' },
      { name: 'WLAN', address: '192.168.1.42' },
      { name: 'Loopback', address: '127.0.0.1' },
      { name: 'APIPA', address: '169.254.10.5' },
    ]);

    expect(sorted).toEqual([
      '192.168.1.42',
      '10.0.0.126',
      '172.18.0.1',
      '172.29.80.1',
      '100.88.12.34',
    ]);
  });

  it('deduplicates addresses keeping best adapter priority', () => {
    const sorted = sortLanInterfaces([
      { name: 'tun0', address: '192.168.50.10' },
      { name: 'en0', address: '192.168.50.10' },
      { name: 'docker0', address: '172.17.0.1' },
    ]);
    expect(sorted).toEqual(['192.168.50.10', '172.17.0.1']);
  });
});
