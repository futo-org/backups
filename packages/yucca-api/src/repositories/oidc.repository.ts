import { OnModuleInit } from '@nestjs/common';
import * as client from 'openid-client';
import { apiEnv } from 'src/env.api.js';
import { env } from 'src/env.js';

export type DeviceCodePollResult =
  | { status: 'pending' | 'slow_down' | 'expired' | 'denied' }
  | { status: 'complete'; claims: client.IDToken | undefined };

const devicePollErrors: Record<string, Exclude<DeviceCodePollResult['status'], 'complete'>> = {
  authorization_pending: 'pending',
  slow_down: 'slow_down',
  expired_token: 'expired',
  invalid_grant: 'expired',
  access_denied: 'denied',
};

export class OidcRepository implements OnModuleInit {
  private config!: client.Configuration;
  private deviceConfig!: client.Configuration;

  async onModuleInit() {
    this.config = await client.discovery(
      apiEnv.OIDC_ISSUER,
      apiEnv.OIDC_CLIENT_ID,
      apiEnv.OIDC_CLIENT_SECRET,
      undefined,
      {
        execute: env.NODE_ENV === 'development' ? [client.allowInsecureRequests] : [],
      },
    );

    if (apiEnv.OIDC_REQUIRE_PKCE && !this.config.serverMetadata().supportsPKCE()) {
      throw new Error('OIDC server does not support PKCE while OIDC_REQUIRE_PKCE is true!');
    }

    this.deviceConfig = await client.discovery(
      apiEnv.OIDC_DEVICE_ISSUER,
      apiEnv.OIDC_DEVICE_CLIENT_ID,
      undefined,
      undefined,
      {
        execute: env.NODE_ENV === 'development' ? [client.allowInsecureRequests] : [],
      },
    );
  }

  async authorize(
    codeChallenge?: string,
    state?: string,
  ): Promise<{ redirectTo: URL; state: string; codeVerifier?: string }> {
    let codeVerifier;
    if (!codeChallenge) {
      codeVerifier = client.randomPKCECodeVerifier();
      codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    }

    const parameters: Record<string, string> = {
      redirect_uri: apiEnv.OIDC_REDIRECT_URI,
      scope: apiEnv.OIDC_SCOPE,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    };

    // non-PKCE fallback
    state ??= client.randomState();
    parameters.state = state;

    const redirectTo: URL = client.buildAuthorizationUrl(this.config, parameters);

    return { redirectTo, state, codeVerifier };
  }

  async authorizeTicket(oidcState: string, oidcCodeVerifier: string, loginHint: string): Promise<{ redirectTo: URL }> {
    const codeChallenge = await client.calculatePKCECodeChallenge(oidcCodeVerifier);

    const parameters: Record<string, string> = {
      redirect_uri: apiEnv.OIDC_TICKET_REDIRECT_URI,
      scope: 'openid',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state: oidcState,
      prompt: 'login',
      max_age: '0',
      login_hint: loginHint,
    };

    const redirectTo: URL = client.buildAuthorizationUrl(this.config, parameters);

    return { redirectTo };
  }

  async callback(url: URL, expectedState: string, pkceCodeVerifier: string): Promise<client.IDToken | undefined> {
    const tokens = await client.authorizationCodeGrant(this.config, url, {
      pkceCodeVerifier,
      expectedState,
    });

    return this.resolveClaims(this.config, tokens);
  }

  private async resolveClaims(
    config: client.Configuration,
    tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers,
  ): Promise<client.IDToken | undefined> {
    const claims = tokens.claims();

    if (!claims || (typeof claims.name === 'string' && typeof claims.email === 'string')) {
      return claims;
    }

    const userInfo = await client.fetchUserInfo(config, tokens.access_token, claims.sub);

    return { ...claims, ...userInfo };
  }

  async callbackTicket(
    url: URL,
    expectedState: string,
    pkceCodeVerifier: string,
  ): Promise<{ claims?: client.IDToken; accessToken: string }> {
    const tokens = await client.authorizationCodeGrant(this.config, url, {
      pkceCodeVerifier,
      expectedState,
      maxAge: apiEnv.OIDC_TICKET_MAX_AGE,
    });

    return { claims: tokens.claims(), accessToken: tokens.access_token };
  }

  logout(): URL | void {
    const endpoint = this.config.serverMetadata().end_session_endpoint;

    if (endpoint) {
      const url = new URL(endpoint);
      url.searchParams.set('client_id', apiEnv.OIDC_CLIENT_ID);
      url.searchParams.set('post_logout_redirect_uri', apiEnv.OIDC_LOGOUT_REDIRECT_URI);
      return url;
    }
  }

  async revoke(token: string): Promise<void> {
    await client.tokenRevocation(this.config, token);
  }

  initiateDeviceCode() {
    return client.initiateDeviceAuthorization(this.deviceConfig, {
      scope: apiEnv.OIDC_SCOPE,
    });
  }

  async pollDeviceCode(deviceCode: string): Promise<DeviceCodePollResult> {
    let tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers;
    try {
      tokens = await client.genericGrantRequest(this.deviceConfig, 'urn:ietf:params:oauth:grant-type:device_code', {
        device_code: deviceCode,
      });
    } catch (error) {
      const status = error instanceof client.ResponseBodyError ? devicePollErrors[error.error] : undefined;
      if (status) {
        return { status };
      }

      throw error;
    }

    const claims = await this.resolveClaims(this.deviceConfig, tokens);
    return { status: 'complete', claims };
  }

  async deviceFlow(): Promise<{
    userCode: string;
    verificationUri: string;
    claims: Promise<client.IDToken | undefined>;
  }> {
    const response = await client.initiateDeviceAuthorization(this.deviceConfig, {
      scope: apiEnv.OIDC_SCOPE,
    });

    return {
      userCode: (response.user_code as string) ?? response.userCode,
      verificationUri: (response.verification_uri_complete as string) ?? response.verification_uri,
      claims: client
        .pollDeviceAuthorizationGrant(this.deviceConfig, response)
        .then((tokens) => this.resolveClaims(this.deviceConfig, tokens)),
    };
  }
}
