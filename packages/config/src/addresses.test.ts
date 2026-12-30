import { describe, expect, it } from 'vitest';
import {
  AddressNotAllowedError,
  checkPublicUrl,
  isPrivateAddress,
  isPublicHost,
  publicLookup,
} from './addresses.ts';

describe('addresses', () => {
  it('knows which are private, in every notation', () => {
    const inside = ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1'];
    inside.push(
      '0.0.0.0',
      '::',
      '::1',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '64:ff9b::a00:1',
      '2002:7f00:1::',
    );
    expect(inside.filter((address) => !isPrivateAddress(address))).toEqual([]);
    const outside = ['1.1.1.1', '172.32.0.1', '192.169.0.1', '2606:4700::1111'];
    expect(outside.filter(isPrivateAddress)).toEqual([]);
  });
  it('knows which hosts machines elsewhere can reach, without asking anybody', () => {
    const inside = ['http://api:8080', 'http://localhost', 'http://yoke.localhost:8080', 'http://localhost.'];
    inside.push('http://127.1:8080', 'ws://10.0.0.5', 'http://169.254.1.1', 'http://[::1]:8080');
    inside.push('http://[fd00::1]', 'http://mac.local', 'http://host.containers.internal', 'http://api.');
    expect(inside.filter((url) => isPublicHost(new URL(url)))).toEqual([]);
    const outside = ['https://yoke.example.com', 'wss://203-0-113-7.sslip.io', 'https://yoke.example.com.'];
    outside.push('http://1.1.1.1:8080', 'https://[2606:4700::1111]', 'https://local.example.com');
    expect(outside.filter((url) => !isPublicHost(new URL(url)))).toEqual([]);
  });
  it('takes https only, and sees through other spellings of an address', () => {
    for (const url of [
      'http://example.com',
      'https://127.1',
      'https://0x7f000001',
      'https://[::ffff:7f00:1]/',
    ]) {
      expect(() => {
        checkPublicUrl(new URL(url));
      }, url).toThrow(AddressNotAllowedError);
    }
    checkPublicUrl(new URL('https://example.com/mcp'));
  });
  it('passes on that a name does not exist, whether one address or all are wanted', async () => {
    for (const all of [false, true]) {
      const error = await new Promise((resolve) => {
        publicLookup('missing.invalid', { all }, resolve);
      });
      expect(error).toMatchObject({ syscall: 'getaddrinfo', hostname: 'missing.invalid' });
    }
  });
  it('refuses a name that leads inside, at the moment of connecting', async () => {
    const error = await new Promise((resolve) => {
      publicLookup('localhost', {}, resolve);
    });
    expect(error).toBeInstanceOf(AddressNotAllowedError);
  });
});
