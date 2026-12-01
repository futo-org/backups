import {
  getResticEndpointBaseUrl,
  getResticEndpointUrl,
} from '$lib/services/resticEndpoint.service';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib', () => ({ sdk: {} }));

describe('getResticEndpointBaseUrl', () => {
  const location = { hostname: 'nas.local' };

  it('uses the configured public URL', () => {
    expect(
      getResticEndpointBaseUrl(
        { port: 22_677, publicUrl: 'https://restic.example/' },
        location,
      ),
    ).toBe('https://restic.example/');
  });

  it('falls back to the host serving the UI and the listener port', () => {
    expect(getResticEndpointBaseUrl({ port: 22_677 }, location)).toBe(
      'http://nas.local:22677/',
    );
  });

  it('has no URL while the listener is not running', () => {
    expect(getResticEndpointBaseUrl({}, location)).toBeUndefined();
  });
});

describe('getResticEndpointUrl', () => {
  it('puts the endpoint credential into a restic REST URL', () => {
    expect(
      getResticEndpointUrl('http://nas.local:22677/', 'laptop', 'a_b-c'),
    ).toBe('rest:http://laptop:a_b-c@nas.local:22677/');
  });

  it('shows only the name without a secret', () => {
    expect(getResticEndpointUrl('http://nas.local:22677/', 'laptop')).toBe(
      'rest:http://laptop@nas.local:22677/',
    );
  });
});
