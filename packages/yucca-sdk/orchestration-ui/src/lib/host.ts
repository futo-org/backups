export type YuccaHost = 'immich' | 'standalone';

let current: YuccaHost = 'immich';

export const setHost = (host: YuccaHost) => {
  current = host;
};

export const modalIcon = () => current === 'immich';
